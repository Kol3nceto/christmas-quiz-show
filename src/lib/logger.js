import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const threshold = LEVELS[config.logLevel] ?? LEVELS.info;

let stream = null;
let streamDay = null;

function dayKey() {
  return new Date().toISOString().slice(0, 10);
}

function getStream() {
  const day = dayKey();
  if (stream && streamDay === day) return stream;
  if (stream) stream.end();
  streamDay = day;
  stream = fs.createWriteStream(path.join(config.logsDir, `app-${day}.log`), { flags: 'a' });
  stream.on('error', (error) => {
    console.error('[logger] Неуспешен запис в лог файл:', error.message);
  });
  return stream;
}

function formatError(error) {
  if (!error) return undefined;
  if (error instanceof Error) {
    return { name: error.name, message: error.message, stack: error.stack };
  }
  return error;
}

function write(level, message, meta) {
  if ((LEVELS[level] ?? LEVELS.info) < threshold) return;
  const entry = {
    ts: new Date().toISOString(),
    level,
    message,
    ...(meta && typeof meta === 'object' ? meta : meta === undefined ? {} : { meta })
  };
  let line;
  try {
    line = JSON.stringify(entry);
  } catch {
    line = JSON.stringify({ ts: entry.ts, level, message, meta: '[unserializable]' });
  }
  const consoleMethod = level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'log';
  console[consoleMethod](`[${entry.ts}] ${level.toUpperCase()} ${message}${meta ? ' ' + safeMeta(meta) : ''}`);
  try {
    getStream().write(line + '\n');
  } catch {
    // Логването никога не бива да събаря играта.
  }
}

function safeMeta(meta) {
  try {
    return JSON.stringify(meta);
  } catch {
    return '';
  }
}

export const logger = {
  debug: (message, meta) => write('debug', message, meta),
  info: (message, meta) => write('info', message, meta),
  warn: (message, meta) => write('warn', message, meta),
  error: (message, errorOrMeta) => {
    const meta = errorOrMeta instanceof Error ? { error: formatError(errorOrMeta) } : errorOrMeta;
    write('error', message, meta);
  },
  child: (context) => ({
    debug: (message, meta) => write('debug', message, { ...context, ...meta }),
    info: (message, meta) => write('info', message, { ...context, ...meta }),
    warn: (message, meta) => write('warn', message, { ...context, ...meta }),
    error: (message, errorOrMeta) => {
      const meta = errorOrMeta instanceof Error ? { error: formatError(errorOrMeta) } : errorOrMeta;
      write('error', message, { ...context, ...meta });
    }
  }),
  close: () => {
    if (stream) {
      stream.end();
      stream = null;
    }
  }
};
