(function () {
  'use strict';

  const TOKEN_KEY = 'cqs.participant.token';
  const NICK_KEY = 'cqs.participant.nickname';
  const main = document.getElementById('playMain');
  const pauseOverlay = document.getElementById('pauseOverlay');
  const connectionBadge = document.getElementById('connectionBadge');
  const connectionText = document.getElementById('connectionText');
  const eventNameEl = document.getElementById('eventName');
  const footerStatus = document.getElementById('footerStatus');
  const toastEl = document.getElementById('toast');
  const scoreFormatter = new Intl.NumberFormat('bg-BG');
  const LETTERS = ['А', 'Б', 'В', 'Г'];

  let token = localStorage.getItem(TOKEN_KEY);
  let participant = null;
  let view = null;
  let joinInfo = null;
  let socket = null;
  let answered = null;
  let personalResult = null;
  let finalResult = null;
  let pendingOptionId = null;
  let pendingAnswer = false;
  let joining = false;
  let lastQuestionId = null;
  let lastSessionId = null;
  let serverOffset = 0;
  let receivedAt = 0;
  let timerInterval = null;
  let visibilityHandler = null;
  let toastTimer = null;
  let restoreTimer = null;
  let restoreFallback = false;
  let syncRequestedFor = new Set();
  let bootstrapped = false;

  function h(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined && text !== null) element.textContent = String(text);
    return element;
  }

  function append(parent, ...children) {
    for (const child of children) {
      if (child === null || child === undefined || child === false) continue;
      if (Array.isArray(child)) append(parent, ...child);
      else if (child instanceof Node) parent.appendChild(child);
      else parent.appendChild(document.createTextNode(String(child)));
    }
    return parent;
  }

  function card(className) {
    return h('section', `state-card ${className || ''}`.trim());
  }

  function eyebrow(text) {
    return h('div', 'eyebrow', text);
  }

  function button(label, variant, onClick, extraClass) {
    const element = h('button', `btn ${variant || 'btn-gold'} ${extraClass || ''}`.trim(), label);
    element.type = 'button';
    if (onClick) element.addEventListener('click', onClick);
    return element;
  }

  function avatarLetter(name) {
    return (String(name || '?').trim().charAt(0) || '?').toLocaleUpperCase('bg-BG');
  }

  function characterEmoji(character) {
    if (!character) return '✨';
    return {
      santa: '🎅',
      snow_white: '👸',
      rudolph: '🦌',
      elf: '🧝',
      custom: '✨'
    }[character.type] || '✨';
  }

  function characterOrb(character) {
    const orb = h('div', 'character-orb');
    if (character?.media?.kind === 'image' && character.media.url) {
      const image = h('img');
      image.src = character.media.url;
      image.alt = character.name || 'Коледен герой';
      image.loading = 'lazy';
      orb.appendChild(image);
    } else {
      orb.textContent = characterEmoji(character);
      orb.setAttribute('aria-hidden', 'true');
    }
    return orb;
  }

  function setConnection(mode, text) {
    connectionBadge.classList.remove('is-online', 'is-offline', 'is-connecting');
    connectionBadge.classList.add(`is-${mode}`);
    connectionText.textContent = text;
  }

  function showToast(message, kind = 'info') {
    if (!message) return;
    toastEl.textContent = message;
    toastEl.hidden = false;
    toastEl.classList.toggle('is-error', kind === 'error');
    requestAnimationFrame(() => toastEl.classList.add('is-visible'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.remove('is-visible');
      setTimeout(() => {
        toastEl.hidden = true;
      }, 220);
    }, kind === 'error' ? 5200 : 3600);
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options
    });
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      const error = new Error(data?.message || 'Възникна грешка. Опитайте отново.');
      error.code = data?.error || 'HTTP_ERROR';
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function applyView(nextView) {
    if (!nextView) return;
    if (
      nextView.sessionId &&
      lastSessionId &&
      nextView.sessionId !== lastSessionId
    ) {
      answered = null;
      personalResult = null;
      finalResult = null;
      lastQuestionId = null;
      syncRequestedFor = new Set();
    }
    if (nextView.sessionId) lastSessionId = nextView.sessionId;
    view = nextView;
    receivedAt = Date.now();
    if (Number.isFinite(nextView.serverNow)) {
      serverOffset = nextView.serverNow - Date.now();
    }
    if (nextView.eventName) {
      eventNameEl.textContent = nextView.eventName;
    }
    if (nextView.quiz?.title) {
      document.title = `${nextView.quiz.title} · Коледна викторина`;
    }
    const question = nextView.currentQuestion;
    if (question) {
      if (question.id !== lastQuestionId) {
        lastQuestionId = question.id;
        answered = null;
        personalResult = null;
        pendingOptionId = null;
      }
      if (answered && answered.questionId !== question.id) {
        answered = null;
      }
    }
  }

  function currentServerNow() {
    return Date.now() + serverOffset;
  }

  function stopTimer() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
    if (visibilityHandler) {
      document.removeEventListener('visibilitychange', visibilityHandler);
      visibilityHandler = null;
    }
  }

  function startTimer(question) {
    stopTimer();
    if (!question) return;
    const valueEl = document.getElementById('timerValue');
    const timerEl = document.querySelector('.question-timer');
    const barEl = document.getElementById('timerBar');
    const totalMs = question.timeLimit * 1000;
    if (!valueEl || !barEl) return;

    const update = () => {
      let remaining;
      if (question.paused) {
        remaining = question.remainingMs;
      } else if (Number.isFinite(question.endsAt)) {
        remaining = question.endsAt - currentServerNow();
      } else {
        remaining = question.remainingMs;
      }
      remaining = Math.max(0, Number(remaining) || 0);
      const seconds = Math.ceil(remaining / 1000);
      valueEl.textContent = String(seconds);
      valueEl.setAttribute('aria-label', `${seconds} секунди`);
      barEl.style.transform = `scaleX(${Math.max(0, Math.min(1, remaining / totalMs))})`;
      const urgent = remaining <= 5000 && !question.paused;
      timerEl?.classList.toggle('is-urgent', urgent);
      barEl.parentElement?.classList.toggle('is-urgent', urgent);
      if (remaining <= 0 && !question.paused && !answered) {
        document.querySelectorAll('.answer-btn').forEach((btn) => {
          if (!btn.classList.contains('is-selected')) btn.disabled = true;
        });
      }
    };

    update();
    if (!question.paused) timerInterval = setInterval(update, 100);
    visibilityHandler = () => {
      if (!document.hidden) update();
    };
    document.addEventListener('visibilitychange', visibilityHandler, { passive: true });
  }

  function setPauseState() {
    const paused = Boolean(participant && view?.paused && view?.state === 'question');
    pauseOverlay.hidden = !paused;
  }

  function updateLiveStats(stats) {
    if (!stats) return;
    document.querySelectorAll('[data-live-count="registered"]').forEach((el) => {
      el.textContent = scoreFormatter.format(stats.registeredParticipants ?? 0);
    });
    document.querySelectorAll('[data-live-count="connected"]').forEach((el) => {
      el.textContent = scoreFormatter.format(stats.connectedParticipants ?? 0);
    });
  }

  function updateFooter() {
    if (view?.quiz?.title) footerStatus.textContent = view.quiz.title;
    else if (joinInfo?.eventName) footerStatus.textContent = joinInfo.eventName;
  }

  function clearParticipation() {
    token = null;
    participant = null;
    answered = null;
    personalResult = null;
    finalResult = null;
    pendingOptionId = null;
    pendingAnswer = false;
    restoreFallback = false;
    clearTimeout(restoreTimer);
    localStorage.removeItem(TOKEN_KEY);
    if (socket) {
      socket.auth = {};
      if (socket.connected) socket.emit('participant:waiting');
    }
  }

  async function onAuthFailure(payload) {
    if (!token && !participant) return;
    clearParticipation();
    showToast(
      payload?.message || 'Не успяхме да възстановим участието. Въведете прякора си отново.',
      'error'
    );
    await refreshPublicSilently();
    render();
  }

  function scheduleRestoreFallback() {
    clearTimeout(restoreTimer);
    restoreFallback = false;
    if (!token || participant) return;
    restoreTimer = setTimeout(() => {
      if (token && !participant) {
        restoreFallback = true;
        render();
      }
    }, 7000);
  }

  function requestSync() {
    if (!socket?.connected || !participant) return;
    socket.timeout(6000).emit('participant:sync', {}, (error) => {
      if (error) {
        // Socket.IO ще се опита да се свърже отново; не показваме тревога при единичен пропуск.
      }
    });
  }

  // ------------------------------------------------------------------ render helpers

  function renderLoading(message) {
    stopTimer();
    main.replaceChildren();
    const box = card('loading-card');
    const spinner = h('div', 'spinner spinner-lg');
    spinner.setAttribute('aria-hidden', 'true');
    append(box, spinner, h('h1', null, message || 'Зареждаме коледното настроение…'), h('p', null, 'Само миг.'));
    main.appendChild(box);
  }

  function renderNetworkError() {
    stopTimer();
    const box = card('result-scene');
    append(
      box,
      h('div', 'result-icon bad', '⚡'),
      eyebrow('Връзка'),
      h('h1', null, 'Няма връзка със сървъра'),
      h(
        'p',
        'lead',
        'Проверете дали телефонът е в същата Wi-Fi мрежа и опитайте отново. Не затваряйте страницата.'
      )
    );
    const retry = button('Опитай отново', 'btn-gold', () => {
      renderLoading('Свързваме се отново…');
      refreshPublic();
      if (socket && !socket.connected) socket.connect();
    });
    retry.style.width = '100%';
    box.appendChild(retry);
    main.replaceChildren(box);
  }

  function renderWaiting(message) {
    stopTimer();
    const stateName = view?.state || 'idle';
    const quizTitle = view?.quiz?.title || joinInfo?.eventName || 'Коледната викторина';
    const ended = stateName === 'final_results';
    const started = ['intro', 'video', 'question', 'question_closed', 'answer_reveal', 'leaderboard'].includes(
      stateName
    );
    const box = card('wait-card');
    append(
      box,
      h('div', 'hero-ornament', ended ? '🎁' : started ? '❄' : '🕯'),
      eyebrow(ended ? 'Финал' : started ? 'Играта започна' : 'Очакваме домакина'),
      h('h1', null, message || (ended ? 'Благодарим за участието!' : started ? 'Играта вече започна' : 'Лобито още не е отворено')),
      h(
        'p',
        'lead',
        ended
          ? 'Надяваме се да се забавлявахте. Следващата игра ще започне съвсем скоро.'
          : started
            ? 'Присъединяването към тази игра е затворено. Попитайте домакина за следващия рунд.'
            : 'Сканирахте QR кода правилно. Щом домакинът отвори лобито, тук ще се появи формата за включване.'
      )
    );
    if (!ended && !started) {
      const dots = h('div', 'waiting-dots');
      append(dots, h('i'), h('i'), h('i'), h('span', null, 'Изчакваме началото'));
      box.appendChild(dots);
      if (view?.stats?.registeredParticipants > 0) {
        const count = h('div', 'lobby-count');
        append(
          count,
          h('strong', null, scoreFormatter.format(view.stats.registeredParticipants)),
          h('span', null, 'участници вече са в лобито')
        );
        box.appendChild(count);
      }
    }
    const retry = button('Провери отново', 'btn-ghost', () => {
      renderLoading('Проверяваме състоянието…');
      refreshPublic();
    });
    retry.style.width = '100%';
    retry.style.marginTop = '20px';
    box.appendChild(retry);
    const quiz = h('p', 'waiting-note', quizTitle);
    box.appendChild(quiz);
    main.replaceChildren(box);
    updateFooter();
  }

  function renderJoin() {
    stopTimer();
    const box = card('join-scene');
    append(
      box,
      h('div', 'hero-ornament', '🎄'),
      eyebrow('Влез в играта'),
      h('h1', null, view?.quiz?.title || 'Коледната викторина'),
      h(
        'p',
        'lead',
        'Измисли си прякор и се включи. Няма регистрация, няма приложение — само коледно настроение.'
      )
    );
    const form = h('form', 'join-form');
    form.noValidate = true;
    const label = h('label', 'sr-only', 'Твоят прякор');
    label.setAttribute('for', 'nickname');
    const input = h('input', 'input nickname-input');
    input.id = 'nickname';
    input.name = 'nickname';
    input.type = 'text';
    input.maxLength = 24;
    input.minLength = 2;
    input.required = true;
    input.autocomplete = 'nickname';
    input.autocapitalize = 'words';
    input.spellcheck = false;
    input.enterKeyHint = 'go';
    input.placeholder = 'Например: Снежко';
    input.value = localStorage.getItem(NICK_KEY) || '';
    input.setAttribute('aria-describedby', 'joinHint');
    const errorBox = h('div', 'form-error');
    errorBox.id = 'joinError';
    errorBox.hidden = true;
    errorBox.setAttribute('role', 'alert');
    const submit = h('button', 'btn btn-gold btn-join', 'Влез в играта');
    submit.type = 'submit';
    const hint = h('p', 'join-hint');
    hint.id = 'joinHint';
    append(
      hint,
      '2–24 букви или цифри. Ако прякорът е зает, ще добавим номер. ',
      h('strong', null, 'Без вулгарни или обидни думи / No vulgar or offensive words. '),
      'Отговаряй само веднъж на въпрос.'
    );
    append(form, label, input, errorBox, submit, hint);
    form.addEventListener('submit', async (submitEvent) => {
      submitEvent.preventDefault();
      if (joining) return;
      const nickname = input.value.trim();
      if (nickname.length < 2) {
        errorBox.textContent = 'Въведи прякор с поне 2 символа.';
        errorBox.hidden = false;
        input.focus();
        return;
      }
      if (nickname.length > 24) {
        errorBox.textContent = 'Прякорът е твърде дълъг (максимум 24 символа).';
        errorBox.hidden = false;
        input.focus();
        return;
      }
      joining = true;
      errorBox.hidden = true;
      submit.disabled = true;
      submit.textContent = 'Включваме те…';
      input.disabled = true;
      try {
        const data = await api('/api/public/participants/join', {
          method: 'POST',
          body: JSON.stringify({ nickname })
        });
        token = data.token;
        participant = data.participant;
        localStorage.setItem(TOKEN_KEY, token);
        localStorage.setItem(NICK_KEY, participant.nickname);
        socket.auth = { token };
        if (socket.connected) {
          socket.timeout(8000).emit('participant:attach', { token }, (error, response) => {
            if (error || !response?.ok) {
              onAuthFailure(response?.error || { message: 'Не успяхме да те свържем. Опитай отново.' });
            }
          });
        } else {
          socket.connect();
        }
        if (data.participant.nickname !== nickname) {
          showToast(`Прякорът „${nickname}“ беше зает — включихме те като „${data.participant.nickname}“.`);
        } else {
          showToast('Успешно се включи! Изчакай домакина.');
        }
        render();
      } catch (error) {
        errorBox.textContent = error.message || 'Не успяхме да те включим. Опитай отново.';
        errorBox.hidden = false;
        if (error.code === 'JOIN_CLOSED' || error.code === 'SESSION_FULL') {
          await refreshPublicSilently();
          render();
          if (error.code === 'SESSION_FULL') showToast(error.message, 'error');
        }
      } finally {
        joining = false;
        submit.disabled = false;
        submit.textContent = 'Влез в играта';
        input.disabled = false;
      }
    });
    box.appendChild(form);
    main.replaceChildren(box);
    updateFooter();
    if (!input.value) setTimeout(() => input.focus({ preventScroll: true }), 120);
  }

  function playerChip() {
    const chip = h('div', 'player-chip');
    append(chip, h('span', 'avatar', avatarLetter(participant?.nickname)), h('span', null, participant?.nickname || 'Участник'));
    return chip;
  }

  function renderLobby() {
    stopTimer();
    const box = card('lobby-scene');
    append(
      box,
      h('div', 'hero-ornament', '🎄'),
      eyebrow('Ти си в играта'),
      playerChip(),
      h('h1', null, view?.quiz?.title || 'Коледната викторина'),
      h('p', 'lead', 'Домакинът подготвя първия въпрос. Дръж телефона буден и погледни големия екран.')
    );
    const count = h('div', 'lobby-count');
    const number = h('strong', null, scoreFormatter.format(view?.stats?.registeredParticipants ?? 0));
    number.dataset.liveCount = 'registered';
    append(count, number, h('span', null, 'участници в лобито'));
    box.appendChild(count);
    const tips = h('div', 'tips');
    append(tips, h('h2', null, 'Как се играе'));
    const list = h('ul');
    append(
      list,
      h('li', null, 'Всеки въпрос има четири отговора и ограничено време.'),
      h('li', null, 'Избери един отговор. След запис не можеш да го промениш.'),
      h('li', null, 'Колкото по-бързо отговориш правилно, толкова повече точки получаваш.'),
      h('li', null, 'Гледай големия екран за верния отговор и класирането.')
    );
    tips.appendChild(list);
    box.appendChild(tips);
    const dots = h('div', 'waiting-dots');
    append(dots, h('i'), h('i'), h('i'), h('span', null, 'Изчакваме старта'));
    box.appendChild(dots);
    main.replaceChildren(box);
    updateFooter();
  }

  function renderIntro() {
    stopTimer();
    const box = card('stage-scene');
    append(
      box,
      h('div', 'hero-ornament', '🌟'),
      eyebrow('След малко'),
      h('h1', null, 'Пригответе се!'),
      h('p', 'quiz-title', view?.quiz?.title || ''),
      h('p', 'lead', 'Погледнете големия екран. Първият въпрос идва съвсем скоро.'),
      h('div', 'screen-hint')
    );
    box.querySelector('.screen-hint').textContent = '📺 Оставете телефона в ръка — ще отговаряте тук.';
    main.replaceChildren(box);
    updateFooter();
  }

  function renderVideo() {
    stopTimer();
    const kind = view?.videoStage?.media?.kind;
    const box = card('stage-scene');
    append(
      box,
      h('div', 'hero-ornament', kind === 'audio' ? '🎵' : '🎬'),
      eyebrow('На големия екран'),
      h('h1', null, 'Гледайте екрана'),
      h(
        'p',
        'lead',
        kind === 'audio'
          ? 'Звучи коледна музика. Въпросът ще се появи на телефона след броени секунди.'
          : 'Върви коледен клип. Въпросът ще се появи тук веднага след него.'
      )
    );
    const dots = h('div', 'waiting-dots');
    append(dots, h('i'), h('i'), h('i'), h('span', null, 'Бъдете готови'));
    box.appendChild(dots);
    main.replaceChildren(box);
    updateFooter();
  }

  function renderQuestion() {
    const question = view?.currentQuestion;
    const box = card('question-scene');
    if (!question) {
      main.replaceChildren(box);
      return;
    }
    const top = h('div', 'question-top');
    const meta = h('div', 'question-meta');
    append(meta, h('span', 'question-number', `${question.number}/${question.total}`), h('span', null, 'Въпрос'));
    const timer = h('div', 'question-timer');
    timer.setAttribute('role', 'timer');
    timer.setAttribute('aria-live', 'off');
    append(timer, h('span', 'timer-icon', '⏱'), h('span', null, ''));
    const timerValue = h('span', null, String(question.timeLimit));
    timerValue.id = 'timerValue';
    timer.lastElementChild.replaceWith(timerValue);
    top.append(meta, timer);

    const track = h('div', 'timer-track');
    const bar = h('div', 'timer-bar');
    bar.id = 'timerBar';
    track.appendChild(bar);

    const characterRow = h('div', 'question-character');
    const characterCopy = h('div', 'character-copy');
    append(characterCopy, h('strong', null, question.character?.name || 'Коледен герой'), h('small', null, 'Те пита'));
    characterRow.append(characterOrb(question.character), characterCopy);

    const heading = h('h2', 'question-text', question.text);
    heading.id = 'questionText';
    let questionImage = null;
    if (question.media?.kind === 'image' && question.media.url) {
      const figure = h('figure', 'question-media-image');
      const image = h('img');
      image.src = question.media.url;
      image.alt = question.media.originalName || 'Изображение към въпроса';
      image.loading = 'eager';
      figure.appendChild(image);
      questionImage = figure;
    }
    const answers = h('div', 'answers');
    const selectedId = answered?.questionId === question.id ? answered.selectedOptionId : null;
    const isLocked = Boolean(selectedId) || pendingAnswer;
    question.options.forEach((option, index) => {
      const answerButton = h('button', 'answer-btn');
      answerButton.type = 'button';
      answerButton.dataset.optionId = String(option.id);
      answerButton.disabled = isLocked || Boolean(question.paused);
      answerButton.setAttribute(
        'aria-label',
        `${LETTERS[index] || index + 1}. ${option.text}${selectedId === option.id ? ' — избран отговор' : ''}`
      );
      const letter = h('span', 'answer-letter', LETTERS[index] || String(index + 1));
      const text = h('span', 'answer-text', option.text);
      const check = h('span', 'answer-check', '✓');
      check.setAttribute('aria-hidden', 'true');
      append(answerButton, letter, text, check);
      if (selectedId === option.id) {
        answerButton.classList.add('is-selected');
        answerButton.setAttribute('aria-pressed', 'true');
      }
      if (isLocked && selectedId !== option.id) answerButton.classList.add('is-dimmed');
      answerButton.addEventListener('click', () => chooseAnswer(option.id));
      answers.appendChild(answerButton);
    });

    box.append(top, track, characterRow, heading);
    if (questionImage) box.appendChild(questionImage);
    box.appendChild(answers);

    if (selectedId) {
      const confirmation = h('div', 'answer-confirmation');
      confirmation.setAttribute('role', 'status');
      append(confirmation, h('span', 'check', '✓'), h('span', null, 'Отговорът е записан. Изчакай края на въпроса.'));
      box.appendChild(confirmation);
    } else if (pendingAnswer) {
      const confirmation = h('div', 'answer-confirmation');
      const spinner = h('div', 'spinner');
      spinner.setAttribute('aria-hidden', 'true');
      append(confirmation, spinner, h('span', null, 'Записваме отговора…'));
      box.appendChild(confirmation);
    } else {
      const footnote = h('p', 'answer-footnote', 'Избери един отговор. След запис не можеш да го промениш.');
      box.appendChild(footnote);
    }

    main.replaceChildren(box);
    updateFooter();
    startTimer(question);
  }

  function renderClosed() {
    stopTimer();
    const didAnswer = answered && answered.questionId === view?.currentQuestion?.id;
    const box = card('result-scene');
    append(
      box,
      h('div', 'result-icon', '⏳'),
      eyebrow('Отговорите са заключени'),
      h('h1', null, didAnswer ? 'Отговорът е записан' : 'Времето изтече'),
      h(
        'p',
        'lead',
        didAnswer
          ? 'Изчакай да видим верния отговор и колко точки си спечелил.'
          : 'Този път не успя да отговориш. Приготви се за следващия въпрос!'
      ),
      h('div', 'waiting-note', 'Верният отговор се показва след малко.')
    );
    main.replaceChildren(box);
    updateFooter();
  }

  function renderReveal() {
    stopTimer();
    const question = view?.currentQuestion;
    const correctId = question?.correctOptionId;
    const correctOption = question?.options?.find((option) => option.id === correctId);
    const didAnswer = answered && answered.questionId === question?.id;
    const selectedId = didAnswer ? answered.selectedOptionId : null;
    const result = personalResult && personalResult.questionId === question?.id ? personalResult : null;
    const isCorrect = result ? result.isCorrect : selectedId ? selectedId === correctId : false;
    const points = result ? result.points : null;

    const box = card('result-scene');
    const icon = h(
      'div',
      `result-icon ${didAnswer ? (isCorrect ? 'good' : 'bad') : ''}`,
      didAnswer ? (isCorrect ? '🎉' : '❄') : '⏰'
    );
    box.appendChild(icon);
    box.appendChild(eyebrow(didAnswer ? (isCorrect ? 'Правилен отговор' : 'Не този път') : 'Пропуснат въпрос'));
    box.appendChild(
      h(
        'h1',
        null,
        didAnswer
          ? isCorrect
            ? 'Браво, познал си!'
            : 'Не се отчайвай!'
          : 'Този въпрос мина без отговор'
      )
    );
    box.appendChild(
      h(
        'p',
        'lead',
        didAnswer
          ? isCorrect
            ? 'Коледната звезда е на твоя страна. Ето колко точки добавяш към резултата си.'
            : 'Следващият въпрос е нова възможност да спечелиш точки.'
          : 'Можеш да наваксаш със следващите въпроси. Гледай екрана!'
      )
    );

    const correctBox = h('div', 'correct-answer-box');
    append(correctBox, h('span', 'label', 'Верен отговор'), h('strong', null, correctOption?.text || '—'));
    box.appendChild(correctBox);

    if (didAnswer) {
      const pointsBadge = h('div', `points-badge ${isCorrect && points === 0 ? 'is-zero' : ''}`);
      append(
        pointsBadge,
        h('strong', null, points === null ? '…' : `+${scoreFormatter.format(points)}`),
        h('span', null, 'точки')
      );
      box.appendChild(pointsBadge);
      if (points === null) {
        box.appendChild(h('p', 'waiting-note', 'Изчисляваме точките…'));
      }
    } else {
      box.appendChild(h('p', 'waiting-note', 'Към резултата не се добавят точки за този въпрос.'));
    }

    if (question?.total && question.number < question.total) {
      box.appendChild(h('p', 'waiting-note', 'След малко: класиране и следващ въпрос.'));
    } else {
      box.appendChild(h('p', 'waiting-note', 'Последен въпрос! Скоро ще видим финалното класиране.'));
    }

    main.replaceChildren(box);
    updateFooter();
    if (didAnswer && points === null && !syncRequestedFor.has(`result:${question.id}`)) {
      syncRequestedFor.add(`result:${question.id}`);
      requestSync();
    }
  }

  function renderLeaderboard() {
    stopTimer();
    const box = card('result-scene');
    append(
      box,
      h('div', 'hero-ornament', '🏆'),
      eyebrow('Класиране'),
      h('h1', null, 'Ето кой води'),
      h('p', 'lead', 'Гледай големия екран за пълната класация. Следващият въпрос идва скоро.')
    );
    const list = h('div', 'leaderboard-list');
    const rows = Array.isArray(view?.leaderboard) ? view.leaderboard : [];
    if (rows.length === 0) {
      list.appendChild(h('p', 'waiting-note', 'Класирането се изчислява…'));
    }
    for (const row of rows) {
      const rowEl = h('div', `leaderboard-row ${row.participantId === participant?.id ? 'is-me' : ''}`);
      append(
        rowEl,
        h('span', 'leaderboard-rank', row.rank),
        h('span', 'leaderboard-name', `${row.nickname}${row.participantId === participant?.id ? ' (ти)' : ''}`),
        h('span', 'leaderboard-score', `${scoreFormatter.format(row.totalScore)} т.`)
      );
      list.appendChild(rowEl);
    }
    box.appendChild(list);
    main.replaceChildren(box);
    updateFooter();
  }

  function podiumMini(podium) {
    const wrapper = h(
      'div',
      `podium-mini ${podium?.length === 1 ? 'is-single' : podium?.length === 2 ? 'is-double' : ''}`.trim()
    );
    const places = [podium?.[1], podium?.[0], podium?.[2]];
    const labels = ['2', '1', '3'];
    const medals = ['🥈', '🥇', '🥉'];
    places.forEach((place, index) => {
      if (!place) return;
      const item = h(
        'div',
        `podium-place ${labels[index] === '1' ? 'first' : ''}`
      );
      append(
        item,
        h('span', 'medal', medals[index]),
        h('span', 'name', place.nickname),
        h('span', 'score', `${scoreFormatter.format(place.totalScore)} т.`)
      );
      wrapper.appendChild(item);
    });
    return wrapper;
  }

  function renderFinal() {
    stopTimer();
    const question = view?.currentQuestion;
    const fromBoard = view?.leaderboard?.find((row) => row.participantId === participant?.id) || null;
    const me = finalResult || fromBoard;
    const box = card('final-scene');
    append(
      box,
      eyebrow('Финал'),
      h('h1', null, me && me.rank <= 3 ? (me.rank === 1 ? 'Шампион!' : 'На подиума!') : 'Браво за участието!')
    );
    if (me) {
      const rank = h('div', 'final-rank');
      append(rank, h('span', 'hash', 'МЯСТО'), h('strong', null, me.rank));
      box.appendChild(rank);
      box.appendChild(h('div', 'final-score', scoreFormatter.format(me.totalScore)));
      box.appendChild(h('div', 'final-score-label', 'общо точки'));
      const stats = h('div', 'final-stats');
      const stat1 = h('div', 'final-stat');
      append(stat1, h('strong', null, me.correctCount), h('span', null, 'верни отговори'));
      const stat2 = h('div', 'final-stat');
      append(stat2, h('strong', null, me.answeredCount), h('span', null, 'изпратени отговора'));
      append(stats, stat1, stat2);
      box.appendChild(stats);
    } else {
      box.appendChild(h('div', 'spinner spinner-lg'));
      box.appendChild(h('p', 'waiting-note', 'Изчисляваме твоето място…'));
    }
    const podium = view?.podium?.length ? view.podium : (view?.leaderboard || []).slice(0, 3);
    if (podium.length) {
      box.appendChild(podiumMini(podium));
    }
    append(
      box,
      h('p', 'final-thanks', 'Благодарим ти за коледното настроение! ❄ Весели празници!'),
      h('p', 'waiting-note', 'Можеш да затвориш страницата. Резултатите остават при домакина.')
    );
    main.replaceChildren(box);
    updateFooter();
    if (!me && !syncRequestedFor.has('final')) {
      syncRequestedFor.add('final');
      requestSync();
    }
    if (!me && socket?.connected) {
      // При закъснял персонален резултат сървърът ще изпрати participant:final.
    }
  }

  function renderRestore() {
    stopTimer();
    const box = card('loading-card');
    append(
      box,
      h('div', 'hero-ornament', '❄'),
      eyebrow('Връщаме те в играта'),
      h('h1', null, restoreFallback ? 'Възстановяването се забави' : 'Свързваме те с играта…'),
      h(
        'p',
        null,
        restoreFallback
          ? 'Провери връзката си и опитай отново. Ако играта е приключила, ще можеш да се включиш в нова.'
          : 'Намерихме запазено участие. Връщаме те на сцената.'
      )
    );
    if (restoreFallback) {
      const retry = button('Опитай отново', 'btn-gold', () => {
        renderLoading('Свързваме се отново…');
        socket.connect();
        requestSync();
        refreshPublic();
      });
      retry.style.width = '100%';
      const renew = button('Влез с нов прякор', 'btn-ghost', () => {
        clearParticipation();
        render();
      });
      renew.style.width = '100%';
      renew.style.marginTop = '8px';
      append(box, retry, renew);
    } else {
      const spinner = h('div', 'spinner spinner-lg');
      spinner.setAttribute('aria-hidden', 'true');
      box.appendChild(spinner);
    }
    main.replaceChildren(box);
  }

  function render() {
    setPauseState();
    updateFooter();
    if (!view) {
      if (!bootstrapped) renderLoading();
      else renderNetworkError();
      return;
    }
    if (!participant && token) {
      renderRestore();
      scheduleRestoreFallback();
      return;
    }
    clearTimeout(restoreTimer);
    if (!participant) {
      if (view.state === 'lobby' && view.status === 'active') renderJoin();
      else renderWaiting();
      return;
    }
    switch (view.state) {
      case 'lobby':
        renderLobby();
        break;
      case 'intro':
        renderIntro();
        break;
      case 'video':
        renderVideo();
        break;
      case 'question':
        renderQuestion();
        break;
      case 'question_closed':
        renderClosed();
        break;
      case 'answer_reveal':
        renderReveal();
        break;
      case 'leaderboard':
        renderLeaderboard();
        break;
      case 'final_results':
        renderFinal();
        break;
      default:
        renderWaiting();
    }
  }

  async function chooseAnswer(optionId) {
    const question = view?.currentQuestion;
    if (
      !question ||
      view?.state !== 'question' ||
      view?.paused ||
      pendingAnswer ||
      (answered && answered.questionId === question.id)
    ) {
      return;
    }
    if (!socket?.connected) {
      showToast('Няма връзка. Изчакай секунда и опитай отново.', 'error');
      return;
    }
    pendingAnswer = true;
    pendingOptionId = optionId;
    render();
    socket.timeout(10000).emit(
      'participant:answer',
      { questionId: question.id, optionId },
      (error, response) => {
        pendingAnswer = false;
        pendingOptionId = null;
        if (error) {
          showToast('Връзката се забави. Провери дали отговорът е записан.', 'error');
          requestSync();
          render();
          return;
        }
        if (!response?.ok) {
          const code = response?.error?.code;
          showToast(response?.error?.message || 'Отговорът не беше приет.', 'error');
          if (code === 'QUESTION_CLOSED' || code === 'GAME_PAUSED' || code === 'QUESTION_CHANGED') {
            requestSync();
          }
          render();
          return;
        }
        answered = {
          questionId: question.id,
          selectedOptionId: response.optionId ?? optionId
        };
        showToast(response.alreadyAnswered ? 'Този отговор вече беше записан.' : 'Отговорът е записан!');
        render();
      }
    );
  }

  // ------------------------------------------------------------------ data flow

  async function refreshPublicSilently() {
    try {
      const data = await api('/api/public/state');
      if (data?.state) applyView(data.state);
      if (data?.joinState) {
        view = { ...view, joinLocked: data.state?.joinLocked };
      }
    } catch {
      // Тихо; Socket.IO ще опита отново.
    }
  }

  async function refreshPublic() {
    try {
      const [stateResult, infoResult] = await Promise.allSettled([
        api('/api/public/state'),
        api('/api/public/join-info')
      ]);
      if (infoResult.status === 'fulfilled') {
        joinInfo = infoResult.value;
        if (joinInfo.eventName) eventNameEl.textContent = joinInfo.eventName;
      }
      if (stateResult.status === 'fulfilled' && stateResult.value?.state) {
        applyView(stateResult.value.state);
      }
      bootstrapped = true;
      if (!view) renderNetworkError();
      else render();
    } catch {
      bootstrapped = true;
      if (!view) renderNetworkError();
      else render();
    }
  }

  function handleSync(sync) {
    if (!sync?.participant) return;
    clearTimeout(restoreTimer);
    restoreFallback = false;
    participant = sync.participant;
    if (sync.state) applyView(sync.state);
    if (sync.myAnswer && view?.currentQuestion) {
      if (sync.myAnswer.questionId === view.currentQuestion.id) {
        answered = {
          questionId: sync.myAnswer.questionId,
          selectedOptionId: sync.myAnswer.selectedOptionId
        };
        if (sync.myAnswer.isCorrect !== undefined) {
          personalResult = {
            questionId: sync.myAnswer.questionId,
            isCorrect: Boolean(sync.myAnswer.isCorrect),
            points: Number(sync.myAnswer.points || 0),
            responseMs: sync.myAnswer.responseMs
          };
        }
      }
    } else if (
      view?.currentQuestion &&
      ['question', 'question_closed', 'answer_reveal'].includes(view.state)
    ) {
      answered = null;
    }
    if (sync.finalResult) finalResult = sync.finalResult;
    setConnection('online', 'На линия');
    render();
  }

  function setupSocket() {
    socket = io('/play', {
      auth: token ? { token } : {},
      transports: ['websocket', 'polling'],
      tryAllTransports: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 450,
      reconnectionDelayMax: 5000,
      timeout: 9000
    });

    socket.on('connect', () => {
      setConnection('online', 'На линия');
      if (token && participant) {
        socket.auth = { token };
      }
      if (token && !participant) {
        scheduleRestoreFallback();
      }
    });

    socket.on('disconnect', () => {
      setConnection('offline', 'Връзката се възстановява');
    });

    socket.io.on('reconnect_attempt', () => {
      setConnection('connecting', 'Свързване…');
    });

    socket.on('connect_error', () => {
      setConnection('offline', 'Няма връзка');
    });

    socket.on('public:state', (publicView) => {
      if (participant) return;
      applyView(publicView);
      bootstrapped = true;
      if (!token) render();
    });

    socket.on('game:state', (nextView) => {
      if (!participant) return;
      applyView(nextView);
      render();
    });

    socket.on('participant:sync', handleSync);

    socket.on('participant:question-result', (result) => {
      if (!view?.currentQuestion || result.questionId !== view.currentQuestion.id) return;
      personalResult = result;
      render();
    });

    socket.on('participant:final', (result) => {
      finalResult = result;
      if (view?.state === 'final_results') render();
    });

    socket.on('participant:auth-error', (payload) => {
      onAuthFailure(payload);
    });

    socket.on('participant:invalidated', (payload) => {
      clearParticipation();
      showToast(payload?.message || 'Играта беше нулирана. Въведи прякора си отново.', 'error');
      refreshPublicSilently().then(() => render());
    });

    socket.on('participant:session-ended', (payload) => {
      clearParticipation();
      showToast(payload?.message || 'Играта приключи.', 'info');
      setTimeout(() => {
        refreshPublicSilently().then(() => render());
      }, 400);
      render();
    });

    socket.on('play:stats', (payload) => {
      if (!view || !participant) return;
      view.stats = { ...(view.stats || {}), ...(payload.stats || {}) };
      if (view.state === 'lobby') updateLiveStats(payload.stats);
    });
  }

  async function init() {
    setupSocket();
    await refreshPublic();
    if (view?.state === 'idle' && token && !participant) {
      clearParticipation();
      render();
    }
    if (participant && token) {
      socket.auth = { token };
    }
  }

  init().catch(() => {
    bootstrapped = true;
    renderNetworkError();
  });
})();
