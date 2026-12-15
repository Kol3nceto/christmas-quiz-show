(function () {
  'use strict';

  const stage = document.getElementById('stage');
  const main = document.getElementById('screenMain');
  const screenEventName = document.getElementById('screenEventName');
  const screenStateBadge = document.getElementById('screenStateBadge');
  const connectionIndicator = document.getElementById('connectionIndicator');
  const connectionLabel = document.getElementById('connectionLabel');
  const fullscreenBtn = document.getElementById('fullscreenBtn');
  const pauseOverlay = document.getElementById('pauseOverlay');
  const mediaPrompt = document.getElementById('mediaPrompt');
  const mediaPromptBtn = document.getElementById('mediaPromptBtn');
  const connectionOverlay = document.getElementById('connectionOverlay');
  const errorOverlay = document.getElementById('errorOverlay');
  const errorRetryBtn = document.getElementById('errorRetryBtn');
  const footerLeft = document.getElementById('footerLeft');
  const footerRight = document.getElementById('footerRight');
  const scoreFormatter = new Intl.NumberFormat('bg-BG');
  const LETTERS = ['А', 'Б', 'В', 'Г'];
  const NS = 'http://www.w3.org/2000/svg';

  let socket = null;
  let view = null;
  let joinInfo = null;
  let joinInfoLoading = false;
  let joinInfoFailed = false;
  let serverOffset = 0;
  let timerInterval = null;
  let activeMedia = null;
  let connectionTimer = null;
  let initialErrorTimer = null;
  let preloadRoot = null;
  const preloadedUrls = new Set();

  const stateLabels = {
    idle: 'Изчакване',
    lobby: 'Лоби',
    intro: 'Интро',
    video: 'Видео',
    question: 'Въпрос',
    question_closed: 'Заключени отговори',
    answer_reveal: 'Верен отговор',
    leaderboard: 'Класиране',
    final_results: 'Финал'
  };

  function h(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined && text !== null) element.textContent = String(text);
    return element;
  }

  function s(tag, attrs, className) {
    const element = document.createElementNS(NS, tag);
    if (className) element.setAttribute('class', className);
    for (const [key, value] of Object.entries(attrs || {})) element.setAttribute(key, String(value));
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

  function scene(className) {
    return h('section', `scene ${className}`.trim());
  }

  function serverNow() {
    return Date.now() + serverOffset;
  }

  function applyView(nextView) {
    if (!nextView) return;
    view = nextView;
    if (Number.isFinite(nextView.serverNow)) serverOffset = nextView.serverNow - Date.now();
    updateTheme();
    updateHeader();
    if (nextView.eventName) {
      screenEventName.textContent = joinInfo?.eventName || nextView.eventName;
      document.title = nextView.quiz?.title
        ? `${nextView.quiz.title} · Проектор`
        : 'Проектор · Коледно шоу';
    }
  }

  function updateTheme() {
    const theme = view?.quiz?.background || 'aurora';
    stage.dataset.theme = theme;
    const backgroundUrl = view?.quiz?.backgroundMedia?.url;
    if (backgroundUrl) {
      stage.style.setProperty('--quiz-bg', `url("${String(backgroundUrl).replace(/["\\]/g, '')}")`);
    } else {
      stage.style.removeProperty('--quiz-bg');
    }
  }

  function updateHeader() {
    const state = view?.state || 'idle';
    screenStateBadge.textContent = stateLabels[state] || 'Изчакване';
    screenEventName.textContent = joinInfo?.eventName || view?.eventName || 'Училищна викторина';
    stage.dataset.scene = state;
    stage.classList.toggle('is-video', state === 'video');
    if (view?.quiz?.title) {
      footerLeft.textContent = view.quiz.title;
    } else {
      footerLeft.textContent = joinInfo?.eventName || view?.eventName || 'Коледно шоу';
    }
    const question = view?.currentQuestion;
    const number = question ? question.number : view?.currentQuestionIndex >= 0 ? view.currentQuestionIndex + 1 : null;
    const total = view?.totalQuestions;
    switch (state) {
      case 'lobby':
        footerRight.textContent = 'Сканирайте QR кода и се включете';
        break;
      case 'intro':
        footerRight.textContent = 'Пригответе се';
        break;
      case 'video':
        footerRight.textContent = number ? `Видео към въпрос ${number}` : 'Видео';
        break;
      case 'question':
      case 'question_closed':
      case 'answer_reveal':
        footerRight.textContent = number && total ? `Въпрос ${number} от ${total}` : 'Въпрос';
        break;
      case 'leaderboard':
        footerRight.textContent = 'Топ 10 участници';
        break;
      case 'final_results':
        footerRight.textContent = 'Финално класиране';
        break;
      default:
        footerRight.textContent = 'Изчакваме домакина';
    }
  }

  function updateConnection(live, label) {
    connectionIndicator.classList.toggle('is-live', live);
    connectionIndicator.classList.toggle('is-down', !live);
    connectionLabel.textContent = label || (live ? 'На линия' : 'Няма връзка');
  }

  function updateStatsDom(stats) {
    if (!stats) return;
    document.querySelectorAll('[data-screen-registered]').forEach((el) => {
      el.textContent = scoreFormatter.format(stats.registeredParticipants ?? 0);
    });
    document.querySelectorAll('[data-screen-connected]').forEach((el) => {
      el.textContent = scoreFormatter.format(stats.connectedParticipants ?? 0);
    });
    document.querySelectorAll('[data-answered]').forEach((el) => {
      el.textContent = scoreFormatter.format(stats.submittedAnswers ?? 0);
    });
  }

  function setPauseOverlay() {
    pauseOverlay.hidden = !(view?.state === 'question' && view?.paused);
  }

  function stopCountdown() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
  }

  function stopMedia() {
    if (activeMedia?.element) {
      try {
        activeMedia.element.pause();
      } catch {
        // Елементът може вече да е премахнат от DOM.
      }
    }
    activeMedia = null;
    mediaPrompt.hidden = true;
  }

  function showMediaPrompt() {
    if (view?.state === 'video') mediaPrompt.hidden = false;
  }

  async function attemptMediaPlayback({ mutedFallback = true } = {}) {
    const element = activeMedia?.element;
    if (!element) return;
    element.muted = false;
    try {
      await element.play();
      mediaPrompt.hidden = true;
      return;
    } catch {
      if (!mutedFallback) {
        showMediaPrompt();
        return;
      }
    }
    element.muted = true;
    try {
      await element.play();
      showMediaPrompt();
    } catch {
      showMediaPrompt();
    }
  }

  function createVideoElement(media) {
    const video = h('video');
    video.src = media.url;
    video.preload = 'auto';
    video.playsInline = true;
    video.controls = false;
    video.muted = true;
    video.setAttribute('aria-label', 'Видео към въпроса');
    video.addEventListener('click', () => {
      const el = activeMedia?.element;
      if (!el) return;
      if (el.paused) attemptMediaPlayback();
      else el.pause();
    });
    video.addEventListener('error', () => {
      mediaPrompt.hidden = true;
      const error = h('div', 'video-caption');
      append(error, h('strong', null, 'Медията не може да се възпроизведе.'));
      error.style.top = '50%';
      error.style.left = '50%';
      error.style.transform = 'translate(-50%, -50%)';
      error.style.fontSize = '1cqw';
      main.querySelector('.video-scene')?.appendChild(error);
    });
    return video;
  }

  // ------------------------------------------------------------------ scenes

  function renderLoadingScene() {
    const box = scene('loading-scene');
    const spinner = h('div', 'spinner spinner-xl');
    spinner.setAttribute('aria-hidden', 'true');
    append(box, spinner, h('p', null, 'Свързваме проектора със сцената…'));
    main.replaceChildren(box);
  }

  function renderIdleScene() {
    const box = scene('idle-scene');
    const mark = h('div', 'idle-mark', '❄');
    mark.setAttribute('aria-hidden', 'true');
    append(
      box,
      mark,
      h('div', 'idle-kicker', 'Коледно училищно шоу'),
      h('h1', 'idle-title', 'Очакваме домакина'),
      h(
        'p',
        'idle-text',
        'Сцената е готова. Скоро тук ще се появи QR кодът, с който всеки ученик се включва в играта.'
      )
    );
    const pulse = h('div', 'idle-pulse');
    append(pulse, h('i'), h('i'), h('i'), h('span', null, 'Сървърът е на линия'));
    box.appendChild(pulse);
    main.replaceChildren(box);
  }

  function qrCard() {
    const card = h('aside', 'qr-card');
    const topline = h('div', 'qr-topline');
    append(topline, h('span', null, 'Влез в играта'), h('span', null, 'без приложение'));
    card.appendChild(topline);
    const wrap = h('div', 'qr-image-wrap');
    if (joinInfo?.qrDataUrl) {
      const image = h('img', 'qr-image');
      image.src = joinInfo.qrDataUrl;
      image.alt = 'QR код за присъединяване към коледната викторина';
      wrap.appendChild(image);
    } else {
      const placeholder = h('div', 'qr-placeholder');
      placeholder.textContent = joinInfoFailed
        ? 'QR кодът не се зареди. Отворете адреса по-долу.'
        : 'Генерираме QR код…';
      wrap.appendChild(placeholder);
    }
    card.appendChild(wrap);
    const url = h('p', 'qr-url', joinInfo?.joinUrl || 'Зареждаме адрес…');
    url.id = 'qrUrlText';
    card.appendChild(url);
    card.appendChild(
      h(
        'p',
        'qr-hint',
        'Сканирайте с камерата на телефона. Въведете прякор и изчакайте старта.'
      )
    );
    for (const pos of ['tl', 'tr', 'bl', 'br']) {
      const corner = h('span', `qr-corner ${pos}`);
      corner.setAttribute('aria-hidden', 'true');
      card.appendChild(corner);
    }
    return card;
  }

  function renderLobbyScene() {
    const box = scene('lobby-scene');
    const copy = h('div', 'lobby-copy');
    append(copy, h('div', 'eyebrow-screen', 'Лобито е отворено'));
    const title = h('h1', 'lobby-title');
    const quizTitle = view?.quiz?.title || joinInfo?.eventName || 'Коледната викторина';
    title.textContent = quizTitle;
    copy.appendChild(title);
    copy.appendChild(
      h(
        'p',
        'lobby-description',
        view?.quiz?.description ||
          'Сканирайте QR кода, изберете прякор и се пригответе за първия въпрос. Играем заедно, на един екран.'
      )
    );

    const countRow = h('div', 'lobby-count-row');
    const countCard = h('div', 'count-card');
    const number = h('div', 'count-number');
    number.dataset.screenRegistered = '';
    number.textContent = scoreFormatter.format(view?.stats?.registeredParticipants ?? 0);
    const countCopy = h('div', 'count-copy');
    append(countCopy, h('strong', null, 'участници в лобито'), h('span', null, 'Свържете се преди старта'));
    append(countCard, number, countCopy);
    const onlineCard = h('div', 'count-card');
    const onlineNumber = h('div', 'count-number');
    onlineNumber.dataset.screenConnected = '';
    onlineNumber.style.fontSize = '2.3cqw';
    onlineNumber.textContent = scoreFormatter.format(view?.stats?.connectedParticipants ?? 0);
    const onlineCopy = h('div', 'count-copy');
    append(onlineCopy, h('strong', null, 'на линия'), h('span', null, 'устройства с активна връзка'));
    append(onlineCard, onlineNumber, onlineCopy);
    append(countRow, countCard, onlineCard);
    copy.appendChild(countRow);

    const steps = h('div', 'steps-mini');
    const stepsData = [
      ['1', 'Сканирай'],
      ['2', 'Въведи прякор'],
      ['3', 'Изчакай старта']
    ];
    for (const [num, label] of stepsData) {
      const item = h('span');
      append(item, h('b', null, num), label);
      steps.appendChild(item);
    }
    copy.appendChild(steps);
    box.appendChild(copy);
    box.appendChild(qrCard());
    main.replaceChildren(box);
    if (!joinInfo && !joinInfoLoading && !joinInfoFailed) loadJoinInfo();
  }

  function renderIntroScene() {
    const box = scene('intro-scene');
    const badge = h('span', 'intro-badge');
    append(badge, '❄', 'Първият въпрос наближава');
    const title = h('h1', 'intro-title');
    title.textContent = view?.quiz?.title || 'Коледната викторина';
    const description = h(
      'p',
      'intro-description',
      view?.quiz?.description || 'Пригответе телефоните. Скоро започваме!'
    );
    const characters = h('div', 'intro-characters');
    append(
      characters,
      h('span', null, '🎅'),
      h('span', null, '🦌'),
      h('span', null, '🧝')
    );
    const ready = h('div', 'intro-ready', 'Погледнете екрана и се пригответе');
    append(box, badge, title, description, characters, ready);
    main.replaceChildren(box);
  }

  function renderVideoScene() {
    const stageData = view?.videoStage;
    const media = stageData?.media;
    if (!media) {
      const empty = scene('idle-scene');
      append(empty, h('div', 'hero-ornament', '🎬'), h('h1', 'idle-title', 'Очакваме видеото'), h('p', 'idle-text', 'Домакинът подготвя медията.'));
      main.replaceChildren(empty);
      return;
    }
    const box = scene('video-scene');
    const caption = h('div', 'video-caption');
    append(caption, h('strong', null, `Видео към въпрос ${stageData.questionNumber}`), h('span', null, 'Управлява се от домакина'));
    if (media.kind === 'audio') {
      const audio = h('audio');
      audio.src = media.url;
      audio.preload = 'auto';
      audio.muted = true;
      const visual = h('div', 'audio-visual');
      const disc = h('div', 'audio-disc');
      disc.setAttribute('aria-hidden', 'true');
      const title = h('div', 'audio-title', 'Коледна музика');
      const note = h('div', 'audio-note', 'Слушайте и се пригответе за въпроса');
      append(visual, disc, title, note);
      box.append(audio, visual, caption);
      main.replaceChildren(box);
      activeMedia = { element: audio, kind: 'audio' };
    } else {
      const video = createVideoElement(media);
      box.append(video, caption);
      main.replaceChildren(box);
      activeMedia = { element: video, kind: 'video' };
    }
    requestAnimationFrame(() => attemptMediaPlayback());
  }

  function timerRing() {
    const wrap = h('div', 'timer-ring-wrap');
    const svg = s('svg', { viewBox: '0 0 120 120', 'aria-hidden': 'true' }, 'timer-ring');
    const track = s('circle', { cx: 60, cy: 60, r: 52 }, 'track');
    const progress = s('circle', { cx: 60, cy: 60, r: 52 }, 'progress');
    progress.id = 'timerProgress';
    const circumference = 2 * Math.PI * 52;
    progress.setAttribute('stroke-dasharray', String(circumference));
    progress.setAttribute('stroke-dashoffset', String(circumference));
    append(svg, track, progress);
    const seconds = h('span', 'timer-seconds', '0');
    seconds.id = 'timerSeconds';
    append(wrap, svg, seconds);
    return wrap;
  }

  function characterBlock(question) {
    const character = question?.character;
    const block = h('div', 'character-large');
    const orbit = h('div', 'character-orbit');
    if (character?.media?.kind === 'image' && character.media.url) {
      const image = h('img');
      image.src = character.media.url;
      image.alt = character.name || 'Коледен герой';
      orbit.appendChild(image);
    } else {
      orbit.textContent = {
        santa: '🎅',
        snow_white: '👸',
        rudolph: '🦌',
        elf: '🧝',
        custom: '✨'
      }[character?.type] || '✨';
      orbit.setAttribute('aria-hidden', 'true');
    }
    append(
      block,
      orbit,
      h('div', 'character-name', character?.name || 'Коледен герой'),
      h('div', 'character-line', 'задава въпроса')
    );
    if (question?.media?.kind === 'image' && question.media.url) {
      const figure = h('figure', 'question-media-thumb');
      const image = h('img');
      image.src = question.media.url;
      image.alt = question.media.originalName || 'Изображение към въпроса';
      image.loading = 'eager';
      figure.appendChild(image);
      block.appendChild(figure);
    }
    return block;
  }

  function startCountdown(question) {
    stopCountdown();
    const secondsEl = document.getElementById('timerSeconds');
    const progressEl = document.getElementById('timerProgress');
    const wrap = secondsEl?.closest('.timer-ring-wrap');
    if (!secondsEl || !progressEl || !wrap) return;
    const circumference = 2 * Math.PI * 52;
    const total = question.timeLimit * 1000;

    const update = () => {
      let remaining;
      if (question.paused) remaining = question.remainingMs;
      else if (Number.isFinite(question.endsAt)) remaining = question.endsAt - serverNow();
      else remaining = question.remainingMs;
      remaining = Math.max(0, Number(remaining) || 0);
      const seconds = Math.ceil(remaining / 1000);
      secondsEl.textContent = String(seconds);
      const ratio = Math.max(0, Math.min(1, remaining / total));
      progressEl.setAttribute('stroke-dashoffset', String(circumference * (1 - ratio)));
      const urgent = remaining <= 5000 && !question.paused;
      wrap.classList.toggle('is-urgent', urgent);
      wrap.classList.toggle('is-paused', Boolean(question.paused));
    };

    update();
    if (!question.paused) timerInterval = setInterval(update, 100);
  }

  function renderQuestionScene() {
    const question = view?.currentQuestion;
    if (!question) {
      renderIdleScene();
      return;
    }
    const box = scene('question-scene');
    const top = h('div', 'question-topline');
    const round = h('div', 'round-label');
    append(
      round,
      h('span', null, 'Въпрос'),
      h('strong', null, question.number),
      h('span', 'round-total', `/ ${question.total}`)
    );
    const timerZone = h('div', 'timer-zone');
    const answered = h('div', 'answered-pill');
    const answeredNumber = h('strong');
    answeredNumber.dataset.answered = '';
    answeredNumber.textContent = scoreFormatter.format(view?.stats?.submittedAnswers ?? 0);
    append(answered, answeredNumber, h('span', null, 'отговорили'));
    const ring = timerRing();
    append(timerZone, answered, ring);
    append(top, round, timerZone);

    const questionMain = h('div', 'question-main');
    questionMain.appendChild(characterBlock(question));
    const copy = h('div', 'question-copy');
    const questionText = h('h1', 'question-text-screen', question.text);
    copy.appendChild(questionText);
    const grid = h('div', 'answer-grid');
    question.options.forEach((option, index) => {
      const answer = h('div', 'answer-card');
      const letter = h('span', 'answer-letter-screen', LETTERS[index] || String(index + 1));
      const text = h('span', null, option.text);
      append(answer, letter, text);
      grid.appendChild(answer);
    });
    copy.appendChild(grid);
    const bottom = h('div', 'question-bottomline');
    const left = h('span', null, 'Изберете отговора на телефона си');
    const progress = h('div', 'question-progress-mini');
    const progressBar = h('span');
    const questionIndex = Number(question.number) || 1;
    const totalQuestions = Number(question.total) || 1;
    progressBar.style.width = `${Math.min(100, (questionIndex / totalQuestions) * 100)}%`;
    progress.appendChild(progressBar);
    const right = h('span');
    append(right, 'Въпрос ', h('strong', null, questionIndex), ' от ', h('strong', null, totalQuestions));
    append(bottom, left, progress, right);
    copy.appendChild(bottom);
    questionMain.appendChild(copy);
    append(box, top, questionMain);
    main.replaceChildren(box);
    startCountdown(question);
  }

  function renderDistributionScene(reveal) {
    const question = view?.currentQuestion;
    const distribution = view?.distribution;
    const correctId = reveal ? question?.correctOptionId : null;
    const correctOption = question?.options?.find((option) => option.id === correctId);
    const box = scene('result-screen-scene');

    const verdict = h('div', 'verdict-column');
    const icon = h('div', `verdict-icon ${reveal ? 'good' : ''}`, reveal ? '🎉' : '⏳');
    append(verdict, icon);
    verdict.appendChild(h('div', 'verdict-kicker', reveal ? 'Верният отговор е' : 'Отговорите са заключени'));
    const title = h('h1', 'verdict-title');
    title.style.fontSize = reveal ? 'clamp(1.4rem, 2.8cqw, 4rem)' : '';
    title.textContent = reveal ? correctOption?.text || '—' : 'Край на въпроса';
    verdict.appendChild(title);
    verdict.appendChild(
      h(
        'p',
        'verdict-text',
        reveal
          ? `Въпрос ${question?.number || ''} от ${question?.total || ''}. Ето как са отговорили участниците.`
          : `Въпрос ${question?.number || ''} от ${question?.total || ''}. Вижте разпределението, преди да покажем верния отговор.`
      )
    );
    const character = h(
      'div',
      'verdict-corner-character',
      reveal ? '🎅' : '❄'
    );
    character.setAttribute('aria-hidden', 'true');
    verdict.appendChild(character);

    const panel = h('div', 'distribution-panel');
    const head = h('div', 'distribution-head');
    append(
      head,
      h('h2', null, reveal ? 'Как отговориха всички' : 'Разпределение на отговорите'),
      h('span', null, `${scoreFormatter.format(distribution?.answeredCount ?? view?.stats?.submittedAnswers ?? 0)} отговора`)
    );
    panel.appendChild(head);
    const list = h('div', 'distribution-list');
    if (!distribution || !Array.isArray(distribution.options) || distribution.options.length === 0) {
      list.appendChild(h('p', 'verdict-text', 'Няма подадени отговори за този въпрос.'));
    } else {
      for (const option of distribution.options) {
        const isCorrect = reveal && option.id === correctId;
        const row = h('div', `distribution-row ${isCorrect ? 'is-correct' : ''}`);
        const letter = h('span', 'dist-letter', LETTERS[option.position] || String(option.position + 1));
        const copy = h('div', 'dist-copy');
        copy.appendChild(h('span', 'dist-text', option.text));
        const track = h('div', 'dist-track');
        const bar = h('div', 'dist-bar');
        bar.style.setProperty('--bar', `${Math.max(0, Math.min(100, option.percent))}%`);
        track.appendChild(bar);
        copy.appendChild(track);
        const count = h('div', 'dist-count');
        append(count, h('strong', null, scoreFormatter.format(option.count)), h('small', null, `${option.percent}%`));
        append(row, letter, copy, count);
        list.appendChild(row);
      }
    }
    panel.appendChild(list);
    if (reveal && correctOption) {
      const callout = h('div', 'correct-answer-callout');
      append(
        callout,
        h('span', null, 'Точки за верен отговор'),
        h('strong', null, 'До 1000 точки според бързината на отговора')
      );
      panel.appendChild(callout);
    }
    append(box, verdict, panel);
    main.replaceChildren(box);
  }

  function renderLeaderboardScene() {
    const box = scene('leaderboard-scene');
    const head = h('div', 'leaderboard-head');
    const headCopy = h('div');
    const kicker = h(
      'div',
      'leaderboard-kicker',
      view?.state === 'final_results' ? 'Финално класиране' : 'След въпроса'
    );
    const title = h(
      'h1',
      'leaderboard-title',
      view?.state === 'final_results' ? 'Най-добрите в играта' : 'Класиране на живо'
    );
    append(headCopy, kicker, title);
    const sub = h('div', 'leaderboard-sub');
    const index =
      view?.currentQuestionIndex >= 0
        ? Math.min(view.currentQuestionIndex + 1, view?.totalQuestions || 0)
        : 0;
    append(
      sub,
      `След ${index} от ${view?.totalQuestions ?? 0} въпроса`,
      h('br'),
      `${scoreFormatter.format(view?.stats?.registeredParticipants ?? 0)} участници в играта`
    );
    append(head, headCopy, sub);
    box.appendChild(head);

    const rows = Array.isArray(view?.leaderboard) ? view.leaderboard.slice(0, 10) : [];
    const grid = h('div', `leaderboard-grid ${rows.length > 0 && rows.length <= 5 ? 'is-single' : ''}`.trim());
    if (rows.length === 0) {
      const empty = h('p', 'leaderboard-sub');
      empty.textContent = 'Все още няма резултати.';
      grid.appendChild(empty);
    } else {
      const maxScore = Math.max(1, ...rows.map((row) => Number(row.totalScore) || 0));
      rows.forEach((row, indexInList) => {
        const rank = Number(row.rank) || indexInList + 1;
        const rowEl = h(
          'div',
          `leader-row ${rank <= 3 ? 'is-top' : ''} ${rank === 1 ? 'is-first' : rank === 2 ? 'is-second' : rank === 3 ? 'is-third' : ''}`
        );
        const rankEl = h('span', 'leader-rank', rank);
        const mainEl = h('div', 'leader-main');
        const name = h('span', 'leader-name', row.nickname);
        const track = h('div', 'leader-bar-track');
        const bar = h('div', 'leader-bar');
        bar.style.setProperty('--bar', `${Math.max(4, Math.round((Number(row.totalScore) / maxScore) * 100))}%`);
        track.appendChild(bar);
        append(mainEl, name, track);
        const scoreWrap = h('div', 'leader-score-wrap');
        append(scoreWrap, h('span', 'leader-score', scoreFormatter.format(row.totalScore)));
        const scoreBox = h('div');
        scoreBox.appendChild(scoreWrap);
        const delta = h('span', 'leader-delta', `+${scoreFormatter.format(row.scoreDelta ?? 0)}`);
        if (!row.scoreDelta) delta.classList.add('is-zero');
        scoreBox.appendChild(delta);
        append(rowEl, rankEl, mainEl, scoreBox);
        grid.appendChild(rowEl);
      });
    }
    box.appendChild(grid);
    const note = h('div', 'leaderboard-footer-note');
    const isLast =
      view?.totalQuestions && view?.currentQuestionIndex + 1 >= view.totalQuestions;
    append(
      note,
      h('span', null, isLast ? 'Последният въпрос приключи.' : 'Следващият въпрос идва след малко.'),
      h('span', null, 'Точките се изчисляват от сървъра')
    );
    box.appendChild(note);
    main.replaceChildren(box);
  }

  function makeConfetti(count = 46) {
    const wrap = h('div', 'confetti');
    const colors = ['#f0c25e', '#ffe6a0', '#d84242', '#4f91d8', '#4bd6a0', '#f7f2e6'];
    for (let i = 0; i < count; i += 1) {
      const piece = h('i', 'confetti-piece');
      piece.style.left = `${Math.random() * 100}%`;
      piece.style.setProperty('--piece-color', colors[i % colors.length]);
      piece.style.setProperty('--fall-delay', `${(Math.random() * 6).toFixed(2)}s`);
      piece.style.setProperty('--fall-duration', `${(5 + Math.random() * 5).toFixed(2)}s`);
      piece.style.setProperty('--drift', `${(Math.random() * 8 - 4).toFixed(2)}vw`);
      piece.style.setProperty('--piece-rotate', `${Math.random() * 180}deg`);
      wrap.appendChild(piece);
    }
    return wrap;
  }

  function renderFinalScene() {
    const box = scene('final-scene');
    box.appendChild(makeConfetti());
    const podium = Array.isArray(view?.podium) ? view.podium : (view?.leaderboard || []).slice(0, 3);
    append(
      box,
      h('div', 'final-kicker', '❄ Финално класиране ❄'),
      h('h1', 'final-title', 'Победителите'),
      h(
        'p',
        'final-subtitle',
        view?.quiz?.title || 'Коледната викторина'
      )
    );
    if (!podium.length) {
      box.appendChild(h('p', 'final-thanks-screen', 'Все още няма резултати.'));
      main.replaceChildren(box);
      return;
    }
    const podiumEl = h('div', `podium count-${Math.min(3, podium.length)}`);
    const ordered = [podium[1], podium[0], podium[2]];
    const medals = ['🥈', '🥇', '🥉'];
    const labels = ['ВТОРО МЯСТО', 'ПЪРВО МЯСТО', 'ТРЕТО МЯСТО'];
    ordered.forEach((place, index) => {
      if (!place) return;
      const card = h('div', `podium-place ${index === 1 ? 'first' : ''}`);
      const medal = h('div', 'podium-medal', medals[index]);
      medal.setAttribute('aria-hidden', 'true');
      const avatar = h('div', 'podium-avatar');
      avatar.textContent = (place.nickname || '?').trim().charAt(0).toLocaleUpperCase('bg-BG');
      const name = h('div', 'podium-name', place.nickname);
      const score = h('div', 'podium-score');
      append(score, scoreFormatter.format(place.totalScore), h('span', null, ' точки'));
      const label = h('div', 'podium-label', labels[index]);
      append(card, medal, avatar, name, score, label);
      podiumEl.appendChild(card);
    });
    box.appendChild(podiumEl);
    append(
      box,
      h(
        'p',
        'final-thanks-screen',
        `Благодарим на всички ${scoreFormatter.format(view?.stats?.registeredParticipants ?? 0)} участници. Весели празници!`
      )
    );
    main.replaceChildren(box);
  }

  function render() {
    stopCountdown();
    stopMedia();
    setPauseOverlay();
    updateHeader();
    updateStatsDom(view?.stats);
    if (!view) {
      renderLoadingScene();
      return;
    }
    stage.dataset.scene = view.state;
    stage.classList.toggle('is-video', view.state === 'video');
    switch (view.state) {
      case 'idle':
        renderIdleScene();
        break;
      case 'lobby':
        renderLobbyScene();
        break;
      case 'intro':
        renderIntroScene();
        break;
      case 'video':
        renderVideoScene();
        break;
      case 'question':
        renderQuestionScene();
        break;
      case 'question_closed':
        renderDistributionScene(false);
        break;
      case 'answer_reveal':
        renderDistributionScene(true);
        break;
      case 'leaderboard':
        renderLeaderboardScene();
        break;
      case 'final_results':
        renderFinalScene();
        break;
      default:
        renderIdleScene();
    }
  }

  // ------------------------------------------------------------------ QR + data

  async function loadJoinInfo() {
    if (joinInfo || joinInfoLoading) return;
    joinInfoLoading = true;
    try {
      const response = await fetch('/api/public/join-info', { credentials: 'same-origin' });
      if (!response.ok) throw new Error('QR request failed');
      joinInfo = await response.json();
      joinInfoFailed = false;
      screenEventName.textContent = joinInfo.eventName || screenEventName.textContent;
      if (view?.state === 'lobby') render();
    } catch {
      joinInfoFailed = true;
      if (view?.state === 'lobby') render();
    } finally {
      joinInfoLoading = false;
    }
  }

  async function initialLoad() {
    const [infoResult, stateResult] = await Promise.allSettled([
      fetch('/api/public/join-info', { credentials: 'same-origin' }).then((response) => {
        if (!response.ok) throw new Error('QR request failed');
        return response.json();
      }),
      fetch('/api/public/state', { credentials: 'same-origin' }).then((response) => {
        if (!response.ok) throw new Error('State request failed');
        return response.json();
      })
    ]);
    if (infoResult.status === 'fulfilled') {
      joinInfo = infoResult.value;
      joinInfoFailed = false;
      screenEventName.textContent = joinInfo.eventName || screenEventName.textContent;
    } else {
      joinInfoFailed = true;
    }
    if (stateResult.status === 'fulfilled' && stateResult.value?.state) {
      applyView(stateResult.value.state);
      render();
      hideErrorOverlay();
    } else if (!view) {
      renderLoadingScene();
      if (!socket?.connected) {
        initialErrorTimer = setTimeout(() => {
          if (!view) showErrorOverlay();
        }, 4000);
      }
    }
  }

  function showErrorOverlay() {
    errorOverlay.hidden = false;
    connectionOverlay.hidden = true;
  }

  function hideErrorOverlay() {
    errorOverlay.hidden = true;
    clearTimeout(initialErrorTimer);
  }

  function showConnectionOverlay() {
    if (!view) {
      showErrorOverlay();
      return;
    }
    connectionOverlay.hidden = false;
  }

  function hideConnectionOverlay() {
    clearTimeout(connectionTimer);
    connectionOverlay.hidden = true;
    hideErrorOverlay();
  }

  function preloadProjectorMedia(payload) {
    const urls = Array.isArray(payload?.urls) ? payload.urls.slice(0, 60) : [];
    if (!urls.length) return;
    if (!preloadRoot) {
      preloadRoot = h('div');
      preloadRoot.setAttribute('aria-hidden', 'true');
      preloadRoot.style.cssText =
        'position:absolute;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none;left:-10px;bottom:-10px;';
      stage.appendChild(preloadRoot);
    }
    for (const item of urls) {
      const url = typeof item === 'string' ? item : item?.url;
      const kind = typeof item === 'string' ? 'video' : item?.kind;
      if (!url || preloadedUrls.has(url)) continue;
      preloadedUrls.add(url);
      if (kind === 'image') {
        const image = new Image();
        image.src = url;
        image.alt = '';
        preloadRoot.appendChild(image);
      } else {
        const element = h(kind === 'audio' ? 'audio' : 'video');
        element.preload = 'auto';
        element.muted = true;
        element.src = url;
        element.load();
        preloadRoot.appendChild(element);
      }
    }
  }

  function mediaCommand(payload) {
    const element = activeMedia?.element;
    if (!element || !payload) return;
    const command = payload.command;
    if (command === 'play') {
      element.muted = false;
      element.play().then(() => {
        mediaPrompt.hidden = true;
      }).catch(() => showMediaPrompt());
    } else if (command === 'pause') {
      element.pause();
    } else if (command === 'restart') {
      try {
        element.currentTime = 0;
      } catch {
        // ignore
      }
      element.play().catch(() => showMediaPrompt());
    } else if (command === 'seek') {
      const value = Number(payload.value);
      if (Number.isFinite(value)) {
        try {
          element.currentTime = Math.max(0, value);
        } catch {
          // ignore
        }
      }
    } else if (command === 'mute') {
      element.muted = true;
      mediaPrompt.hidden = true;
    } else if (command === 'unmute') {
      element.muted = false;
      element.play().then(() => {
        mediaPrompt.hidden = true;
      }).catch(() => showMediaPrompt());
    }
  }

  function setupSocket() {
    socket = io('/screen', {
      transports: ['websocket', 'polling'],
      tryAllTransports: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 400,
      reconnectionDelayMax: 5000,
      timeout: 9000
    });

    socket.on('connect', () => {
      updateConnection(true, 'На линия');
      hideConnectionOverlay();
      hideErrorOverlay();
    });

    socket.on('disconnect', () => {
      updateConnection(false, 'Възстановяваме');
      clearTimeout(connectionTimer);
      connectionTimer = setTimeout(showConnectionOverlay, 700);
    });

    socket.on('connect_error', () => {
      updateConnection(false, 'Няма връзка');
      clearTimeout(connectionTimer);
      connectionTimer = setTimeout(showConnectionOverlay, 900);
    });

    socket.io.on('reconnect_attempt', () => {
      updateConnection(false, 'Свързване…');
    });

    socket.on('game:state', (nextView) => {
      hideErrorOverlay();
      applyView(nextView);
      render();
    });

    socket.on('stats:update', (payload) => {
      if (!view || payload.sessionId !== view.sessionId) return;
      view.stats = { ...(view.stats || {}), ...(payload.stats || {}) };
      updateStatsDom(payload.stats);
    });

    socket.on('media:command', mediaCommand);
    socket.on('media:preload', preloadProjectorMedia);

    socket.on('screen:ready', () => {
      updateConnection(true, 'На линия');
    });
  }

  fullscreenBtn.addEventListener('click', () => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      stage.requestFullscreen?.().catch(() => {});
      if (activeMedia?.element && activeMedia.kind === 'video') {
        attemptMediaPlayback();
      }
    }
  });

  document.addEventListener('fullscreenchange', () => {
    const active = Boolean(document.fullscreenElement);
    fullscreenBtn.setAttribute('aria-label', active ? 'Изход от цял екран' : 'На цял екран');
    fullscreenBtn.title = active ? 'Изход от цял екран' : 'На цял екран';
    fullscreenBtn.firstElementChild.textContent = active ? '⤢' : '⛶';
  });

  mediaPromptBtn.addEventListener('click', () => {
    const element = activeMedia?.element;
    if (!element) return;
    element.muted = false;
    element.play().then(() => {
      mediaPrompt.hidden = true;
    }).catch(() => showMediaPrompt());
  });

  errorRetryBtn.addEventListener('click', () => {
    hideErrorOverlay();
    renderLoadingScene();
    if (socket && !socket.connected) socket.connect();
    initialLoad();
  });

  updateConnection(false, 'Свързване…');
  setupSocket();
  initialLoad();
})();
