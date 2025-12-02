import 'dotenv/config';
import { GoogleGenAI } from "@google/genai";
import { GoogleGenerativeAIEmbeddings } from "@langchain/google-genai";
import { Pinecone } from "@pinecone-database/pinecone";
import { logQuery } from './tools/queryLogger.js';
import { queryCounter } from './tools/queryCounter.js';
import {
  searchKnowledgeBase,
  addKnowledgeEntry,
  getAllEntries,
  getEntryById
} from './tools/knowledgeBase.js';

/**
 * TaskAgent Class
 * 
 * An AI agent that combines an LLM (Gemini) with tools to perform actions.
 * The agent follows this workflow:
 * 1. Analyze user intent using Gemini to classify the query
 * 2. Execute appropriate tools based on the classified intent
 * 3. Generate a natural response using the tool outputs
 * 
 * Agent Formula: LLM + Tools + Decision Making
 */
export class TaskAgent {
  /**
   * Initialize the TaskAgent with Gemini API key and tool configurations.
   * 
   * @param {Object} config - Configuration options
   * @param {string} [config.geminiApiKey] - Gemini API key (defaults to env var)
   * @param {string} [config.pineconeApiKey] - Pinecone API key (defaults to env var)
   * @param {string} [config.pineconeIndexName] - Pinecone index name (defaults to "rag-example-768")
   */
  constructor(config = {}) {
    this.geminiApiKey = config.geminiApiKey || process.env.GEMINI_API_KEY;
    this.pineconeApiKey = config.pineconeApiKey || process.env.PINECONE_API_KEY;
    this.pineconeIndexName = config.pineconeIndexName || process.env.PINECONE_INDEX_NAME || "rag-example-768";

    if (!this.geminiApiKey) {
      throw new Error('GEMINI_API_KEY is required. Set it in environment variables or pass it in config.');
    }

    // Initialize Gemini client for text generation
    this.llm = new GoogleGenAI({
      apiKey: this.geminiApiKey,
    });

    // Initialize embeddings client for RAG queries
    this.embeddings = new GoogleGenerativeAIEmbeddings({
      apiKey: this.geminiApiKey,
      model: "text-embedding-004",
    });

    // Available intents the agent can classify
    this.availableIntents = {
      KNOWLEDGE_QUESTION: 'knowledge_question',        // User wants to search documents/knowledge
      QUERY_COUNT: 'query_count',                      // User wants to know query statistics
      ADD_KNOWLEDGE: 'add_knowledge',                  // User wants to add info to knowledge base
      SEARCH_KNOWLEDGE_BASE: 'search_knowledge_base',  // User wants to search local KB
      GENERAL_CHAT: 'general_chat',                    // General conversation (no tools needed)
      UNKNOWN: 'unknown'                               // Cannot determine intent
    };
  }

