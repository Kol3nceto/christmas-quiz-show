import path from 'node:path';
import express from 'express';
import compression from 'compression';
import { config } from './config.js';
import { AppError, publicError } from './lib/errors.js';
import { logger } from './lib/logger.js';
import { adminRouter } from './routes/admin.js';
import { publicRouter } from './routes/public.js';

export function createApp({ engine }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.locals.engine = engine;
  app.locals.config = config;

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "media-src 'self' blob:",
        "font-src 'self' data:",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'"
      ].join('; ')
    );
    if (config.cookieSecure) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  app.use(compression({ threshold: 1024 }));
  app.use(express.json({ limit: '256kb', strict: true }));
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));

  app.use((req, res, next) => {
    if (req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store, max-age=0');
    }
    next();
  });

  app.use('/api/admin', adminRouter);
  app.use('/api/public', publicRouter);

  app.get('/', (_req, res) => res.redirect(302, '/play'));

  const pages = new Map([
    ['/admin', 'admin.html'],
    ['/screen', 'screen.html'],
    ['/play', 'play.html']
  ]);
  for (const [route, file] of pages) {
    app.get(route, (_req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(path.join(config.publicDir, file));
    });
  }

  app.use(
    '/media',
    express.static(config.uploadDir, {
      index: false,
      fallthrough: false,
      dotfiles: 'deny',
      maxAge: '365d',
      immutable: true,
      setHeaders(res) {
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('X-Content-Type-Options', 'nosniff');
      }
    })
  );

  app.use(
    express.static(config.publicDir, {
      index: false,
      dotfiles: 'deny',
      maxAge: 0,
      setHeaders(res, filePath) {
        if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-store');
        else res.setHeader('Cache-Control', 'public, max-age=300');
      }
    })
  );

  app.use((req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'API адресът не е намерен.' });
    }
    return res.status(404).sendFile(path.join(config.publicDir, '404.html'));
  });

  app.use((error, req, res, _next) => {
    if (error?.name === 'MulterError') {
      const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      return res.status(status).json({
        error: error.code,
        message:
          error.code === 'LIMIT_FILE_SIZE'
            ? 'Файлът е по-голям от разрешения размер.'
            : 'Невалидно качване на файл.'
      });
    }
    if (error?.type === 'entity.too.large' || error?.status === 413) {
      return res.status(413).json({
        error: 'PAYLOAD_TOO_LARGE',
        message: 'Заявката е твърде голяма.'
      });
    }
    if (error instanceof SyntaxError && 'body' in error) {
      return res.status(400).json({
        error: 'INVALID_JSON',
        message: 'Невалиден JSON формат.'
      });
    }
    const { status, body } = publicError(error);
    if (status >= 500) {
      logger.error('Необработена HTTP грешка.', {
        errorName: error?.name,
        errorMessage: error?.message,
        errorStack: error?.stack,
        path: req.originalUrl,
        method: req.method
      });
    } else if (!(error instanceof AppError)) {
      logger.warn('HTTP заявката завърши с грешка.', {
        status,
        path: req.originalUrl,
        message: error?.message
      });
    }
    if (req.path.startsWith('/api/')) {
      return res.status(status).json(body);
    }
    if (status === 404) {
      return res.status(404).sendFile(path.join(config.publicDir, '404.html'));
    }
    return res.status(status).type('text/plain; charset=utf-8').send('Възникна грешка при зареждането на страницата.');
  });

  return app;
}
