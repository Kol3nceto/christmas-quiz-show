import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { hashToken, createOpaqueToken } from '../auth.js';
import { AppError, badRequest, conflict, forbidden, notFound, unauthorized } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { normalizeNickname } from '../lib/validate.js';
import { getQuizForGame } from './quiz-service.js';
import {
  getAllResults,
  getLeaderboard,
  getLeaderboardEntry,
  getScoreMapForQuestion
} from './leaderboard.js';
import { calculatePoints, calculateRemainingMs, calculateResponseMs } from './scoring.js';

const CORRECT_VISIBLE_STATES = new Set(['answer_reveal', 'leaderboard', 'final_results']);
const QUESTION_STATES = new Set(['question', 'question_closed', 'answer_reveal']);
const DISTRIBUTION_STATES = new Set(['question_closed', 'answer_reveal', 'leaderboard', 'final_results']);

const SESSION_FIELDS = new Set([
  'state',
  'status',
  'current_question_index',
  'paused',
  'question_started_at',
  'question_ends_at',
  'question_remaining_ms',
  'started_at',
  'ended_at'
]);

function nowIso() {
  return new Date().toISOString();
}

function asMedia(media) {
  if (!media) return null;
  return {
    id: media.id,
    kind: media.kind,
    mimeType: media.mimeType,
    url: media.url,
    originalName: media.originalName
  };
}

function characterOf(question) {
  if (!question) return null;
  const labels = {
    santa: 'Дядо Коледа',
    snow_white: 'Снежанка',
    rudolph: 'Рудолф',
    elf: 'Коледен елф'
  };
  return {
    type: question.characterType,
    name: question.characterType === 'custom' ? question.characterName : labels[question.characterType] ?? 'Коледен герой',
    media: asMedia(question.characterMedia)
  };
}

function optionList(question) {
  return question.options
    .slice()
    .sort((a, b) => a.position - b.position)
    .map((option) => ({ id: option.id, position: option.position, text: option.text }));
}

export class GameEngine {
  constructor({ presence }) {
    this.presence = presence;
    this.io = null;
    this.ns = { admin: null, screen: null, play: null };
    this.current = null;
    this.timer = null;
    this.statsTimer = null;
    this.activity = [];
    this.botTimers = new Set();
    this.closed = false;
  }

  attachRealtime({ adminNamespace, screenNamespace, playNamespace, io }) {
    this.ns.admin = adminNamespace;
    this.ns.screen = screenNamespace;
    this.ns.play = playNamespace;
    this.io = io;
  }

  init() {
    const row = getDb()
      .prepare("SELECT * FROM game_sessions WHERE status = 'active' ORDER BY updated_at DESC, id DESC LIMIT 1")
      .get();
    if (!row) {
      logger.info('Няма активна игра при стартиране. Админът може да отвори лоби.');
      return;
    }
    try {
      this.loadSession(row.id);
      logger.info('Възстановена е активна игра.', {
        sessionId: row.id,
        state: row.state,
        quizId: row.quiz_id
      });
    } catch (error) {
      logger.error('Активната игра не можа да бъде възстановена.', error);
    }
  }

  /** Извиква се след като Socket.IO е готов, за да възстанови брояча. */
  recoverAfterRealtime() {
    if (!this.current) return;
    const { session } = this.current;
    if (session.state === 'question' && !session.paused) {
      const endsAt = Number(session.question_ends_at);
      if (!Number.isFinite(endsAt) || endsAt <= Date.now()) {
        this.closeQuestion({ reason: 'recovery_timeout', internal: true, silent: true });
        logger.warn('Просрочен въпрос беше затворен при възстановяване.', { sessionId: session.id });
      } else {
        this.scheduleQuestionTimer(endsAt);
        this.scheduleBotAnswers(this.currentQuestion());
      }
    }
    if (session.state === 'question' && session.paused) {
      this.clearQuestionTimer();
      this.clearBotTimers();
    }
  }

  loadSession(sessionId) {
    const session = getDb().prepare('SELECT * FROM game_sessions WHERE id = ?').get(sessionId);
    if (!session) throw notFound('Игралната сесия не е намерена.', 'SESSION_NOT_FOUND');
    const quiz = getQuizForGame(session.quiz_id);
    const counts = getDb()
      .prepare('SELECT question_id, COUNT(*) AS count FROM answers WHERE game_session_id = ? GROUP BY question_id')
      .all(sessionId);
    const answeredCounts = new Map();
    for (const row of counts) answeredCounts.set(row.question_id, Number(row.count));

    const recent = getDb()
      .prepare(`
        SELECT p.nickname, p.is_bot, a.created_at, a.response_ms, q.position
        FROM answers a
        JOIN participants p ON p.id = a.participant_id
        JOIN questions q ON q.id = a.question_id
        WHERE a.game_session_id = ?
        ORDER BY a.id DESC
        LIMIT 20
      `)
      .all(sessionId);

    const bots = getDb()
      .prepare('SELECT id FROM participants WHERE game_session_id = ? AND is_bot = 1 ORDER BY id')
      .all(sessionId);

    this.current = {
      session,
      quiz,
      answeredCounts,
      distributions: new Map(),
      leaderboardSnapshot: new Map(),
      previousLeaderboard: [],
      botIds: bots.map((row) => row.id)
    };
    this.activity = recent.reverse().map((row) => ({
      nickname: row.nickname,
      isBot: Boolean(row.is_bot),
      at: row.created_at,
      responseMs: row.response_ms,
      questionNumber: Number(row.position) + 1
    }));
    this.refreshLeaderboardSnapshot();
    return this.current;
  }

  currentSession() {
    return this.current?.session ?? null;
  }

  currentQuestion() {
    if (!this.current) return null;
    const index = this.current.session.current_question_index;
    if (index < 0) return null;
    return this.current.quiz.questions[index] ?? null;
  }

  playerRoom(sessionId) {
    return `session:${sessionId}:players`;
  }

  playerTarget(participantId) {
    return `player:${participantId}`;
  }

  hasAdminRoom() {
    return Boolean(this.ns.admin);
  }

