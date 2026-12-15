import crypto from 'node:crypto';
import { config } from './config.js';
import { getDb } from './db/index.js';
import { forbidden, unauthorized } from './lib/errors.js';
import { logger } from './lib/logger.js';

const configuredPasswordHash = crypto.createHash('sha256').update(config.adminPassword, 'utf8').digest();

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token), 'utf8').digest('hex');
}

export function createOpaqueToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function verifyPassword(candidate) {
  if (typeof candidate !== 'string') return false;
  const candidateHash = crypto.createHash('sha256').update(candidate, 'utf8').digest();
  return crypto.timingSafeEqual(configuredPasswordHash, candidateHash);
}

export function parseCookies(header = '') {
  const cookies = Object.create(null);
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    let value = part.slice(index + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

export function getAdminTokenFromHeaders(headers = {}) {
  const cookies = parseCookies(headers.cookie || '');
  return cookies[config.cookieName] || null;
}

export function validateAdminToken(token) {
  if (!token) return null;
  const tokenHash = hashToken(token);
  const session = getDb()
    .prepare('SELECT token_hash, created_at, expires_at, last_seen_at FROM admin_sessions WHERE token_hash = ?')
    .get(tokenHash);
  if (!session) return null;
  if (session.expires_at <= Date.now()) {
    getDb().prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  const lastSeen = Date.parse(session.last_seen_at);
  if (!Number.isFinite(lastSeen) || Date.now() - lastSeen > 60_000) {
    getDb()
      .prepare('UPDATE admin_sessions SET last_seen_at = ? WHERE token_hash = ?')
      .run(new Date().toISOString(), tokenHash);
  }
  return { tokenHash, expiresAt: session.expires_at };
}

export function createAdminSession(req, res) {
  const db = getDb();
  const token = createOpaqueToken(32);
  const tokenHash = hashToken(token);
  const now = new Date();
  const expiresAt = Date.now() + config.adminSessionHours * 60 * 60 * 1000;

  // Незадължително ограничение срещу натрупване на стари сесии.
  db.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').run(Date.now());
  db.prepare(`
    INSERT INTO admin_sessions (token_hash, created_at, expires_at, last_seen_at, ip, user_agent)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(tokenHash, now.toISOString(), expiresAt, now.toISOString(), req.ip, String(req.headers['user-agent'] || '').slice(0, 300));

  res.cookie(config.cookieName, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.cookieSecure,
    path: '/',
    maxAge: config.adminSessionHours * 60 * 60 * 1000
  });
  logger.info('Администратор влезе в панела.', { ip: req.ip });
  return { expiresAt };
}

export function destroyAdminSession(req, res) {
  const token = getAdminTokenFromHeaders(req.headers);
  if (token) {
    getDb().prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(hashToken(token));
  }
  res.clearCookie(config.cookieName, {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.cookieSecure,
    path: '/'
  });
}

export function requireAdminApi(req, res, next) {
  const token = getAdminTokenFromHeaders(req.headers);
  const session = validateAdminToken(token);
  if (!session) {
    res.clearCookie(config.cookieName, { path: '/' });
    return next(unauthorized('Сесията изтече. Влезте отново с администраторската парола.', 'ADMIN_SESSION_REQUIRED'));
  }
  req.adminSession = session;
  return next();
}

/**
 * Пази admin API от заявки от чужд произход. sameSite=strict вече покрива
 * браузърите; тази проверка е допълнителна защита за POST/PUT/DELETE.
 */
export function sameOriginGuard(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (!origin) return next();
  try {
    const originUrl = new URL(origin);
    if (originUrl.host !== req.headers.host) {
      return next(forbidden('Заявката идва от непознат произход.', 'INVALID_ORIGIN'));
    }
  } catch {
    return next(forbidden('Невалиден произход на заявката.', 'INVALID_ORIGIN'));
  }
  return next();
}
