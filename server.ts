import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createPlatform } from './server/platform.js';

function resolveBindConfig(): { port: number; host: string } {
  const args = process.argv.slice(2);
  let cliPort: number | undefined;
  let cliHost: string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--port' && args[i + 1]) {
      const parsed = Number(args[i + 1]);
      if (Number.isInteger(parsed) && parsed > 0) cliPort = parsed;
      i += 1;
    } else if (arg.startsWith('--port=')) {
      const parsed = Number(arg.slice('--port='.length));
      if (Number.isInteger(parsed) && parsed > 0) cliPort = parsed;
    } else if (arg === '--host' && args[i + 1]) {
      cliHost = args[i + 1];
      i += 1;
    } else if (arg.startsWith('--host=')) {
      cliHost = arg.slice('--host='.length);
    }
  }

  const envPort = Number(process.env.PORT);
  const port = cliPort ?? (Number.isInteger(envPort) && envPort > 0 ? envPort : 3000);
  const host = cliHost ?? process.env.HOST ?? '0.0.0.0';
  return { port, host };
}

async function boot() {
  const { port, host } = resolveBindConfig();
  const isProd = process.env.NODE_ENV === 'production';
  const platform = createPlatform({ startScheduler: true });
  const { app } = platform;

  // Serve compiled Zensical bilingual documentation portal (/docs/ EN, /docs/it/ IT) when built
  const zensicalSiteDir = path.resolve(process.cwd(), 'docs-site', 'site');
  app.use('/docs', (_req, res, next) => {
    if (!fs.existsSync(zensicalSiteDir)) {
      res.status(404).send('Documentation site not built yet. Run: npm run docs:build');
      return;
    }
    next();
  });
  app.use('/docs', express.static(zensicalSiteDir, { extensions: ['html'] }));

  let viteServer: { close: () => Promise<void> } | null = null;

  if (!isProd) {
    // Initialize Vite in the background so port 3000 opens immediately for health probes,
    // while frontend requests cleanly await Vite readiness.
    const vitePromise = import('vite').then(({ createServer: createViteServer }) =>
      createViteServer({
        server: {
          middlewareMode: true,
          hmr: process.env.DISABLE_HMR !== 'true',
        },
        appType: 'spa',
      })
    );
    vitePromise
      .then((vite) => {
        viteServer = vite;
      })
      .catch((err) => {
        console.error('[CronForge] Vite dev middleware failed to initialize:', err);
      });

    app.use((req, res, next) => {
      vitePromise
        .then((vite) => vite.middlewares(req, res, next))
        .catch(next);
    });
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        immutable: true,
        maxAge: '1y',
      })
    );
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    // Express 5 (path-to-regexp v8) needs a named wildcard; '/{*splat}' also matches '/'.
    app.get('/{*splat}', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path === '/metrics') {
        next();
        return;
      }
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found');
      }
    });
  }

  const server = app.listen(port, host, () => {
    console.log(`[CronForge] Control Plane listening on http://${host}:${port} (${isProd ? 'production' : 'development'})`);
  });

  let shuttingDown = false;
  const graceful = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    platform.close();
    Promise.resolve(viteServer?.close())
      .catch(() => {})
      .finally(() => {
        server.close(() => process.exit(0));
      });
  };
  process.on('SIGINT', graceful);
  process.on('SIGTERM', graceful);
}

boot().catch((err) => {
  console.error('[CronForge] Fatal startup error:', err);
  process.exit(1);
});