  updateSession(fields) {
    if (!this.current) throw new AppError(409, 'NO_SESSION', 'Няма активна игра.');
    const entries = Object.entries(fields).filter(([key]) => SESSION_FIELDS.has(key));
    if (entries.length === 0) return this.current.session;
    const assignments = entries.map(([key]) => `${key} = ?`).join(', ');
    const values = entries.map(([, value]) => value);
    getDb()
      .prepare(`UPDATE game_sessions SET ${assignments}, updated_at = ? WHERE id = ?`)
      .run(...values, nowIso(), this.current.session.id);
    this.current.session = getDb()
      .prepare('SELECT * FROM game_sessions WHERE id = ?')
      .get(this.current.session.id);
    return this.current.session;
  }

  refreshLeaderboardSnapshot() {
    if (!this.current) return;
    const rows = getLeaderboard(this.current.session.id, 100);
    this.current.leaderboardSnapshot = new Map(rows.map((entry) => [entry.participantId, entry]));
  }

  enrichLeaderboard(rows) {
    if (!this.current) return rows;
    return rows.map((entry) => {
      const previous = this.current.leaderboardSnapshot.get(entry.participantId);
      return {
        ...entry,
        previousRank: previous?.rank ?? null,
        previousScore: previous?.totalScore ?? 0,
        scoreDelta: Math.max(0, entry.totalScore - (previous?.totalScore ?? 0))
      };
    });
  }

  getStats() {
    if (!this.current) {
      return {
        connectedParticipants: 0,
        registeredParticipants: 0,
        botParticipants: 0,
        submittedAnswers: 0,
        totalAnswers: 0,
        totalPoints: 0,
        currentQuestionNumber: 0,
        totalQuestions: 0
      };
    }
    const sessionId = this.current.session.id;
    const registered = getDb()
      .prepare(`
        SELECT COUNT(*) AS total,
               COALESCE(SUM(CASE WHEN is_bot = 1 THEN 1 ELSE 0 END), 0) AS bots
        FROM participants WHERE game_session_id = ?
      `)
      .get(sessionId);
    let totalAnswers = 0;
    for (const count of this.current.answeredCounts.values()) totalAnswers += count;
    const currentQuestion = this.currentQuestion();
    const submittedAnswers = currentQuestion
      ? this.current.answeredCounts.get(currentQuestion.id) ?? 0
      : 0;
    const points = getDb()
      .prepare('SELECT COALESCE(SUM(points), 0) AS total FROM scores WHERE game_session_id = ?')
      .get(sessionId);
    return {
      connectedParticipants: this.presence.onlineCount(sessionId),
      registeredParticipants: Number(registered.total || 0),
      botParticipants: Number(registered.bots || 0),
      submittedAnswers,
      totalAnswers,
      totalPoints: Number(points.total || 0),
      currentQuestionNumber:
        this.current.session.current_question_index >= 0
          ? this.current.session.current_question_index + 1
          : 0,
      totalQuestions: this.current.quiz.questions.length
    };
  }

  quizView() {
    const quiz = this.current.quiz;
    return {
      id: quiz.id,
      title: quiz.title,
      description: quiz.description,
      background: quiz.background,
      backgroundMedia: asMedia(quiz.backgroundMedia),
      questionCount: quiz.questions.length
    };
  }

  baseView(now = Date.now()) {
    const session = this.current.session;
    return {
      sessionId: session.id,
      state: session.state,
      status: session.status,
      paused: Boolean(session.paused),
      serverNow: now,
      eventName: config.eventName,
      quiz: this.quizView(),
      stats: this.getStats(),
      startedAt: session.started_at,
      endedAt: session.ended_at,
      currentQuestionIndex: session.current_question_index,
      joinLocked: session.state !== 'lobby' || session.status !== 'active',
      totalQuestions: this.current.quiz.questions.length
    };
  }

  questionView(question, state, { includeCorrect = false, now = Date.now() } = {}) {
    if (!question) return null;
    const session = this.current.session;
    const totalMs = question.timeLimit * 1000;
    let remainingMs;
    if (state === 'question' && !session.paused) {
      remainingMs = calculateRemainingMs(session.question_ends_at, now);
    } else if (state === 'question' && session.paused) {
      remainingMs = session.question_remaining_ms ?? totalMs;
    } else {
      remainingMs = 0;
    }
    const view = {
      id: question.id,
      number: question.position + 1,
      total: this.current.quiz.questions.length,
      text: question.text,
      timeLimit: question.timeLimit,
      startedAt: session.question_started_at,
      endsAt: state === 'question' && !session.paused ? session.question_ends_at : null,
      remainingMs,
      paused: Boolean(session.paused),
      options: optionList(question),
      media: asMedia(question.media),
      character: characterOf(question)
    };
    if (includeCorrect) view.correctOptionId = question.correctOptionId;
    return view;
  }

  distributionForCurrentQuestion() {
    if (!this.current) return null;
    const question = this.currentQuestion();
    if (!question) return null;
    const cached = this.current.distributions.get(question.id);
    if (cached) return cached;
    if (!DISTRIBUTION_STATES.has(this.current.session.state)) return null;
    return this.computeDistribution(question);
  }

  computeDistribution(question) {
    const rows = getDb()
      .prepare(`
        SELECT selected_option_id, COUNT(*) AS count
        FROM answers
        WHERE game_session_id = ? AND question_id = ?
        GROUP BY selected_option_id
      `)
      .all(this.current.session.id, question.id);
    const counts = new Map(rows.map((row) => [row.selected_option_id, Number(row.count)]));
    const total = rows.reduce((sum, row) => sum + Number(row.count), 0);
    const options = question.options
      .slice()
      .sort((a, b) => a.position - b.position)
      .map((option) => {
        const count = counts.get(option.id) ?? 0;
        return {
          id: option.id,
          position: option.position,
          text: option.text,
          count,
          percent: total === 0 ? 0 : Math.round((count / total) * 100)
        };
      });
    const distribution = { answeredCount: total, options };
    if (this.current) {
      this.current.distributions.set(question.id, distribution);
      this.current.answeredCounts.set(question.id, total);
    }
    return distribution;
  }

  leaderboardForView(limit = 10) {
    if (!this.current) return [];
    const rows = getLeaderboard(this.current.session.id, limit);
    return this.enrichLeaderboard(rows);
  }

