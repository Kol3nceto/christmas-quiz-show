# Архитектура и технически договор

Този документ описва вътрешната архитектура на **Christmas Quiz Show**, договора на Socket.IO/REST събитията, схемата на базата и решенията за производителност и сигурност.

---

## 1. Обща архитектура

Приложението е **един Node.js процес** с един HTTP сървър и един Socket.IO сървър. Express обслужва трите интерфейса, REST API-то и локалната медия. Socket.IO обслужва три namespace-а:

| Namespace | Интерфейс | Авторизация | Стаи |
|---|---|---|---|
| `/admin` | Админ панел | Admin сесия от SQLite (бисквитка) | `admins` |
| `/screen` | Проектор | Публичен | `screens` |
| `/play` | Участници | Участнически токен в `handshake.auth.token` | `waiting`, `session:<id>:players`, `player:<participantId>` |

Всички клиенти получават едно и също **събитие за състояние** (`game:state`), но с различен, сървърно филтриран payload:

- `getAdminView()` — пълни данни, включително верния отговор и активност.
- `getScreenView()` — без верен отговор преди `answer_reveal`.
- `getPlayerView()` — без верен отговор, без admin активност.
- `getPublicView()` — минимални данни за чакащите в лоби.

Това е основната защита срещу изтичане на верния отговор: клиентът не получава поле, което после да скрие с CSS.

---

## 2. GameEngine

`src/services/game-engine.js` е единственият авторитет за:

- текуща сесия и текущ въпрос;
- преходи между състояния;
- сървърен таймер;
- пауза/продължаване;
- приемане и валидиране на отговори;
- изчисляване на точки;
- разпределение на отговорите;
- класиране и финални резултати;
- тестови ботове.

Клиентите не могат да променят състоянието директно. Те изпращат команда към admin socket или отговор към play socket; сървърът проверява всичко и излъчва ново състояние.

### 2.1. Състояния

```text
lobby
  │ admin: start
  ▼
intro
  │ admin: next
  ▼
video? ── admin: next ──▶ question
  │                        │
  │                        │ timer изтича / admin: close-question
  │                        ▼
  │                  question_closed
  │                        │ admin: next
  │                        ▼
  │                  answer_reveal
  │                        │ admin: next
  │                        ▼
  │                   leaderboard
  │                        │ admin: next
  └──────────────▶ следващ въпрос (video?/question)
                           │
                           ▼
                     final_results
```

- `paused` е булеви флаг върху `question`, не отделно състояние.
- `final_results` се записва със `status = 'completed'`.
- `stop` по всяко време води до `final_results`.
- `reset` връща текущата сесия в `lobby` и изтрива участниците/отговорите/точките на сесията.

### 2.2. Таймер

При старт на въпрос:

```text
question_started_at = Date.now()
question_ends_at    = started_at + time_limit * 1000
question_remaining_ms = time_limit * 1000
```

- Един `setTimeout` на сървъра затваря въпроса.
- Клиентите получават `serverNow`, `endsAt` и `remainingMs`; изчисляват локално оставащото време.
- При пауза сървърът изчиства таймера, пази `remaining_ms` и задава `question_ends_at = NULL`.
- При продължаване: `question_ends_at = now + remaining_ms`.
- След рестарт `recoverAfterRealtime()` възстановява таймера; ако крайният час е минал, въпросът се затваря.

### 2.3. Подаване на отговор

`participant:answer` с `{ questionId, optionId }`:

1. Проверява се, че socket-ът е автентикиран и присъства в текущата сесия.
2. Проверява се състояние `question`, липса на пауза и точно текущ въпрос.
3. Проверява се, че `optionId` принадлежи на въпроса.
4. Проверява се `now < question_ends_at`.
5. Проверява се за съществуващ отговор (идемпотентност).
6. В една транзакция се записват `answers` и `scores`.
7. Отговорът към клиента съдържа само `{ ok, answered, optionId }` — без правилност и без точки.

След затваряне на въпроса отговор не се приема. При състезание с таймера сървърът първо затваря въпроса и връща `QUESTION_CLOSED`.

---

## 3. Точкуване

```text
points = round(500 + 500 * remaining_ms / (time_limit * 1000))
```

- Само верен отговор.
- remaining_ms се ограничава в `[0, total_ms]`.
- Максимум 1000, минимум 500 за верен отговор.
- Грешен/липсващ: 0.
- `response_ms = total_ms - remaining_ms`; паузите не се броят.
- Клиентът не изпраща точки, време или правилност.

Подредба:

```sql
ORDER BY total_score DESC,
         total_response_ms ASC,
         participant_id ASC
```

`ROW_NUMBER()` дава стабилно място. Ботовете са обикновени участници с `is_bot = 1`.

---

## 4. База данни

