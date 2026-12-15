PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS media_files (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  original_name TEXT NOT NULL,
  stored_name   TEXT NOT NULL UNIQUE,
  mime_type     TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('video', 'audio', 'image')),
  size_bytes    INTEGER NOT NULL CHECK (size_bytes >= 0),
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS quizzes (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  title                TEXT NOT NULL,
  description          TEXT NOT NULL DEFAULT '',
  background           TEXT NOT NULL DEFAULT 'aurora',
  background_media_id  INTEGER REFERENCES media_files(id) ON DELETE SET NULL,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS questions (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  quiz_id            INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  position           INTEGER NOT NULL CHECK (position >= 0),
  text               TEXT NOT NULL,
  time_limit         INTEGER NOT NULL CHECK (time_limit BETWEEN 5 AND 60),
  character_type     TEXT NOT NULL DEFAULT 'santa'
                     CHECK (character_type IN ('santa', 'snow_white', 'rudolph', 'elf', 'custom')),
  character_name     TEXT,
  character_media_id INTEGER REFERENCES media_files(id) ON DELETE SET NULL,
  media_id           INTEGER REFERENCES media_files(id) ON DELETE SET NULL,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS answer_options (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL CHECK (position BETWEEN 0 AND 3),
  text        TEXT NOT NULL,
  is_correct  INTEGER NOT NULL DEFAULT 0 CHECK (is_correct IN (0, 1)),
  UNIQUE (question_id, position)
);

-- Гарантира максимум един верен отговор на въпрос на ниво база данни.
CREATE UNIQUE INDEX IF NOT EXISTS idx_answer_options_one_correct
  ON answer_options(question_id) WHERE is_correct = 1;

CREATE TABLE IF NOT EXISTS game_sessions (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  quiz_id                INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  state                  TEXT NOT NULL DEFAULT 'lobby'
                         CHECK (state IN ('lobby', 'intro', 'video', 'question', 'question_closed',
                                          'answer_reveal', 'leaderboard', 'final_results')),
  status                 TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed')),
  current_question_index INTEGER NOT NULL DEFAULT -1,
  paused                 INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  question_started_at    INTEGER,
  question_ends_at       INTEGER,
  question_remaining_ms  INTEGER,
  created_at             TEXT NOT NULL,
  updated_at             TEXT NOT NULL,
  started_at             TEXT,
  ended_at               TEXT
);

CREATE TABLE IF NOT EXISTS participants (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  game_session_id INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  nickname        TEXT NOT NULL,
  nickname_key    TEXT NOT NULL,
  token_hash      TEXT UNIQUE,
  is_bot          INTEGER NOT NULL DEFAULT 0 CHECK (is_bot IN (0, 1)),
  joined_at       TEXT NOT NULL,
  last_seen_at    TEXT NOT NULL,
  UNIQUE (game_session_id, nickname_key)
);

CREATE TABLE IF NOT EXISTS answers (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  game_session_id     INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  question_id         INTEGER REFERENCES questions(id) ON DELETE SET NULL,
  participant_id      INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  selected_option_id  INTEGER REFERENCES answer_options(id) ON DELETE SET NULL,
  is_correct          INTEGER NOT NULL CHECK (is_correct IN (0, 1)),
  response_ms         INTEGER NOT NULL CHECK (response_ms >= 0),
  created_at          TEXT NOT NULL,
  UNIQUE (participant_id, question_id)
);

CREATE TABLE IF NOT EXISTS scores (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  game_session_id INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  participant_id  INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  question_id     INTEGER REFERENCES questions(id) ON DELETE SET NULL,
  points          INTEGER NOT NULL CHECK (points >= 0),
  response_ms     INTEGER NOT NULL CHECK (response_ms >= 0),
  created_at      TEXT NOT NULL,
  UNIQUE (participant_id, question_id)
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash   TEXT PRIMARY KEY,
  created_at   TEXT NOT NULL,
  expires_at   INTEGER NOT NULL,
  last_seen_at TEXT NOT NULL,
  ip           TEXT,
  user_agent   TEXT
);

CREATE INDEX IF NOT EXISTS idx_questions_quiz_position ON questions(quiz_id, position);
CREATE INDEX IF NOT EXISTS idx_answer_options_question ON answer_options(question_id);
CREATE INDEX IF NOT EXISTS idx_sessions_quiz ON game_sessions(quiz_id);
CREATE INDEX IF NOT EXISTS idx_sessions_status ON game_sessions(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_participants_session ON participants(game_session_id, joined_at);
CREATE INDEX IF NOT EXISTS idx_answers_session_question ON answers(game_session_id, question_id);
CREATE INDEX IF NOT EXISTS idx_answers_session_participant ON answers(game_session_id, participant_id);
CREATE INDEX IF NOT EXISTS idx_scores_session_participant ON scores(game_session_id, participant_id);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires ON admin_sessions(expires_at);