  getAdminView() {
    if (!this.current) return this.idleView('admin');
    const now = Date.now();
    const state = this.current.session.state;
    const question = this.currentQuestion();
    return {
      ...this.baseView(now),
      role: 'admin',
      currentQuestion: this.questionView(question, state, { includeCorrect: true, now }),
      distribution: this.distributionForCurrentQuestion(),
      leaderboard: this.leaderboardForView(10),
      podium: state === 'final_results' ? this.leaderboardForView(3) : [],
      activity: this.activity.slice(0, 20),
      closeReason: null
    };
  }

  getScreenView() {
    if (!this.current) return this.idleView('screen');
    const now = Date.now();
    const state = this.current.session.state;
    const question = this.currentQuestion();
    const view = {
      ...this.baseView(now),
      role: 'screen',
      correctVisible: CORRECT_VISIBLE_STATES.has(state)
    };

    if (state === 'video' && question) {
      view.videoStage = {
        questionNumber: question.position + 1,
        media: asMedia(question.media),
        character: characterOf(question)
      };
    }
    if (QUESTION_STATES.has(state)) {
      view.currentQuestion = this.questionView(question, state, {
        includeCorrect: CORRECT_VISIBLE_STATES.has(state),
        now
      });
    }
    if (DISTRIBUTION_STATES.has(state)) view.distribution = this.distributionForCurrentQuestion();
    if (state === 'leaderboard' || state === 'final_results') {
      view.leaderboard = this.leaderboardForView(10);
    }
    if (state === 'final_results') {
      view.podium = this.leaderboardForView(3);
    }
    return view;
  }

  getPlayerView() {
    if (!this.current) return this.idleView('player');
    const now = Date.now();
    const state = this.current.session.state;
    const question = this.currentQuestion();
    const view = {
      ...this.baseView(now),
      role: 'player',
      correctVisible: CORRECT_VISIBLE_STATES.has(state)
    };
    if (QUESTION_STATES.has(state)) {
      view.currentQuestion = this.questionView(question, state, {
        includeCorrect: CORRECT_VISIBLE_STATES.has(state),
        now
      });
    }
    if (state === 'answer_reveal') view.distribution = this.distributionForCurrentQuestion();
    if (state === 'leaderboard' || state === 'final_results') {
      view.leaderboard = this.leaderboardForView(10);
    }
    if (state === 'final_results') view.podium = this.leaderboardForView(3);
    return view;
  }

  getPublicView() {
    if (!this.current) return this.idleView('public');
    return {
      ...this.baseView(Date.now()),
      role: 'public'
    };
  }

  idleView(role = 'admin') {
    return {
      sessionId: null,
      state: 'idle',
      status: 'idle',
      paused: false,
      serverNow: Date.now(),
      eventName: config.eventName,
      quiz: null,
      role,
      joinLocked: true,
      totalQuestions: 0,
      stats: {
        connectedParticipants: 0,
        registeredParticipants: 0,
        botParticipants: 0,
        submittedAnswers: 0,
        totalAnswers: 0,
        totalPoints: 0,
        currentQuestionNumber: 0,
        totalQuestions: 0
      }
    };
  }

  broadcastState(reason = 'state') {
    if (!this.io || !this.current) return;
    const now = Date.now();
    try {
      const adminView = this.getAdminView();
      const screenView = this.getScreenView();
      const playerView = this.getPlayerView();
      const publicView = this.getPublicView();
      this.ns.admin?.to('admins').emit('game:state', adminView);
      this.ns.screen?.to('screens').emit('game:state', screenView);
      this.ns.play?.to(this.playerRoom(this.current.session.id)).emit('game:state', playerView);
      this.ns.play?.to('waiting').emit('public:state', publicView);
      if (reason !== 'stats') {
        logger.info('Игрово състояние.', {
          sessionId: this.current.session.id,
          state: this.current.session.state,
          reason
        });
      }
    } catch (error) {
      logger.error('Грешка при излъчване на състоянието.', error);
    }
  }

  scheduleStatsBroadcast(delay = 500) {
    if (this.statsTimer) return;
    this.statsTimer = setTimeout(() => {
      this.statsTimer = null;
      this.publishStats();
    }, delay);
    this.statsTimer.unref?.();
  }

  publishStats() {
    if (!this.current || !this.io) return;
    try {
      const stats = this.getStats();
      const serverNow = Date.now();
      this.ns.admin?.to('admins').emit('stats:update', {
        sessionId: this.current.session.id,
        stats,
        leaderboard: this.leaderboardForView(10),
        serverNow
      });
      this.ns.screen?.to('screens').emit('stats:update', {
        sessionId: this.current.session.id,
        stats,
        serverNow
      });
      this.ns.play?.to(this.playerRoom(this.current.session.id)).emit('play:stats', {
        sessionId: this.current.session.id,
        stats,
        serverNow
      });
    } catch (error) {
      logger.error('Грешка при обновяване на статистиката.', error);
    }
  }

  recordActivity({ nickname, isBot = false, responseMs, questionNumber }) {
    const item = {
      nickname,
      isBot,
      responseMs,
      questionNumber,
      at: nowIso()
    };
    this.activity.unshift(item);
    if (this.activity.length > 20) this.activity.length = 20;
    this.ns.admin?.to('admins').emit('admin:activity', item);
  }

  onPresenceChanged() {
    this.scheduleStatsBroadcast(350);
  }

  requireCurrent() {
    if (!this.current) throw new AppError(409, 'NO_SESSION', 'Няма отворена игра. Отворете лоби първо.');
    return this.current;
  }

  requireState(allowed, message) {
    this.requireCurrent();
    const state = this.current.session.state;
    if (!allowed.includes(state)) {
      throw conflict(message || `Действието не е възможно в състояние „${state}“.`, 'INVALID_STATE');
    }
  }

  // ---------------------------------------------------------------- participants

