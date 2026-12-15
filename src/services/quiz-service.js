import { getDb } from '../db/index.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { validateQuestionInput, validateQuizInput } from '../lib/validate.js';
import { mediaToApi, requireMedia } from './media-service.js';

function nowIso() {
  return new Date().toISOString();
}

function getQuizRow(quizId) {
  const row = getDb().prepare('SELECT * FROM quizzes WHERE id = ?').get(quizId);
  if (!row) throw notFound('Викторината не е намерена.', 'QUIZ_NOT_FOUND');
  return row;
}

function activeSessionForQuiz(quizId) {
  return getDb()
    .prepare("SELECT id, state FROM game_sessions WHERE quiz_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1")
    .get(quizId);
}

export function assertQuizMutable(quizId) {
  const active = activeSessionForQuiz(quizId);
  if (active) {
    throw conflict(
      'Викторината участва в активна игра. Спрете я, преди да редактирате въпросите.',
      'QUIZ_IS_LIVE'
    );
  }
}

function loadMediaMap(ids) {
  const unique = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  if (unique.length === 0) return new Map();
  const placeholders = unique.map(() => '?').join(',');
  const rows = getDb().prepare(`SELECT * FROM media_files WHERE id IN (${placeholders})`).all(...unique);
  const map = new Map();
  for (const row of rows) map.set(row.id, mediaToApi(row));
  return map;
}

function buildQuiz(row, questionRows = [], optionRows = []) {
  const mediaIds = [row.background_media_id];
  for (const question of questionRows) {
    mediaIds.push(question.media_id, question.character_media_id);
  }
  const media = loadMediaMap(mediaIds);

  const optionsByQuestion = new Map();
  for (const option of optionRows) {
    let list = optionsByQuestion.get(option.question_id);
    if (!list) {
      list = [];
      optionsByQuestion.set(option.question_id, list);
    }
    list.push(option);
  }

  return {
    id: row.id,
    title: row.title,
    description: row.description,
    background: row.background,
    backgroundMediaId: row.background_media_id ?? null,
    backgroundMedia: row.background_media_id ? media.get(row.background_media_id) ?? null : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    questions: questionRows.map((question) => {
      const options = (optionsByQuestion.get(question.id) ?? []).map((option) => ({
        id: option.id,
        position: option.position,
        text: option.text
      }));
      const correctOption = (optionsByQuestion.get(question.id) ?? []).find((option) => option.is_correct === 1);
      const correctOptionId = correctOption?.id ?? null;
      return {
        id: question.id,
        quizId: question.quiz_id,
        position: question.position,
        text: question.text,
        timeLimit: question.time_limit,
        characterType: question.character_type,
        characterName: question.character_name,
        characterMediaId: question.character_media_id ?? null,
        characterMedia: question.character_media_id ? media.get(question.character_media_id) ?? null : null,
        mediaId: question.media_id ?? null,
        media: question.media_id ? media.get(question.media_id) ?? null : null,
        options,
        correctOptionId,
        correctIndex: options.findIndex((option) => option.id === correctOptionId)
      };
    })
  };
}

export function listQuizzes() {
  const rows = getDb()
    .prepare(`
      SELECT q.*,
        (SELECT COUNT(*) FROM questions qu WHERE qu.quiz_id = q.id) AS question_count,
        (SELECT COALESCE(SUM(qu.time_limit), 0) FROM questions qu WHERE qu.quiz_id = q.id) AS total_seconds,
        (SELECT id FROM game_sessions gs WHERE gs.quiz_id = q.id AND gs.status = 'active' LIMIT 1) AS active_session_id
      FROM quizzes q
      ORDER BY q.updated_at DESC, q.id DESC
    `)
    .all();
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    description: row.description,
    background: row.background,
    questionCount: Number(row.question_count || 0),
    totalSeconds: Number(row.total_seconds || 0),
    activeSessionId: row.active_session_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }));
}

export function getQuiz(quizId) {
  const row = getQuizRow(quizId);
  const questions = getDb()
    .prepare('SELECT * FROM questions WHERE quiz_id = ? ORDER BY position ASC, id ASC')
    .all(quizId);
  const questionIds = questions.map((question) => question.id);
  let options = [];
  if (questionIds.length > 0) {
    options = getDb()
      .prepare(`SELECT * FROM answer_options WHERE question_id IN (${questionIds.map(() => '?').join(',')}) ORDER BY question_id, position`)
      .all(...questionIds);
  }
  const quiz = buildQuiz(row, questions, options);
  const active = activeSessionForQuiz(quizId);
  return { ...quiz, activeSessionId: active?.id ?? null, isLive: Boolean(active) };
}

