import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { getServerConfig } from './server/config.js';
import { logger } from './server/logger.js';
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

  const cfg = getServerConfig();
  const port = cliPort ?? cfg.port;
  const host = cliHost ?? process.env.HOST ?? '0.0.0.0';
  return { port, host };
}

process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception — terminating process');
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  logger.error({ err: reason }, 'Unhandled promise rejection');
});

async function boot() {
  const cfg = getServerConfig();
  const { port, host } = resolveBindConfig();
  const isProd = cfg.nodeEnv === 'production';
  // Respect CRONFORGE_ROLE (all/scheduler start scheduler; api replicas do not)
  const platform = await createPlatform();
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
        logger.error({ err }, 'Vite dev middleware failed to initialize');
      });

    app.use((req, res, next) => {
      if (req.path.startsWith('/api/') || req.path === '/metrics') {
        next();
        return;
      }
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
    logger.info(
      {
        host,
        port,
        env: isProd ? 'production' : 'development',
        role: platform.role,
        dbDriver: platform.store.handle.driver,
      },
      'CronForge Control Plane listening'
    );
  });

  let shuttingDown = false;
  const graceful = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Graceful shutdown initiated');
    void platform
      .close()
      .catch((err) => {
        logger.warn({ err }, 'Error closing platform during shutdown');
      })
      .then(() => viteServer?.close())
      .catch((err) => {
        logger.warn({ err }, 'Error closing Vite dev server during shutdown');
      })
      .finally(() => {
        server.close(() => process.exit(0));
      });
  };
  process.on('SIGINT', graceful);
  process.on('SIGTERM', graceful);
}

boot().catch((err) => {
  logger.fatal({ err }, 'Fatal startup error');
  process.exit(1);
});
