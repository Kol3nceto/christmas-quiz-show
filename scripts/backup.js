import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from '../src/config.js';

const withMedia = process.argv.includes('--with-media');
const sourcePath = config.databasePath;

if (!fs.existsSync(sourcePath)) {
  console.error(`Базата данни не е намерена: ${sourcePath}`);
  console.error('Стартирайте приложението поне веднъж, преди да правите архив.');
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const destName = `quiz-${stamp}.sqlite`;
const destPath = path.join(config.backupDir, destName);

const db = new Database(sourcePath, { readonly: true, fileMustExist: true });
try {
  await db.backup(destPath);
} finally {
  db.close();
}

const checkDb = new Database(destPath, { readonly: true });
const integrity = checkDb.pragma('integrity_check', { simple: true });
const counts = {
  quizzes: checkDb.prepare('SELECT COUNT(*) AS n FROM quizzes').get().n,
  sessions: checkDb.prepare('SELECT COUNT(*) AS n FROM game_sessions').get().n,
  participants: checkDb.prepare('SELECT COUNT(*) AS n FROM participants').get().n,
  answers: checkDb.prepare('SELECT COUNT(*) AS n FROM answers').get().n
};
checkDb.close();

if (integrity !== 'ok') {
  console.error(`Архивът е създаден, но проверката върна: ${integrity}`);
  process.exit(2);
}

let mediaNote = '';
if (withMedia) {
  const mediaDir = path.join(config.backupDir, `media-${stamp}`);
  fs.cpSync(config.uploadDir, mediaDir, { recursive: true });
  mediaNote = `\nМедиите са копирани в: ${mediaDir}`;
}

const backups = fs
  .readdirSync(config.backupDir)
  .filter((name) => /^quiz-.*\.sqlite$/.test(name))
  .sort()
  .reverse();
for (const old of backups.slice(20)) {
  fs.unlinkSync(path.join(config.backupDir, old));
}

console.log('');
console.log('  ✅ Архивът е готов и премина integrity_check.');
console.log(`  Файл: ${destPath}`);
console.log(`  Викторини: ${counts.quizzes}, сесии: ${counts.sessions}, участници: ${counts.participants}, отговори: ${counts.answers}`);
console.log(mediaNote);
console.log('');
