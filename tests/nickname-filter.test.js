import test from 'node:test';
import assert from 'node:assert/strict';
import { isNicknameInappropriate } from '../src/lib/nickname-filter.js';
import { normalizeNickname } from '../src/lib/validate.js';

test('обидни български прякори се блокират', () => {
  for (const nickname of [
    'Курва',
    'Путка',
    'Мамка ти',
    'Шибан',
    'Да ти еба майката',
    'Хитлер',
    'Дебил',
    'Циганин'
  ]) {
    assert.equal(isNicknameInappropriate(nickname), true, nickname);
  }
});

test('обидни английски прякори се блокират', () => {
  for (const nickname of [
    'fuck',
    'F.u.c.k',
    'sh1t',
    'b1tch',
    'asshole',
    'killyourself',
    'nigg3r',
    '1488',
    'fuckyou'
  ]) {
    assert.equal(isNicknameInappropriate(nickname), true, nickname);
  }
});

test('невинни български и английски имена не се блокират', () => {
  for (const nickname of [
    'Снежко',
    'Иван',
    'Себастиан',
    'Курт',
    'Снежанка',
    'Рудолф',
    'Коледа',
    'Cassandra',
    'Dickson',
    'Assen',
    'Class',
    'Холи'
  ]) {
    assert.equal(isNicknameInappropriate(nickname), false, nickname);
  }
});

test('normalizeNickname връща ясна двуезична грешка', () => {
  assert.throws(
    () => normalizeNickname('fuck'),
    (error) =>
      error.code === 'INAPPROPRIATE_NICKNAME' &&
      /неподходяща дума/.test(error.message) &&
      /inappropriate language/.test(error.message)
  );
});
