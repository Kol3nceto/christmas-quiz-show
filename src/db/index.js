import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from '../config.js';
import { logger } from '../lib/logger.js';
import { seedDatabase } from './seed.js';

let db = null;

export function openDatabase(databasePath = config.databasePath, { seed = true } = {}) {
  if (db) return db;
  if (databasePath !== ':memory:') {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  }
  db = new Database(databasePath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('temp_store = MEMORY');
  db.pragma('cache_size = -20000');

  const schema = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
  db.exec(schema);

  if (seed) {
    const seeded = seedDatabase(db);
    if (seeded) logger.info('Създадена е демонстрационна викторина с 6 въпроса.');
  }

  db.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').run(Date.now());
  logger.info('SQLite базата е готова.', { path: databasePath, wal: true });
  return db;
}

export function getDb() {
  if (!db) throw new Error('Базата данни не е инициализирана.');
  return db;
}

export function transaction(fn) {
  return getDb().transaction(fn)();
}

export function closeDatabase() {
  if (!db) return;
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
  } catch (error) {
    logger.warn('WAL checkpoint при затваряне не бе успешен.', { message: error.message });
  }
  db.close();
  db = null;
}