  joinParticipant({ nickname, token }) {
    if (token) {
      const participant = this.resolveParticipantToken(token);
      return {
        participant: this.participantApi(participant),
        token,
        reconnected: true
      };
    }
    this.requireCurrent();
    if (this.current.session.status !== 'active' || this.current.session.state !== 'lobby') {
      throw conflict('Присъединяването е затворено. Изчакайте домакина.', 'JOIN_CLOSED');
    }
    const normalized = normalizeNickname(nickname);
    const count = getDb()
      .prepare('SELECT COUNT(*) AS count FROM participants WHERE game_session_id = ?')
      .get(this.current.session.id);
    if (Number(count.count) >= config.maxParticipantsPerSession) {
      throw conflict('Достигнат е максималният брой участници.', 'SESSION_FULL');
    }

    const sessionId = this.current.session.id;
    const now = nowIso();
    const tokenValue = createOpaqueToken(32);
    const tokenHash = hashToken(tokenValue);
    const baseDisplay = normalized.nickname.slice(0, 21).trimEnd();
    const baseKey = normalized.key.slice(0, 21);

    const created = getDb().transaction(() => {
      let candidateDisplay = baseDisplay;
      let candidateKey = baseKey;
      let suffix = 1;
      const exists = getDb().prepare(
        'SELECT 1 FROM participants WHERE game_session_id = ? AND nickname_key = ?'
      );
      while (exists.get(sessionId, candidateKey)) {
        suffix += 1;
        if (suffix > 999) {
          throw conflict('Твърде много участници с подобен прякор. Изберете друг.', 'NICKNAME_TAKEN');
        }
        candidateDisplay = `${baseDisplay.slice(0, 24 - String(suffix).length - 1).trimEnd()} ${suffix}`;
        candidateKey = candidateDisplay.toLocaleLowerCase('bg-BG');
      }
      const result = getDb()
        .prepare(`
          INSERT INTO participants
            (game_session_id, nickname, nickname_key, token_hash, is_bot, joined_at, last_seen_at)
          VALUES (?, ?, ?, ?, 0, ?, ?)
        `)
        .run(sessionId, candidateDisplay, candidateKey, tokenHash, now, now);
      return getDb()
        .prepare('SELECT * FROM participants WHERE id = ?')
        .get(Number(result.lastInsertRowid));
    })();

    this.scheduleStatsBroadcast(100);
    logger.info('Нов участник в лобито.', {
      sessionId,
      participantId: created.id,
      nickname: created.nickname
    });
    return {
      participant: this.participantApi(created),
      token: tokenValue,
      reconnected: false
    };
  }

  participantApi(participant) {
    return {
      id: participant.id,
      sessionId: participant.game_session_id,
      nickname: participant.nickname,
      isBot: Boolean(participant.is_bot),
      joinedAt: participant.joined_at
    };
  }

  resolveParticipantToken(token) {
    if (!token || typeof token !== 'string') {
      throw unauthorized('Липсва валиден участнически токен.', 'PARTICIPANT_TOKEN_REQUIRED');
    }
    const tokenHash = hashToken(token);
    const participant = getDb().prepare('SELECT * FROM participants WHERE token_hash = ?').get(tokenHash);
    if (!participant) {
      throw unauthorized('Участническият токен е невалиден.', 'INVALID_PARTICIPANT_TOKEN');
    }
    if (!this.current || participant.game_session_id !== this.current.session.id) {
      throw conflict('Тази игра е приключила или е заменена с нова.', 'SESSION_CHANGED');
    }
    getDb()
      .prepare('UPDATE participants SET last_seen_at = ? WHERE id = ?')
      .run(nowIso(), participant.id);
    return participant;
  }

  participantById(participantId) {
    return getDb().prepare('SELECT * FROM participants WHERE id = ?').get(participantId);
  }

  getPlayerSync(participant) {
    const state = this.getPlayerView();
    const sync = {
      participant: this.participantApi(participant),
      state,
      myAnswer: null,
      finalResult: null
    };
    if (!this.current) return sync;
    const question = this.currentQuestion();
    if (question) {
      const answer = getDb()
        .prepare(`
          SELECT a.selected_option_id, a.is_correct, a.response_ms,
                 COALESCE(s.points, 0) AS points
          FROM answers a
          LEFT JOIN scores s
            ON s.participant_id = a.participant_id AND s.question_id = a.question_id
          WHERE a.participant_id = ? AND a.question_id = ?
        `)
        .get(participant.id, question.id);
      if (answer) {
        const revealed = CORRECT_VISIBLE_STATES.has(this.current.session.state);
        sync.myAnswer = {
          questionId: question.id,
          selectedOptionId: answer.selected_option_id,
          answered: true,
          ...(revealed
            ? {
                isCorrect: Boolean(answer.is_correct),
                points: Number(answer.points || 0),
                responseMs: answer.response_ms
              }
            : {})
        };
      }
    }
    if (this.current.session.state === 'final_results' || this.current.session.status === 'completed') {
      sync.finalResult = getLeaderboardEntry(this.current.session.id, participant.id);
    }
    return sync;
  }