SQLite, WAL режим, `foreign_keys = ON`, `busy_timeout = 5000`.

| Таблица | Предназначение | Ключови ограничения |
|---|---|---|
| `quizzes` | Викторини | `background`, `background_media_id` |
| `questions` | Въпроси | `time_limit BETWEEN 5 AND 60`, позиция, герой, медия |
| `answer_options` | 4 отговора | `UNIQUE(question_id, position)`, partial unique за един верен |
| `participants` | Участници | `UNIQUE(game_session_id, nickname_key)`, `token_hash UNIQUE` |
| `answers` | Избрани отговори | `UNIQUE(participant_id, question_id)` |
| `scores` | Точки за въпрос | `UNIQUE(participant_id, question_id)` |
| `media_files` | Локални медии | `stored_name UNIQUE`, kind, MIME, размер |
| `game_sessions` | Сесии/състояние | state CHECK, timestamps, пауза |
| `admin_sessions` | Admin сесии | SHA-256 token hash, expiry |

Индекси: въпроси по quiz/position, отговори по session/question, participants по session, scores по session/participant, admin sessions по expiry.

### 4.1. Участнически токен

- При HTTP join се генерира 256-битов случаен токен.
- В базата се пази само `SHA-256(token)`.
- Клиентът пази токена в `localStorage`.
- При reconnect Socket.IO handshake носи токена; сървърът намира участника по хеша и не създава нов запис.
- `UNIQUE(participant_id, question_id)` не позволява втори отговор дори при двойно натискане или няколко таба.

### 4.2. Възстановяване

При старт:

1. Зарежда се последната сесия със `status = 'active'`.
2. Възстановяват се въпросите, броят отговори и разпределенията.
3. Ако въпросът е активен и не е пауза, таймерът се преизчислява.
4. Участниците се свързват отново със запазените си токени.
5. Приключилите сесии остават в базата и се виждат в „Резултати“.

---

## 5. Socket.IO договор

### 5.1. `/admin`

**Сървър → клиент**

| Събитие | Payload |
|---|---|
| `admin:ready` | `{ serverNow, testMode, socketId }` |
| `game:state` | Admin view |
| `stats:update` | `{ sessionId, stats, leaderboard, serverNow }` |
| `admin:activity` | `{ nickname, isBot, responseMs, questionNumber, at }` |
| `admin:session-expired` | — |

**Клиент → сървър**

| Събитие | Payload | Отговор |
|---|---|---|
| `admin:request-state` | `{}` | `{ ok }` |
| `admin:action` | `{ action, ... }` | `{ ok, session, state }` или `{ ok:false, error }` |
| `admin:media` | `{ command }` | `{ ok, command, sentAt }` |
| `admin:preload-media` | `{}` | `{ ok, count }` |

`admin:action`:

- `open-lobby` + `{ quizId }`
- `start`
- `next`
- `pause`
- `resume`
- `close-question`
- `stop`
- `reset` + `{ confirmation: "НУЛИРАЙ" }`
- `simulate-bots` + `{ count }` (само при `TEST_MODE=1`)

`admin:media` команди: `play`, `pause`, `restart`, `seek`, `mute`, `unmute`.

Всяка команда се проверява срещу валидна admin сесия, rate limit и текущо състояние.

### 5.2. `/screen`

**Сървър → клиент**

| Събитие | Payload |
|---|---|
| `screen:ready` | `{ serverNow, eventName }` |
| `game:state` | Screen view |
| `stats:update` | `{ sessionId, stats, serverNow }` |
| `media:command` | `{ command, value, sentAt }` |
| `media:preload` | `{ urls, requestedAt }` |

**Клиент → сървър**

| Събитие | Отговор |
|---|---|
| `screen:request-state` | `{ ok, serverNow }` |

### 5.3. `/play`

**Сървър → клиент**

| Събитие | Payload |
|---|---|
| `public:state` | Публично състояние без въпроси |
| `game:state` | Player view |
| `participant:sync` | `{ participant, state, myAnswer, finalResult }` |
| `participant:question-result` | Личен резултат за въпрос след reveal |
| `participant:final` | Лично финално класиране |
| `participant:auth-error` | `{ code, message }` |
| `participant:invalidated` | `{ message }` при reset |
| `participant:session-ended` | `{ message }` при нова сесия |
| `play:stats` | Агрегирани числа за участниците |

**Клиент → сървър**

| Събитие | Payload | Отговор |
|---|---|---|
| `participant:attach` | `{ token }` | `{ ok, sync }` |
| `participant:answer` | `{ questionId, optionId }` | `{ ok, answered, optionId }` |
| `participant:sync` | `{}` | `{ ok }` |
| `participant:waiting` | `{}` | `{ ok }` |

---

## 6. REST API

### Public

