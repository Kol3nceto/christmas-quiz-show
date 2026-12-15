import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const envPath = path.join(root, '.env');
const force = process.argv.includes('--force');

for (const dir of ['data', 'data/backups', 'uploads', 'logs', 'stress-results']) {
  fs.mkdirSync(path.join(root, dir), { recursive: true });
}

if (fs.existsSync(envPath) && !force) {
  console.log('');
  console.log('  .env вече съществува — нищо не е презаписано.');
  console.log('  Ако сте забравили паролата, отворете .env и сменете ADMIN_PASSWORD.');
  console.log('  За нов файл с нова парола: npm run setup -- --force');
  console.log('');
  process.exit(0);
}

const password = `Xmas-${crypto.randomBytes(9).toString('base64url')}`;
const content = `# Генерирано от npm run setup на ${new Date().toISOString()}
# ПАЗЕТЕ ТОЗИ ФАЙЛ. Не го качвайте в Git.
ADMIN_PASSWORD=${password}
PORT=3000
HOST=0.0.0.0
PUBLIC_URL=
EVENT_NAME=Коледно училищно шоу
MAX_UPLOAD_MB=200
ADMIN_SESSION_HOURS=12
TEST_MODE=0
COOKIE_SECURE=0
LOG_LEVEL=info
`;

fs.writeFileSync(envPath, content, { encoding: 'utf8', mode: 0o600 });
console.log('');
console.log('  ✅ Конфигурацията е създадена: .env');
console.log('');
console.log('  АДМИНИСТРАТОРСКА ПАРОЛА:');
console.log(`  ${password}`);
console.log('');
console.log('  Запазете паролата. Тя е записана и в .env.');
console.log('  След това стартирайте: npm start');
console.log('');
