import { getDb } from '../db/index.js';

const TOTALS_CTE = `
  WITH totals AS (
    SELECT
      p.id,
      p.nickname,
      p.is_bot,
      p.joined_at,
      COALESCE(SUM(s.points), 0) AS total_score,
      COALESCE(SUM(s.response_ms), 0) AS total_response_ms,
      COUNT(s.id) AS answered_count,
      COALESCE(SUM(CASE WHEN s.points > 0 THEN 1 ELSE 0 END), 0) AS correct_count,
      MAX(s.created_at) AS last_answer_at
    FROM participants p
    LEFT JOIN scores s
      ON s.participant_id = p.id AND s.game_session_id = p.game_session_id
    WHERE p.game_session_id = ?
    GROUP BY p.id
  )
`;

const RANKED = `
  SELECT
    totals.*,
    ROW_NUMBER() OVER (
      ORDER BY total_score DESC, total_response_ms ASC, id ASC
    ) AS rank
  FROM totals
`;

function mapRow(row) {
  return {
    participantId: row.id,
    nickname: row.nickname,
    isBot: Boolean(row.is_bot),
    rank: Number(row.rank),
    totalScore: Number(row.total_score),
    totalResponseMs: Number(row.total_response_ms),
    answeredCount: Number(row.answered_count),
    correctCount: Number(row.correct_count),
    lastAnswerAt: row.last_answer_at ?? null,
    joinedAt: row.joined_at
  };
}

/**
 * Подредба: точки низходящо, общо време за отговор възходящо,
 * след това стабилен ID на участника. Това е детерминистично и
 * не позволява на клиента да влияе на класирането.
 */
export function getLeaderboard(sessionId, limit = 10) {
  const db = getDb();
  const rows = db
    .prepare(`${TOTALS_CTE} ${RANKED} ORDER BY rank ASC LIMIT ?`)
    .all(sessionId, Math.max(1, Math.min(1000, limit)));
  return rows.map(mapRow);
}

export function getAllResults(sessionId) {
  const db = getDb();
  const rows = db.prepare(`${TOTALS_CTE} ${RANKED} ORDER BY rank ASC`).all(sessionId);
  return rows.map(mapRow);
}

export function getParticipantResult(sessionId, participantId) {
  const result = getLeaderboardEntry(sessionId, participantId);
  return result;
}

export function getLeaderboardEntry(sessionId, participantId) {
  const db = getDb();
  const row = db
    .prepare(`${TOTALS_CTE} ${RANKED} WHERE id = ?`)
    .get(sessionId, participantId);
  return row ? mapRow(row) : null;
}

export function getScoreMapForQuestion(sessionId, questionId) {
  const rows = getDb()
    .prepare(`
      SELECT a.participant_id, a.selected_option_id, a.response_ms, a.is_correct,
             COALESCE(s.points, 0) AS points
      FROM answers a
      LEFT JOIN scores s
        ON s.participant_id = a.participant_id AND s.question_id = a.question_id
      WHERE a.game_session_id = ? AND a.question_id = ?
    `)
    .all(sessionId, questionId);
  const map = new Map();
  for (const row of rows) {
    map.set(row.participant_id, {
      selectedOptionId: row.selected_option_id,
      points: row.points ?? 0,
      responseMs: row.response_ms,
      isCorrect: Boolean(row.is_correct)
    });
  }
  return map;
}

export function getAggregateStats(sessionId) {
  const db = getDb();
  const participants = db
    .prepare('SELECT COUNT(*) AS total, SUM(CASE WHEN is_bot = 1 THEN 1 ELSE 0 END) AS bots FROM participants WHERE game_session_id = ?')
    .get(sessionId);
  const answers = db
    .prepare('SELECT COUNT(*) AS total FROM answers WHERE game_session_id = ?')
    .get(sessionId);
  const scores = db
    .prepare('SELECT COALESCE(SUM(points), 0) AS points FROM scores WHERE game_session_id = ?')
    .get(sessionId);
  return {
    registeredParticipants: Number(participants.total || 0),
    botParticipants: Number(participants.bots || 0),
    totalAnswers: Number(answers.total || 0),
    totalPoints: Number(scores.points || 0)
  };
}