| Метод | Път | Описание |
|---|---|---|
| `GET` | `/api/public/join-info` | Join URL, QR Data URL, join state |
| `GET` | `/api/public/qr.png` | QR код за печат |
| `GET` | `/api/public/state` | Публично състояние |
| `POST` | `/api/public/participants/join` | Създаване/възстановяване на участник |
| `GET` | `/api/public/health` | Health, sockets, памет |

### Admin (изисква бисквитка)

| Метод | Път |
|---|---|
| `POST` | `/api/admin/login`, `/api/admin/logout` |
| `GET` | `/api/admin/session`, `/api/admin/bootstrap` |
| `GET/POST` | `/api/admin/quizzes` |
| `GET/PUT/DELETE` | `/api/admin/quizzes/:id` |
| `POST` | `/api/admin/quizzes/:id/duplicate` |
| `POST` | `/api/admin/quizzes/:id/questions` |
| `PUT/DELETE` | `/api/admin/quizzes/:id/questions/:questionId` |
| `PUT` | `/api/admin/quizzes/:id/questions/order` |
| `GET/POST` | `/api/admin/media` |
| `DELETE` | `/api/admin/media/:id` |
| `GET` | `/api/admin/sessions` |
| `GET` | `/api/admin/sessions/:id/results` |
| `GET` | `/api/admin/sessions/:id/results.csv` |
| `GET` | `/api/admin/diagnostics` |

Сървърът не изпраща `correctOptionId` към публичните или screen/player отговори преди `answer_reveal`.

---

## 7. Broadcast и производителност

- Всяка промяна на състоянието генерира **един** broadcast към admin стаята, един към screen стаята, един към player стаята и минимален към waiting.
- Броят отговори не се излъчва при всяко натискане към всички. `stats:update` е throttled (≈350–500 ms) и е само към admin/screen.
- `play:stats` е агрегиран и не съдържа индивидуални отговори.
- `admin:activity` е само към admin стаята.
- Личните резултати се изпращат targeted до `player:<id>` веднъж на reveal/final.
- SQLite заявките са подготвени; индексите покриват join/answer/leaderboard.
- `perMessageDeflate` е изключен (по-малко CPU при 500 sockets).
- Socket.IO работи с WebSocket и polling fallback.
- Няма polling от клиентите; всичко е event-driven.

### Измерен loopback резултат

- 500/500 клиента; 2,2 сек общо свързване.
- 500/500 приети отговора; 1,5 сек.
- 124 MB RSS при пик.
- 0 грешки.
- Отчет: `docs/stress-test-500.json`.

Това е локален тест на софтуера, не сертификация на Wi-Fi мрежата.

---

## 8. Сигурност

| Риск | Мярка |
|---|---|
| Открадната admin парола | Силна парола в `.env`, rate limit, без публичен admin |
| Session hijacking | 256-bit token, `HttpOnly`, `SameSite=Strict`, expiry в SQLite |
| CSRF/CSWSH | Origin проверка за admin, same-origin, SameSite |
| Подправени точки | Само сървърно изчисление |
| Дублиран отговор | DB UNIQUE + транзакция |
| Отговор след затваряне | Проверка на state и сървърно време |
| Изтичане на верен отговор | Отделни serializer-и; полето липсва преди reveal |
| XSS | `textContent` във фронтенда, CSP, валидация |
| Обидни/вулгарни прякори | Локален български + английски филтър, leetspeak/пунктуация/повторени букви, двуезично съобщение |
| Опасни качвания | MIME + разширение + magic bytes, размер, random име |
| Path traversal | `stored_name` е random; статично сервиране без потребителски път |
| Brute force | Rate limiting за login/join/answer/commands |
| Достъп до admin функции | Отделен namespace + session middleware + проверка на всяка команда |

---

## 9. Frontend

- Без framework и без build стъпка.
- Без външни шрифтове, CDN или изображения от интернет.
- SVG/emoji декорации; CSS анимации; canvas снеговалеж с `prefers-reduced-motion`.
- Всички динамични текстове се вмъкват чрез `textContent`.
- Проекторът е контейнер с `16 / 9`, който при fullscreen запълва екрана.
- Телефонният интерфейс е mobile-first с минимум 44–70 px tap targets.
- При прекъсване Socket.IO се свързва отново; при reconnect се изпраща `participant:sync`.

---

## 10. Известни граници

- Един процес, една SQLite база; няма хоризонтално мащабиране.
- 500 клиента са тествани локално; реалната Wi-Fi среда трябва да се тества.
- Видеото е само на проектора.
- Браузърът може да изиска едно докосване за звук.
- Няма вградена HTTPS терминация; за локална мрежа се използва HTTP. За публичен достъп добавете reverse proxy с TLS и `COOKIE_SECURE=1`.
