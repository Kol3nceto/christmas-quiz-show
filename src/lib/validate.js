import { badRequest } from './errors.js';
import { isNicknameInappropriate } from './nickname-filter.js';

export const THEMES = [
  'aurora',
  'midnight',
  'royal',
  'gingerbread',
  'emerald',
  'candy'
];

export const CHARACTERS = ['santa', 'snow_white', 'rudolph', 'elf', 'custom'];

export function cleanText(value, { field = 'Текст', min = 1, max = 300, multiline = false } = {}) {
  if (typeof value !== 'string') {
    throw badRequest(`${field} е задължително поле.`, 'VALIDATION_ERROR');
  }
  let text = value.normalize('NFKC');
  // Контролни знаци и невидими разделители не принадлежат в текстово съдържание.
  text = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E]/g, '');
  text = multiline ? text.replace(/\r\n/g, '\n').replace(/\r/g, '\n') : text.replace(/\s+/g, ' ');
  text = text.trim();
  if (text.length < min) {
    throw badRequest(`${field} трябва да е поне ${min} ${min === 1 ? 'символ' : 'символа'}.`, 'VALIDATION_ERROR');
  }
  if (text.length > max) {
    throw badRequest(`${field} не може да е по-дълъг от ${max} символа.`, 'VALIDATION_ERROR');
  }
  return text;
}

export function normalizeNickname(value) {
  const raw = cleanText(value, { field: 'Прякорът', min: 2, max: 24 });
  const nickname = raw.replace(/\s+/g, ' ');
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._'\-]*$/u.test(nickname)) {
    throw badRequest(
      'Прякорът може да съдържа букви, цифри, интервал, точка, тире, долна черта и апостроф.',
      'INVALID_NICKNAME'
    );
  }
  if (/[<>{}[\]]/.test(nickname)) {
    throw badRequest('Прякорът съдържа непозволени символи.', 'INVALID_NICKNAME');
  }
  if (isNicknameInappropriate(nickname)) {
    throw badRequest(
      'Този прякор съдържа неподходяща дума. Изберете друг. / This nickname contains inappropriate language. Please choose another one.',
      'INAPPROPRIATE_NICKNAME'
    );
  }
  return {
    nickname,
    key: nickname.normalize('NFKC').toLocaleLowerCase('bg-BG')
  };
}

export function integer(value, { field = 'Стойност', min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = {}) {
  const number = typeof value === 'number' ? value : Number.parseInt(String(value), 10);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw badRequest(`${field} трябва да е цяло число между ${min} и ${max}.`, 'VALIDATION_ERROR');
  }
  return number;
}

export function optionalInteger(value, options) {
  if (value === null || value === undefined || value === '') return null;
  return integer(value, options);
}

export function booleanValue(value, fallback = false) {
  if (value === undefined) return fallback;
  if (typeof value === 'boolean') return value;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

export function validateQuizInput(body, { partial = false } = {}) {
  const out = {};
  if (!partial || body.title !== undefined) {
    out.title = cleanText(body.title, { field: 'Заглавието', min: 3, max: 100 });
  }
  if (!partial || body.description !== undefined) {
    out.description = cleanText(body.description ?? '', {
      field: 'Описанието',
      min: 0,
      max: 600,
      multiline: true
    });
  }
  if (!partial || body.background !== undefined) {
    const theme = String(body.background ?? 'aurora');
    if (!THEMES.includes(theme)) {
      throw badRequest('Невалиден фон на викторината.', 'VALIDATION_ERROR');
    }
    out.background = theme;
  }
  if (!partial || body.backgroundMediaId !== undefined) {
    out.backgroundMediaId = optionalInteger(body.backgroundMediaId, {
      field: 'Фоновото изображение',
      min: 1
    });
  }
  return out;
}

export function validateQuestionInput(body) {
  const text = cleanText(body.text, { field: 'Въпросът', min: 3, max: 300 });
  const timeLimit = integer(body.timeLimit, { field: 'Времето', min: 5, max: 60 });
  const characterType = String(body.characterType ?? 'santa');
  if (!CHARACTERS.includes(characterType)) {
    throw badRequest('Невалиден герой за въпроса.', 'VALIDATION_ERROR');
  }
  let characterName = null;
  if (characterType === 'custom') {
    characterName = cleanText(body.characterName, { field: 'Името на героя', min: 2, max: 30 });
  }
  const options = Array.isArray(body.options) ? body.options : [];
  if (options.length !== 4) {
    throw badRequest('Всеки въпрос трябва да има точно четири отговора.', 'VALIDATION_ERROR');
  }
  const cleanOptions = options.map((option, index) => {
    const value = typeof option === 'string' ? option : option?.text;
    return cleanText(value, { field: `Отговор ${index + 1}`, min: 1, max: 160 });
  });
  const correctIndex = integer(body.correctIndex, {
    field: 'Верният отговор',
    min: 0,
    max: 3
  });
  const mediaId = optionalInteger(body.mediaId, { field: 'Медията', min: 1 });
  const characterMediaId = optionalInteger(body.characterMediaId, {
    field: 'Изображението на героя',
    min: 1
  });
  return {
    text,
    timeLimit,
    characterType,
    characterName,
    characterMediaId,
    mediaId,
    options: cleanOptions,
    correctIndex
  };
}

export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function safeDisplayFileName(name, fallback = 'файл') {
  const base = String(name || fallback)
    .normalize('NFKC')
    .replace(/[\\/:*?"<>|\u0000-\u001F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (base || fallback).slice(0, 160);
}
