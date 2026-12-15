import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

export const PROJECT_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

dotenv.config({ path: path.join(PROJECT_ROOT, '.env'), quiet: true });

function readInt(name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`Невалидна стойност за ${name}: „${raw}“. Очаква се число между ${min} и ${max}.`);
  }
  return value;
}

function readBool(name, fallback = false) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(raw).toLowerCase());
}

function normalizeUrl(value) {
  if (!value) return '';
  try {
    return new URL(value).origin;
  } catch {
    throw new Error('PUBLIC_URL трябва да е валиден адрес, например https://quiz.example.com');
  }
}

function readTrustProxy() {
  const raw = process.env.TRUST_PROXY;
  if (raw === undefined || raw === '' || raw === '0' || raw === 'false') return false;
  if (/^\d+$/.test(raw)) return Number(raw);
  return raw;
}

const adminPassword = process.env.ADMIN_PASSWORD ?? '';
if (adminPassword.length < 10) {
  throw new Error(
    'ADMIN_PASSWORD липсва или е под 10 символа. Изпълнете „npm run setup“ или задайте силна парола в .env.'
  );
}

const dataDir = path.join(PROJECT_ROOT, 'data');
const uploadDir = path.join(PROJECT_ROOT, 'uploads');
const logsDir = path.join(PROJECT_ROOT, 'logs');
const backupDir = path.join(dataDir, 'backups');

for (const dir of [dataDir, uploadDir, logsDir, backupDir]) {
  fs.mkdirSync(dir, { recursive: true });
}

export const config = Object.freeze({
  rootDir: PROJECT_ROOT,
  dataDir,
  uploadDir,
  logsDir,
  backupDir,
  databasePath: process.env.DATABASE_PATH
    ? path.resolve(PROJECT_ROOT, process.env.DATABASE_PATH)
    : path.join(dataDir, 'quiz.sqlite'),
  publicDir: path.join(PROJECT_ROOT, 'public'),
  port: readInt('PORT', 3000, { min: 1, max: 65535 }),
  host: process.env.HOST || '0.0.0.0',
  publicUrl: normalizeUrl(process.env.PUBLIC_URL),
  eventName: (process.env.EVENT_NAME || 'Коледно училищно шоу').trim().slice(0, 80),
  adminPassword,
  adminSessionHours: readInt('ADMIN_SESSION_HOURS', 12, { min: 1, max: 720 }),
  maxUploadBytes: readInt('MAX_UPLOAD_MB', 200, { min: 1, max: 2048 }) * 1024 * 1024,
  testMode: readBool('TEST_MODE', false),
  cookieSecure: readBool('COOKIE_SECURE', false),
  trustProxy: readTrustProxy(),
  logLevel: process.env.LOG_LEVEL || 'info',
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  cookieName: 'cqs_admin',
  maxParticipantsPerSession: 1000,
  supportedMedia: Object.freeze({
    'video/mp4': { kind: 'video', extensions: ['.mp4'] },
    'video/webm': { kind: 'video', extensions: ['.webm'] },
    'audio/mpeg': { kind: 'audio', extensions: ['.mp3'] },
    'audio/mp3': { kind: 'audio', extensions: ['.mp3'] },
    'image/jpeg': { kind: 'image', extensions: ['.jpg', '.jpeg'] },
    'image/png': { kind: 'image', extensions: ['.png'] },
    'image/webp': { kind: 'image', extensions: ['.webp'] },
    'image/gif': { kind: 'image', extensions: ['.gif'] }
  })
});

export function assertConfigured() {
  if (config.adminPassword === 'СменетеТазиПарола2026!') {
    // Разрешено е за локална демонстрация, но предупреждаваме всеки старт.
    return {
      warning: 'Използва се примерната парола от .env.example. Сменете ADMIN_PASSWORD преди събитието!'
    };
  }
  return { warning: null };
}
