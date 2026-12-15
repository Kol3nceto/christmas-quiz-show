import { Server } from 'socket.io';
import { getAdminTokenFromHeaders, validateAdminToken } from './auth.js';
import { config } from './config.js';
import { AppError, conflict, unauthorized } from './lib/errors.js';
import { logger } from './lib/logger.js';
import { RateWindow } from './lib/rate-limit.js';

function originAllowed(handshake) {
  const origin = handshake.headers.origin;
  if (!origin) return true;
  try {
    const url = new URL(origin);
    return url.host === handshake.headers.host;
  } catch {
    return false;
  }
}

function ackError(ack, error) {
  const appError =
    error instanceof AppError
      ? error
      : new AppError(500, 'INTERNAL_ERROR', 'Възникна неочаквана сървърна грешка.');
  if (!(error instanceof AppError)) logger.error('Грешка в Socket.IO команда.', error);
  if (typeof ack === 'function') {
    ack({ ok: false, error: { code: appError.code, message: appError.message } });
  }
}

export function setupRealtime(httpServer, engine, presence) {
  const io = new Server(httpServer, {
    serveClient: true,
    transports: ['polling', 'websocket'],
    pingInterval: 25_000,
    pingTimeout: 20_000,
    upgradeTimeout: 12_000,
    maxHttpBufferSize: 100_000,
    perMessageDeflate: false,
    connectionStateRecovery: false
  });

  const adminNs = io.of('/admin');
  const screenNs = io.of('/screen');
  const playNs = io.of('/play');

  engine.attachRealtime({ io, adminNamespace: adminNs, screenNamespace: screenNs, playNamespace: playNs });

  const answerLimiter = new RateWindow({ windowMs: 10_000, max: 8, name: 'socket-answer' });
  const attachLimiter = new RateWindow({ windowMs: 60_000, max: 30, name: 'socket-attach' });
  const adminCommandLimiter = new RateWindow({ windowMs: 10_000, max: 30, name: 'socket-admin-command' });

  // ---------------------------------------------------------------- admin
  adminNs.use((socket, next) => {
    if (!originAllowed(socket.handshake)) {
      return next(new Error('INVALID_ORIGIN'));
    }
    const token = getAdminTokenFromHeaders(socket.handshake.headers);
    const session = validateAdminToken(token);
    if (!session) return next(new Error('UNAUTHORIZED_ADMIN'));
    socket.data.adminToken = token;
    socket.data.adminSession = session;
    return next();
  });

  adminNs.on('connection', (socket) => {
    socket.join('admins');
    logger.info('Админ панелът се свърза по Socket.IO.', {
      socketId: socket.id,
      ip: socket.handshake.address
    });
    socket.emit('admin:ready', {
      serverNow: Date.now(),
      testMode: config.testMode,
      socketId: socket.id
    });
    socket.emit('game:state', engine.getAdminView());

    socket.on('admin:request-state', (_payload, ack) => {
      try {
        socket.emit('game:state', engine.getAdminView());
        if (typeof ack === 'function') ack({ ok: true });
      } catch (error) {
        ackError(ack, error);
      }
    });

    socket.on('admin:action', (payload, ack) => {
      if (!adminCommandLimiter.consume(socket.id).allowed) {
        return ackError(ack, new AppError(429, 'RATE_LIMITED', 'Твърде много команди. Изчакайте секунда.'));
      }
      if (!validateAdminToken(socket.data.adminToken)) {
        socket.emit('admin:session-expired');
        socket.disconnect(true);
        return ackError(ack, unauthorized('Администраторската сесия изтече.', 'ADMIN_SESSION_REQUIRED'));
      }
      try {
        if (!payload || typeof payload !== 'object') {
          throw new AppError(400, 'INVALID_COMMAND', 'Липсва команда.');
        }
        const action = String(payload.action || '');
        let result;
        switch (action) {
          case 'open-lobby': {
            const quizId = Number(payload.quizId);
            if (!Number.isSafeInteger(quizId) || quizId <= 0) {
              throw new AppError(400, 'INVALID_QUIZ', 'Изберете валидна викторина.');
            }
            result = engine.openLobby(quizId);
            break;
          }
          case 'start':
            result = engine.startQuiz();
            break;
          case 'next':
            result = engine.nextStage();
            break;
          case 'pause':
            result = engine.pauseQuestion();
            break;
          case 'resume':
            result = engine.resumeQuestion();
            break;
          case 'close-question':
            result = engine.closeQuestion({ reason: 'manual' });
            break;
          case 'stop':
            result = engine.stopQuiz();
            break;
          case 'reset':
            result = engine.resetSession(payload.confirmation);
            break;
          case 'simulate-bots': {
            if (!config.testMode) {
              throw new AppError(403, 'TEST_MODE_DISABLED', 'Тестовият режим е изключен.');
            }
            const simulation = engine.simulateBots(payload.count);
            if (typeof ack === 'function') {
              ack({
                ok: true,
                simulated: simulation,
                session: engine.getCurrentSessionInfo(),
                state: engine.getAdminView()
              });
            }
            return;
          }
          default:
            throw new AppError(400, 'UNKNOWN_ACTION', 'Непозната администраторска команда.');
        }
        logger.info('Администраторска команда.', { action });
        if (typeof ack === 'function') ack({ ok: true, session: engine.getCurrentSessionInfo(), state: result });
      } catch (error) {
        ackError(ack, error);
      }
    });

    socket.on('admin:preload-media', (_payload, ack) => {
      try {
        if (!validateAdminToken(socket.data.adminToken)) {
          throw unauthorized('Администраторската сесия изтече.', 'ADMIN_SESSION_REQUIRED');
        }
        const urls = engine.getMediaManifest();
        screenNs.to('screens').emit('media:preload', { urls, requestedAt: Date.now() });
        if (typeof ack === 'function') ack({ ok: true, count: urls.length });
      } catch (error) {
        ackError(ack, error);
      }
    });

    socket.on('admin:media', (payload, ack) => {
      try {
        if (!payload || typeof payload !== 'object') {
          throw new AppError(400, 'INVALID_MEDIA_COMMAND', 'Липсва медийна команда.');
        }
        const command = String(payload.command || '');
        const allowed = new Set(['play', 'pause', 'restart', 'seek', 'mute', 'unmute']);
        if (!allowed.has(command)) {
          throw new AppError(400, 'INVALID_MEDIA_COMMAND', 'Непозната медийна команда.');
        }
        const session = engine.currentSession();
        if (!session || session.state !== 'video') {
          throw conflict('Медия може да се управлява само по време на видео етап.', 'NOT_IN_VIDEO');
        }
        let value = null;
        if (command === 'seek') {
          value = Number(payload.value);
          if (!Number.isFinite(value) || value < 0 || value > 21_600) {
            throw new AppError(400, 'INVALID_SEEK', 'Невалидна позиция за превъртане.');
          }
        }
        const message = { command, value, sentAt: Date.now() };
        screenNs.to('screens').emit('media:command', message);
        if (typeof ack === 'function') ack({ ok: true, ...message });
      } catch (error) {
        ackError(ack, error);
      }
    });

    socket.on('disconnect', (reason) => {
      logger.info('Админ панелът се прекъсна.', { reason });
    });
  });

  // ---------------------------------------------------------------- screen
  screenNs.on('connection', (socket) => {
    socket.join('screens');
    logger.info('Проекторът се свърза.', { socketId: socket.id });
    socket.emit('screen:ready', {
      serverNow: Date.now(),
      eventName: config.eventName
    });
    socket.emit('game:state', engine.getScreenView());

    socket.on('screen:request-state', (_payload, ack) => {
      socket.emit('game:state', engine.getScreenView());
      if (typeof ack === 'function') ack({ ok: true, serverNow: Date.now() });
    });

    socket.on('disconnect', (reason) => {
      logger.info('Проекторът се прекъсна.', { reason });
    });
  });

  // ---------------------------------------------------------------- play
  async function attachParticipant(socket, token) {
    if (!attachLimiter.consume(socket.id).allowed) {
      throw new AppError(429, 'RATE_LIMITED', 'Твърде много опити. Изчакайте минута.');
    }
    if (typeof token !== 'string' || token.length < 20 || token.length > 300) {
      throw unauthorized('Липсва валиден участнически токен.', 'PARTICIPANT_TOKEN_REQUIRED');
    }
    const participant = engine.resolveParticipantToken(token);
    const previous = socket.data.participant;
    if (previous && previous.id !== participant.id) {
      presence.detach(previous.id, socket.id);
      await socket.leave(`player:${previous.id}`);
      await socket.leave(engine.playerRoom(previous.game_session_id));
    }
    socket.data.participant = participant;
    socket.data.token = token;
    await socket.join(engine.playerRoom(participant.game_session_id));
    await socket.join(engine.playerTarget(participant.id));
    socket.leave('waiting');
    presence.attach(participant, socket.id);
    engine.onPresenceChanged();
    const sync = engine.getPlayerSync(participant);
    socket.emit('participant:sync', sync);
    logger.info('Участник се присъедини към Socket.IO стаята.', {
      participantId: participant.id,
      nickname: participant.nickname,
      sessionId: participant.game_session_id
    });
    return sync;
  }

  playNs.on('connection', (socket) => {
    socket.data.participant = null;
    socket.join('waiting');
    socket.emit('public:state', engine.getPublicView());

    const initialToken = socket.handshake.auth?.token;
    if (typeof initialToken === 'string' && initialToken.length > 0) {
      attachParticipant(socket, initialToken).catch((error) => {
        socket.emit('participant:auth-error', {
          code: error.code || 'AUTH_ERROR',
          message: error.message || 'Неуспешно възстановяване на участието.'
        });
      });
    }

    socket.on('participant:attach', async (payload, ack) => {
      try {
        const token = String(payload?.token || '');
        const sync = await attachParticipant(socket, token);
        if (typeof ack === 'function') ack({ ok: true, sync });
      } catch (error) {
        if (!(error instanceof AppError)) logger.error('Грешка при attach на участник.', error);
        socket.emit('participant:auth-error', {
          code: error.code || 'AUTH_ERROR',
          message: error.message || 'Неуспешно присъединяване.'
        });
        ackError(ack, error);
      }
    });

    socket.on('participant:answer', (payload, ack) => {
      try {
        const participant = socket.data.participant;
        if (!participant) {
          throw unauthorized('Първо се присъединете към играта.', 'NOT_ATTACHED');
        }
        if (!answerLimiter.consume(socket.id).allowed) {
          throw new AppError(429, 'RATE_LIMITED', 'Твърде много отговори. Изчакайте няколко секунди.');
        }
        const result = engine.submitAnswer(participant, payload);
        if (typeof ack === 'function') ack({ ...result, serverNow: Date.now() });
      } catch (error) {
        ackError(ack, error);
      }
    });

    socket.on('participant:sync', (_payload, ack) => {
      try {
        const participant = socket.data.participant;
        if (!participant) throw unauthorized('Няма активно участие.', 'NOT_ATTACHED');
        const sync = engine.getPlayerSync(participant);
        socket.emit('participant:sync', sync);
        if (typeof ack === 'function') ack({ ok: true });
      } catch (error) {
        ackError(ack, error);
      }
    });

    socket.on('participant:waiting', async (_payload, ack) => {
      try {
        const participant = socket.data.participant;
        if (participant) {
          presence.detach(participant.id, socket.id);
          await socket.leave(engine.playerRoom(participant.game_session_id));
          await socket.leave(engine.playerTarget(participant.id));
        }
        socket.data.participant = null;
        await socket.join('waiting');
        socket.emit('public:state', engine.getPublicView());
        engine.onPresenceChanged();
        if (typeof ack === 'function') ack({ ok: true });
      } catch (error) {
        ackError(ack, error);
      }
    });

    socket.on('disconnect', (reason) => {
      const participant = socket.data.participant;
      if (participant) {
        presence.detach(participant.id, socket.id);
        engine.onPresenceChanged();
        logger.debug('Участник се прекъсна.', {
          participantId: participant.id,
          reason
        });
      }
    });
  });

  io.engine.on('connection_error', (error) => {
    logger.warn('Socket.IO connection error.', {
      message: error.message,
      code: error.code,
      context: error.context
    });
  });

  return io;
}
