import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { AppError, badRequest, conflict, notFound } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { safeDisplayFileName } from '../lib/validate.js';

const MIME_ALIASES = new Map([
  ['audio/mp3', 'audio/mpeg'],
  ['video/x-m4v', 'video/mp4'],
  ['image/jpg', 'image/jpeg']
]);

function normalizedDeclaredMime(file) {
  const declared = String(file.mimetype || '').toLowerCase();
  return MIME_ALIASES.get(declared) || declared;
}

function extensionOf(name) {
  return path.extname(String(name || '')).toLowerCase();
}

function mimeForExtension(ext) {
  for (const [mime, spec] of Object.entries(config.supportedMedia)) {
    if (spec.extensions.includes(ext)) return MIME_ALIASES.get(mime) || mime;
  }
  return null;
}

function detectFileType(buffer, extension) {
  const ascii = (start, end) => buffer.subarray(start, end).toString('latin1');
  if (buffer.length >= 12 && ascii(4, 8) === 'ftyp') {
    return extension === '.mp4' ? 'video/mp4' : null;
  }
  if (buffer.length >= 4 && buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
    return extension === '.webm' ? 'video/webm' : null;
  }
  if (
    buffer.length >= 2 &&
    (ascii(0, 3) === 'ID3' || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0))
  ) {
    return extension === '.mp3' ? 'audio/mpeg' : null;
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return ['.jpg', '.jpeg'].includes(extension) ? 'image/jpeg' : null;
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return extension === '.png' ? 'image/png' : null;
  }
  if (buffer.length >= 6 && ['GIF87a', 'GIF89a'].includes(ascii(0, 6))) {
    return extension === '.gif' ? 'image/gif' : null;
  }
  if (buffer.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') {
    return extension === '.webp' ? 'image/webp' : null;
  }
  return null;
}

export function isSupportedName(name) {
  const ext = extensionOf(name);
  return Boolean(mimeForExtension(ext));
}

export const uploadMiddleware = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, config.uploadDir),
    filename: (_req, _file, cb) => cb(null, `.tmp-${crypto.randomUUID()}`)
  }),
  limits: {
    files: 1,
    fileSize: config.maxUploadBytes,
    fields: 10
  },
  fileFilter: (_req, file, cb) => {
    const ext = extensionOf(file.originalname);
    const declared = normalizedDeclaredMime(file);
    const supportedDeclared = Boolean(config.supportedMedia[declared]);
    const knownExtension = Boolean(mimeForExtension(ext));
    if (supportedDeclared || (declared === 'application/octet-stream' && knownExtension)) {
      cb(null, true);
    } else {
      cb(new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Позволени са MP4, WebM, MP3, JPEG, PNG, WebP и GIF.'));
    }
  }
});

function unlinkQuiet(filePath) {
  try {
    fs.unlinkSync(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      logger.warn('Неуспешно изтриване на временен файл.', { path: filePath, message: error.message });
    }
  }
}