export function createQuiz(body) {
  const input = validateQuizInput(body);
  if (input.backgroundMediaId) requireMedia(input.backgroundMediaId, ['image']);
  const now = nowIso();
  const result = getDb()
    .prepare(`
      INSERT INTO quizzes (title, description, background, background_media_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
    .run(input.title, input.description, input.background, input.backgroundMediaId ?? null, now, now);
  return getQuiz(Number(result.lastInsertRowid));
}

export function updateQuiz(quizId, body) {
  const existing = getQuizRow(quizId);
  assertQuizMutable(quizId);
  const input = validateQuizInput(body, { partial: true });
  if (input.backgroundMediaId) requireMedia(input.backgroundMediaId, ['image']);
  const next = {
    title: input.title ?? existing.title,
    description: input.description ?? existing.description,
    background: input.background ?? existing.background,
    backgroundMediaId:
      input.backgroundMediaId === undefined ? existing.background_media_id : input.backgroundMediaId
  };
  getDb()
    .prepare(`
      UPDATE quizzes
      SET title = ?, description = ?, background = ?, background_media_id = ?, updated_at = ?
      WHERE id = ?
    `)
    .run(next.title, next.description, next.background, next.backgroundMediaId, nowIso(), quizId);
  return getQuiz(quizId);
}

export function deleteQuiz(quizId) {
  const quiz = getQuizRow(quizId);
  assertQuizMutable(quizId);
  getDb().prepare('DELETE FROM quizzes WHERE id = ?').run(quizId);
  return { deleted: true, id: quiz.id, title: quiz.title };
}

export function duplicateQuiz(quizId) {
  const source = getQuiz(quizId);
  const db = getDb();
  let title = `${source.title} (копие)`;
  if (title.length > 100) title = `${source.title.slice(0, 92)} (копие)`;
  const now = nowIso();

  const duplicate = db.transaction(() => {
    const result = db
      .prepare(`
        INSERT INTO quizzes (title, description, background, background_media_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(title, source.description, source.background, source.backgroundMediaId, now, now);
    const newId = Number(result.lastInsertRowid);
    const insertQuestion = db.prepare(`
      INSERT INTO questions
        (quiz_id, position, text, time_limit, character_type, character_name,
         character_media_id, media_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertOption = db.prepare(`
      INSERT INTO answer_options (question_id, position, text, is_correct)
      VALUES (?, ?, ?, ?)
    `);
    for (const question of source.questions) {
      const insertedQuestion = insertQuestion.run(
        newId,
        question.position,
        question.text,
        question.timeLimit,
        question.characterType,
        question.characterName,
        question.characterMediaId,
        question.mediaId,
        now,
        now
      );
      const newQuestionId = Number(insertedQuestion.lastInsertRowid);
      for (const option of question.options) {
        insertOption.run(newQuestionId, option.position, option.text, option.id === question.correctOptionId ? 1 : 0);
      }
    }
    return newId;
  });

  return getQuiz(duplicate());
}

function assertNoActiveSessionForQuiz(quizId) {
  assertQuizMutable(quizId);
}

function validateQuestionMedia(input) {
  if (input.mediaId) requireMedia(input.mediaId, ['video', 'audio', 'image']);
  if (input.characterMediaId) requireMedia(input.characterMediaId, ['image']);
}

export function createQuestion(quizId, body) {
  getQuizRow(quizId);
  assertNoActiveSessionForQuiz(quizId);
  const input = validateQuestionInput(body);
  validateQuestionMedia(input);
  const db = getDb();
  const now = nowIso();
  db.transaction(() => {
    const max = db.prepare('SELECT COALESCE(MAX(position), -1) AS max FROM questions WHERE quiz_id = ?').get(quizId);
    const position = Number(max.max) + 1;
    const result = db
      .prepare(`
        INSERT INTO questions
          (quiz_id, position, text, time_limit, character_type, character_name,
           character_media_id, media_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        quizId,
        position,
        input.text,
        input.timeLimit,
        input.characterType,
        input.characterName,
        input.characterMediaId,
        input.mediaId,
        now,
        now
      );
    const questionId = Number(result.lastInsertRowid);
    const insertOption = db.prepare(
      'INSERT INTO answer_options (question_id, position, text, is_correct) VALUES (?, ?, ?, ?)'
    );
    input.options.forEach((text, index) => {
      insertOption.run(questionId, index, text, index === input.correctIndex ? 1 : 0);
    });
    db.prepare('UPDATE quizzes SET updated_at = ? WHERE id = ?').run(now, quizId);
    return questionId;
  })();
  return getQuiz(quizId);
}

export function updateQuestion(quizId, questionId, body) {
  getQuizRow(quizId);
  assertNoActiveSessionForQuiz(quizId);
  const existing = getDb()
    .prepare('SELECT * FROM questions WHERE id = ? AND quiz_id = ?')
    .get(questionId, quizId);
  if (!existing) throw notFound('Въпросът не е намерен.', 'QUESTION_NOT_FOUND');
  const input = validateQuestionInput(body);
  validateQuestionMedia(input);
  const db = getDb();
  const now = nowIso();
  db.transaction(() => {
    db.prepare(`
      UPDATE questions
      SET text = ?, time_limit = ?, character_type = ?, character_name = ?,
          character_media_id = ?, media_id = ?, updated_at = ?
      WHERE id = ? AND quiz_id = ?
    `).run(
      input.text,
      input.timeLimit,
      input.characterType,
      input.characterName,
      input.characterMediaId,
      input.mediaId,
      now,
      questionId,
      quizId
    );
    db.prepare('DELETE FROM answer_options WHERE question_id = ?').run(questionId);
    const insertOption = db.prepare(
      'INSERT INTO answer_options (question_id, position, text, is_correct) VALUES (?, ?, ?, ?)'
    );
    input.options.forEach((text, index) => {
      insertOption.run(questionId, index, text, index === input.correctIndex ? 1 : 0);
    });
    db.prepare('UPDATE quizzes SET updated_at = ? WHERE id = ?').run(now, quizId);
  })();
  return getQuiz(quizId);
}

export function deleteQuestion(quizId, questionId) {
  getQuizRow(quizId);
  assertNoActiveSessionForQuiz(quizId);
  const existing = getDb()
    .prepare('SELECT id FROM questions WHERE id = ? AND quiz_id = ?')
    .get(questionId, quizId);
  if (!existing) throw notFound('Въпросът не е намерен.', 'QUESTION_NOT_FOUND');
  const db = getDb();
  db.transaction(() => {
    db.prepare('DELETE FROM questions WHERE id = ? AND quiz_id = ?').run(questionId, quizId);
    const remaining = db
      .prepare('SELECT id FROM questions WHERE quiz_id = ? ORDER BY position ASC, id ASC')
      .all(quizId);
    const update = db.prepare('UPDATE questions SET position = ? WHERE id = ?');
    remaining.forEach((question, index) => update.run(index, question.id));
    db.prepare('UPDATE quizzes SET updated_at = ? WHERE id = ?').run(nowIso(), quizId);
  })();
  return getQuiz(quizId);
}

export function reorderQuestions(quizId, questionIds) {
  getQuizRow(quizId);
  assertNoActiveSessionForQuiz(quizId);
  if (!Array.isArray(questionIds) || questionIds.length === 0) {
    throw badRequest('Липсва ред на въпросите.', 'VALIDATION_ERROR');
  }
  const ids = questionIds.map((id) => {
    const value = Number(id);
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw badRequest('Невалиден идентификатор на въпрос.', 'VALIDATION_ERROR');
    }
    return value;
  });
  if (new Set(ids).size !== ids.length) {
    throw badRequest('Списъкът с въпроси съдържа повторения.', 'VALIDATION_ERROR');
  }
  const existing = getDb().prepare('SELECT id FROM questions WHERE quiz_id = ?').all(quizId).map((row) => row.id);
  if (existing.length !== ids.length || existing.some((id) => !ids.includes(id))) {
    throw badRequest('Списъкът с въпроси не съвпада с въпросите на викторината.', 'VALIDATION_ERROR');
  }
  const db = getDb();
  db.transaction(() => {
    const update = db.prepare('UPDATE questions SET position = ?, updated_at = ? WHERE id = ? AND quiz_id = ?');
    const now = nowIso();
    ids.forEach((id, index) => update.run(index, now, id, quizId));
    db.prepare('UPDATE quizzes SET updated_at = ? WHERE id = ?').run(now, quizId);
  })();
  return getQuiz(quizId);
}

export function getQuizForGame(quizId) {
  const quiz = getQuiz(quizId);
  if (!quiz.questions.length) {
    throw conflict('Добавете поне един въпрос, преди да отворите лобито.', 'QUIZ_EMPTY');
  }
  for (const question of quiz.questions) {
    if (question.options.length !== 4 || !question.correctOptionId) {
      throw conflict(`Въпрос №${question.position + 1} няма четири отговора и един верен.`, 'QUIZ_INVALID');
    }
  }
  return quiz;
}

export function assertQuizExists(quizId) {
  return getQuizRow(quizId);
}
