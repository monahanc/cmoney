import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { getDb, getDefaultDbPath } from './db/database.js';

// Load local .env if present (no-op in Docker/production when .env is absent)
try {
  process.loadEnvFile?.();
} catch {
  // Ignore missing .env file
}

// Initialize SQLite database on startup
getDb();

const port = Number(process.env.PORT ?? (process.env.NODE_ENV === 'production' ? 3000 : 3001));
const hostname = process.env.HOSTNAME ?? '0.0.0.0';
const app = createApp();

serve(
  {
    fetch: app.fetch,
    port,
    hostname,
  },
  (info) => {
    console.log(`cmoney server listening on http://${hostname}:${info.port}`);
    console.log(`SQLite database: ${getDefaultDbPath()}`);
  },
);