export function acceptUploadedFile(file) {
  if (!file) throw badRequest('Не е избран файл за качване.', 'NO_FILE');
  const tempPath = file.path;
  let finalPath = null;
  try {
    if (!file.size || file.size <= 0) {
      throw badRequest('Файлът е празен.', 'EMPTY_FILE');
    }
    const extension = extensionOf(file.originalname);
    const declared = normalizedDeclaredMime(file);
    const byExtension = mimeForExtension(extension);
    if (!byExtension) {
      throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Неподдържано разширение на файла.');
    }
    if (declared !== 'application/octet-stream' && declared !== byExtension) {
      throw new AppError(415, 'MIME_MISMATCH', 'Типът на файла не съвпада с разширението му.');
    }

    const fd = fs.openSync(tempPath, 'r');
    const header = Buffer.alloc(32);
    let bytesRead = 0;
    try {
      bytesRead = fs.readSync(fd, header, 0, 32, 0);
    } finally {
      fs.closeSync(fd);
    }
    const detected = detectFileType(header.subarray(0, bytesRead), extension);
    if (!detected) {
      throw new AppError(
        415,
        'INVALID_MEDIA_CONTENT',
        'Съдържанието на файла не е валиден MP4, WebM, MP3, JPEG, PNG, WebP или GIF.'
      );
    }
    const spec = config.supportedMedia[detected];
    if (!spec) {
      throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Неподдържан медиен формат.');
    }

    const storedName = `${crypto.randomUUID()}${extension}`;
    finalPath = path.join(config.uploadDir, storedName);
    fs.renameSync(tempPath, finalPath);

    const now = new Date().toISOString();
    const info = getDb()
      .prepare(`
        INSERT INTO media_files (original_name, stored_name, mime_type, kind, size_bytes, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(
        safeDisplayFileName(file.originalname, 'медия'),
        storedName,
        detected,
        spec.kind,
        file.size,
        now
      );
    logger.info('Качен медиен файл.', {
      id: Number(info.lastInsertRowid),
      kind: spec.kind,
      size: file.size,
      originalName: file.originalname
    });
    return getMedia(Number(info.lastInsertRowid));
  } catch (error) {
    unlinkQuiet(tempPath);
    if (finalPath) unlinkQuiet(finalPath);
    throw error;
  }
}

export function mediaToApi(row) {
  if (!row) return null;
  return {
    id: row.id,
    originalName: row.original_name,
    storedName: row.stored_name,
    url: `/media/${encodeURIComponent(row.stored_name)}`,
    mimeType: row.mime_type,
    kind: row.kind,
    sizeBytes: row.size_bytes,
    createdAt: row.created_at
  };
}

export function getMedia(id) {
  const row = getDb().prepare('SELECT * FROM media_files WHERE id = ?').get(id);
  return row ? mediaToApi(row) : null;
}

export function requireMedia(id, allowedKinds = null) {
  const media = getMedia(id);
  if (!media) throw notFound('Медията не е намерена.', 'MEDIA_NOT_FOUND');
  if (allowedKinds && !allowedKinds.includes(media.kind)) {
    throw badRequest('Медията е от неподходящ тип за това място.', 'INVALID_MEDIA_KIND');
  }
  return media;
}

export function listMedia() {
  const rows = getDb()
    .prepare(`
      SELECT m.*,
        (SELECT COUNT(*) FROM questions q WHERE q.media_id = m.id) +
        (SELECT COUNT(*) FROM questions q WHERE q.character_media_id = m.id) +
        (SELECT COUNT(*) FROM quizzes q WHERE q.background_media_id = m.id) AS reference_count
      FROM media_files m
      ORDER BY m.created_at DESC
    `)
    .all();
  return rows.map((row) => ({
    ...mediaToApi(row),
    referenceCount: Number(row.reference_count || 0)
  }));
}

export function deleteMedia(id) {
  const row = getDb().prepare('SELECT * FROM media_files WHERE id = ?').get(id);
  if (!row) throw notFound('Медията не е намерена.', 'MEDIA_NOT_FOUND');
  const references = getDb()
    .prepare(`
      SELECT
        (SELECT COUNT(*) FROM questions WHERE media_id = ? OR character_media_id = ?) +
        (SELECT COUNT(*) FROM quizzes WHERE background_media_id = ?) AS count
    `)
    .get(id, id, id);
  if (references.count > 0) {
    throw conflict('Медията се използва във викторина и не може да бъде изтрита.', 'MEDIA_IN_USE');
  }
  getDb().prepare('DELETE FROM media_files WHERE id = ?').run(id);
  const filePath = path.join(config.uploadDir, row.stored_name);
  try {
    fs.unlinkSync(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      logger.warn('Медията е премахната от базата, но файлът не можа да бъде изтрит.', {
        path: filePath,
        message: error.message
      });
    }
  }
  return true;
}

export function attachTemporaryUploadCleanup() {
  return (error, _req, _res, next) => {
    if (error instanceof multer.MulterError) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        return next(new AppError(413, 'FILE_TOO_LARGE', 'Файлът е по-голям от разрешения размер.'));
      }
      return next(badRequest('Невалидно качване на файл.', 'UPLOAD_ERROR', { multerCode: error.code }));
    }
    return next(error);
  };
}
