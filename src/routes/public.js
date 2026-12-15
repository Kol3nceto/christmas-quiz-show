import express from 'express';
import { getJoinInfo, getQrPng } from '../lib/qr.js';
import { rateLimitHttp } from '../lib/rate-limit.js';
import { getDb } from '../db/index.js';

export const publicRouter = express.Router();

const joinLimiter = rateLimitHttp({
  windowMs: 5 * 60 * 1000,
  max: 1500,
  name: 'participant-join',
  message: 'Твърде много присъединявания от тази мрежа. Опитайте отново след минута.'
});

publicRouter.get('/join-info', async (req, res) => {
  const join = await getJoinInfo(req);
  res.json({
    ...join,
    joinState: req.app.locals.engine.getJoinState(),
    serverNow: Date.now()
  });
});

publicRouter.get('/qr.png', async (req, res) => {
  const { png, joinUrl } = await getQrPng(req);
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Content-Disposition', 'inline; filename="koleden-quiz-qr.png"');
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.setHeader('X-QR-Target', joinUrl);
  res.send(png);
});

publicRouter.get('/state', (req, res) => {
  res.json({
    state: req.app.locals.engine.getPublicView(),
    joinState: req.app.locals.engine.getJoinState(),
    serverNow: Date.now()
  });
});

publicRouter.post('/participants/join', joinLimiter, (req, res) => {
  const body = req.body ?? {};
  const token = body.token ? String(body.token).slice(0, 300) : null;
  const result = req.app.locals.engine.joinParticipant({
    nickname: body.nickname,
    token
  });
  res.status(201).json({
    ok: true,
    participant: result.participant,
    token: result.token,
    reconnected: Boolean(result.reconnected),
    joinState: req.app.locals.engine.getJoinState()
  });
});

publicRouter.get('/health', (req, res) => {
  const engine = req.app.locals.engine;
  const io = req.app.locals.io;
  let dbOk = true;
  try {
    getDb().prepare('SELECT 1 AS ok').get();
  } catch {
    dbOk = false;
  }
  res.json({
    ok: dbOk,
    service: 'christmas-quiz-show',
    version: '1.0.0',
    uptimeSeconds: Math.round(process.uptime()),
    serverNow: Date.now(),
    db: dbOk ? 'ok' : 'error',
    sockets: {
      admin: io?.of('/admin').sockets.size ?? 0,
      screens: io?.of('/screen').sockets.size ?? 0,
      play: io?.of('/play').sockets.size ?? 0
    },
    session: engine.getCurrentSessionInfo(),
    memory: {
      rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      heapUsedMb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024)
    }
  });
});
