import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// Resolve directory relative to this file
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const KB_DIR = path.join(__dirname, '..', 'logs');
const KB_FILE = path.join(KB_DIR, 'knowledge-base.json');

/**
 * Knowledge Base Entry Structure:
 * {
 *   id: string (unique identifier)
 *   title: string (short title or question)
 *   content: string (full content or answer)
 *   tags: string[] (optional tags for categorization)
 *   createdAt: string (ISO timestamp)
 *   updatedAt: string (ISO timestamp)
 * }
 */

/**
 * Initialize the knowledge base file with empty structure if it doesn't exist.
 * 
 * @returns {Promise<boolean>} True if initialized successfully, false otherwise.
 */
async function initializeKnowledgeBase() {
  try {
    // Ensure the logs directory exists
    await fs.mkdir(KB_DIR, { recursive: true });

    try {
      // Check if file exists and is valid
      const raw = await fs.readFile(KB_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      
      // Validate structure
      if (!Array.isArray(parsed.entries)) {
        throw new Error('Invalid knowledge base structure');
      }
      
      return true;
    } catch (err) {
      // File doesn't exist or is invalid - create new one
      if (err && (err.code === 'ENOENT' || err.message === 'Invalid knowledge base structure')) {
        const initialData = {
          entries: [],
          metadata: {
            createdAt: new Date().toISOString(),
            lastUpdated: new Date().toISOString(),
            totalEntries: 0
          }
        };
        
        await fs.writeFile(
          KB_FILE,
          JSON.stringify(initialData, null, 2),
          'utf8'
        );
        
        return true;
      }
      throw err;
    }
  } catch (err) {
    console.error('[knowledgeBase] Failed to initialize knowledge base:', err);
    return false;
  }
}

/**
 * Load all entries from the knowledge base file.
 * 
 * @returns {Promise<Array|null>} Array of knowledge base entries, or null on error.
 */
async function loadEntries() {
  try {
    const initialized = await initializeKnowledgeBase();
    if (!initialized) {
      return null;
    }

    const raw = await fs.readFile(KB_FILE, 'utf8');
    const data = JSON.parse(raw);
    
    return Array.isArray(data.entries) ? data.entries : [];
  } catch (err) {
    console.error('[knowledgeBase] Failed to load entries:', err);
    return null;
  }
}

/**
 * Save entries to the knowledge base file.
 * 
 * @param {Array} entries - Array of knowledge base entries to save.
 * @returns {Promise<boolean>} True if saved successfully, false otherwise.
 */
async function saveEntries(entries) {
  try {
    if (!Array.isArray(entries)) {
      throw new Error('Entries must be an array');
    }

    const initialized = await initializeKnowledgeBase();
    if (!initialized) {
      return false;
    }

    const data = {
      entries: entries,
      metadata: {
        createdAt: new Date().toISOString(),
        lastUpdated: new Date().toISOString(),
        totalEntries: entries.length
      }
    };

    await fs.writeFile(
      KB_FILE,
      JSON.stringify(data, null, 2),
      'utf8'
    );

    return true;
  } catch (err) {
    console.error('[knowledgeBase] Failed to save entries:', err);
    return false;
  }
}

/**
 * Search the knowledge base for entries matching the query.
 * Uses simple text matching (case-insensitive) on title, content, and tags.
 * 
 * @param {string} query - Search query string.
 * @param {Object} options - Search options.
 * @param {number} [options.maxResults=5] - Maximum number of results to return.
 * @param {boolean} [options.fuzzyMatch=true] - If true, matches partial strings; if false, matches exact phrases.
 * @returns {Promise<Array|null>} Array of matching entries with relevance score, or null on error.
 */
export async function searchKnowledgeBase(query, options = {}) {
  try {
    if (!query || typeof query !== 'string') {
      console.error('[knowledgeBase] Invalid query provided');
      return null;
    }

    const { maxResults = 5, fuzzyMatch = true } = options;
    const entries = await loadEntries();

    if (!entries) {
      return null;
    }

    if (entries.length === 0) {
      return [];
    }

    const queryLower = query.toLowerCase().trim();
    const results = [];

    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }

      let score = 0;
      const title = (entry.title || '').toLowerCase();
      const content = (entry.content || '').toLowerCase();
      const tags = Array.isArray(entry.tags) 
        ? entry.tags.map(t => String(t).toLowerCase())
        : [];

      if (fuzzyMatch) {
        // Fuzzy matching: check if query appears anywhere
        if (title.includes(queryLower)) {
          score += 10; // Title matches are most important
        }
        if (content.includes(queryLower)) {
          score += 5; // Content matches are important
        }
        // Count how many query words appear in content
        const queryWords = queryLower.split(/\s+/).filter(w => w.length > 2);
        queryWords.forEach(word => {
          if (title.includes(word)) score += 3;
          if (content.includes(word)) score += 1;
        });
        // Check tags
        tags.forEach(tag => {
          if (tag.includes(queryLower)) score += 7;
        });
      } else {
        // Exact phrase matching
        if (title.includes(queryLower)) {
          score += 10;
        }
        if (content.includes(queryLower)) {
          score += 5;
        }
      }

      if (score > 0) {
        results.push({
          ...entry,
          relevanceScore: score
        });
      }
    }

    // Sort by relevance score (highest first)
    results.sort((a, b) => (b.relevanceScore || 0) - (a.relevanceScore || 0));

    // Return top N results
    return results.slice(0, maxResults);
  } catch (err) {
    console.error('[knowledgeBase] Search failed:', err);
    return null;
  }
}

