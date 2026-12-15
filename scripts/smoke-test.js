import fs from 'node:fs';
import path from 'node:path';
import { io } from 'socket.io-client';

const baseArg = process.argv.find((arg) => arg.startsWith('--url='));
const base = (baseArg ? baseArg.slice(6) : process.env.QUIZ_URL || 'http://localhost:3000').replace(/\/$/, '');
const envPath = path.join(process.cwd(), '.env');
const envPassword = fs.existsSync(envPath)
  ? fs.readFileSync(envPath, 'utf8').match(/^ADMIN_PASSWORD=(.*)$/m)?.[1]?.trim()
  : null;
const adminPassword = process.env.ADMIN_PASSWORD || envPassword;

if (!adminPassword) {
  console.error('Липсва ADMIN_PASSWORD. Стартирайте npm run setup или задайте променлива.');
  process.exit(1);
}

const results = [];
const failures = [];
let adminSocket = null;
let quizId = null;
let sessionId = null;
const latestPlayerStates = new Map();

function check(name, condition, details = '') {
  const ok = Boolean(condition);
  results.push({ name, ok, details });
  console.log(`${ok ? '  ✅' : '  ❌'} ${name}${details ? ` — ${details}` : ''}`);
  if (!ok) failures.push({ name, details });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(fn, { timeout = 8000, interval = 80, label = 'условие' } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await fn();
    if (value) return value;
    await wait(interval);
  }
  throw new Error(`Изтече времето за ${label}.`);
}