  submitAnswer(participant, payload) {
    this.requireCurrent();
    if (
      !participant ||
      participant.game_session_id !== this.current.session.id ||
      !this.presence.isConnected(participant.id)
    ) {
      throw unauthorized('Участникът не е свързан към текущата игра.', 'PARTICIPANT_NOT_ATTACHED');
    }
    if (this.current.session.state !== 'question') {
      throw conflict('Въпросът вече е затворен.', 'QUESTION_CLOSED');
    }
    if (this.current.session.paused) {
      throw conflict('Играта е на пауза.', 'GAME_PAUSED');
    }
    const questionId = Number(payload?.questionId);
    const optionId = Number(payload?.optionId);
    if (!Number.isSafeInteger(questionId) || !Number.isSafeInteger(optionId)) {
      throw badRequest('Невалиден отговор.', 'INVALID_ANSWER');
    }
    const question = this.currentQuestion();
    if (!question || question.id !== questionId) {
      throw conflict('Този въпрос вече не е активен.', 'QUESTION_CHANGED');
    }
    const option = question.options.find((item) => item.id === optionId);
    if (!option) {
      throw badRequest('Избраният отговор не принадлежи на този въпрос.', 'INVALID_OPTION');
    }
    const now = Date.now();
    const endsAt = Number(this.current.session.question_ends_at);
    if (!Number.isFinite(endsAt) || now >= endsAt) {
      this.closeQuestion({ reason: 'timeout_race', internal: true });
      throw conflict('Времето за отговор изтече.', 'QUESTION_CLOSED');
    }

    const existing = getDb()
      .prepare('SELECT selected_option_id FROM answers WHERE participant_id = ? AND question_id = ?')
      .get(participant.id, questionId);
    if (existing) {
      return {
        ok: true,
        alreadyAnswered: true,
        optionId: existing.selected_option_id
      };
    }

    const isCorrect = option.id === question.correctOptionId;
    const totalMs = question.timeLimit * 1000;
    const remainingMs = calculateRemainingMs(endsAt, now);
    const responseMs = calculateResponseMs({
      startedAt: this.current.session.question_started_at,
      endsAt,
      totalMs,
      now
    });
    const points = calculatePoints({ isCorrect, remainingMs, totalMs });
    const createdAt = nowIso();

    try {
      getDb().transaction(() => {
        getDb()
          .prepare(`
            INSERT INTO answers
              (game_session_id, question_id, participant_id, selected_option_id,
               is_correct, response_ms, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            this.current.session.id,
            questionId,
            participant.id,
            option.id,
            isCorrect ? 1 : 0,
            responseMs,
            createdAt
          );
        getDb()
          .prepare(`
            INSERT INTO scores
              (game_session_id, participant_id, question_id, points, response_ms, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
          `)
          .run(this.current.session.id, participant.id, questionId, points, responseMs, createdAt);
      })();
    } catch (error) {
      if (String(error.code || '').startsWith('SQLITE_CONSTRAINT')) {
        const duplicate = getDb()
          .prepare('SELECT selected_option_id FROM answers WHERE participant_id = ? AND question_id = ?')
          .get(participant.id, questionId);
        if (duplicate) {
          return { ok: true, alreadyAnswered: true, optionId: duplicate.selected_option_id };
        }
      }
      throw error;
    }

    const previous = this.current.answeredCounts.get(questionId) ?? 0;
    this.current.answeredCounts.set(questionId, previous + 1);
    this.recordActivity({
      nickname: participant.nickname,
      isBot: Boolean(participant.is_bot),
      responseMs,
      questionNumber: question.position + 1
    });
    this.scheduleStatsBroadcast(450);
    return { ok: true, answered: true, optionId: option.id };
  }

  // ---------------------------------------------------------------- test mode bots

  clearBotTimers() {
    for (const entry of this.botTimers) clearTimeout(entry.timer);
    this.botTimers.clear();
  }

  scheduleBotAnswers(question) {
    this.clearBotTimers();
    if (!config.testMode || !this.current || !question) return;
    if (!this.current.botIds?.length) return;
    if (this.current.session.state !== 'question' || this.current.session.paused) return;
    const endsAt = Number(this.current.session.question_ends_at);
    const remaining = Math.max(0, endsAt - Date.now());
    if (remaining < 300) return;
    const windowMs = Math.max(250, remaining - 180);
    for (const botId of this.current.botIds) {
      if (this.current.answeredCounts.has(question.id)) {
        const already = getDb()
          .prepare('SELECT 1 FROM answers WHERE participant_id = ? AND question_id = ?')
          .get(botId, question.id);
        if (already) continue;
      }
      const fraction = 0.1 + Math.random() * 0.72;
      const delay = Math.max(180, Math.min(windowMs, Math.round(windowMs * fraction)));
      const timer = setTimeout(() => {
        this.botTimers.delete(entry);
        this.answerAsBot(botId, question.id);
      }, delay);
      timer.unref?.();
      const entry = { timer, botId, questionId: question.id };
      this.botTimers.add(entry);
    }
  }

  answerAsBot(participantId, questionId) {
    if (!config.testMode || !this.current) return;
    if (this.current.session.state !== 'question' || this.current.session.paused) return;
    const question = this.currentQuestion();
    if (!question || question.id !== questionId) return;
    const endsAt = Number(this.current.session.question_ends_at);
    const now = Date.now();
    if (!Number.isFinite(endsAt) || now >= endsAt) return;
    const bot = getDb()
      .prepare('SELECT * FROM participants WHERE id = ? AND is_bot = 1 AND game_session_id = ?')
      .get(participantId, this.current.session.id);
    if (!bot) return;
    const existing = getDb()
      .prepare('SELECT 1 FROM answers WHERE participant_id = ? AND question_id = ?')
      .get(participantId, questionId);
    if (existing) return;

    const wrongOptions = question.options.filter((option) => option.id !== question.correctOptionId);
    const chooseCorrect = Math.random() < 0.62;
    const optionId = chooseCorrect
      ? question.correctOptionId
      : wrongOptions[Math.floor(Math.random() * wrongOptions.length)]?.id;
    if (!optionId) return;
    const isCorrect = optionId === question.correctOptionId;
    const totalMs = question.timeLimit * 1000;
    const remainingMs = calculateRemainingMs(endsAt, now);
    const responseMs = calculateResponseMs({
      startedAt: this.current.session.question_started_at,
      endsAt,
      totalMs,
      now
    });
    const points = calculatePoints({ isCorrect, remainingMs, totalMs });
    const createdAt = nowIso();
    try {
      getDb().transaction(() => {
        getDb()
          .prepare(`
            INSERT INTO answers
              (game_session_id, question_id, participant_id, selected_option_id,
               is_correct, response_ms, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `)
          .run(this.current.session.id, questionId, participantId, optionId, isCorrect ? 1 : 0, responseMs, createdAt);
        getDb()
          .prepare(`
            INSERT INTO scores
              (game_session_id, participant_id, question_id, points, response_ms, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
          `)
          .run(this.current.session.id, participantId, questionId, points, responseMs, createdAt);
      })();
    } catch (error) {
      if (!String(error.code || '').startsWith('SQLITE_CONSTRAINT')) {
        logger.error('Тестов бот не успя да отговори.', error);
      }
      return;
    }
    const previous = this.current.answeredCounts.get(questionId) ?? 0;
    this.current.answeredCounts.set(questionId, previous + 1);
    this.recordActivity({
      nickname: bot.nickname,
      isBot: true,
      responseMs,
      questionNumber: question.position + 1
    });
    this.scheduleStatsBroadcast(350);
  }

  simulateBots(count = 40) {
    if (!config.testMode) {
      throw forbidden('Тестовият режим е изключен. Задайте TEST_MODE=1 в .env.', 'TEST_MODE_DISABLED');
    }
    this.requireCurrent();
    if (this.current.session.status !== 'active') {
      throw conflict('Играта е приключила.', 'GAME_FINISHED');
    }
    if (!['lobby', 'intro', 'video', 'question'].includes(this.current.session.state)) {
      throw conflict('Тестови участници могат да се добавят само в лоби или по време на въпрос.', 'INVALID_STATE');
    }
    const requested = Math.max(1, Math.min(200, Number(count) || 40));
    const currentCount = getDb()
      .prepare('SELECT COUNT(*) AS count FROM participants WHERE game_session_id = ?')
      .get(this.current.session.id).count;
    const available = Math.max(0, config.maxParticipantsPerSession - Number(currentCount));
    const toAdd = Math.min(requested, available);
    if (toAdd === 0) throw conflict('Достигнат е максималният брой участници.', 'SESSION_FULL');

    const now = nowIso();
    const added = [];
    getDb().transaction(() => {
      const existing = new Set(
        getDb()
          .prepare('SELECT nickname_key FROM participants WHERE game_session_id = ?')
          .all(this.current.session.id)
          .map((row) => row.nickname_key)
      );
      let number = 1;
      while (added.length < toAdd) {
        const nickname = `Тест ${String(number).padStart(2, '0')}`;
        const key = nickname.toLocaleLowerCase('bg-BG');
        number += 1;
        if (existing.has(key)) continue;
        const result = getDb()
          .prepare(`
            INSERT INTO participants
              (game_session_id, nickname, nickname_key, token_hash, is_bot, joined_at, last_seen_at)
            VALUES (?, ?, ?, NULL, 1, ?, ?)
          `)
          .run(this.current.session.id, nickname, key, now, now);
        existing.add(key);
        added.push(Number(result.lastInsertRowid));
      }
    })();
    this.current.botIds = [...(this.current.botIds || []), ...added];
    if (this.current.session.state === 'question' && !this.current.session.paused) {
      this.scheduleBotAnswers(this.currentQuestion());
    }
    logger.info('Добавени тестови участници.', {
      sessionId: this.current.session.id,
      count: added.length
    });
    this.scheduleStatsBroadcast(100);
    this.broadcastState('test_bots');
    return { added: added.length, totalBots: this.current.botIds.length };
  }

  // ---------------------------------------------------------------- transitions

  openLobby(quizId) {
    if (this.current?.session.status === 'active') {
      throw conflict('Вече има активна игра. Спрете я или я нулирайте.', 'SESSION_ACTIVE');
    }
    const quiz = getQuizForGame(Number(quizId));
    const previous = this.current;
    if (previous) {
      this.ns.play
        ?.to(this.playerRoom(previous.session.id))
        .emit('participant:session-ended', {
          message: 'Тази игра приключи. Домакинът отваря ново лоби.'
        });
      this.ns.play?.in(this.playerRoom(previous.session.id)).socketsLeave(this.playerRoom(previous.session.id));
      this.presence.clearSession(previous.session.id);
    }
    this.clearQuestionTimer();
    this.clearBotTimers();
    if (this.statsTimer) {
      clearTimeout(this.statsTimer);
      this.statsTimer = null;
    }
    this.current = null;
    this.activity = [];

    const now = nowIso();
    const result = getDb()
      .prepare(`
        INSERT INTO game_sessions
          (quiz_id, state, status, current_question_index, paused, created_at, updated_at)
        VALUES (?, 'lobby', 'active', -1, 0, ?, ?)
      `)
      .run(quiz.id, now, now);
    this.loadSession(Number(result.lastInsertRowid));
    logger.info('Отворено е лоби.', { sessionId: this.current.session.id, quizId: quiz.id });
    this.broadcastState('open_lobby');
    return this.getAdminView();
  }

  startQuiz() {
    this.requireState(['lobby'], 'Играта вече е стартирана.');
    this.updateSession({ state: 'intro', started_at: nowIso() });
    this.broadcastState('start_quiz');
    return this.getAdminView();
  }

  nextStage() {
    this.requireCurrent();
    const state = this.current.session.state;
    switch (state) {
      case 'lobby':
        throw conflict('Натиснете „Старт на играта“, за да покажете интрото.', 'INVALID_STATE');
      case 'intro':
        this.advanceToQuestion(0);
        break;
      case 'video':
        this.beginQuestionTimer();
        break;
      case 'question':
        this.closeQuestion({ reason: 'manual' });
        break;
      case 'question_closed':
        this.revealAnswer();
        break;
      case 'answer_reveal':
        this.showLeaderboard();
        break;
      case 'leaderboard':
        this.advanceToQuestion(this.current.session.current_question_index + 1);
        break;
      case 'final_results':
        throw conflict('Играта е приключила.', 'GAME_FINISHED');
      default:
        throw conflict('Невалидно състояние на играта.', 'INVALID_STATE');
    }
    return this.getAdminView();
  }

  advanceToQuestion(index) {
    this.requireCurrent();
    if (index < 0) throw conflict('Невалиден въпрос.', 'INVALID_QUESTION');
    if (index >= this.current.quiz.questions.length) {
      this.finishQuiz('all_questions');
      return;
    }
    const question = this.current.quiz.questions[index];
    this.clearQuestionTimer();
    this.clearBotTimers();
    this.updateSession({
      current_question_index: index,
      state: 'video',
      paused: 0,
      question_started_at: null,
      question_ends_at: null,
      question_remaining_ms: null
    });
    this.refreshLeaderboardSnapshot();
    if (question.media && (question.media.kind === 'video' || question.media.kind === 'audio')) {
      logger.info('Представяне на медия към въпрос.', {
        sessionId: this.current.session.id,
        questionId: question.id,
        kind: question.media.kind
      });
      this.broadcastState('video_stage');
      return;
    }
    this.beginQuestionTimer();
  }

  beginQuestionTimer() {
    this.requireCurrent();
    if (this.current.session.state !== 'video' && this.current.session.state !== 'intro') {
      // При директно започване след intro сме подготвили индекса.
    }
    const question = this.currentQuestion();
    if (!question) throw conflict('Няма избран въпрос.', 'INVALID_QUESTION');
    const totalMs = question.timeLimit * 1000;
    const endsAt = Date.now() + totalMs;
    this.updateSession({
      state: 'question',
      paused: 0,
      question_started_at: Date.now(),
      question_ends_at: endsAt,
      question_remaining_ms: totalMs
    });
    this.refreshLeaderboardSnapshot();
    this.scheduleQuestionTimer(endsAt);
    this.scheduleBotAnswers(question);
    this.broadcastState('question_start');
  }

  scheduleQuestionTimer(endsAt) {
    this.clearQuestionTimer();
    const delay = Math.max(0, Number(endsAt) - Date.now()) + 15;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.handleQuestionTimeout(endsAt);
    }, delay);
    this.timer.unref?.();
  }

  handleQuestionTimeout(expectedEndsAt) {
    if (this.closed) return;
    if (!this.current || this.current.session.state !== 'question' || this.current.session.paused) return;
    const endsAt = Number(this.current.session.question_ends_at);
    if (Number.isFinite(endsAt) && endsAt > Date.now() + 20) {
      this.scheduleQuestionTimer(endsAt);
      return;
    }
    try {
      this.closeQuestion({ reason: 'timeout', internal: true });
    } catch (error) {
      logger.error('Автоматичното затваряне на въпроса се провали.', error);
    }
  }

  clearQuestionTimer() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  pauseQuestion() {
    this.requireState(['question'], 'Пауза е възможна само по време на въпрос.');
    if (this.current.session.paused) return this.getAdminView();
    const now = Date.now();
    const endsAt = Number(this.current.session.question_ends_at);
    const remaining = Math.max(0, endsAt - now);
    if (remaining <= 0) {
      this.closeQuestion({ reason: 'timeout', internal: true });
      return this.getAdminView();
    }
    this.clearQuestionTimer();
    this.clearBotTimers();
    this.updateSession({
      paused: 1,
      question_remaining_ms: remaining,
      question_ends_at: null
    });
    this.broadcastState('pause');
    return this.getAdminView();
  }

  resumeQuestion() {
    this.requireState(['question'], 'Няма въпрос за подновяване.');
    if (!this.current.session.paused) return this.getAdminView();
    const remaining = Number(this.current.session.question_remaining_ms);
    if (!Number.isFinite(remaining) || remaining <= 0) {
      this.closeQuestion({ reason: 'timeout', internal: true });
      return this.getAdminView();
    }
    const endsAt = Date.now() + remaining;
    this.updateSession({
      paused: 0,
      question_ends_at: endsAt,
      question_remaining_ms: remaining
    });
    this.scheduleQuestionTimer(endsAt);
    this.scheduleBotAnswers(this.currentQuestion());
    this.broadcastState('resume');
    return this.getAdminView();
  }

  closeQuestion({ reason = 'manual', internal = false, silent = false } = {}) {
    if (!this.current) {
      if (internal) return;
      throw new AppError(409, 'NO_SESSION', 'Няма активна игра.');
    }
    if (this.current.session.state !== 'question') {
      if (internal) return;
      throw conflict('Въпросът вече е затворен.', 'QUESTION_CLOSED');
    }
    this.clearQuestionTimer();
    this.clearBotTimers();
    const question = this.currentQuestion();
    if (question) this.computeDistribution(question);
    this.updateSession({
      state: 'question_closed',
      paused: 0,
      question_ends_at: Date.now(),
      question_remaining_ms: 0
    });
    if (!silent) {
      logger.info('Въпросът е затворен.', {
        sessionId: this.current.session.id,
        questionId: question?.id,
        reason
      });
      this.broadcastState('question_closed');
    }
    return this.getAdminView();
  }

  revealAnswer() {
    this.requireState(['question_closed'], 'Верният отговор вече е показан.');
    const question = this.currentQuestion();
    if (question) this.computeDistribution(question);
    this.updateSession({ state: 'answer_reveal' });
    this.broadcastState('answer_reveal');
    this.emitPersonalQuestionResults(question);
    return this.getAdminView();
  }

  showLeaderboard() {
    this.requireState(['answer_reveal'], 'Класирането не е на този етап.');
    this.updateSession({ state: 'leaderboard' });
    this.broadcastState('leaderboard');
    return this.getAdminView();
  }

  finishQuiz(reason = 'manual') {
    if (!this.current) throw new AppError(409, 'NO_SESSION', 'Няма активна игра.');
    this.clearQuestionTimer();
    this.clearBotTimers();
    if (this.statsTimer) {
      clearTimeout(this.statsTimer);
      this.statsTimer = null;
    }
    this.updateSession({
      state: 'final_results',
      status: 'completed',
      paused: 0,
      ended_at: nowIso(),
      question_ends_at: null
    });
    logger.info('Играта приключи.', { sessionId: this.current.session.id, reason });
    this.broadcastState('final_results');
    this.emitFinalResults();
    return this.getAdminView();
  }

  stopQuiz() {
    this.requireCurrent();
    if (this.current.session.state === 'final_results') return this.getAdminView();
    return this.finishQuiz('stopped_by_admin');
  }

  emitPersonalQuestionResults(question) {
    if (!question || !this.ns.play) return;
    const results = getScoreMapForQuestion(this.current.session.id, question.id);
    let emitted = 0;
    for (const [participantId, result] of results) {
      this.ns.play.to(this.playerTarget(participantId)).emit('participant:question-result', {
        questionId: question.id,
        selectedOptionId: result.selectedOptionId,
        correctOptionId: question.correctOptionId,
        isCorrect: result.isCorrect,
        points: result.points,
        responseMs: result.responseMs,
        serverNow: Date.now()
      });
      emitted += 1;
    }
    logger.debug('Изпратени персонални резултати.', { count: emitted, questionId: question.id });
  }

  emitFinalResults() {
    if (!this.ns.play) return;
    const results = getAllResults(this.current.session.id);
    for (const result of results) {
      this.ns.play.to(this.playerTarget(result.participantId)).emit('participant:final', {
        ...result,
        serverNow: Date.now()
      });
    }
    logger.info('Изпратени финални резултати.', { count: results.length });
  }

  resetSession(confirmation) {
    this.requireCurrent();
    if (String(confirmation ?? '').trim().toUpperCase() !== 'НУЛИРАЙ') {
      throw conflict('За нулиране въведете думата НУЛИРАЙ.', 'RESET_CONFIRMATION_REQUIRED');
    }
    const sessionId = this.current.session.id;
    const room = this.playerRoom(sessionId);
    this.clearQuestionTimer();
    this.clearBotTimers();
    if (this.statsTimer) {
      clearTimeout(this.statsTimer);
      this.statsTimer = null;
    }
    this.ns.play?.to(room).emit('participant:invalidated', {
      message: 'Играта беше нулирана от домакина. Въведете прякора си отново.'
    });
    this.ns.play?.in(room).socketsLeave(room);
    this.presence.clearSession(sessionId);

    getDb().transaction(() => {
      getDb().prepare('DELETE FROM answers WHERE game_session_id = ?').run(sessionId);
      getDb().prepare('DELETE FROM scores WHERE game_session_id = ?').run(sessionId);
      getDb().prepare('DELETE FROM participants WHERE game_session_id = ?').run(sessionId);
      getDb()
        .prepare(`
          UPDATE game_sessions
          SET state = 'lobby', status = 'active', current_question_index = -1,
              paused = 0, question_started_at = NULL, question_ends_at = NULL,
              question_remaining_ms = NULL, started_at = NULL, ended_at = NULL, updated_at = ?
          WHERE id = ?
        `)
        .run(nowIso(), sessionId);
    })();
    this.activity = [];
    this.loadSession(sessionId);
    logger.warn('Играта беше нулирана с изрично потвърждение.', { sessionId });
    this.broadcastState('reset');
    return this.getAdminView();
  }

  getMediaManifest() {
    if (!this.current) return [];
    const media = new Map();
    const add = (item) => {
      if (item?.url && !media.has(item.url)) {
        media.set(item.url, { url: item.url, kind: item.kind, mimeType: item.mimeType });
      }
    };
    add(asMedia(this.current.quiz.backgroundMedia));
    for (const question of this.current.quiz.questions) {
      add(asMedia(question.media));
      add(asMedia(question.characterMedia));
    }
    return [...media.values()];
  }

  getCurrentSessionInfo() {
    if (!this.current) return null;
    return {
      sessionId: this.current.session.id,
      state: this.current.session.state,
      status: this.current.session.status,
      quizId: this.current.quiz.id,
      quizTitle: this.current.quiz.title,
      currentQuestionIndex: this.current.session.current_question_index,
      totalQuestions: this.current.quiz.questions.length,
      paused: Boolean(this.current.session.paused)
    };
  }

  getSessionResults(sessionId) {
    const session = getDb()
      .prepare(`
        SELECT gs.*, q.title AS quiz_title, q.description AS quiz_description
        FROM game_sessions gs JOIN quizzes q ON q.id = gs.quiz_id
        WHERE gs.id = ?
      `)
      .get(sessionId);
    if (!session) throw notFound('Игралната сесия не е намерена.', 'SESSION_NOT_FOUND');
    const results = getAllResults(sessionId);
    return {
      id: session.id,
      quizId: session.quiz_id,
      quizTitle: session.quiz_title,
      state: session.state,
      status: session.status,
      createdAt: session.created_at,
      startedAt: session.started_at,
      endedAt: session.ended_at,
      participants: results,
      top3: results.slice(0, 3)
    };
  }

  onQuizDeleted(quizId) {
    if (!this.current || this.current.quiz.id !== quizId) return;
    const sessionId = this.current.session.id;
    this.clearQuestionTimer();
    this.clearBotTimers();
    this.presence.clearSession(sessionId);
    this.current = null;
    this.activity = [];
    if (!this.io) return;
    try {
      this.ns.admin?.to('admins').emit('game:state', this.getAdminView());
      this.ns.screen?.to('screens').emit('game:state', this.getScreenView());
      this.ns.play?.to(`session:${sessionId}:players`).emit('game:state', this.idleView('player'));
      this.ns.play?.to('waiting').emit('public:state', this.getPublicView());
      logger.info('Текущата игра беше изчистена, защото викторината е изтрита.', { quizId, sessionId });
    } catch (error) {
      logger.error('Неуспешно излъчване след изтриване на викторина.', error);
    }
  }

  listSessions(limit = 20) {
    const rows = getDb()
      .prepare(`
        SELECT gs.id, gs.state, gs.status, gs.created_at, gs.started_at, gs.ended_at,
               q.title AS quiz_title,
               (SELECT COUNT(*) FROM participants p WHERE p.game_session_id = gs.id) AS participants,
               (SELECT COUNT(*) FROM answers a WHERE a.game_session_id = gs.id) AS answers
        FROM game_sessions gs JOIN quizzes q ON q.id = gs.quiz_id
        ORDER BY gs.created_at DESC, gs.id DESC
        LIMIT ?
      `)
      .all(Math.max(1, Math.min(100, limit)));
    return rows.map((row) => ({
      id: row.id,
      state: row.state,
      status: row.status,
      quizTitle: row.quiz_title,
      participants: Number(row.participants || 0),
      answers: Number(row.answers || 0),
      createdAt: row.created_at,
      startedAt: row.started_at,
      endedAt: row.ended_at
    }));
  }

  getJoinState() {
    if (!this.current) {
      return {
        open: false,
        reason: 'NO_SESSION',
        message: 'Лобито още не е отворено.',
        sessionId: null,
        state: 'idle',
        quizTitle: null
      };
    }
    const open =
      this.current.session.status === 'active' && this.current.session.state === 'lobby';
    return {
      open,
      reason: open ? null : 'JOIN_CLOSED',
      message: open
        ? 'Лобито е отворено.'
        : 'Присъединяването е затворено. Изчакайте домакина.',
      sessionId: this.current.session.id,
      state: this.current.session.state,
      quizTitle: this.current.quiz.title,
      participants: this.getStats().registeredParticipants
    };
  }

  shutdown() {
    this.closed = true;
    this.clearQuestionTimer();
    this.clearBotTimers();
    if (this.statsTimer) {
      clearTimeout(this.statsTimer);
      this.statsTimer = null;
    }
  }
}
