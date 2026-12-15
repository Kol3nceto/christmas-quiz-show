import express from 'express';
import {
  createAdminSession,
  destroyAdminSession,
  requireAdminApi,
  sameOriginGuard,
  verifyPassword
} from '../auth.js';
import { conflict, notFound, unauthorized } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { rowsToCsv, formatDateBg } from '../lib/csv.js';
import { getJoinInfo } from '../lib/qr.js';
import { rateLimitHttp } from '../lib/rate-limit.js';
import {
  createQuestion,
  createQuiz,
  deleteQuestion,
  deleteQuiz,
  duplicateQuiz,
  getQuiz,
  listQuizzes,
  reorderQuestions,
  updateQuestion,
  updateQuiz
} from '../services/quiz-service.js';
import {
  acceptUploadedFile,
  deleteMedia,
  listMedia,
  uploadMiddleware
} from '../services/media-service.js';
import { getDb } from '../db/index.js';

export const adminRouter = express.Router();

const loginLimiter = rateLimitHttp({
  windowMs: 10 * 60 * 1000,
  max: 10,
  name: 'admin-login',
  message: 'Твърде много опити за вход. Изчакайте 10 минути.'
});

adminRouter.use(sameOriginGuard);

adminRouter.post('/login', loginLimiter, (req, res, next) => {
  const password = req.body?.password;
  if (!verifyPassword(password)) {
    logger.warn('Неуспешен опит за администраторски вход.', { ip: req.ip });
    return next(unauthorized('Грешна парола. Опитайте отново.', 'INVALID_PASSWORD'));
  }
  createAdminSession(req, res);
  return res.json({ ok: true });
});

adminRouter.post('/logout', (req, res) => {
  destroyAdminSession(req, res);
  res.json({ ok: true });
});

adminRouter.use(requireAdminApi);

function numericId(value, field = 'идентификатор') {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw notFound(`Невалиден ${field}.`, 'INVALID_ID');
  }
  return id;
}

adminRouter.get('/session', (req, res) => {
  res.json({
    authenticated: true,
    expiresAt: req.adminSession.expiresAt,
    serverNow: Date.now()
  });
});

adminRouter.get('/bootstrap', async (req, res) => {
  const engine = req.app.locals.engine;
  const join = await getJoinInfo(req);
  res.json({
    ok: true,
    serverNow: Date.now(),
    eventName: join.eventName,
    testMode: Boolean(req.app.locals.config.testMode),
    maxUploadMb: Math.round(req.app.locals.config.maxUploadBytes / 1024 / 1024),
    join,
    joinState: engine.getJoinState(),
    quizzes: listQuizzes(),
    media: listMedia(),
    sessions: engine.listSessions(20),
    live: engine.getAdminView(),
    currentSession: engine.getCurrentSessionInfo()
  });
});

// ------------------------------------------------------------------ quizzes

adminRouter.get('/quizzes', (_req, res) => {
  res.json({ quizzes: listQuizzes() });
});

adminRouter.post('/quizzes', (req, res) => {
  const quiz = createQuiz(req.body ?? {});
  res.status(201).json({ quiz });
});

adminRouter.get('/quizzes/:quizId', (req, res) => {
  res.json({ quiz: getQuiz(numericId(req.params.quizId, 'quiz ID')) });
});

adminRouter.put('/quizzes/:quizId', (req, res) => {
  const quiz = updateQuiz(numericId(req.params.quizId, 'quiz ID'), req.body ?? {});
  res.json({ quiz });
});

adminRouter.delete('/quizzes/:quizId', (req, res) => {
  if (req.query.confirm !== '1') {
    throw conflict('Изтриването изисква потвърждение.', 'CONFIRM_REQUIRED');
  }
  const quizId = numericId(req.params.quizId, 'quiz ID');
  const result = deleteQuiz(quizId);
  req.app.locals.engine.onQuizDeleted(quizId);
  res.json({ ok: true, ...result });
});

adminRouter.post('/quizzes/:quizId/duplicate', (req, res) => {
  const quiz = duplicateQuiz(numericId(req.params.quizId, 'quiz ID'));
  res.status(201).json({ quiz });
});

adminRouter.post('/quizzes/:quizId/questions', (req, res) => {
  const quizId = numericId(req.params.quizId, 'quiz ID');
  const quiz = createQuestion(quizId, req.body ?? {});
  res.status(201).json({ quiz });
});