/**
 * Add a new entry to the knowledge base.
 * 
 * @param {Object} entry - Entry to add.
 * @param {string} entry.title - Title or question for the entry.
 * @param {string} entry.content - Full content or answer for the entry.
 * @param {string[]} [entry.tags] - Optional tags for categorization.
 * @returns {Promise<Object|null>} The created entry with generated ID, or null on error.
 */
export async function addKnowledgeEntry({ title, content, tags = [] }) {
  try {
    if (!title || typeof title !== 'string' || title.trim().length === 0) {
      console.error('[knowledgeBase] Title is required');
      return null;
    }

    if (!content || typeof content !== 'string' || content.trim().length === 0) {
      console.error('[knowledgeBase] Content is required');
      return null;
    }

    const entries = await loadEntries();
    if (entries === null) {
      return null;
    }

    const newEntry = {
      id: `kb_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      title: title.trim(),
      content: content.trim(),
      tags: Array.isArray(tags) ? tags.map(t => String(t).trim()).filter(Boolean) : [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    entries.push(newEntry);
    
    const saved = await saveEntries(entries);
    if (!saved) {
      return null;
    }

    return newEntry;
  } catch (err) {
    console.error('[knowledgeBase] Failed to add entry:', err);
    return null;
  }
}

/**
 * Get all entries from the knowledge base.
 * 
 * @returns {Promise<Array|null>} All knowledge base entries, or null on error.
 */
export async function getAllEntries() {
  try {
    return await loadEntries();
  } catch (err) {
    console.error('[knowledgeBase] Failed to get all entries:', err);
    return null;
  }
}

/**
 * Get a specific entry by ID.
 * 
 * @param {string} id - Entry ID to retrieve.
 * @returns {Promise<Object|null>} The entry if found, null otherwise.
 */
export async function getEntryById(id) {
  try {
    if (!id || typeof id !== 'string') {
      return null;
    }

    const entries = await loadEntries();
    if (!entries) {
      return null;
    }

    return entries.find(entry => entry.id === id) || null;
  } catch (err) {
    console.error('[knowledgeBase] Failed to get entry by ID:', err);
    return null;
  }
}

/**
 * Delete an entry from the knowledge base by ID.
 * 
 * @param {string} id - Entry ID to delete.
 * @returns {Promise<boolean>} True if deleted successfully, false otherwise.
 */
export async function deleteEntry(id) {
  try {
    if (!id || typeof id !== 'string') {
      return false;
    }

    const entries = await loadEntries();
    if (!entries) {
      return false;
    }

    const filtered = entries.filter(entry => entry.id !== id);
    
    if (filtered.length === entries.length) {
      // No entry was removed
      return false;
    }

    return await saveEntries(filtered);
  } catch (err) {
    console.error('[knowledgeBase] Failed to delete entry:', err);
    return false;
  }
}

/**
 * Update an existing entry in the knowledge base.
 * 
 * @param {string} id - Entry ID to update.
 * @param {Object} updates - Fields to update.
 * @param {string} [updates.title] - New title.
 * @param {string} [updates.content] - New content.
 * @param {string[]} [updates.tags] - New tags.
 * @returns {Promise<Object|null>} The updated entry, or null on error.
 */
export async function updateEntry(id, updates = {}) {
  try {
    if (!id || typeof id !== 'string') {
      return null;
    }

    const entries = await loadEntries();
    if (!entries) {
      return null;
    }

    const entryIndex = entries.findIndex(entry => entry.id === id);
    if (entryIndex === -1) {
      return null; // Entry not found
    }

    // Update only provided fields
    const updatedEntry = {
      ...entries[entryIndex],
      ...(updates.title && { title: String(updates.title).trim() }),
      ...(updates.content && { content: String(updates.content).trim() }),
      ...(updates.tags && { tags: Array.isArray(updates.tags) ? updates.tags.map(t => String(t).trim()).filter(Boolean) : [] }),
      updatedAt: new Date().toISOString()
    };

    entries[entryIndex] = updatedEntry;

    const saved = await saveEntries(entries);
    if (!saved) {
      return null;
    }

    return updatedEntry;
  } catch (err) {
    console.error('[knowledgeBase] Failed to update entry:', err);
    return null;
  }
}