async function request(pathname, { method = 'GET', body, cookie } = {}) {
  const response = await fetch(base + pathname, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {})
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

function action(actionName, payload = {}, timeout = 8000) {
  return new Promise((resolve, reject) => {
    if (!adminSocket?.connected) {
      reject(new Error('Админ socket не е свързан.'));
      return;
    }
    adminSocket.timeout(timeout).emit('admin:action', { action: actionName, ...payload }, (error, response) => {
      if (error) {
        reject(new Error(`Няма отговор за ${actionName}.`));
        return;
      }
      if (!response?.ok) {
        reject(new Error(response?.error?.message || `Командата ${actionName} се провали.`));
        return;
      }
      resolve(response);
    });
  });
}

async function joinParticipant(nickname) {
  const { response, data } = await request('/api/public/participants/join', {
    method: 'POST',
    body: { nickname }
  });
  if (!response.ok) throw new Error(data?.message || `Участник ${nickname} не се включи.`);
  return data;
}

function connectPlayer(token) {
  return new Promise((resolve, reject) => {
    const socket = io(`${base}/play`, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
      timeout: 8000
    });
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Участническият socket не се свърза.'));
    }, 10000);
    socket.on('game:state', (nextState) => {
      latestPlayerStates.set(token, nextState);
    });
    socket.once('participant:sync', (sync) => {
      clearTimeout(timer);
      if (sync.state) latestPlayerStates.set(token, sync.state);
      resolve({ socket, sync });
    });
    socket.once('connect_error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function answer(socket, questionId, optionId) {
  return new Promise((resolve, reject) => {
    socket.timeout(8000).emit('participant:answer', { questionId, optionId }, (error, response) => {
      if (error) reject(new Error('Няма отговор при подаване.'));
      else resolve(response);
    });
  });
}

async function main() {
  console.log('');
  console.log(`  Christmas Quiz Show — smoke test`);
  console.log(`  Адрес: ${base}`);
  console.log('');

  const login = await request('/api/admin/login', {
    method: 'POST',
    body: { password: adminPassword }
  });
  if (!login.response.ok) throw new Error(login.data?.message || 'Админ входът се провали.');
  const cookie = String(login.response.headers.get('set-cookie') || '').split(';')[0];
  check('Администраторски вход', Boolean(cookie), cookie ? 'HttpOnly сесия' : 'липсва бисквитка');

  const health = await request('/api/public/health');
  check('Health endpoint', health.response.ok && health.data?.db === 'ok', `db=${health.data?.db}`);

  const created = await request('/api/admin/quizzes', {
    method: 'POST',
    cookie,
    body: {
      title: `Smoke тест ${new Date().toISOString().slice(11, 19)}`,
      description: 'Автоматична проверка на играта.',
      background: 'aurora'
    }
  });
  if (!created.response.ok) throw new Error(created.data?.message || 'Викторината не е създадена.');
  quizId = created.data.quiz.id;
  const q1 = await request(`/api/admin/quizzes/${quizId}/questions`, {
    method: 'POST',
    cookie,
    body: {
      text: 'Кой цвят е традиционен за коледните чорапи?',
      timeLimit: 10,
      characterType: 'santa',
      options: ['Червен', 'Син', 'Зелен', 'Лилав'],
      correctIndex: 0
    }
  });
  if (!q1.response.ok) throw new Error(q1.data?.message || 'Първият въпрос не е създаден.');
  const q2 = await request(`/api/admin/quizzes/${quizId}/questions`, {
    method: 'POST',
    cookie,
    body: {
      text: 'Кое животно тегли шейната на Дядо Коледа?',
      timeLimit: 10,
      characterType: 'rudolph',
      options: ['Мечка', 'Северен елен', 'Пингвин', 'Заек'],
      correctIndex: 1
    }
  });
  if (!q2.response.ok) throw new Error(q2.data?.message || 'Вторият въпрос не е създаден.');
  check('Създаване на тестова викторина', q1.response.ok && q2.response.ok, `quiz #${quizId}`);

  adminSocket = io(`${base}/admin`, {
    extraHeaders: { Cookie: cookie },
    transports: ['websocket'],
    reconnection: false,
    timeout: 8000
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Админ socket timeout.')), 10000);
    adminSocket.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
    adminSocket.once('connect_error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  check('Админ Socket.IO', adminSocket.connected);

  const opened = await action('open-lobby', { quizId });
  sessionId = opened.session?.sessionId;
  check('Отваряне на лоби', opened.state?.state === 'lobby' && Boolean(sessionId), `session #${sessionId}`);

  const blockedBulgarian = await request('/api/public/participants/join', {
    method: 'POST',
    body: { nickname: 'Курва' }
  });
  check(
    'Блокиран обиден прякор на български',
    blockedBulgarian.response.status === 400 && blockedBulgarian.data?.error === 'INAPPROPRIATE_NICKNAME'
  );
  const blockedEnglish = await request('/api/public/participants/join', {
    method: 'POST',
    body: { nickname: 'F.u.c.k' }
  });
  check(
    'Блокиран обиден прякор на английски',
    blockedEnglish.response.status === 400 && blockedEnglish.data?.error === 'INAPPROPRIATE_NICKNAME'
  );

  const p1 = await joinParticipant('Снежко');
  const p2 = await joinParticipant('Рудолф');
  const p3 = await joinParticipant('Елф');
  check('Присъединяване на трима участници', p1.participant && p2.participant && p3.participant);

  const players = await Promise.all([connectPlayer(p1.token), connectPlayer(p2.token), connectPlayer(p3.token)]);
  check('Три участнически Socket.IO връзки', players.every((player) => player.socket.connected));

  const started = await action('start');
  check('Старт на играта', started.state?.state === 'intro');
  const firstQuestion = await action('next');
  check('Първи въпрос', firstQuestion.state?.state === 'question');
  const question1 = firstQuestion.state.currentQuestion;
  const correct1 = question1.correctOptionId;
  const wrong1 = question1.options.find((option) => option.id !== correct1).id;

  const paused = await action('pause');
  check('Пауза на въпроса', paused.state?.paused === true && paused.state?.state === 'question');
  const pausedAnswer = await answer(players[0].socket, question1.id, correct1);
  check('Отговор по време на пауза се отхвърля', pausedAnswer.ok === false && pausedAnswer.error?.code === 'GAME_PAUSED');
  await wait(250);
  const resumed = await action('resume');
  check('Продължаване на въпроса', resumed.state?.paused === false && resumed.state?.state === 'question');

  const a1 = await answer(players[0].socket, question1.id, correct1);
  const a2 = await answer(players[1].socket, question1.id, wrong1);
  const duplicate = await answer(players[0].socket, question1.id, wrong1);
  check('Приемане на верен отговор', a1.ok && Boolean(a1.optionId));
  check('Приемане на грешен отговор', a2.ok);
  check('Защита от дублиран отговор', duplicate.ok && duplicate.alreadyAnswered);

  const closed = await action('close-question');
  check('Затваряне на въпроса', closed.state?.state === 'question_closed');
  await wait(250);
  const playerStatesAtClose = [p1, p2, p3]
    .map((participant) => latestPlayerStates.get(participant.token))
    .filter((playerState) => playerState?.state === 'question_closed');
  check(
    'Скрит верен отговор за участниците преди reveal',
    playerStatesAtClose.length === 3 &&
      playerStatesAtClose.every((playerState) => playerState.currentQuestion?.correctOptionId === undefined)
  );
  const reveal = await action('next');
  check('Показване на верния отговор', reveal.state?.state === 'answer_reveal' && reveal.state?.currentQuestion?.correctOptionId === correct1);

  const leaderboard = await action('next');
  check('Класиране след въпрос 1', leaderboard.state?.state === 'leaderboard');

  const nextQ = await action('next');
  check('Втори въпрос', nextQ.state?.state === 'question');
  const question2 = nextQ.state.currentQuestion;
  const correct2 = question2.correctOptionId;
  const wrong2 = question2.options.find((option) => option.id !== correct2).id;
  await answer(players[1].socket, question2.id, wrong2);
  await action('close-question');
  await action('next');
  await action('next');
  const finalMessagesPromise = players.map(({ socket }) => {
    if (!socket.connected) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 3000);
      socket.once('participant:final', (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });
  });
  const finalState = await action('next');
  check('Финални резултати', finalState.state?.state === 'final_results');
  check('Финално класиране с трима участници', Array.isArray(finalState.state?.podium) && finalState.state.podium.length === 3);

  const resultsResponse = await request(`/api/admin/sessions/${sessionId}/results`, { cookie });
  check('REST резултати', resultsResponse.response.ok && resultsResponse.data?.results?.participants?.length === 3);
  const ranked = resultsResponse.data.results.participants;
  check(
    'Сървърно точкуване и подредба',
    ranked[0].totalScore >= 500 &&
      ranked[0].totalScore <= 1000 &&
      ranked[1].totalScore === 0 &&
      ranked[2].totalScore === 0,
    ranked.map((row) => `${row.rank}.${row.nickname}:${row.totalScore}`).join(', ')
  );

  const csvResponse = await fetch(`${base}/api/admin/sessions/${sessionId}/results.csv`, {
    headers: { Cookie: cookie }
  });
  const csvBuffer = Buffer.from(await csvResponse.arrayBuffer());
  const hasBom = csvBuffer[0] === 0xef && csvBuffer[1] === 0xbb && csvBuffer[2] === 0xbf;
  check(
    'CSV експорт',
    csvResponse.ok && hasBom && csvBuffer.toString('utf8').includes('Снежко'),
    `${csvBuffer.length} байта`
  );

  const finalMessages = await Promise.all(finalMessagesPromise);
  check(
    'Персонални финални резултати',
    finalMessages.filter(Boolean).length >= 2,
    `${finalMessages.filter(Boolean).length}/3 получени`
  );

  let badResetRejected = false;
  try {
    await action('reset', { confirmation: 'НЕ' });
  } catch {
    badResetRejected = true;
  }
  check('Нулиране без точна дума се отхвърля', badResetRejected);
  const reset = await action('reset', { confirmation: 'НУЛИРАЙ' });
  check(
    'Нулиране с потвърждение',
    reset.state?.state === 'lobby' && reset.state?.stats?.registeredParticipants === 0
  );
  const rejoined = await joinParticipant('Нов Елф');
  check('Лобито приема участници след нулиране', Boolean(rejoined.participant));

  for (const { socket } of players) socket.disconnect();
}

async function cleanup() {
  try {
    if (adminSocket?.connected && sessionId) {
      try {
        await action('stop');
      } catch {
        // сесията може вече да е приключила
      }
    }
  } catch {
    // ignore
  }
  for (const socket of [adminSocket]) {
    if (socket?.connected) socket.disconnect();
  }
  if (quizId) {
    try {
      const envPathLocal = path.join(process.cwd(), '.env');
      const pass = process.env.ADMIN_PASSWORD || fs.readFileSync(envPathLocal, 'utf8').match(/^ADMIN_PASSWORD=(.*)$/m)?.[1]?.trim();
      const login = await request('/api/admin/login', { method: 'POST', body: { password: pass } });
      const cookie = String(login.response.headers.get('set-cookie') || '').split(';')[0];
      await request(`/api/admin/quizzes/${quizId}?confirm=1`, { method: 'DELETE', cookie });
    } catch {
      // ignore cleanup failures
    }
  }
}

try {
  await main();
} catch (error) {
  console.error('');
  console.error(`  ❌ Smoke тестът спря: ${error.message}`);
  failures.push({ name: 'Изпълнение', details: error.message });
} finally {
  await cleanup();
}

console.log('');
if (failures.length) {
  console.error(`  Резултат: ${results.length - failures.length}/${results.length} проверки минаха.`);
  process.exit(1);
} else {
  console.log(`  ✅ Всички ${results.length} проверки минаха.`);
}