adminRouter.put('/quizzes/:quizId/questions/order', (req, res) => {
  const quizId = numericId(req.params.quizId, 'quiz ID');
  const quiz = reorderQuestions(quizId, req.body?.questionIds);
  res.json({ quiz });
});

adminRouter.put('/quizzes/:quizId/questions/:questionId', (req, res) => {
  const quizId = numericId(req.params.quizId, 'quiz ID');
  const questionId = numericId(req.params.questionId, 'въпрос ID');
  const quiz = updateQuestion(quizId, questionId, req.body ?? {});
  res.json({ quiz });
});

adminRouter.delete('/quizzes/:quizId/questions/:questionId', (req, res) => {
  const quizId = numericId(req.params.quizId, 'quiz ID');
  const questionId = numericId(req.params.questionId, 'въпрос ID');
  const quiz = deleteQuestion(quizId, questionId);
  res.json({ quiz });
});

// ------------------------------------------------------------------ media

adminRouter.get('/media', (_req, res) => {
  res.json({ media: listMedia() });
});

adminRouter.post('/media', uploadMiddleware.single('file'), (req, res) => {
  const media = acceptUploadedFile(req.file);
  res.status(201).json({ media });
});

adminRouter.delete('/media/:mediaId', (req, res) => {
  deleteMedia(numericId(req.params.mediaId, 'медия ID'));
  res.json({ ok: true });
});

// ------------------------------------------------------------------ results

adminRouter.get('/sessions', (req, res) => {
  res.json({ sessions: req.app.locals.engine.listSessions(50) });
});

adminRouter.get('/sessions/:sessionId/results', (req, res) => {
  const id = numericId(req.params.sessionId, 'сесия ID');
  res.json({ results: req.app.locals.engine.getSessionResults(id) });
});

adminRouter.get('/sessions/:sessionId/results.csv', (req, res) => {
  const id = numericId(req.params.sessionId, 'сесия ID');
  const results = req.app.locals.engine.getSessionResults(id);
  const rows = results.participants.map((participant) => [
    participant.rank,
    participant.nickname,
    participant.totalScore,
    participant.correctCount,
    participant.answeredCount,
    (participant.totalResponseMs / 1000).toFixed(1).replace('.', ','),
    participant.isBot ? 'да' : 'не',
    formatDateBg(participant.joinedAt)
  ]);
  const csv = rowsToCsv(
    [
      'Място',
      'Прякор',
      'Точки',
      'Верни отговори',
      'Отговори',
      'Общо време (сек)',
      'Тестов участник',
      'Присъединил се'
    ],
    rows
  );
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="rezultati-sesia-${id}.csv"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(csv);
});

adminRouter.get('/sessions/:sessionId/results.txt', (req, res, next) => {
  const id = numericId(req.params.sessionId, 'сесия ID');
  const results = req.app.locals.engine.getSessionResults(id);
  const lines = [
    `Викторина: ${results.quizTitle}`,
    `Сесия: ${results.id}`,
    `Участници: ${results.participants.length}`,
    ''
  ];
  for (const participant of results.participants) {
    lines.push(
      `${participant.rank}. ${participant.nickname} — ${participant.totalScore} т. (${participant.correctCount} верни)`
    );
  }
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.send(lines.join('\r\n'));
});

// ------------------------------------------------------------------ diagnostics

adminRouter.get('/diagnostics', (req, res) => {
  const io = req.app.locals.io;
  const db = getDb();
  const counts = {
    quizzes: db.prepare('SELECT COUNT(*) AS n FROM quizzes').get().n,
    questions: db.prepare('SELECT COUNT(*) AS n FROM questions').get().n,
    sessions: db.prepare('SELECT COUNT(*) AS n FROM game_sessions').get().n,
    participants: db.prepare('SELECT COUNT(*) AS n FROM participants').get().n,
    answers: db.prepare('SELECT COUNT(*) AS n FROM answers').get().n
  };
  res.json({
    ok: true,
    uptimeSeconds: Math.round(process.uptime()),
    counts,
    sockets: {
      admin: io?.of('/admin').sockets.size ?? 0,
      screens: io?.of('/screen').sockets.size ?? 0,
      play: io?.of('/play').sockets.size ?? 0
    },
    memory: process.memoryUsage(),
    session: req.app.locals.engine.getCurrentSessionInfo()
  });
});
