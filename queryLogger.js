import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// Resolve a stable directory for logs relative to this file
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const LOG_DIR = path.join(__dirname, '..', 'logs');
const LOG_FILE = path.join(LOG_DIR, 'query-log.txt');

/**
 * Append a query log entry to query-log.txt.
 * 
 * This function safely logs query interactions to a file for tracking and analysis.
 * It creates the logs directory if it doesn't exist and handles all errors gracefully
 * so that logging failures never crash the main application.
 *
 * @param {Object} params - Log entry parameters
 * @param {string} [params.question] - The user question/query
 * @param {string} [params.answer] - The agent's response
 * @param {number} [params.chunksRetrieved] - Number of context chunks returned from vector store
 * @param {number} [params.durationMs] - End-to-end latency in milliseconds
 * @param {Error|string} [params.error] - Any error that occurred while handling the query
 * 
 * @returns {Promise<void>} Resolves when log entry is written (or silently fails)
 * 
 * @example
 * await logQuery({
 *   question: "What is machine learning?",
 *   answer: "Machine learning is...",
 *   chunksRetrieved: 3,
 *   durationMs: 1250
 * });
 */
export async function logQuery({
  question,
  answer,
  chunksRetrieved,
  durationMs,
  error
} = {}) {
  try {
    // Step 1: Ensure the logs directory exists
    // Using recursive: true allows creating parent directories if needed
    await fs.mkdir(LOG_DIR, { recursive: true });

    // Step 2: Format the log entry with timestamp
    const timestamp = new Date().toISOString();

    // Build an array of log lines, filtering out null/undefined values
    const lines = [
      `time: ${timestamp}`,
      question != null ? `question: ${question}` : null,
      answer != null ? `answer: ${answer}` : null,
      chunksRetrieved != null ? `chunksRetrieved: ${chunksRetrieved}` : null,
      durationMs != null ? `durationMs: ${durationMs}` : null,
      error
        ? `error: ${
            error instanceof Error ? error.message : String(error)
          }`
        : null,
      '---\n'  // Separator between log entries
    ]
      .filter(Boolean)  // Remove null/undefined values
      .join('\n');

    // Step 3: Append the formatted entry to the log file
    // Using appendFile ensures we don't overwrite existing logs
    await fs.appendFile(LOG_FILE, lines, 'utf8');
    
  } catch (logErr) {
    // Error handling: Never throw from logger
    // Logging failures should not crash the main application
    // Instead, we log to stderr so developers can see what went wrong
    console.error('[queryLogger] Failed to write query log entry:', logErr);
    
    // Optionally, you could add retry logic or fallback logging here
    // For now, we silently fail to prevent disruption
  }
}

