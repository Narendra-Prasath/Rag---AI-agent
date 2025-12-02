import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// Resolve directory relative to this file
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const COUNTER_DIR = path.join(__dirname, '..', 'logs');
const COUNTER_FILE = path.join(COUNTER_DIR, 'query-count.json');

/**
 * Increment and return the total number of queries handled.
 * 
 * This function safely tracks the total number of queries processed by the system.
 * It creates the counter file if it doesn't exist, initializes it with 0 if invalid,
 * and atomically increments the count before persisting to disk.
 * 
 * Responsibilities:
 * - Ensure the logs directory exists
 * - Initialize the counter file if missing or invalid
 * - Increment the counter atomically in memory, then persist
 * - Never throw to callers; on failure, logs to stderr and returns null
 *
 * @returns {Promise<number|null>} The updated count after incrementing, or null if counting failed.
 * 
 * @example
 * const count = await queryCounter();
 * console.log(`Total queries: ${count}`); // e.g., "Total queries: 42"
 */
export async function queryCounter() {
  try {
    // Step 1: Ensure the logs directory exists
    // Using recursive: true allows creating parent directories if needed
    await fs.mkdir(COUNTER_DIR, { recursive: true });

    // Step 2: Read current count or initialize
    let currentCount = 0;

    try {
      // Attempt to read the existing counter file
      const raw = await fs.readFile(COUNTER_FILE, 'utf8');
      const parsed = JSON.parse(raw);

      // Validate that the parsed data has a valid count property
      if (typeof parsed.count === 'number' && parsed.count >= 0) {
        currentCount = parsed.count;
      } else {
        // If content is malformed (e.g., count is negative or not a number), reset to 0
        console.warn('[queryCounter] Invalid count value in file, resetting to 0');
        currentCount = 0;
      }
    } catch (err) {
      // File doesn't exist (ENOENT) or is unreadable/invalid JSON
      if (err && err.code === 'ENOENT') {
        // File doesn't exist yet - this is expected on first use, no error needed
        currentCount = 0;
      } else {
        // File exists but is unreadable or contains invalid JSON
        console.error('[queryCounter] Failed to read existing counter, resetting:', err.message);
        currentCount = 0;
      }
    }

    // Step 3: Increment the count atomically
    const nextCount = currentCount + 1;

    // Step 4: Persist the new count to disk
    // Store as JSON with metadata for easier debugging
    const payload = JSON.stringify(
      { 
        count: nextCount, 
        updatedAt: new Date().toISOString() 
      },
      null,
      2  // Pretty-print JSON for readability
    );

    await fs.writeFile(COUNTER_FILE, payload, 'utf8');

    return nextCount;
    
  } catch (err) {
    // Never crash callers because counting failed
    // Log the error for debugging but return null to indicate failure
    console.error('[queryCounter] Failed to increment counter:', err);
    return null;
  }
}

/**
 * Get the current query count without incrementing it.
 * 
 * This is useful for reading statistics without modifying the counter.
 * 
 * @returns {Promise<number>} The current count (0 if file doesn't exist or is invalid)
 */
export async function getQueryCount() {
  try {
    // Ensure directory exists
    await fs.mkdir(COUNTER_DIR, { recursive: true });

    try {
      const raw = await fs.readFile(COUNTER_FILE, 'utf8');
      const parsed = JSON.parse(raw);

      if (typeof parsed.count === 'number' && parsed.count >= 0) {
        return parsed.count;
      }
      
      // Invalid count, return 0
      return 0;
    } catch (err) {
      // File doesn't exist or is invalid - return 0
      if (err.code !== 'ENOENT') {
        console.error('[getQueryCount] Failed to read counter file:', err.message);
      }
      return 0;
    }
  } catch (err) {
    console.error('[getQueryCount] Error:', err);
    return 0;
  }
}

