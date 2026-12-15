import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { io } from 'socket.io-client';

function argValue(name, fallback) {
  const prefix = `--${name}=`;
  const found = process.argv.find((argument) => argument.startsWith(prefix));
  if (found) return found.slice(prefix.length);
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && process.argv[index + 1] && !process.argv[index + 1].startsWith('--')) {
    return process.argv[index + 1];
  }
  return fallback;
}

const clients = Math.max(1, Number.parseInt(argValue('clients', '500'), 10) || 500);
const concurrency = Math.max(1, Math.min(100, Number.parseInt(argValue('concurrency', '40'), 10) || 40));
const base = argValue('url', process.env.QUIZ_URL || 'http://localhost:3000').replace(/\/$/, '');
const keep = process.argv.includes('--keep');
const envPath = path.join(process.cwd(), '.env');
const envPassword = fs.existsSync(envPath)
  ? fs.readFileSync(envPath, 'utf8').match(/^ADMIN_PASSWORD=(.*)$/m)?.[1]?.trim()
  : null;
const adminPassword = process.env.ADMIN_PASSWORD || envPassword;

if (!adminPassword) {
  console.error('Липсва ADMIN_PASSWORD. Изпълнете npm run setup.');
  process.exit(1);
}

const root = process.cwd();
const resultsDir = path.join(root, 'stress-results');
fs.mkdirSync(resultsDir, { recursive: true });

const report = {
  startedAt: new Date().toISOString(),
  base,
  targetClients: clients,
  concurrency,
  phases: {},
  success: false,
  notes: [
    'Тестът е от един компютър по loopback. Не замества тест на реалната Wi-Fi мрежа и 500 физически устройства.'
  ]
};
let cookie = '';
let adminSocket = null;
let quizId = null;
let sessionId = null;
let latestAdminState = null;
const playerSockets = [];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, { timeout = 30000, interval = 100, label = 'условие' } = {}) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(`Изтече времето за ${label}${lastError ? `: ${lastError.message}` : ''}.`);
}

async function request(pathname, { method = 'GET', body, auth = true } = {}) {
  const response = await fetch(base + pathname, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(auth && cookie ? { Cookie: cookie } : {})
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { response, data };
}

function adminAction(action, payload = {}, timeout = 20000) {
  return new Promise((resolve, reject) => {
    if (!adminSocket?.connected) {
      reject(new Error('Админ socket не е свързан.'));
      return;
    }
    adminSocket.timeout(timeout).emit('admin:action', { action, ...payload }, (error, response) => {
      if (error) {
        reject(new Error(`Няма отговор за „${action}“.`));
        return;
      }
      if (!response?.ok) {
        reject(new Error(response?.error?.message || `Командата „${action}“ се провали.`));
        return;
      }
      if (response.state) latestAdminState = response.state;
      resolve(response);
    });
  });
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[index] * 100) / 100;
}

async function joinAndConnect(index) {
  const nickname = `Стрес ${String(index + 1).padStart(3, '0')}`;
  const joinedAt = performance.now();
  const joinResponse = await request('/api/public/participants/join', {
    method: 'POST',
    body: { nickname },
    auth: false
  });
  if (!joinResponse.response.ok || !joinResponse.data?.token) {
    throw new Error(joinResponse.data?.message || `Участник ${nickname}: неуспешно включване.`);
  }
  const joinMs = performance.now() - joinedAt;
  const connectStarted = performance.now();
  const socket = await new Promise((resolve, reject) => {
    const client = io(`${base}/play`, {
      auth: { token: joinResponse.data.token },
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      timeout: 20000
    });
    const timer = setTimeout(() => {
      client.disconnect();
      reject(new Error(`Socket timeout за ${nickname}.`));
    }, 25000);
    client.once('connect_error', (error) => {
      clearTimeout(timer);
      client.disconnect();
      reject(new Error(`Socket грешка за ${nickname}: ${error.message}`));
    });
    client.once('participant:sync', () => {
      clearTimeout(timer);
      resolve(client);
    });
  });
  const connectMs = performance.now() - connectStarted;
  playerSockets.push(socket);
  return { socket, nickname, joinMs, connectMs };
}

async function answerWithSocket(socket, questionId, optionId) {
  const started = performance.now();
  return new Promise((resolve) => {
    socket.timeout(20000).emit('participant:answer', { questionId, optionId }, (error, response) => {
      resolve({
        ok: !error && Boolean(response?.ok),
        latencyMs: performance.now() - started,
        error: error ? 'timeout' : response?.error?.code || null
      });
    });
  });
}

