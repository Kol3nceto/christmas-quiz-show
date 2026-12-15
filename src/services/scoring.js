export const MAX_POINTS = 1000;
export const MIN_CORRECT_POINTS = 500;

/**
 * Сървърна формула по спецификация:
 *   points = round(500 + 500 * remaining_time / total_question_time)
 * Само верен отговор получава точки. Времето се определя от сървъра.
 */
export function calculatePoints({ isCorrect, remainingMs, totalMs }) {
  if (!isCorrect) return 0;
  if (!Number.isFinite(remainingMs) || !Number.isFinite(totalMs) || totalMs <= 0) return MIN_CORRECT_POINTS;
  const remaining = Math.max(0, Math.min(totalMs, remainingMs));
  return Math.round(MIN_CORRECT_POINTS + MIN_CORRECT_POINTS * (remaining / totalMs));
}

export function calculateRemainingMs(endsAt, now = Date.now()) {
  return Math.max(0, Number(endsAt) - Number(now));
}

/** Време за отговор без отчитане на паузите: total - remaining. */
export function calculateResponseMs({ startedAt, endsAt, totalMs, now = Date.now() }) {
  if (!Number.isFinite(totalMs) || totalMs <= 0) return 0;
  const remaining = Math.max(0, Math.min(totalMs, Number(endsAt) - Number(now)));
  return Math.max(0, Math.min(totalMs, totalMs - remaining));
}