  /**
   * STEP 1: Analyze user intent using Gemini
   * 
   * This method uses Gemini to classify what the user wants to do.
   * The LLM analyzes the query and determines:
   * - What type of action the user wants (knowledge search, statistics, etc.)
   * - Which tools should be used
   * - Any parameters extracted from the query
   * 
   * Decision-Making Process:
   * 1. Send the user query to Gemini with a classification prompt
   * 2. Ask Gemini to return structured JSON with intent classification
   * 3. Parse and validate the response
   * 4. Return intent classification with confidence and extracted parameters
   * 
   * The classification prompt teaches Gemini about our available tools:
   * - KNOWLEDGE_QUESTION: Questions that might be answered from indexed documents
   * - QUERY_COUNT: Requests for query statistics
   * - ADD_KNOWLEDGE: User wants to save information
   * - SEARCH_KNOWLEDGE_BASE: User wants to search saved knowledge
   * - GENERAL_CHAT: Casual conversation
   * 
   * @param {string} userQuery - The user's input query
   * @returns {Promise<Object>} Intent analysis result with:
   *   - intent: string (one of availableIntents)
   *   - confidence: number (0-1, how confident the classification is)
   *   - parameters: object (extracted query parameters)
   *   - reasoning: string (why this intent was chosen)
   */
  async analyzeIntent(userQuery) {
    try {
      if (!userQuery || typeof userQuery !== 'string') {
        throw new Error('Invalid user query provided');
      }

      // Construct a classification prompt that guides Gemini to analyze intent
      // This prompt teaches Gemini about our available tools and when to use them
      const classificationPrompt = `You are an intent classifier for an AI agent system.

The user query is: "${userQuery}"

Analyze this query and classify it into one of these intent categories:

1. KNOWLEDGE_QUESTION: User is asking a factual question that might be answered from indexed documents (e.g., "What is machine learning?", "Explain the quarterly report", "Tell me about Project Phoenix")

2. QUERY_COUNT: User wants to know statistics about queries (e.g., "How many queries have I asked?", "What's my query count?", "Show me query statistics")

3. ADD_KNOWLEDGE: User wants to save information to the knowledge base (e.g., "Remember that AI is artificial intelligence", "Save this: Python is a programming language", "Add to knowledge base: ...")

4. SEARCH_KNOWLEDGE_BASE: User wants to search the local knowledge base (e.g., "Search my knowledge base for...", "What do I know about...", "Look up in my saved knowledge...")

5. GENERAL_CHAT: General conversation that doesn't require tools (e.g., "Hello", "Thanks", "How are you?")

6. UNKNOWN: Cannot determine what the user wants

Respond with ONLY a JSON object in this exact format (no markdown, no code blocks, just raw JSON):
{
  "intent": "one of the intent names above",
  "confidence": 0.0 to 1.0,
  "parameters": {
    "question": "extracted question if intent is KNOWLEDGE_QUESTION",
    "searchQuery": "extracted search term if applicable",
    "knowledgeTitle": "title if intent is ADD_KNOWLEDGE",
    "knowledgeContent": "content if intent is ADD_KNOWLEDGE",
    "knowledgeTags": ["tag1", "tag2"] if intent is ADD_KNOWLEDGE
  },
  "reasoning": "Brief explanation of why you chose this intent"
}`;

      // Call Gemini to classify the intent
      const response = await this.llm.models.generateContent({
        model: "gemini-2.5-flash",
        contents: classificationPrompt,
      });

      // Extract text from Gemini response
      // Note: The response structure may vary, so we handle different formats
      let responseText = '';
      if (typeof response.text === 'string') {
        responseText = response.text;
      } else if (response.candidates && response.candidates[0]?.content?.parts?.[0]?.text) {
        responseText = response.candidates[0].content.parts[0].text;
      } else {
        // Fallback: try to stringify the response
        responseText = JSON.stringify(response);
      }

      // Clean up the response text (remove markdown code blocks if present)
      responseText = responseText.trim();
      if (responseText.startsWith('```json')) {
        responseText = responseText.replace(/```json\s*/, '').replace(/```\s*$/, '');
      } else if (responseText.startsWith('```')) {
        responseText = responseText.replace(/```\s*/, '').replace(/```\s*$/, '');
      }

      // Parse the JSON response
      let parsed;
      try {
        parsed = JSON.parse(responseText);
      } catch (parseError) {
        // If JSON parsing fails, try to extract JSON from the text
        const jsonMatch = responseText.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          parsed = JSON.parse(jsonMatch[0]);
        } else {
          throw new Error('Failed to parse intent classification response as JSON');
        }
      }

      // Validate and normalize the intent
      const intent = parsed.intent || this.availableIntents.UNKNOWN;
      const normalizedIntent = Object.values(this.availableIntents).includes(intent)
        ? intent
        : this.availableIntents.UNKNOWN;

      // Build the result object
      const result = {
        intent: normalizedIntent,
        confidence: Math.max(0, Math.min(1, parsed.confidence || 0.5)),
        parameters: parsed.parameters || {},
        reasoning: parsed.reasoning || 'Intent classification completed',
      };

      console.log(`[TaskAgent] Intent classified: ${result.intent} (confidence: ${result.confidence.toFixed(2)})`);
      console.log(`[TaskAgent] Reasoning: ${result.reasoning}`);

      return result;
    } catch (error) {
      console.error('[TaskAgent] Intent analysis failed:', error);
      // Return safe fallback on error
      return {
        intent: this.availableIntents.UNKNOWN,
        confidence: 0,
        parameters: {},
        reasoning: `Error during intent classification: ${error.message}`,
      };
    }
  }

  /**
   * STEP 2: Execute tools based on the classified intent
   * 
   * This method routes to the appropriate tool(s) based on intent classification.
   * Decision-Making Process:
   * 1. Check the intent type from analyzeIntent()
   * 2. Map intent to specific tool function(s)
   * 3. Extract parameters from the intent analysis
   * 4. Execute tool(s) in the correct order
   * 5. Collect all tool outputs for response generation
   * 
   * Tool Selection Logic:
   * - KNOWLEDGE_QUESTION → RAG search (Pinecone query) to find relevant document chunks
   * - QUERY_COUNT → queryCounter() to get current query statistics
   * - ADD_KNOWLEDGE → addKnowledgeEntry() to save information to knowledge base
   * - SEARCH_KNOWLEDGE_BASE → searchKnowledgeBase() to search local knowledge entries
   * - GENERAL_CHAT → No tools needed, skip to response generation
   * - UNKNOWN → No tools, return error state for response generation to handle
   * 
   * Each tool execution is wrapped in error handling to prevent one tool failure
   * from crashing the entire agent workflow.
   * 
   * @param {Object} intentResult - Result from analyzeIntent()
   * @param {string} originalQuery - The original user query (for context)
   * @returns {Promise<Object>} Tool execution results with:
   *   - success: boolean (whether tool execution succeeded)
   *   - toolOutputs: object (results from each tool executed)
   *   - toolName: string (which tool was used)
   *   - data: any (tool-specific data)
   *   - error: string|null (error message if execution failed)
   */
  async executeTools(intentResult, originalQuery) {
    const { intent, parameters } = intentResult;
    const toolOutputs = {
      success: false,
      toolName: null,
      data: null,
      error: null,
    };

    try {
      // Route to appropriate tool based on intent
      switch (intent) {
        case this.availableIntents.KNOWLEDGE_QUESTION: {
          // User wants to search indexed documents via RAG
          // Decision: Use Pinecone vector search to find relevant document chunks
          // This requires embedding the question and searching the vector database
          console.log('[TaskAgent] Executing RAG search tool...');
          
          const question = parameters.question || originalQuery;
          const chunks = await this.queryRAGDocuments(question);
          
          toolOutputs.success = true;
          toolOutputs.toolName = 'rag_search';
          toolOutputs.data = {
            chunks: chunks,
            question: question,
            chunksCount: chunks.length,
          };
          break;
        }

        case this.availableIntents.QUERY_COUNT: {
          // User wants query statistics
          // Decision: Call the query counter tool to get current count
          // This tool increments the counter and returns the new total
          console.log('[TaskAgent] Executing query counter tool...');
          
          const count = await queryCounter();
          
          toolOutputs.success = count !== null;
          toolOutputs.toolName = 'query_counter';
          toolOutputs.data = {
            count: count,
          };
          break;
        }

        case this.availableIntents.ADD_KNOWLEDGE: {
          // User wants to save information to knowledge base
          // Decision: Extract title/content/tags and call addKnowledgeEntry
          // We try to parse the query to extract knowledge components
          console.log('[TaskAgent] Executing add knowledge entry tool...');
          
          const title = parameters.knowledgeTitle || parameters.searchQuery || 'Untitled Entry';
          const content = parameters.knowledgeContent || originalQuery;
          const tags = parameters.knowledgeTags || [];

          // Try to extract title from query if not explicitly provided
          // Simple heuristic: if query starts with "remember" or "save", extract after that
          const queryLower = originalQuery.toLowerCase();
          if (queryLower.includes('remember') || queryLower.includes('save')) {
            const parts = originalQuery.split(/remember|save/i);
            if (parts.length > 1) {
              const afterKeyword = parts[1].trim();
              if (!parameters.knowledgeContent) {
                content = afterKeyword;
              }
            }
          }

          const entry = await addKnowledgeEntry({
            title: title,
            content: content,
            tags: tags,
          });
          
          toolOutputs.success = entry !== null;
          toolOutputs.toolName = 'add_knowledge_entry';
          toolOutputs.data = {
            entry: entry,
          };
          break;
        }

        case this.availableIntents.SEARCH_KNOWLEDGE_BASE: {
          // User wants to search the local knowledge base
          // Decision: Use searchKnowledgeBase tool to find matching entries
          // This searches through saved knowledge entries using text matching
          console.log('[TaskAgent] Executing knowledge base search tool...');
          
          const searchQuery = parameters.searchQuery || originalQuery;
          const results = await searchKnowledgeBase(searchQuery, { maxResults: 5 });
          
          toolOutputs.success = results !== null;
          toolOutputs.toolName = 'knowledge_base_search';
          toolOutputs.data = {
            results: results || [],
            query: searchQuery,
            resultsCount: results ? results.length : 0,
          };
          break;
        }

        case this.availableIntents.GENERAL_CHAT: {
          // General conversation, no tools needed
          // Decision: Skip tool execution, will handle in response generation
          console.log('[TaskAgent] General chat - no tools needed');
          
          toolOutputs.success = true;
          toolOutputs.toolName = 'none';
          toolOutputs.data = {
            message: 'General conversation',
          };
          break;
        }

        case this.availableIntents.UNKNOWN:
        default: {
          // Cannot determine intent, cannot execute tools
          // Decision: Return error state for response generation to handle
          console.log('[TaskAgent] Unknown intent - cannot execute tools');
          
          toolOutputs.success = false;
          toolOutputs.toolName = 'none';
          toolOutputs.error = 'Could not determine user intent';
          break;
        }
      }

      return toolOutputs;
    } catch (error) {
      console.error('[TaskAgent] Tool execution failed:', error);
      toolOutputs.success = false;
      toolOutputs.error = error.message;
      return toolOutputs;
    }
  }

  /**
   * STEP 3: Generate natural response using tool outputs
   * 
   * This method uses Gemini to create a human-friendly response based on:
   * - The original user query
   * - The classified intent
   * - The results from executed tools
   * 
   * Decision-Making Process:
   * 1. Collect all context: original query, intent, tool results
   * 2. Construct a response generation prompt that includes tool outputs
   * 3. Guide Gemini to synthesize a natural, helpful response
   * 4. Handle different scenarios:
   *    - Successful tool execution → Use results to answer
   *    - Failed tool execution → Apologize and explain
   *    - No tools needed → Generate conversational response
   *    - Unknown intent → Ask for clarification
   * 
   * The prompt engineering here is crucial:
   * - For RAG results: Instruct Gemini to use ONLY the provided context
   * - For statistics: Format numbers in a natural way
   * - For knowledge base: Summarize found entries clearly
   * - For errors: Generate helpful, apologetic responses
   * 
   * @param {string} originalQuery - The original user query
   * @param {Object} intentResult - Result from analyzeIntent()
   * @param {Object} toolOutputs - Result from executeTools()
   * @returns {Promise<string>} Natural language response to the user
   */
  async generateResponse(originalQuery, intentResult, toolOutputs) {
    try {
      let prompt = '';

      // Build context-aware prompt based on tool execution results
      if (!toolOutputs.success) {
        // Tool execution failed - generate error response
        // Decision: Apologize and explain what went wrong, suggest alternatives
        prompt = `You are a helpful AI assistant. A user asked: "${originalQuery}"

Unfortunately, I encountered an error while trying to help: ${toolOutputs.error || 'Unknown error'}

Generate a friendly, apologetic response explaining what went wrong and suggest what the user might try instead. Keep it concise and helpful.`;
      } else {
        // Tool execution succeeded - synthesize response from results
        switch (toolOutputs.toolName) {
          case 'rag_search': {
            // RAG search completed - generate answer from document chunks
            // Decision: Use retrieved chunks as context, cite sources, be factual
            const chunks = toolOutputs.data.chunks || [];
            if (chunks.length === 0) {
              prompt = `You are a helpful AI assistant. A user asked: "${originalQuery}"

I searched the indexed documents but couldn't find any relevant information to answer this question.

Generate a polite response explaining that no relevant information was found in the documents.`;
            } else {
              // Combine chunks into context
              const contextText = chunks
                .map((chunk, i) => `[Document ${i + 1}]\n${chunk}`)
                .join('\n\n');

              prompt = `You are a helpful AI assistant. A user asked: "${originalQuery}"

I searched the indexed documents and found ${chunks.length} relevant sections. Use ONLY this information to answer the question:

${contextText}

Generate a clear, helpful answer based on the provided context. Include citations like [Document 1], [Document 2], etc. when referencing specific sections. If the context doesn't fully answer the question, say so clearly.`;
            }
            break;
          }

          case 'query_counter': {
            // Query counter completed - report statistics
            // Decision: Format the number naturally, make it conversational
            const count = toolOutputs.data.count;
            prompt = `You are a helpful AI assistant. A user asked: "${originalQuery}"

I checked the query statistics. The current query count is: ${count}

Generate a friendly, natural response telling the user how many queries they have made.`;
            break;
          }

          case 'add_knowledge_entry': {
            // Knowledge entry added successfully
            // Decision: Confirm what was saved, make it clear the information is stored
            const entry = toolOutputs.data.entry;
            prompt = `You are a helpful AI assistant. A user asked: "${originalQuery}"

I successfully saved this information to the knowledge base:
- Title: ${entry.title}
- Content: ${entry.content.substring(0, 100)}${entry.content.length > 100 ? '...' : ''}
- ID: ${entry.id}

Generate a friendly confirmation message letting the user know their information was saved successfully.`;
            break;
          }

          case 'knowledge_base_search': {
            // Knowledge base search completed
            // Decision: Summarize found entries, highlight most relevant ones
            const results = toolOutputs.data.results || [];
            if (results.length === 0) {
              prompt = `You are a helpful AI assistant. A user asked: "${originalQuery}"

I searched your knowledge base but couldn't find any matching entries.

Generate a polite response explaining that no matching knowledge was found.`;
            } else {
              const resultsText = results
                .map((result, i) => {
                  return `[Entry ${i + 1}]\nTitle: ${result.title}\nContent: ${result.content}\nRelevance Score: ${result.relevanceScore || 0}`;
                })
                .join('\n\n');

              prompt = `You are a helpful AI assistant. A user asked: "${originalQuery}"

I found ${results.length} matching entries in your knowledge base:

${resultsText}

Generate a helpful response summarizing the found knowledge. Reference the entries naturally.`;
            }
            break;
          }

          case 'none': {
            // No tools needed - general conversation
            // Decision: Generate friendly, conversational response based on query
            if (intentResult.intent === this.availableIntents.GENERAL_CHAT) {
              prompt = `You are a helpful AI assistant. A user said: "${originalQuery}"

Generate a friendly, conversational response. Keep it natural and brief.`;
            } else {
              prompt = `You are a helpful AI assistant. A user asked: "${originalQuery}"

I couldn't determine exactly what you wanted to do, but I'm here to help!

Generate a friendly response asking the user to clarify what they need help with.`;
            }
            break;
          }

          default: {
            prompt = `You are a helpful AI assistant. A user asked: "${originalQuery}"

Generate a helpful response to the user's query.`;
          }
        }
      }

      // Call Gemini to generate the response
      const response = await this.llm.models.generateContent({
        model: "gemini-2.5-flash",
        contents: prompt,
      });

      // Extract text from response
      let responseText = '';
      if (typeof response.text === 'string') {
        responseText = response.text;
      } else if (response.candidates && response.candidates[0]?.content?.parts?.[0]?.text) {
        responseText = response.candidates[0].content.parts[0].text;
      } else {
        responseText = 'I apologize, but I encountered an issue generating a response.';
      }

      return responseText.trim();
    } catch (error) {
      console.error('[TaskAgent] Response generation failed:', error);
      return `I apologize, but I encountered an error while generating a response: ${error.message}`;
    }
  }

  /**
   * Main method: Process a user query through the full agent pipeline
   * 
   * This orchestrates the complete agent workflow:
   * 1. Analyze intent
   * 2. Execute tools
   * 3. Generate response
   * 4. Log the interaction (if applicable)
   * 
   * @param {string} userQuery - The user's input query
   * @returns {Promise<Object>} Complete agent response with:
   *   - answer: string (final response to user)
   *   - intent: string (classified intent)
   *   - toolUsed: string (which tool was executed)
   *   - metadata: object (additional information)
   */
  async processQuery(userQuery) {
    const startTime = Date.now();

    try {
      // STEP 1: Analyze what the user wants
      console.log(`[TaskAgent] Processing query: "${userQuery}"`);
      const intentResult = await this.analyzeIntent(userQuery);

      // STEP 2: Execute appropriate tools
      const toolOutputs = await this.executeTools(intentResult, userQuery);

      // STEP 3: Generate natural response
      const answer = await this.generateResponse(userQuery, intentResult, toolOutputs);

      const duration = Date.now() - startTime;

      // Log the interaction (non-blocking)
      logQuery({
        question: userQuery,
        answer: answer,
        chunksRetrieved: toolOutputs.data?.chunksCount || 0,
        durationMs: duration,
      }).catch(err => {
        console.error('[TaskAgent] Failed to log query:', err);
      });

      return {
        answer: answer,
        intent: intentResult.intent,
        toolUsed: toolOutputs.toolName,
        metadata: {
          confidence: intentResult.confidence,
          reasoning: intentResult.reasoning,
          duration: duration,
          toolSuccess: toolOutputs.success,
        },
      };
    } catch (error) {
      const duration = Date.now() - startTime;
      console.error('[TaskAgent] Query processing failed:', error);

      // Log the error
      logQuery({
        question: userQuery,
        error: error.message,
        durationMs: duration,
      }).catch(err => {
        console.error('[TaskAgent] Failed to log error:', err);
      });

      return {
        answer: `I apologize, but I encountered an error while processing your query: ${error.message}`,
        intent: this.availableIntents.UNKNOWN,
        toolUsed: null,
        metadata: {
          error: error.message,
          duration: duration,
        },
      };
    }
  }

  /**
   * Helper method: Query RAG documents from Pinecone
   * 
   * This is a tool function that searches indexed documents using vector similarity.
   * Decision: Uses semantic embeddings to find relevant document chunks.
   * 
   * Process:
   * 1. Generate embedding vector for the question
   * 2. Search Pinecone index for similar document chunks
   * 3. Return the most relevant text chunks
   * 
   * @param {string} question - The question to search for
   * @returns {Promise<string[]>} Array of relevant document chunks
   */
  async queryRAGDocuments(question) {
    try {
      if (!this.pineconeApiKey) {
        console.warn('[TaskAgent] Pinecone API key not configured, RAG search unavailable');
        return [];
      }

      // 1. Generate embedding for the question
      const queryVector = await this.embeddings.embedQuery(question);

      // 2. Search Pinecone index
      const pinecone = new Pinecone({ apiKey: this.pineconeApiKey });
      const index = pinecone.index(this.pineconeIndexName);

      const searchResults = await index.query({
        vector: queryVector,
        topK: 3,
        includeMetadata: true,
      });

      // 3. Extract relevant chunks
      const relevantChunks = searchResults.matches
        .filter(match => match.metadata?.text && typeof match.metadata.text === 'string')
        .map(match => match.metadata.text);

      console.log(`[TaskAgent] RAG search retrieved ${relevantChunks.length} chunks`);
      return relevantChunks;
    } catch (error) {
      console.error('[TaskAgent] RAG query failed:', error);
      return [];
    }
  }
}

