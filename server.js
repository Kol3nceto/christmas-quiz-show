import http from 'node:http';
import { config, assertConfigured } from './src/config.js';
import { openDatabase, closeDatabase } from './src/db/index.js';
import { Presence } from './src/lib/presence.js';
import { GameEngine } from './src/services/game-engine.js';
import { createApp } from './src/app.js';
import { setupRealtime } from './src/realtime.js';
import { getLanIpv4 } from './src/lib/network.js';
import { logger } from './src/lib/logger.js';

let shuttingDown = false;

async function main() {
  const { warning } = assertConfigured();
  if (warning) logger.warn(warning);

  openDatabase();
  const presence = new Presence();
  const engine = new GameEngine({ presence });
  engine.init();

  const app = createApp({ engine });
  app.locals.presence = presence;
  const server = http.createServer(app);
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 70_000;
  server.requestTimeout = 15 * 60 * 1000;

  const io = setupRealtime(server, engine, presence);
  app.locals.io = io;
  engine.recoverAfterRealtime();

  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(config.port, config.host);
  });

  const lan = getLanIpv4();
  const base = config.publicUrl || `http://${lan}:${config.port}`;
  logger.info('Christmas Quiz Show стартира.', {
    port: config.port,
    host: config.host,
    admin: `http://localhost:${config.port}/admin`,
    screen: `http://localhost:${config.port}/screen`,
    join: `${base}/play`,
    publicUrl: config.publicUrl || null,
    testMode: config.testMode
  });
  console.log('');
  console.log('  ❄  CHRISTMAS QUIZ SHOW  ❄');
  console.log(`  Админ:      http://localhost:${config.port}/admin`);
  console.log(`  Проектор:   http://localhost:${config.port}/screen`);
  console.log(`  Участници:  ${base}/play`);
  console.log(`  LAN адрес:  http://${lan}:${config.port}`);
  console.log('');

  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Спиране на сървъра...', { signal });
    engine.shutdown();
    const force = setTimeout(() => {
      logger.error('Принудително спиране след 8 секунди.');
      try {
        closeDatabase();
      } finally {
        process.exit(1);
      }
    }, 8000);
    force.unref();
    io.close(() => {
      try {
        if (server.listening) server.close();
        closeDatabase();
        logger.info('Сървърът е спрян коректно.');
        logger.close();
        process.exit(0);
      } catch (error) {
        logger.error('Грешка при затваряне.', error);
        try {
          closeDatabase();
        } finally {
          process.exit(1);
        }
      }
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('uncaughtException', (error) => {
    logger.error('Необработено изключение.', error);
    shutdown('uncaughtException');
  });
  process.on('unhandledRejection', (reason) => {
    logger.error('Необработено Promise rejection.', reason);
  });
}

main().catch((error) => {
  console.error('');
  console.error('Сървърът не можа да стартира:', error.message);
  if (error.code === 'EADDRINUSE') {
    console.error(`Порт ${config.port} е зает. Спрете другото приложение или сменете PORT в .env.`);
  }
  console.error('');
  logger.error('Стартирането се провали.', error);
  process.exit(1);
});
