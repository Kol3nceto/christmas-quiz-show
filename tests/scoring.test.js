import test from 'node:test';
import assert from 'node:assert/strict';
import { calculatePoints, calculateRemainingMs, calculateResponseMs } from '../src/services/scoring.js';

test('верен отговор в началото получава максимум 1000 точки', () => {
  assert.equal(calculatePoints({ isCorrect: true, remainingMs: 20_000, totalMs: 20_000 }), 1000);
});

test('верен отговор в средата получава 750 точки', () => {
  assert.equal(calculatePoints({ isCorrect: true, remainingMs: 10_000, totalMs: 20_000 }), 750);
});

test('верен отговор в последния момент получава 500 точки', () => {
  assert.equal(calculatePoints({ isCorrect: true, remainingMs: 0, totalMs: 20_000 }), 500);
});

test('грешен отговор винаги получава 0 точки', () => {
  assert.equal(calculatePoints({ isCorrect: false, remainingMs: 20_000, totalMs: 20_000 }), 0);
  assert.equal(calculatePoints({ isCorrect: false, remainingMs: 0, totalMs: 20_000 }), 0);
});

test('оставащото време се ограничава до интервала на въпроса', () => {
  assert.equal(calculatePoints({ isCorrect: true, remainingMs: 99_000, totalMs: 20_000 }), 1000);
  assert.equal(calculatePoints({ isCorrect: true, remainingMs: -500, totalMs: 20_000 }), 500);
  assert.equal(calculateRemainingMs(1000, 1250), 0);
  assert.equal(calculateRemainingMs(5000, 1200), 3800);
});

test('времето за отговор изключва паузите', () => {
  const totalMs = 20_000;
  const endsAt = 100_000;
  assert.equal(
    calculateResponseMs({ startedAt: 80_000, endsAt, totalMs, now: 82_000 }),
    2_000
  );
  assert.equal(
    calculateResponseMs({ startedAt: 80_000, endsAt, totalMs, now: 120_000 }),
    totalMs
  );
});
