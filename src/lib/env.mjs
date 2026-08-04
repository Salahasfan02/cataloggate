/**
 * Loads .env for the CLI scripts.
 *
 * Next.js reads .env by itself, but `node scripts/eval.mjs` does not, so
 * without this the API key has to be re-exported into every shell.
 *
 * IMPORT THIS FIRST. Static imports evaluate in declaration order, and
 * ai-review.mjs decides its provider at module scope by looking at
 * ANTHROPIC_API_KEY - so the file has to be read before that import runs.
 *
 * Real environment variables always win: `ANTHROPIC_API_KEY=... npm run eval`
 * overrides whatever is in .env, which is what you want for a one-off.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';

const ENV_FILE = path.resolve(import.meta.dirname, '..', '..', '.env');

if (existsSync(ENV_FILE)) {
  // Snapshot the real environment BEFORE loading, because loadEnvFile
  // overwrites, and a value passed on the command line must beat the file.
  const shellEnv = { ...process.env };
  try {
    process.loadEnvFile(ENV_FILE);
    for (const [key, value] of Object.entries(shellEnv)) {
      process.env[key] = value;
    }
  } catch (err) {
    console.warn(`  ! could not read .env (${err.message}); using the shell environment only`);
  }
}

export const ENV_LOADED = existsSync(ENV_FILE);