async function main() {
  console.log('');
  console.log('  ❄ Christmas Quiz Show — stress test');
  console.log(`  Адрес: ${base}`);
  console.log(`  Клиенти: ${clients}, паралелност: ${concurrency}`);
  console.log('  ⚠ Loopback тестът не доказва капацитета на Wi-Fi мрежата.');
  console.log('');

  const healthBefore = await request('/api/public/health', { auth: false });
  if (!healthBefore.response.ok) throw new Error('Сървърът не отговаря на /api/public/health.');
  if (healthBefore.data.session && healthBefore.data.session.status === 'active') {
    throw new Error('Има активна игра. Спрете я, преди да стартирате stress теста.');
  }

  const login = await request('/api/admin/login', {
    method: 'POST',
    body: { password: adminPassword },
    auth: false
  });
  if (!login.response.ok) throw new Error(login.data?.message || 'Админ входът се провали.');
  cookie = String(login.response.headers.get('set-cookie') || '').split(';')[0];

  const createdQuiz = await request('/api/admin/quizzes', {
    method: 'POST',
    body: {
      title: `Стрес тест ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`,
      description: 'Временна викторина за натоварване. Може да бъде изтрита.',
      background: 'midnight'
    }
  });
  if (!createdQuiz.response.ok) throw new Error(createdQuiz.data?.message || 'Викторината не е създадена.');
  quizId = createdQuiz.data.quiz.id;
  const question = await request(`/api/admin/quizzes/${quizId}/questions`, {
    method: 'POST',
    body: {
      text: 'Стрес въпрос: кой цвят символизира Коледа?',
      timeLimit: 60,
      characterType: 'santa',
      options: ['Червен', 'Син', 'Лилав', 'Сив'],
      correctIndex: 0
    }
  });
  if (!question.response.ok) throw new Error(question.data?.message || 'Въпросът не е създаден.');

  adminSocket = io(`${base}/admin`, {
    extraHeaders: { Cookie: cookie },
    transports: ['websocket'],
    reconnection: false,
    timeout: 15000
  });
  adminSocket.on('game:state', (nextState) => {
    latestAdminState = nextState;
  });
  adminSocket.on('stats:update', (payload) => {
    if (!latestAdminState) return;
    latestAdminState = {
      ...latestAdminState,
      stats: { ...(latestAdminState.stats || {}), ...(payload.stats || {}) }
    };
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Админ socket timeout.')), 15000);
    adminSocket.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
    adminSocket.once('connect_error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });

  const lobby = await adminAction('open-lobby', { quizId });
  sessionId = lobby.session.sessionId;
  console.log(`  Лоби отворено: сесия #${sessionId}`);
  console.log(`  Включване на ${clients} участници...`);

  const joinStart = performance.now();
  let completed = 0;
  const joinResults = await mapLimit(Array.from({ length: clients }, (_, index) => index), concurrency, async (index) => {
    const result = await joinAndConnect(index);
    completed += 1;
    if (completed % Math.max(25, Math.round(clients / 10)) === 0 || completed === clients) {
      const elapsed = ((performance.now() - joinStart) / 1000).toFixed(1);
      console.log(`   ↳ ${completed}/${clients} свързани (${elapsed} сек)`);
    }
    return result;
  });
  const joinDurationMs = performance.now() - joinStart;
  const joinLatencies = joinResults.map((result) => result.joinMs);
  const connectLatencies = joinResults.map((result) => result.connectMs);
  console.log(`  ✅ Всички ${clients} участници са свързани за ${(joinDurationMs / 1000).toFixed(1)} сек.`);

  await waitFor(
    () => latestAdminState?.stats?.connectedParticipants >= clients,
    { timeout: 30000, label: `отчитане на ${clients} свързани участници` }
  );
  console.log(`  ✅ Сървърът отчита ${latestAdminState.stats.connectedParticipants} свързани участници.`);

  await adminAction('start');
  const questionState = await adminAction('next');
  if (questionState.state?.state !== 'question') throw new Error('Въпросът не стартира.');
  const questionPayload = questionState.state.currentQuestion;
  const correctOptionId = questionPayload.correctOptionId;
  console.log(`  ✅ Въпрос #${questionPayload.id} е активен. Изпращаме ${clients} отговора...`);

  const answerStart = performance.now();
  let answeredCount = 0;
  const answerResults = await mapLimit(playerSockets, concurrency, async (socket) => {
    const result = await answerWithSocket(socket, questionPayload.id, correctOptionId);
    answeredCount += 1;
    if (answeredCount % Math.max(50, Math.round(clients / 10)) === 0 || answeredCount === clients) {
      console.log(`   ↳ ${answeredCount}/${clients} отговора`);
    }
    return result;
  });
  const answerDurationMs = performance.now() - answerStart;
  const successfulAnswers = answerResults.filter((result) => result.ok).length;
  console.log(`  ✅ Приети отговори: ${successfulAnswers}/${clients} за ${(answerDurationMs / 1000).toFixed(1)} сек.`);

  await waitFor(
    () => latestAdminState?.stats?.submittedAnswers >= clients,
    { timeout: 30000, label: 'отчитане на всички отговори' }
  );
  const healthAtPeak = await request('/api/public/health', { auth: false });
  console.log(`  ✅ Сървърът отчита всички отговори. RSS: ${healthAtPeak.data.memory.rssMb} MB.`);

  await adminAction('close-question');
  await adminAction('next');
  await adminAction('next');
  const final = await adminAction('next');
  if (final.state?.state !== 'final_results') throw new Error('Играта не стигна до финал.');
  console.log('  ✅ Играта завърши с финално класиране.');

  const results = await request(`/api/admin/sessions/${sessionId}/results`);
  if (!results.response.ok) throw new Error('Резултатите не се заредиха.');
  const participants = results.data.results.participants;
  console.log(`  ✅ Резултати в базата: ${participants.length} участници.`);

  const csv = await fetch(`${base}/api/admin/sessions/${sessionId}/results.csv`, {
    headers: { Cookie: cookie }
  });
  if (!csv.ok) throw new Error('CSV експортът се провали.');
  const csvBytes = (await csv.arrayBuffer()).byteLength;

  report.phases = {
    join: {
      total: clients,
      connected: joinResults.length,
      durationMs: Math.round(joinDurationMs),
      joinP50Ms: percentile(joinLatencies, 50),
      joinP95Ms: percentile(joinLatencies, 95),
      joinMaxMs: Math.round(Math.max(...joinLatencies)),
      connectP50Ms: percentile(connectLatencies, 50),
      connectP95Ms: percentile(connectLatencies, 95),
      connectMaxMs: Math.round(Math.max(...connectLatencies))
    },
    answers: {
      total: clients,
      accepted: successfulAnswers,
      durationMs: Math.round(answerDurationMs),
      p50Ms: percentile(answerResults.map((result) => result.latencyMs), 50),
      p95Ms: percentile(answerResults.map((result) => result.latencyMs), 95),
      maxMs: Math.round(Math.max(...answerResults.map((result) => result.latencyMs)))
    },
    serverAtPeak: {
      rssMb: healthAtPeak.data.memory.rssMb,
      heapUsedMb: healthAtPeak.data.memory.heapUsedMb,
      sockets: healthAtPeak.data.sockets
    },
    results: {
      participants: participants.length,
      leaderboardTop3: participants.slice(0, 3).map((row) => ({
        rank: row.rank,
        nickname: row.nickname,
        score: row.totalScore
      })),
      csvBytes
    }
  };
  report.success = successfulAnswers === clients && participants.length === clients;
  console.log(`  ✅ Отчетът е записан.`);
}

async function cleanup() {
  for (const socket of playerSockets) {
    try {
      socket.disconnect();
    } catch {
      // ignore
    }
  }
  if (adminSocket?.connected && sessionId) {
    try {
      await adminAction('stop', {}, 5000);
    } catch {
      // сесията може вече да е финал
    }
  }
  if (adminSocket) adminSocket.disconnect();
  if (quizId && !keep) {
    try {
      const login = await request('/api/admin/login', {
        method: 'POST',
        body: { password: adminPassword },
        auth: false
      });
      cookie = String(login.response.headers.get('set-cookie') || '').split(';')[0];
      await request(`/api/admin/quizzes/${quizId}?confirm=1`, { method: 'DELETE' });
    } catch {
      // ignore
    }
  } else if (keep && quizId) {
    console.log(`  ℹ Тестовата викторина е запазена: quiz #${quizId}, session #${sessionId}`);
  }
  report.finishedAt = new Date().toISOString();
  const file = path.join(
    resultsDir,
    `stress-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${clients}.json`
  );
  fs.writeFileSync(file, JSON.stringify(report, null, 2));
  console.log(`  Отчет: ${file}`);
}

try {
  await main();
} catch (error) {
  report.error = error.message;
  console.error('');
  console.error(`  ❌ Stress тестът спря: ${error.message}`);
  process.exitCode = 1;
} finally {
  await cleanup();
}

if (!report.success && !report.error) {
  console.error('  ❌ Не всички клиенти са успешни. Вижте отчета.');
  process.exitCode = 1;
} else if (report.success) {
  console.log('');
  console.log('  ✅ Stress тестът мина успешно. Това е локален loopback тест — тествайте и реалната Wi-Fi мрежа.');
  console.log('');
}
