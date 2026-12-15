const DEMO_QUESTIONS = [
  {
    text: 'Кой герой носи подаръците в нощта срещу Коледа?',
    timeLimit: 20,
    characterType: 'santa',
    options: ['Снежанка', 'Рудолф', 'Дядо Коледа', 'Коледен елф'],
    correctIndex: 2
  },
  {
    text: 'Кой е традиционният български обичай на Бъдни вечер?',
    timeLimit: 25,
    characterType: 'snow_white',
    options: [
      'Печене на агне на открито',
      'Вечеря с нечетен брой постни ястия',
      'Обиколка на къщите с торби',
      'Скара в училищния двор'
    ],
    correctIndex: 1
  },
  {
    text: 'Колко дни след Бъдни вечер е Коледа?',
    timeLimit: 15,
    characterType: 'elf',
    options: ['Два дни', 'Един ден', 'Една седмица', 'Тридесет дни'],
    correctIndex: 1
  },
  {
    text: 'Какво традиционно слагаме на върха на коледната елха?',
    timeLimit: 15,
    characterType: 'rudolph',
    options: ['Камбана', 'Морков', 'Звезда', 'Шапка'],
    correctIndex: 2
  },
  {
    text: 'Кое животно тегли шейната на Дядо Коледа?',
    timeLimit: 15,
    characterType: 'santa',
    options: ['Полярна мечка', 'Пингвин', 'Бял заек', 'Северен елен'],
    correctIndex: 3
  },
  {
    text: 'Какво празнуваме на Коледа според християнската традиция?',
    timeLimit: 20,
    characterType: 'elf',
    options: [
      'Първият сняг',
      'Раждането на Исус Христос',
      'Началото на новата година',
      'Краят на зимата'
    ],
    correctIndex: 1
  }
];

/**
 * Създава демонстрационна викторина само при напълно празна база.
 * Така реалните данни на училището никога не се презаписват.
 */
export function seedDatabase(db) {
  const existing = db.prepare('SELECT COUNT(*) AS count FROM quizzes').get();
  if (existing.count > 0) return false;

  const now = new Date().toISOString();
  const insertQuiz = db.prepare(`
    INSERT INTO quizzes (title, description, background, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  const insertQuestion = db.prepare(`
    INSERT INTO questions
      (quiz_id, position, text, time_limit, character_type, character_name,
       character_media_id, media_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)
  `);
  const insertOption = db.prepare(`
    INSERT INTO answer_options (question_id, position, text, is_correct)
    VALUES (?, ?, ?, ?)
  `);

  const seed = db.transaction(() => {
    const quiz = insertQuiz.run(
      'Коледната викторина на училището',
      'Шест въпроса, много смях и коледно настроение. Пригответе телефоните — започваме!',
      'aurora',
      now,
      now
    );
    const quizId = Number(quiz.lastInsertRowid);
    DEMO_QUESTIONS.forEach((question, position) => {
      const inserted = insertQuestion.run(
        quizId,
        position,
        question.text,
        question.timeLimit,
        question.characterType,
        now,
        now
      );
      const questionId = Number(inserted.lastInsertRowid);
      question.options.forEach((option, optionIndex) => {
        insertOption.run(questionId, optionIndex, option, optionIndex === question.correctIndex ? 1 : 0);
      });
    });
    return quizId;
  });

  seed();
  return true;
}
