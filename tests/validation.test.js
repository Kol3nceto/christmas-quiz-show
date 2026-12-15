import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanText, normalizeNickname, validateQuestionInput } from '../src/lib/validate.js';

test('българският прякор се нормализира правилно', () => {
  const result = normalizeNickname('  Снежен   Елф  ');
  assert.equal(result.nickname, 'Снежен Елф');
  assert.equal(result.key, 'снежен елф');
});

test('опасни HTML символи в прякор се отхвърлят', () => {
  assert.throws(() => normalizeNickname('<b>Елф</b>'), /непозволени|може да съдържа/);
});

test('прекалено къс прякор се отхвърля', () => {
  assert.throws(() => normalizeNickname('А'), /поне 2/);
});

test('контролните символи се премахват от текста', () => {
  assert.equal(cleanText('Коледа\u0000\u0007 2026', { field: 'Тест' }), 'Коледа 2026');
});

test('въпросът изисква точно четири отговора', () => {
  assert.throws(
    () =>
      validateQuestionInput({
        text: 'Кой носи подаръци?',
        timeLimit: 20,
        characterType: 'santa',
        options: ['А', 'Б', 'В'],
        correctIndex: 0
      }),
    /точно четири/
  );
});

test('валиден въпрос връща нормализирани данни', () => {
  const result = validateQuestionInput({
    text: '  Кой носи подаръци?  ',
    timeLimit: '20',
    characterType: 'custom',
    characterName: '  Снежен лъв ',
    options: ['Дядо Коледа', 'Снежанка', 'Рудолф', 'Елф'],
    correctIndex: 0
  });
  assert.equal(result.text, 'Кой носи подаръци?');
  assert.equal(result.timeLimit, 20);
  assert.equal(result.characterName, 'Снежен лъв');
  assert.equal(result.options.length, 4);
  assert.equal(result.correctIndex, 0);
});

test('времето извън 5–60 секунди се отхвърля', () => {
  assert.throws(
    () =>
      validateQuestionInput({
        text: 'Въпрос?',
        timeLimit: 61,
        characterType: 'santa',
        options: ['А', 'Б', 'В', 'Г'],
        correctIndex: 0
      }),
    /между 5 и 60/
  );
});
