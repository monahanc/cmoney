import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { accountsRouter } from './routes/accounts.js';
import { aiRouter } from './routes/ai.js';
import { categoriesRouter } from './routes/categories.js';
import { importsRouter } from './routes/imports.js';
import { investmentsRouter } from './routes/investments.js';
import { overviewRouter } from './routes/overview.js';
import { rulesRouter } from './routes/rules.js';
import { tagsRouter } from './routes/tags.js';
import { transactionsRouter } from './routes/transactions.js';

function resolveBuildInfo(): { gitSha: string; commitTime: string | null } {
  let gitSha = process.env.GIT_SHA?.trim() || '';
  let commitTime = process.env.GIT_COMMIT_TIME?.trim() || '';

  if (!gitSha || gitSha === 'dev') {
    try {
      gitSha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      gitSha = gitSha || 'dev';
    }
  }

  if (!commitTime) {
    try {
      commitTime = execFileSync('git', ['log', '-1', '--format=%cI'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      commitTime = '';
    }
  }

  return { gitSha: gitSha || 'dev', commitTime: commitTime || null };
}

const BUILD_INFO = resolveBuildInfo();

export function createApp(): Hono {
  const app = new Hono();

  app.use('/api/*', cors());

  app.get('/api/health', (c) => {
    return c.json({
      status: 'ok',
      service: 'cmoney',
      gitSha: BUILD_INFO.gitSha,
      commitTime: BUILD_INFO.commitTime,
      timestamp: new Date().toISOString(),
    });
  });

  app.route('/api/overview', overviewRouter);
  app.route('/api/transactions', transactionsRouter);
  app.route('/api/accounts', accountsRouter);
  app.route('/api/categories', categoriesRouter);
  app.route('/api/tags', tagsRouter);
  app.route('/api/rules', rulesRouter);
  app.route('/api/imports', importsRouter);
  app.route('/api/investments', investmentsRouter);
  app.route('/api/ai', aiRouter);

  app.onError((err, c) => {
    console.error('[cmoney API error]', err);
    return c.json({ error: err.message || 'Internal Server Error' }, 500);
  });

  // In production, serve built Vite static assets with SPA fallback
  const clientDistDir = path.resolve(process.cwd(), 'dist', 'client');
  if (fs.existsSync(clientDistDir)) {
    const relDist = path.relative(process.cwd(), clientDistDir).replace(/\\/g, '/');
    app.use('/*', serveStatic({ root: `./${relDist}` }));
    app.get('*', (c) => {
      if (c.req.path.startsWith('/api/')) {
        return c.json({ error: 'Not Found' }, 404);
      }
      const indexHtml = fs.readFileSync(path.join(clientDistDir, 'index.html'), 'utf8');
      return c.html(indexHtml);
    });
  }

  return app;
}
