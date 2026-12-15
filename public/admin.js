(function () {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const scoreFormatter = new Intl.NumberFormat('bg-BG');
  const THEMES = [
    ['aurora', 'Северно сияние'],
    ['midnight', 'Полунощ'],
    ['royal', 'Кралска нощ'],
    ['gingerbread', 'Меденка'],
    ['emerald', 'Изумруд'],
    ['candy', 'Бонбон']
  ];
  const CHARACTERS = [
    ['santa', 'Дядо Коледа', '🎅'],
    ['snow_white', 'Снежанка', '👸'],
    ['rudolph', 'Рудолф', '🦌'],
    ['elf', 'Коледен елф', '🧝'],
    ['custom', 'Собствен герой', '✨']
  ];
  const STATE_LABELS = {
    idle: 'Няма активна игра',
    lobby: 'Лоби',
    intro: 'Интро',
    video: 'Видео',
    question: 'Въпрос',
    question_closed: 'Заключени отговори',
    answer_reveal: 'Верен отговор',
    leaderboard: 'Класиране',
    final_results: 'Финал'
  };
  const STATE_HINTS = {
    lobby: 'Лобито е отворено. Участниците могат да се включват. Стартирайте играта, когато сте готови.',
    intro: 'Интрото е на проектора. Натиснете „Към първия въпрос“, когато публиката е готова.',
    video: 'Върви медия към въпроса. Управлявайте я оттук и пуснете въпроса след края.',
    question: 'Въпросът е активен. Можете да направите пауза или да го затворите предсрочно.',
    question_closed: 'Отговорите са заключени. Покажете верния отговор, когато сте готови.',
    answer_reveal: 'Верният отговор е на екрана. Покажете класирането за допълнителен ефект.',
    leaderboard: 'Класирането е на екрана. Следващият въпрос е подготвен.',
    final_results: 'Играта приключи. Изтеглете резултатите и запазете архива на базата.'
  };

  const state = {
    authenticated: false,
    view: 'quizzes',
    socket: null,
    socketConnected: false,
    bootstrapped: false,
    quizzes: [],
    media: [],
    sessions: [],
    live: null,
    joinInfo: null,
    joinState: null,
    testMode: false,
    maxUploadMb: 200,
    editingQuiz: null,
    resultsSessionId: null,
    resultsData: null,
    resultsLoading: false,
    actionPending: false,
    activity: []
  };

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

  function clear(element) {
    if (element) element.replaceChildren();
    return element;
  }

  function btn(label, variant, onClick, className) {
    const element = h('button', `btn ${variant || 'btn-ghost'} ${className || ''}`.trim(), label);
    element.type = 'button';
    if (onClick) element.addEventListener('click', onClick);
    return element;
  }

  function iconBtn(label, title, onClick, danger = false) {
    const element = h('button', `icon-btn ${danger ? 'danger' : ''}`.trim(), label);
    element.type = 'button';
    element.title = title;
    element.setAttribute('aria-label', title);
    element.addEventListener('click', onClick);
    return element;
  }

  function showToast(message, kind = 'info') {
    const toast = $('#toast');
    if (!toast) return;
    toast.textContent = message;
    toast.hidden = false;
    toast.classList.toggle('is-error', kind === 'error');
    toast.classList.toggle('is-success', kind === 'success');
    requestAnimationFrame(() => toast.classList.add('is-visible'));
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => {
      toast.classList.remove('is-visible');
      setTimeout(() => {
        toast.hidden = true;
      }, 220);
    }, kind === 'error' ? 5200 : 3500);
  }

  async function api(path, options = {}) {
    const { method = 'GET', body, headers = {} } = options;
    const response = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      if (response.status === 401 && state.authenticated && path !== '/api/admin/login') {
        showLogin('Сесията изтече. Влезте отново.');
      }
      const error = new Error(data?.message || 'Възникна грешка. Опитайте отново.');
      error.code = data?.error || 'HTTP_ERROR';
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function formatSeconds(seconds) {
    if (!Number.isFinite(Number(seconds))) return '0 сек';
    const value = Math.round(Number(seconds));
    const minutes = Math.floor(value / 60);
    const rest = value % 60;
    if (minutes > 0) return `${minutes} мин ${rest} сек`;
    return `${value} сек`;
  }

  function formatDate(iso) {
    if (!iso) return '—';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '—';
    return new Intl.DateTimeFormat('bg-BG', {
      dateStyle: 'short',
      timeStyle: 'short'
    }).format(date);
  }

  function formatTime(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('bg-BG', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    }).format(date);
  }

  function formatFileSize(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} KB`;
    return `${(value / 1024 / 1024).toFixed(value > 20 * 1024 * 1024 ? 0 : 1)} MB`;
  }

  function mediaKindLabel(kind) {
    return { video: 'Видео', audio: 'Аудио', image: 'Изображение' }[kind] || 'Медия';
  }

  function characterLabel(type) {
    return CHARACTERS.find((item) => item[0] === type)?.[1] || 'Герой';
  }

  function characterEmoji(type) {
    return CHARACTERS.find((item) => item[0] === type)?.[2] || '✨';
  }

  // ------------------------------------------------------------------ auth

  function showLogin(message) {
    state.authenticated = false;
    closeModal();
    if (state.socket) {
      state.socket.disconnect();
      state.socket = null;
    }
    $('#loginScreen').hidden = false;
    $('#adminShell').hidden = true;
    const error = $('#loginError');
    if (message) {
      error.textContent = message;
      error.hidden = false;
    } else {
      error.hidden = true;
    }
    setTimeout(() => $('#adminPassword')?.focus(), 80);
  }

  async function checkSession() {
    try {
      await api('/api/admin/session');
      await startApp();
    } catch (error) {
      if (error.status && error.status !== 401) {
        showLogin('Сървърът не отговаря. Проверете дали приложението работи.');
      } else {
        showLogin();
      }
    }
  }

  async function handleLogin(event) {
    event.preventDefault();
    const input = $('#adminPassword');
    const submit = $('#loginSubmit');
    const errorBox = $('#loginError');
    const password = input.value;
    if (password.length < 1) {
      errorBox.textContent = 'Въведете администраторската парола.';
      errorBox.hidden = false;
      input.focus();
      return;
    }
    submit.disabled = true;
    submit.firstChild.textContent = 'Влизаме… ';
    errorBox.hidden = true;
    try {
      await api('/api/admin/login', { method: 'POST', body: { password } });
      state.authenticated = true;
      input.value = '';
      await startApp();
    } catch (error) {
      errorBox.textContent = error.message || 'Грешна парола.';
      errorBox.hidden = false;
      input.select();
    } finally {
      submit.disabled = false;
      submit.firstChild.textContent = 'Влез в панела ';
    }
  }

  async function startApp() {
    state.authenticated = true;
    $('#loginScreen').hidden = true;
    $('#adminShell').hidden = false;
    $('#appLoader').hidden = false;
    connectSocket();
    try {
      await loadBootstrap();
      $('#appLoader').hidden = true;
      switchView(state.view, { force: true });
    } catch (error) {
      $('#appLoader').hidden = true;
      showToast(error.message || 'Не успяхме да заредим данните.', 'error');
    }
  }

  async function logout() {
    try {
      await api('/api/admin/logout', { method: 'POST', body: {} });
    } catch {
      // Изходът трябва да работи и при прекъсната връзка.
    }
    if (state.socket) state.socket.disconnect();
    showLogin('Излязохте от панела.');
  }

  // ------------------------------------------------------------------ bootstrap + socket

  async function loadBootstrap() {
    const data = await api('/api/admin/bootstrap');
    state.bootstrapped = true;
    state.quizzes = Array.isArray(data.quizzes) ? data.quizzes : [];
    state.media = Array.isArray(data.media) ? data.media : [];
    state.sessions = Array.isArray(data.sessions) ? data.sessions : [];
    state.joinInfo = data.join || null;
    state.joinState = data.joinState || null;
    state.testMode = Boolean(data.testMode);
    state.maxUploadMb = Number(data.maxUploadMb) || 200;
    state.live = data.live || null;
    state.activity = Array.isArray(data.live?.activity) ? data.live.activity.slice() : [];
    updateChrome();
    renderQuizGrid();
    renderLive();
  }

  function setSocketStatus(mode, text) {
    const box = $('#sidebarConnection');
    const label = $('#sidebarConnectionText');
    if (!box || !label) return;
    box.classList.remove('is-online', 'is-offline', 'is-connecting');
    box.classList.add(`is-${mode}`);
    label.textContent = text;
  }

  function connectSocket() {
    if (state.socket) state.socket.disconnect();
    const socket = io('/admin', {
      transports: ['websocket', 'polling'],
      tryAllTransports: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
      reconnectionDelayMax: 5000,
      timeout: 9000
    });
    state.socket = socket;
    setSocketStatus('connecting', 'Свързване…');

    socket.on('connect', () => {
      state.socketConnected = true;
      setSocketStatus('online', 'Свързан на живо');
      socket.emit('admin:request-state', {}, () => {});
    });

    socket.on('disconnect', () => {
      state.socketConnected = false;
      setSocketStatus('offline', 'Връзката е прекъсната');
    });

    socket.io.on('reconnect_attempt', () => {
      setSocketStatus('connecting', 'Свързване…');
    });

    socket.on('connect_error', (error) => {
      state.socketConnected = false;
      if (String(error?.message || '').includes('UNAUTHORIZED')) {
        showLogin('Сесията е невалидна. Влезте отново.');
      } else {
        setSocketStatus('offline', 'Няма връзка');
      }
    });

    socket.on('admin:ready', (payload) => {
      state.testMode = Boolean(payload?.testMode);
      if (state.view === 'live') renderLive();
    });

    socket.on('game:state', (nextView) => {
      const previous = state.live;
      state.live = nextView;
      if (Array.isArray(nextView.activity)) state.activity = nextView.activity.slice();
      updateChrome();
      if (previous?.state !== nextView.state || previous?.quiz?.id !== nextView.quiz?.id) {
        if (state.view === 'live') renderLive();
        if (state.view === 'quizzes' && !state.editingQuiz) renderQuizGrid();
        refreshQuizListSilently();
      }
      if (nextView.state === 'final_results' && previous?.state !== 'final_results') {
        loadSessionsSilently();
      }
    });

    socket.on('stats:update', (payload) => {
      if (!state.live || payload.sessionId !== state.live.sessionId) return;
      state.live.stats = { ...(state.live.stats || {}), ...(payload.stats || {}) };
      if (Array.isArray(payload.leaderboard)) state.live.leaderboard = payload.leaderboard;
      updateLiveStatsDom();
    });

    socket.on('admin:activity', (item) => {
      state.activity.unshift(item);
      if (state.activity.length > 20) state.activity.length = 20;
      if (state.live) state.live.activity = state.activity.slice();
      renderActivityDom();
    });

    socket.on('admin:session-expired', () => {
      showLogin('Администраторската сесия изтече. Влезте отново.');
    });
  }

  function updateChrome() {
    const live = state.live;
    const label = STATE_LABELS[live?.state] || 'Няма активна игра';
    const hasSession = Boolean(live && live.state !== 'idle');
    const active = live?.status === 'active';
    const pill = $('#topbarLivePill');
    const pillText = $('#topbarLiveText');
    if (pill) {
      pill.hidden = !hasSession;
      pill.classList.toggle('pill-green', active);
      pill.classList.toggle('pill-gold', !active && hasSession);
    }
    if (pillText) {
      pillText.textContent = hasSession
        ? active
          ? `На живо · ${label}`
          : `Приключила · ${label}`
        : 'Няма активна игра';
    }
    const dot = $('#navLiveDot');
    if (dot) dot.hidden = !active;
    if (live?.quiz?.title) {
      document.title = `${live.quiz.title} · Администрация`;
    }
  }

  function switchView(view, { force = false } = {}) {
    if (!['quizzes', 'live', 'results'].includes(view)) return;
    if (state.view === view && !force) return;
    state.view = view;
    $$('.view').forEach((section) => {
      section.hidden = section.id !== `view-${view}`;
    });
    $$('.nav-item').forEach((item) => item.classList.toggle('is-active', item.dataset.nav === view));
    const titles = { quizzes: 'Викторини', live: 'На живо', results: 'Резултати' };
    $('#topbarTitle').textContent = titles[view];
    if (view === 'quizzes') {
      if (state.editingQuiz) renderQuizEditor();
      else renderQuizGrid();
    } else if (view === 'live') {
      renderLive();
    } else if (view === 'results') {
      loadResultsView();
    }
    $('#adminMain')?.scrollTo?.({ top: 0, behavior: 'instant' });
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  // ------------------------------------------------------------------ quizzes list

  function quizActive(quiz) {
    return Boolean(quiz.activeSessionId) || state.live?.quiz?.id === quiz.id && state.live?.status === 'active';
  }

  function renderQuizGrid() {
    const grid = $('#quizGrid');
    if (!grid) return;
    clear(grid);
    if (!state.quizzes.length) {
      const empty = h('div', 'empty-state');
      append(
        empty,
        h('div', 'empty-icon', '🎄'),
        h('h3', null, 'Още няма викторини'),
        h('p', null, 'Създайте първата коледна викторина, добавете въпроси и качете видео или музика.'),
        btn('Създай викторина', 'btn-gold', createQuiz)
      );
      grid.appendChild(empty);
      return;
    }
    const activeLive = state.live?.status === 'active';
    for (const quiz of state.quizzes) {
      grid.appendChild(quizCard(quiz, { activeLive }));
    }
  }

  function quizCard(quiz, { activeLive }) {
    const isCurrent = state.live?.quiz?.id === quiz.id && state.live?.state !== 'idle';
    const isActive = quizActive(quiz);
    const card = h('article', 'quiz-card');
    const cover = h('div', `quiz-cover cover-${quiz.background || 'aurora'}`);
    const coverContent = h('div', 'quiz-cover-content');
    const badges = h('div');
    if (isCurrent) {
      badges.appendChild(h('span', 'cover-badge cover-live', isActive ? '● В ИГРА' : '● ПОСЛЕДНА'));
    } else {
      badges.appendChild(h('span', 'cover-badge', `${quiz.questionCount} въпроса`));
    }
    const emblem = h('span', 'cover-badge', '❄');
    append(coverContent, badges, emblem);
    cover.appendChild(coverContent);
    const body = h('div', 'quiz-card-body');
    body.appendChild(h('h3', null, quiz.title));
    body.appendChild(h('p', 'quiz-card-desc', quiz.description || 'Без описание.'));
    const meta = h('div', 'quiz-meta');
    append(
      meta,
      h('span', null, `🎯 ${quiz.questionCount} въпроса`),
      h('span', null, `⏱ ${formatSeconds(quiz.totalSeconds)}`),
      h('span', null, `✎ ${formatDate(quiz.updatedAt)}`)
    );
    body.appendChild(meta);
    card.append(cover, body);
    const actions = h('div', 'quiz-card-actions');
    const edit = btn('Редактирай', 'btn-ghost btn-sm', () => openQuizEditor(quiz.id));
    edit.disabled = isActive;
    if (isActive) edit.title = 'Спрете играта, преди да редактирате.';
    const lobby = btn(
      isCurrent && isActive ? 'Към играта' : 'Отвори лоби',
      isCurrent && isActive ? 'btn-blue btn-sm' : 'btn-gold btn-sm',
      () => {
        if (isCurrent && isActive) switchView('live');
        else if (activeLive) showToast('Вече има активна игра. Спрете я или я нулирайте.', 'error');
        else openLobby(quiz.id);
      }
    );
    if (activeLive && !isCurrent) {
      lobby.disabled = true;
      lobby.title = 'Има друга активна игра.';
    }
    if (quiz.questionCount === 0) {
      lobby.disabled = true;
      lobby.title = 'Добавете поне един въпрос.';
    }
    const duplicate = btn('Копие', 'btn-ghost btn-sm', () => duplicateQuiz(quiz.id));
    const remove = iconBtn('✕', 'Изтрий викторината', () => deleteQuiz(quiz), true);
    remove.classList.add('icon-only');
    actions.append(edit, lobby, duplicate);
    const spacer = h('span');
    spacer.style.flex = '1';
    actions.append(spacer, remove);
    card.appendChild(actions);
    return card;
  }

  async function createQuiz() {
    const button = $('#newQuizBtn');
    button.disabled = true;
    try {
      const data = await api('/api/admin/quizzes', {
        method: 'POST',
        body: {
          title: 'Нова коледна викторина',
          description: '',
          background: 'aurora'
        }
      });
      await refreshQuizListSilently();
      showToast('Викторината е създадена. Добавете въпросите.', 'success');
      await openQuizEditor(data.quiz.id);
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function refreshQuizListSilently() {
    try {
      const data = await api('/api/admin/quizzes');
      state.quizzes = data.quizzes || [];
      if (state.view === 'quizzes' && !state.editingQuiz) renderQuizGrid();
    } catch {
      // тихо
    }
  }

  async function openQuizEditor(id) {
    try {
      const data = await api(`/api/admin/quizzes/${id}`);
      state.editingQuiz = data.quiz;
      $('#quizGrid').hidden = true;
      $('.view-heading', $('#view-quizzes')).hidden = true;
      $('#quizEditor').hidden = false;
      renderQuizEditor();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  function closeQuizEditor() {
    state.editingQuiz = null;
    $('#quizEditor').hidden = true;
    $('#quizEditor').replaceChildren();
    $('#quizGrid').hidden = false;
    $('.view-heading', $('#view-quizzes')).hidden = false;
    renderQuizGrid();
  }

  async function duplicateQuiz(id) {
    try {
      await api(`/api/admin/quizzes/${id}/duplicate`, { method: 'POST', body: {} });
      await refreshQuizListSilently();
      showToast('Викторината е копирана.', 'success');
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  async function deleteQuiz(quiz) {
    const confirmed = await confirmDialog({
      title: 'Изтриване на викторина',
      message: `Ще изтриете „${quiz.title}“ заедно с въпросите ѝ. Всички нейни игри и резултати също ще бъдат премахнати. Това действие е окончателно.`,
      confirmLabel: 'Изтрий викторината',
      danger: true
    });
    if (!confirmed) return;
    try {
      await api(`/api/admin/quizzes/${quiz.id}?confirm=1`, { method: 'DELETE' });
      if (state.editingQuiz?.id === quiz.id) closeQuizEditor();
      await loadBootstrap();
      showToast('Викторината е изтрита.', 'success');
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  function openLobby(quizId) {
    return runAction('open-lobby', { quizId }, {
      successMessage: 'Лобито е отворено.',
      switchToLive: true
    });
  }

  // ------------------------------------------------------------------ quiz editor

  function renderQuizEditor() {
    const editor = $('#quizEditor');
    const quiz = state.editingQuiz;
    if (!editor || !quiz) return;
    clear(editor);
    const top = h('div', 'editor-topbar');
    const back = h('button', 'editor-back', '← Всички викторини');
    back.type = 'button';
    back.addEventListener('click', closeQuizEditor);
    const title = h('div', 'editor-title');
    append(title, h('h2', null, quiz.title), h('span', 'pill', `${quiz.questions.length} въпроса`));
    if (quiz.isLive) append(title, h('span', 'pill pill-red', 'В ИГРА — редакцията е блокирана'));
    const actions = h('div', 'editor-actions');
    actions.append(
      btn('Медия библиотека', 'btn-ghost btn-sm', openMediaLibrary),
      btn('Отвори лоби', 'btn-gold btn-sm', () => openLobby(quiz.id))
    );
    const lobbyBtn = actions.lastElementChild;
    lobbyBtn.disabled = Boolean(quiz.isLive) || state.live?.status === 'active' || quiz.questions.length === 0;
    append(top, back, title, actions);
    editor.appendChild(top);

    const layout = h('div', 'editor-layout');
    layout.append(renderQuizMetaPanel(quiz), renderQuestionsPanel(quiz));
    editor.appendChild(layout);
  }

  function mediaSelectOptions(select, kindFilter, selectedId) {
    clear(select);
    const empty = h('option', null, kindFilter ? '— Без изображение —' : '— Без медия —');
    empty.value = '';
    select.appendChild(empty);
    for (const media of state.media) {
      if (kindFilter && media.kind !== kindFilter) continue;
      const option = h(
        'option',
        null,
        `${mediaKindLabel(media.kind)} · ${media.originalName} (${formatFileSize(media.sizeBytes)})`
      );
      option.value = String(media.id);
      if (Number(selectedId) === media.id) option.selected = true;
      select.appendChild(option);
    }
    if (selectedId && !state.media.some((media) => media.id === Number(selectedId))) {
      const missing = h('option', null, '⚠ Медията липсва');
      missing.value = String(selectedId);
      missing.selected = true;
      select.appendChild(missing);
    }
  }

  function renderQuizMetaPanel(quiz) {
    const panel = h('section', 'panel');
    const header = h('div', 'panel-header');
    const headCopy = h('div');
    append(headCopy, h('h3', null, 'Настройки на викторината'), h('small', null, 'Заглавие, фон и описание'));
    const library = btn('Медия', 'btn-ghost btn-sm', openMediaLibrary);
    append(header, headCopy, library);
    const body = h('div', 'panel-body');
    const form = h('form', 'meta-form');
    const titleField = h('div', 'field');
    const titleLabel = h('label', null, 'Заглавие');
    titleLabel.htmlFor = 'editQuizTitle';
    const titleInput = h('input', 'input');
    titleInput.id = 'editQuizTitle';
    titleInput.name = 'title';
    titleInput.maxLength = 100;
    titleInput.required = true;
    titleInput.value = quiz.title;
    append(titleField, titleLabel, titleInput);

    const descField = h('div', 'field');
    const descLabel = h('label', null, 'Описание');
    descLabel.htmlFor = 'editQuizDescription';
    const descInput = h('textarea', 'textarea');
    descInput.id = 'editQuizDescription';
    descInput.name = 'description';
    descInput.maxLength = 600;
    descInput.rows = 4;
    descInput.value = quiz.description || '';
    append(descField, descLabel, descInput);

    const themeField = h('div', 'theme-field');
    themeField.appendChild(h('span', 'field-label', 'Фон на сцената'));
    const themeGrid = h('div', 'theme-grid');
    const themeInput = h('input');
    themeInput.type = 'hidden';
    themeInput.name = 'background';
    themeInput.value = quiz.background || 'aurora';
    for (const [key, label] of THEMES) {
      const button = h('button', `theme-option ${themeInput.value === key ? 'is-selected' : ''}`);
      button.type = 'button';
      button.dataset.theme = key;
      const swatch = h('span', `theme-swatch cover-${key}`);
      const name = h('span', null, label);
      append(button, swatch, name);
      button.addEventListener('click', () => {
        themeInput.value = key;
        $$('.theme-option', themeGrid).forEach((item) => item.classList.toggle('is-selected', item.dataset.theme === key));
      });
      themeGrid.appendChild(button);
    }
    append(themeField, themeGrid, themeInput);

    const backgroundField = h('div', 'field');
    const backgroundLabel = h('label', null, 'Снимка за фон (по избор)');
    backgroundLabel.htmlFor = 'editQuizBackgroundMedia';
    const backgroundSelect = h('select', 'select');
    backgroundSelect.id = 'editQuizBackgroundMedia';
    backgroundSelect.name = 'backgroundMediaId';
    mediaSelectOptions(backgroundSelect, 'image', quiz.backgroundMediaId);
    append(backgroundField, backgroundLabel, backgroundSelect);
    const backgroundHint = h('p', 'form-hint', 'Изображението се показва дискретно зад сцената. Препоръчително е да е тъмно и без много детайли.');
    backgroundField.appendChild(backgroundHint);

    const submit = h('button', 'btn btn-gold', 'Запази настройките');
    submit.type = 'submit';
    form.append(titleField, descField, themeField, backgroundField, submit);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      submit.disabled = true;
      try {
        const data = await api(`/api/admin/quizzes/${quiz.id}`, {
          method: 'PUT',
          body: {
            title: titleInput.value,
            description: descInput.value,
            background: themeInput.value,
            backgroundMediaId: backgroundSelect.value ? Number(backgroundSelect.value) : null
          }
        });
        state.editingQuiz = data.quiz;
        await refreshQuizListSilently();
        renderQuizEditor();
        showToast('Настройките са запазени.', 'success');
      } catch (error) {
        showToast(error.message, 'error');
      } finally {
        submit.disabled = false;
      }
    });
    body.appendChild(form);
    panel.append(header, body);
    return panel;
  }

  function renderQuestionsPanel(quiz) {
    const panel = h('section', 'panel');
    const header = h('div', 'panel-header');
    const headCopy = h('div');
    append(
      headCopy,
      h('h3', null, `Въпроси (${quiz.questions.length})`),
      h('small', null, 'Редът тук е редът на сцената')
    );
    const add = btn('＋ Добави въпрос', 'btn-gold btn-sm', () => openQuestionModal());
    add.disabled = Boolean(quiz.isLive);
    append(header, headCopy, add);
    const body = h('div', 'panel-body');
    const list = h('div', 'question-list');
    if (!quiz.questions.length) {
      list.appendChild(
        h(
          'div',
          'questions-empty',
          'Все още няма въпроси. Добавете първия и изберете верния отговор. Всяка викторина може да има неограничен брой въпроси.'
        )
      );
    }
    quiz.questions.forEach((question, index) => {
      const item = h('article', 'question-item');
      const position = h('div', 'question-position', index + 1);
      const content = h('div', 'question-content');
      content.appendChild(h('h4', null, question.text));
      const chips = h('div', 'question-chips');
      append(
        chips,
        h('span', 'chip', `⏱ ${question.timeLimit} сек`),
        h('span', 'chip', `${characterEmoji(question.characterType)} ${question.characterType === 'custom' ? question.characterName : characterLabel(question.characterType)}`)
      );
      if (question.media) {
        chips.appendChild(h('span', 'chip media', `${mediaKindLabel(question.media.kind)} · ${question.media.originalName}`));
      }
      const correct = question.options.find((option) => option.id === question.correctOptionId);
      if (correct) chips.appendChild(h('span', 'chip correct', `✓ ${correct.text}`));
      content.appendChild(chips);
      const actions = h('div', 'question-actions');
      const up = iconBtn('↑', 'Премести нагоре', () => moveQuestion(index, -1));
      up.disabled = index === 0 || quiz.isLive;
      const down = iconBtn('↓', 'Премести надолу', () => moveQuestion(index, 1));
      down.disabled = index === quiz.questions.length - 1 || quiz.isLive;
      const edit = iconBtn('✎', 'Редактирай въпроса', () => openQuestionModal(question));
      edit.disabled = quiz.isLive;
      const remove = iconBtn('✕', 'Изтрий въпроса', () => deleteQuestion(question), true);
      remove.disabled = quiz.isLive;
      append(actions, up, down, edit, remove);
      append(item, position, content, actions);
      list.appendChild(item);
    });
    body.appendChild(list);
    panel.append(header, body);
    return panel;
  }

  async function moveQuestion(index, direction) {
    const quiz = state.editingQuiz;
    if (!quiz) return;
    const target = index + direction;
    if (target < 0 || target >= quiz.questions.length) return;
    const ids = quiz.questions.map((question) => question.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    try {
      const data = await api(`/api/admin/quizzes/${quiz.id}/questions/order`, {
        method: 'PUT',
        body: { questionIds: ids }
      });
      state.editingQuiz = data.quiz;
      renderQuizEditor();
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  async function deleteQuestion(question) {
    const confirmed = await confirmDialog({
      title: 'Изтриване на въпрос',
      message: `Ще изтриете въпроса „${question.text}“. Ако вече има изиграни сесии, резултатите от него остават в общата статистика.`,
      confirmLabel: 'Изтрий въпроса',
      danger: true
    });
    if (!confirmed) return;
    try {
      const data = await api(`/api/admin/quizzes/${state.editingQuiz.id}/questions/${question.id}`, {
        method: 'DELETE'
      });
      state.editingQuiz = data.quiz;
      await refreshQuizListSilently();
      renderQuizEditor();
      showToast('Въпросът е изтрит.', 'success');
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  // ------------------------------------------------------------------ question modal

  function mediaPreview(container, media) {
    clear(container);
    container.classList.remove('empty');
    if (!media) {
      container.classList.add('empty');
      container.textContent = 'Няма избрана медия.';
      return;
    }
    const thumb = h('div', 'media-thumb');
    if (media.kind === 'image') {
      const img = h('img');
      img.src = media.url;
      img.alt = media.originalName;
      thumb.appendChild(img);
    } else if (media.kind === 'video') {
      const video = h('video');
      video.src = media.url;
      video.muted = true;
      video.preload = 'metadata';
      video.controls = false;
      thumb.appendChild(video);
    } else {
      thumb.textContent = '♫';
    }
    const copy = h('div', 'media-preview-copy');
    append(
      copy,
      h('strong', null, media.originalName),
      h('span', null, `${mediaKindLabel(media.kind)} · ${formatFileSize(media.sizeBytes)}`)
    );
    append(container, thumb, copy);
    if (media.kind === 'audio') {
      const audio = h('audio');
      audio.src = media.url;
      audio.controls = true;
      audio.preload = 'metadata';
      audio.style.marginLeft = 'auto';
      audio.style.maxWidth = '48%';
      container.appendChild(audio);
    }
  }

  function openQuestionModal(question = null) {
    if (!state.editingQuiz) return;
    if (state.editingQuiz.isLive) {
      showToast('Спрете играта, преди да редактирате въпроси.', 'error');
      return;
    }
    const isEdit = Boolean(question);
    const modal = openModal({
      title: isEdit ? 'Редакция на въпрос' : 'Нов въпрос',
      subtitle: 'Четири отговора, един верен. Времето е между 5 и 60 секунди.',
      wide: true
    });
    const body = h('div');
    const errorBox = h('div', 'form-error');
    errorBox.hidden = true;
    const area = h('div');

    const textField = h('div', 'field span-2');
    const textLabel = h('label', null, 'Текст на въпроса');
    textLabel.htmlFor = 'questionTextInput';
    const textInput = h('textarea', 'textarea');
    textInput.id = 'questionTextInput';
    textInput.maxLength = 300;
    textInput.rows = 3;
    textInput.placeholder = 'Например: Кой герой носи подаръците в нощта срещу Коледа?';
    textInput.value = question?.text || '';
    append(textField, textLabel, textInput);

    const settingsGrid = h('div', 'form-grid');
    const timeField = h('div', 'field');
    const timeLabel = h('label', null, 'Време за отговор');
    const rangeRow = h('div', 'range-row');
    const range = h('input');
    range.type = 'range';
    range.min = '5';
    range.max = '60';
    range.step = '1';
    range.value = String(question?.timeLimit || 20);
    const timeOutput = h('output', null, `${range.value} сек`);
    range.addEventListener('input', () => {
      timeOutput.textContent = `${range.value} сек`;
    });
    append(rangeRow, range, timeOutput);
    append(timeField, timeLabel, rangeRow);

    const characterField = h('div', 'field');
    const characterLabel = h('label', null, 'Герой, който задава въпроса');
    const characterSelect = h('select', 'select');
    for (const [value, label, emoji] of CHARACTERS) {
      const option = h('option', null, `${emoji} ${label}`);
      option.value = value;
      if ((question?.characterType || 'santa') === value) option.selected = true;
      characterSelect.appendChild(option);
    }
    append(characterField, characterLabel, characterSelect);
    append(settingsGrid, timeField, characterField);
    area.append(textField, settingsGrid);

    const customFields = h('div', 'custom-fields');
    customFields.hidden = (question?.characterType || 'santa') !== 'custom';
    const customNameField = h('div', 'field');
    const customNameLabel = h('label', null, 'Име на собствения герой');
    const customName = h('input', 'input');
    customName.maxLength = 30;
    customName.placeholder = 'Например: Снежният лъв';
    customName.value = question?.characterName || '';
    append(customNameField, customNameLabel, customName);
    const customImageField = h('div', 'field');
    const customImageLabel = h('label', null, 'Снимка на героя (по избор)');
    const customImageSelect = h('select', 'select');
    mediaSelectOptions(customImageSelect, 'image', question?.characterMediaId);
    append(customImageField, customImageLabel, customImageSelect);
    append(customFields, customNameField, customImageField);
    area.appendChild(customFields);

    characterSelect.addEventListener('change', () => {
      customFields.hidden = characterSelect.value !== 'custom';
    });

    const mediaSection = h('div', 'form-section');
    const mediaTitle = h('div', 'form-section-title');
    mediaTitle.appendChild(h('h3', null, 'Медия към въпроса'));
    const mediaField = h('div', 'field');
    const mediaLabel = h('label', null, 'Видео, аудио или изображение');
    const mediaSelect = h('select', 'select');
    mediaSelectOptions(mediaSelect, null, question?.mediaId);
    const mediaPreviewBox = h('div', 'media-preview-box');
    const uploadInput = h('input');
    uploadInput.type = 'file';
    uploadInput.accept = '.mp4,.webm,.mp3,.jpg,.jpeg,.png,.webp,.gif,video/mp4,video/webm,audio/mpeg,image/*';
    uploadInput.hidden = true;
    const uploadButton = btn('↑ Качи нов файл', 'btn-ghost btn-sm', () => uploadInput.click());
    const uploadRow = h('div', 'upload-row');
    const fileName = h('span', 'upload-note', `MP4, WebM, MP3, JPG, PNG, WebP, GIF · до ${state.maxUploadMb} MB`);
    const progressWrap = h('div', 'upload-progress');
    const progressBar = h('span');
    progressWrap.appendChild(progressBar);
    progressWrap.hidden = true;
    append(uploadRow, uploadButton, fileName);
    const updateMediaPreview = () => {
      const selected = state.media.find((media) => media.id === Number(mediaSelect.value));
      mediaPreview(mediaPreviewBox, selected || null);
    };
    mediaSelect.addEventListener('change', updateMediaPreview);
    uploadInput.addEventListener('change', async () => {
      const file = uploadInput.files?.[0];
      if (!file) return;
      if (file.size > state.maxUploadMb * 1024 * 1024) {
        showToast(`Файлът е по-голям от ${state.maxUploadMb} MB.`, 'error');
        uploadInput.value = '';
        return;
      }
      uploadButton.disabled = true;
      progressWrap.hidden = false;
      progressBar.style.setProperty('--progress', '0%');
      try {
        const media = await uploadFile(file, (percent) => {
          progressBar.style.setProperty('--progress', `${percent}%`);
        });
        state.media.unshift(media);
        mediaSelectOptions(mediaSelect, null, media.id);
        mediaSelect.value = String(media.id);
        updateMediaPreview();
        showToast('Файлът е качен и избран.', 'success');
      } catch (error) {
        showToast(error.message, 'error');
      } finally {
        uploadButton.disabled = false;
        progressWrap.hidden = true;
        uploadInput.value = '';
      }
    });
    append(mediaField, mediaLabel, mediaSelect);
    const mediaCustomActions = h('div', 'upload-row');
    append(mediaCustomActions, uploadButton, uploadInput, progressWrap);
    append(mediaSection, mediaTitle, mediaField, mediaPreviewBox, mediaCustomActions, fileName.cloneNode(true));
    area.appendChild(mediaSection);
    updateMediaPreview();

    const optionsSection = h('div', 'form-section');
    const optionsTitle = h('div', 'form-section-title');
    append(optionsTitle, h('h3', null, 'Отговори и верен отговор'));
    const optionList = h('div', 'option-editor');
    const optionInputs = [];
    const correctDefault = Number.isInteger(question?.correctIndex) ? question.correctIndex : 0;
    for (let index = 0; index < 4; index += 1) {
      const row = h('div', `option-row ${index === correctDefault ? 'is-correct' : ''}`);
      const radioWrap = h('label', 'option-radio-wrap');
      const radio = h('input');
      radio.type = 'radio';
      radio.name = 'correctAnswer';
      radio.value = String(index);
      radio.checked = index === correctDefault;
      radio.setAttribute('aria-label', `Отговор ${index + 1} е верен`);
      radioWrap.appendChild(radio);
      const inputWrap = h('div');
      const label = h('span', 'option-label', `Отговор ${['А', 'Б', 'В', 'Г'][index]}`);
      const input = h('input', 'input');
      input.maxLength = 160;
      input.placeholder = index === 0 ? 'Възможен отговор' : '';
      input.value = question?.options?.[index]?.text || '';
      inputWrap.append(label, input);
      append(row, radioWrap, inputWrap);
      optionInputs.push({ input, radio, row });
      radio.addEventListener('change', () => {
        optionInputs.forEach((item) => item.row.classList.toggle('is-correct', item.radio.checked));
      });
      optionList.appendChild(row);
    }
    append(optionsSection, optionsTitle, optionList);
    area.appendChild(optionsSection);

    body.append(errorBox, area);
    modal.body.appendChild(body);
    const cancel = btn('Отказ', 'btn-ghost', () => modal.close());
    const save = btn(isEdit ? 'Запази промените' : 'Създай въпроса', 'btn-gold', async () => {
      errorBox.hidden = true;
      const text = textInput.value.trim();
      if (text.length < 3) {
        errorBox.textContent = 'Въведете текст на въпроса (поне 3 символа).';
        errorBox.hidden = false;
        textInput.focus();
        return;
      }
      const optionTexts = optionInputs.map((item) => item.input.value.trim());
      if (optionTexts.some((value) => value.length < 1)) {
        errorBox.textContent = 'Всички четири отговора са задължителни.';
        errorBox.hidden = false;
        return;
      }
      const correctIndex = optionInputs.findIndex((item) => item.radio.checked);
      if (correctIndex < 0) {
        errorBox.textContent = 'Изберете кой отговор е верен.';
        errorBox.hidden = false;
        return;
      }
      const charType = characterSelect.value;
      if (charType === 'custom' && customName.value.trim().length < 2) {
        errorBox.textContent = 'Въведете име на собствения герой.';
        errorBox.hidden = false;
        customName.focus();
        return;
      }
      save.disabled = true;
      try {
        const payload = {
          text,
          timeLimit: Number(range.value),
          characterType: charType,
          characterName: charType === 'custom' ? customName.value.trim() : null,
          characterMediaId: charType === 'custom' && customImageSelect.value ? Number(customImageSelect.value) : null,
          mediaId: mediaSelect.value ? Number(mediaSelect.value) : null,
          options: optionTexts,
          correctIndex
        };
        const url = isEdit
          ? `/api/admin/quizzes/${state.editingQuiz.id}/questions/${question.id}`
          : `/api/admin/quizzes/${state.editingQuiz.id}/questions`;
        const data = await api(url, { method: isEdit ? 'PUT' : 'POST', body: payload });
        state.editingQuiz = data.quiz;
        await refreshQuizListSilently();
        modal.close();
        renderQuizEditor();
        showToast(isEdit ? 'Въпросът е обновен.' : 'Въпросът е добавен.', 'success');
      } catch (error) {
        errorBox.textContent = error.message;
        errorBox.hidden = false;
      } finally {
        save.disabled = false;
      }
    });
    modal.footer.append(cancel, save);
    setTimeout(() => textInput.focus(), 80);
  }

  // ------------------------------------------------------------------ modal system

  let modalOnClose = null;

  function closeModal() {
    const root = $('#modalRoot');
    if (!root || root.hidden) return;
    root.hidden = true;
    clear(root);
    document.body.style.overflow = '';
    const callback = modalOnClose;
    modalOnClose = null;
    if (typeof callback === 'function') callback();
  }

  function openModal({ title, subtitle, wide = false, narrow = false, onClose = null }) {
    closeModal();
    const root = $('#modalRoot');
    modalOnClose = onClose;
    clear(root);
    root.hidden = false;
    document.body.style.overflow = 'hidden';
    const backdrop = h('div', 'modal-backdrop');
    backdrop.addEventListener('click', closeModal);
    const panel = h(
      'div',
      `modal-panel ${wide ? 'modal-wide' : ''} ${narrow ? 'modal-narrow' : ''}`.trim()
    );
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    const header = h('div', 'modal-header');
    const headCopy = h('div');
    append(headCopy, h('h2', null, title || ''), subtitle ? h('p', null, subtitle) : null);
    const close = h('button', 'modal-close', '✕');
    close.type = 'button';
    close.setAttribute('aria-label', 'Затвори');
    close.addEventListener('click', closeModal);
    append(header, headCopy, close);
    const body = h('div', 'modal-body');
    const footer = h('div', 'modal-footer');
    append(panel, header, body, footer);
    append(root, backdrop, panel);
    return { panel, body, footer, close: closeModal };
  }

  function confirmDialog({
    title,
    message,
    confirmLabel = 'Потвърди',
    danger = false,
    typed = null,
    cancelLabel = 'Отказ'
  }) {
    return new Promise((resolve) => {
      let settled = false;
      let modal = null;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        closeModal();
        resolve(value);
      };
      modal = openModal({
        title,
        narrow: true,
        onClose: () => {
          if (!settled) {
            settled = true;
            resolve(false);
          }
        }
      });
      const copy = h('div');
      copy.appendChild(h('p', 'confirm-copy', message));
      modal.body.appendChild(copy);
      let input = null;
      let confirmationButton = null;
      if (typed) {
        const wrap = h('div', 'confirm-typed');
        const label = h('label', 'field-label');
        label.htmlFor = 'confirmTypedInput';
        label.textContent = `Въведете „${typed}“, за да продължите`;
        input = h('input', 'input');
        input.id = 'confirmTypedInput';
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.placeholder = typed;
        append(wrap, label, input);
        modal.body.appendChild(wrap);
      }
      const cancel = btn(cancelLabel, 'btn-ghost', () => finish(false));
      confirmationButton = btn(
        confirmLabel,
        danger ? 'btn-red' : 'btn-gold',
        () => {
          if (typed && input.value.trim().toUpperCase() !== typed.toUpperCase()) {
            showToast('Въведената дума не съвпада.', 'error');
            input.focus();
            return;
          }
          finish(true);
        }
      );
      if (typed) {
        confirmationButton.disabled = true;
        input.addEventListener('input', () => {
          confirmationButton.disabled = input.value.trim().toUpperCase() !== typed.toUpperCase();
        });
        setTimeout(() => input.focus(), 80);
      }
      modal.footer.append(cancel, confirmationButton);
    });
  }

  function copyText(text) {
    const value = String(text || '');
    if (!value) return;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(value).then(
        () => showToast('Адресът е копиран.', 'success'),
        () => fallbackCopy(value)
      );
    } else {
      fallbackCopy(value);
    }
  }

  function fallbackCopy(text) {
    const area = h('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand('copy');
      showToast('Адресът е копиран.', 'success');
    } catch {
      window.prompt('Копирайте адреса:', text);
    } finally {
      area.remove();
    }
  }

  // ------------------------------------------------------------------ uploads + media library

  function uploadFile(file, onProgress) {
    return new Promise((resolve, reject) => {
      const form = new FormData();
      form.append('file', file);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/admin/media');
      xhr.withCredentials = true;
      xhr.upload.addEventListener('progress', (event) => {
        if (event.lengthComputable && onProgress) onProgress(Math.round((event.loaded / event.total) * 100));
      });
      xhr.addEventListener('load', () => {
        let data = null;
        try {
          data = JSON.parse(xhr.responseText || '{}');
        } catch {
          data = null;
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(data.media);
        } else {
          if (xhr.status === 401) showLogin('Сесията изтече. Влезте отново.');
          reject(new Error(data?.message || 'Файлът не можа да бъде качен.'));
        }
      });
      xhr.addEventListener('error', () => reject(new Error('Връзката прекъсна по време на качването.')));
      xhr.addEventListener('abort', () => reject(new Error('Качването беше отменено.')));
      xhr.send(form);
    });
  }

  function refreshEditorMediaSelects() {
    const background = $('#editQuizBackgroundMedia');
    if (background) {
      const selected = background.value;
      mediaSelectOptions(background, 'image', selected ? Number(selected) : null);
    }
  }

  function openMediaLibrary() {
    const modal = openModal({
      title: 'Медия библиотека',
      subtitle: 'Всички файлове се пазят локално и се показват от проектора.',
      wide: true,
      onClose: refreshEditorMediaSelects
    });
    const render = () => {
      clear(modal.body);
      const uploader = h('div', 'upload-drop');
      const uploadInput = h('input');
      uploadInput.type = 'file';
      uploadInput.accept = '.mp4,.webm,.mp3,.jpg,.jpeg,.png,.webp,.gif,video/mp4,video/webm,audio/mpeg,image/*';
      uploadInput.hidden = true;
      const uploadButton = btn('↑ Качи файл', 'btn-gold btn-sm', () => uploadInput.click());
      const progressWrap = h('div', 'upload-progress');
      const progressBar = h('span');
      progressWrap.appendChild(progressBar);
      progressWrap.hidden = true;
      const sizeNote = h(
        'p',
        'form-hint',
        `MP4, WebM, MP3, JPG, PNG, WebP или GIF · максимум ${state.maxUploadMb} MB`
      );
      append(
        uploader,
        h('strong', null, 'Добави нов файл към библиотеката'),
        h('p', 'form-hint', 'Видеото и музиката се възпроизвеждат локално на проектора. Телефоните не ги свалят.'),
        uploadButton,
        uploadInput,
        sizeNote,
        progressWrap
      );
      uploadInput.addEventListener('change', async () => {
        const file = uploadInput.files?.[0];
        if (!file) return;
        if (file.size > state.maxUploadMb * 1024 * 1024) {
          showToast(`Файлът е по-голям от ${state.maxUploadMb} MB.`, 'error');
          uploadInput.value = '';
          return;
        }
        uploadButton.disabled = true;
        progressWrap.hidden = false;
        progressBar.style.setProperty('--progress', '0%');
        try {
          const media = await uploadFile(file, (percent) => {
            progressBar.style.setProperty('--progress', `${percent}%`);
          });
          state.media.unshift(media);
          showToast('Файлът е добавен в библиотеката.', 'success');
          render();
        } catch (error) {
          showToast(error.message, 'error');
        } finally {
          uploadButton.disabled = false;
          progressWrap.hidden = true;
        }
      });
      modal.body.appendChild(uploader);

      if (!state.media.length) {
        const empty = h('div', 'empty-state');
        empty.style.minHeight = '180px';
        append(
          empty,
          h('div', 'empty-icon', '🎬'),
          h('h3', null, 'Библиотеката е празна'),
          h('p', null, 'Качете видео, аудио или изображение и го използвайте във въпрос или като фон.')
        );
        modal.body.appendChild(empty);
        return;
      }

      const grid = h('div', 'media-grid');
      for (const media of state.media) {
        const card = h('article', 'media-card');
        const preview = h('div', 'media-card-preview');
        if (media.kind === 'image') {
          const image = h('img');
          image.src = media.url;
          image.alt = media.originalName;
          image.loading = 'lazy';
          preview.appendChild(image);
        } else if (media.kind === 'video') {
          const video = h('video');
          video.src = media.url;
          video.preload = 'metadata';
          video.muted = true;
          video.playsInline = true;
          preview.appendChild(video);
        } else {
          preview.appendChild(h('span', 'audio-icon', '♫'));
        }
        preview.appendChild(h('span', 'media-kind', mediaKindLabel(media.kind)));
        const cardBody = h('div', 'media-card-body');
        append(
          cardBody,
          h('strong', null, media.originalName),
          append(
            h('div', 'media-card-meta'),
            h('span', null, formatFileSize(media.sizeBytes)),
            h(
              'span',
              null,
              media.referenceCount > 0 ? `използва се ${media.referenceCount}×` : 'не се използва'
            )
          )
        );
        const actions = h('div', 'media-card-actions');
        const previewButton = iconBtn('▷', 'Преглед', () => openMediaPreview(media));
        const remove = iconBtn('✕', 'Изтрий файла', () => removeMedia(media), true);
        remove.disabled = media.referenceCount > 0;
        if (remove.disabled) remove.title = 'Файлът се използва във викторина.';
        actions.append(previewButton, remove);
        card.append(preview, cardBody, actions);
        grid.appendChild(card);
      }
      modal.body.appendChild(grid);
    };
    render();
  }

  function openMediaPreview(media) {
    const modal = openModal({
      title: media.originalName,
      subtitle: `${mediaKindLabel(media.kind)} · ${formatFileSize(media.sizeBytes)}`,
      wide: true
    });
    const wrap = h('div');
    wrap.style.display = 'grid';
    wrap.style.justifyItems = 'center';
    wrap.style.gap = '12px';
    if (media.kind === 'image') {
      const image = h('img');
      image.src = media.url;
      image.alt = media.originalName;
      image.style.maxHeight = '65vh';
      image.style.borderRadius = '10px';
      wrap.appendChild(image);
    } else if (media.kind === 'video') {
      const video = h('video');
      video.src = media.url;
      video.controls = true;
      video.autoplay = true;
      video.playsInline = true;
      video.style.width = '100%';
      video.style.maxHeight = '65vh';
      video.style.borderRadius = '10px';
      video.style.background = '#000';
      wrap.appendChild(video);
    } else {
      const audio = h('audio');
      audio.src = media.url;
      audio.controls = true;
      audio.autoplay = true;
      audio.style.width = '100%';
      wrap.appendChild(audio);
    }
    modal.body.appendChild(wrap);
  }

  async function removeMedia(media) {
    const confirmed = await confirmDialog({
      title: 'Изтриване на медия',
      message: `Ще изтриете файла „${media.originalName}“. Това е окончателно.`,
      confirmLabel: 'Изтрий файла',
      danger: true
    });
    if (!confirmed) return;
    try {
      await api(`/api/admin/media/${media.id}`, { method: 'DELETE' });
      state.media = state.media.filter((item) => item.id !== media.id);
      showToast('Файлът е изтрит.', 'success');
      openMediaLibrary();
    } catch (error) {
      showToast(error.message, 'error');
      openMediaLibrary();
    }
  }

  async function openQrModal() {
    if (!state.joinInfo) {
      try {
        state.joinInfo = await api('/api/public/join-info');
      } catch (error) {
        showToast('QR кодът не може да се зареди.', 'error');
        return;
      }
    }
    const modal = openModal({
      title: 'QR код за присъединяване',
      subtitle: 'Покажете този екран или го разпечатайте за учениците.',
      narrow: true
    });
    const wrap = h('div', 'qr-modal-card');
    if (state.joinInfo.qrDataUrl) {
      const image = h('img');
      image.src = state.joinInfo.qrDataUrl;
      image.alt = 'QR код за играта';
      wrap.appendChild(image);
    }
    const code = h('code', null, state.joinInfo.joinUrl);
    wrap.appendChild(code);
    wrap.appendChild(
      h('p', 'form-hint', 'Влезте в същата Wi-Fi мрежа. Не използвайте localhost адрес на телефона.')
    );
    modal.body.appendChild(wrap);
    const copy = btn('Копирай адреса', 'btn-ghost', () => copyText(state.joinInfo.joinUrl));
    const print = btn('Отвори за печат', 'btn-blue', () => window.open('/api/public/qr.png', '_blank'));
    const screen = btn('Покажи на проектора', 'btn-gold', openProjector);
    modal.footer.append(copy, print, screen);
  }

  function openProjector() {
    const win = window.open('/screen', 'cqs_projector');
    if (!win) showToast('Браузърът блокира новия прозорец. Разрешете изскачащи прозорци.', 'error');
    else win.focus?.();
  }

  // ------------------------------------------------------------------ live control

  function adoptLiveState(nextView) {
    state.live = nextView;
    if (Array.isArray(nextView?.activity)) {
      state.activity = nextView.activity.slice();
    }
    updateChrome();
    if (state.view === 'live') renderLive();
    if (state.view === 'quizzes' && !state.editingQuiz) renderQuizGrid();
    refreshQuizListSilently();
  }

  async function runAction(action, payload = {}, options = {}) {
    if (state.actionPending) return false;
    if (!state.socket?.connected) {
      showToast('Няма връзка със сървъра. Опитайте отново.', 'error');
      return false;
    }
    state.actionPending = true;
    try {
      const result = await new Promise((resolve, reject) => {
        state.socket.timeout(9000).emit('admin:action', { action, ...payload }, (error, response) => {
          if (error) {
            reject(new Error('Сървърът не отговори навреме. Проверете връзката.'));
            return;
          }
          if (!response?.ok) {
            const failure = new Error(response?.error?.message || 'Командата не беше изпълнена.');
            failure.code = response?.error?.code;
            reject(failure);
            return;
          }
          resolve(response);
        });
      });
      if (result.state) adoptLiveState(result.state);
      if (options.switchToLive) switchView('live', { force: true });
      if (options.successMessage) showToast(options.successMessage, 'success');
      return true;
    } catch (error) {
      showToast(error.message || 'Командата не беше изпълнена.', 'error');
      return false;
    } finally {
      state.actionPending = false;
    }
  }

  async function sendMediaCommand(command) {
    if (!state.socket?.connected) {
      showToast('Няма връзка със сървъра.', 'error');
      return;
    }
    state.socket.timeout(7000).emit('admin:media', { command }, (error, response) => {
      if (error || !response?.ok) {
        showToast(response?.error?.message || 'Медийната команда не беше изпълнена.', 'error');
      }
    });
  }

  function preloadProjectorMedia() {
    if (!state.socket?.connected) {
      showToast('Няма връзка със сървъра.', 'error');
      return;
    }
    state.socket.timeout(8000).emit('admin:preload-media', {}, (error, response) => {
      if (error || !response?.ok) {
        showToast(response?.error?.message || 'Предзареждането не беше изпратено.', 'error');
      } else if (!response.count) {
        showToast('Няма медия за предзареждане в тази викторина.');
      } else {
        showToast(`Изпратени за предзареждане: ${response.count} медийни файла.`, 'success');
      }
    });
  }

  async function confirmStop() {
    const confirmed = await confirmDialog({
      title: 'Спиране на играта',
      message: 'Играта ще приключи веднага и ще се покаже финалното класиране. Въпросите няма да могат да продължат.',
      confirmLabel: 'Спри играта',
      danger: true
    });
    if (confirmed) await runAction('stop');
  }

  async function confirmReset() {
    const confirmed = await confirmDialog({
      title: 'Нулиране на играта',
      message:
        'Всички участници, отговори и точки от тази сесия ще бъдат изтрити окончателно. Викторината и медията остават. Играта се връща в лоби.',
      confirmLabel: 'Нулирай играта',
      danger: true,
      typed: 'НУЛИРАЙ'
    });
    if (confirmed) {
      await runAction('reset', { confirmation: 'НУЛИРАЙ' }, { successMessage: 'Играта е нулирана. Лобито е отворено отново.' });
    }
  }

  function openNewLobbyPicker() {
    const modal = openModal({
      title: 'Ново лоби',
      subtitle: 'Изберете викторина за нова игра. Текущата сесия остава в резултатите.',
      narrow: true
    });
    const field = h('div', 'field');
    const label = h('label', null, 'Викторина');
    const select = h('select', 'select');
    for (const quiz of state.quizzes) {
      const option = h('option', null, `${quiz.title} (${quiz.questionCount} въпроса)`);
      option.value = String(quiz.id);
      if (quiz.questionCount === 0) option.disabled = true;
      select.appendChild(option);
    }
    append(field, label, select);
    modal.body.appendChild(field);
    const cancel = btn('Отказ', 'btn-ghost', () => modal.close());
    const open = btn('Отвори лобито', 'btn-gold', async () => {
      if (!select.value) {
        showToast('Изберете викторина с поне един въпрос.', 'error');
        return;
      }
      const success = await openLobby(Number(select.value));
      if (success) modal.close();
    });
    modal.footer.append(cancel, open);
  }

  function openLivePickerModal() {
    openNewLobbyPicker();
  }

  function renderLiveIdle() {
    const container = $('#liveContent');
    clear(container);
    const layout = h('div', 'live-idle');
    const panel = h('section', 'live-idle-panel');
    append(
      panel,
      h('span', 'eyebrow', 'Преди старта'),
      h('h3', null, 'Отворете лобито'),
      h(
        'p',
        null,
        'Изберете викторина и пуснете лобито. Участниците сканират QR кода, въвеждат прякор и чакат вашия старт.'
      )
    );
    const form = h('div', 'live-start-form');
    const field = h('div', 'field quiz-select-card');
    const label = h('label', null, 'Викторина за играта');
    const select = h('select', 'select');
    select.id = 'liveQuizSelect';
    for (const quiz of state.quizzes) {
      const option = h('option', null, `${quiz.title} · ${quiz.questionCount} въпроса`);
      option.value = String(quiz.id);
      if (quiz.questionCount === 0) option.disabled = true;
      select.appendChild(option);
    }
    if (!state.quizzes.length) {
      const option = h('option', null, 'Няма създадени викторини');
      option.value = '';
      select.appendChild(option);
    }
    append(field, label, select);
    const openButton = btn('Отвори лобито', 'btn-gold', async () => {
      if (!select.value) {
        showToast('Първо създайте викторина с въпроси.', 'error');
        return;
      }
      openButton.disabled = true;
      await openLobby(Number(select.value));
      openButton.disabled = false;
    });
    if (!state.quizzes.some((quiz) => quiz.questionCount > 0)) openButton.disabled = true;
    const screenButton = btn('Отвори проектора', 'btn-ghost', openProjector);
    const buttons = h('div', 'control-row');
    append(buttons, openButton, screenButton);
    append(form, field, buttons);
    panel.appendChild(form);
    const tips = h('div', 'tips-list');
    append(
      tips,
      append(h('div'), h('b', null, '1.'), h('span', null, 'Проверете Wi-Fi мрежата и проектора.')),
      append(h('div'), h('b', null, '2.'), h('span', null, 'Отворете лобито и покажете QR кода.')),
      append(h('div'), h('b', null, '3.'), h('span', null, 'Стартирайте, когато всички са готови.'))
    );
    panel.appendChild(tips);

    const qrPanel = h('section', 'live-idle-panel live-idle-qr');
    append(
      qrPanel,
      h('span', 'eyebrow', 'Вход за участници'),
      h('h3', null, 'Сканирай и играй'),
      h('p', null, 'Поставете QR кода на проектора. Телефоните трябва да са в същата Wi-Fi мрежа.')
    );
    if (state.joinInfo?.qrDataUrl) {
      const image = h('img');
      image.src = state.joinInfo.qrDataUrl;
      image.alt = 'QR код за включване';
      qrPanel.appendChild(image);
    }
    const joinCode = h('code', null, state.joinInfo?.joinUrl || 'Адресът се зарежда…');
    qrPanel.appendChild(joinCode);
    const qrButtons = h('div', 'control-row');
    qrButtons.style.justifyContent = 'center';
    append(
      qrButtons,
      btn('Покажи QR', 'btn-ghost btn-sm', openQrModal),
      btn('Копирай адрес', 'btn-ghost btn-sm', () => copyText(state.joinInfo?.joinUrl)),
      btn('На цял екран', 'btn-blue btn-sm', openProjector)
    );
    qrPanel.appendChild(qrButtons);
    if (state.testMode) {
      qrPanel.appendChild(
        h(
          'p',
          'form-hint',
          'Тестовият режим е включен. Можете да добавите ботове от панела за управление по време на игра.'
        )
      );
    }
    append(layout, panel, qrPanel);
    container.appendChild(layout);
  }

  function metricCard(label, value, note, metricName) {
    const card = h('div', 'metric-card');
    const labelEl = h('span', 'metric-label', label);
    const valueEl = h('div', 'metric-value');
    const number = h('span', null, value);
    if (metricName) number.dataset.liveMetric = metricName;
    valueEl.appendChild(number);
    card.append(labelEl, valueEl, h('span', 'metric-note', note));
    return card;
  }

  function renderLiveLeaderboard(container, rows) {
    clear(container);
    if (!Array.isArray(rows) || rows.length === 0) {
      container.appendChild(h('p', 'activity-empty', 'Все още няма резултати.'));
      return;
    }
    rows.slice(0, 10).forEach((row, index) => {
      const el = h('div', 'lb-row');
      append(
        el,
        h('span', 'lb-rank', row.rank || index + 1),
        h('span', 'lb-name', row.nickname),
        h('span', 'lb-score', `${scoreFormatter.format(row.totalScore)} т.`)
      );
      container.appendChild(el);
    });
  }

  function activityItem(item) {
    const el = h('div', 'activity-item');
    const text = h('div', 'activity-text');
    append(
      text,
      h('strong', null, item.nickname || 'Участник'),
      ' отговори',
      item.questionNumber ? ` · въпрос ${item.questionNumber}` : ''
    );
    append(el, h('span', 'activity-dot'), text, h('span', 'activity-time', formatTime(item.at)));
    return el;
  }

  function renderActivityDom() {
    const list = $('#liveActivityList');
    if (!list) return;
    clear(list);
    if (!state.activity.length) {
      list.appendChild(h('p', 'activity-empty', 'Отговорите ще се появяват тук в реално време.'));
      return;
    }
    for (const item of state.activity.slice(0, 20)) list.appendChild(activityItem(item));
  }

  function updateLiveStatsDom() {
    if (!state.live?.stats) return;
    const stats = state.live.stats;
    const setMetric = (name, value) => {
      document.querySelectorAll(`[data-live-metric="${name}"]`).forEach((el) => {
        el.textContent = value;
      });
    };
    setMetric('connected', scoreFormatter.format(stats.connectedParticipants ?? 0));
    setMetric('registered', scoreFormatter.format(stats.registeredParticipants ?? 0));
    setMetric('submitted', scoreFormatter.format(stats.submittedAnswers ?? 0));
    const q = state.live.currentQuestion;
    setMetric(
      'question',
      q ? `${q.number} / ${q.total}` : state.live.currentQuestionIndex >= 0 ? `${state.live.currentQuestionIndex + 1} / ${state.live.totalQuestions}` : '—'
    );
    const lb = $('#liveLeaderboardList');
    if (lb) renderLiveLeaderboard(lb, state.live.leaderboard || []);
  }

  function renderLive() {
    const container = $('#liveContent');
    if (!container) return;
    if (!state.live || state.live.state === 'idle') {
      renderLiveIdle();
      return;
    }
    const live = state.live;
    const stats = live.stats || {};
    const question = live.currentQuestion;
    clear(container);
    const shell = h('div', 'live-shell');

    const hero = h('section', 'live-hero');
    const copy = h('div', 'live-hero-copy');
    const stateLine = h('div', 'live-state-line');
    const active = live.status === 'active';
    const stateBadge = h(
      'span',
      `live-state-badge ${active ? 'is-live' : 'is-final'}`,
      `${active ? '●' : '✓'} ${STATE_LABELS[live.state] || live.state}`
    );
    stateLine.appendChild(stateBadge);
    const phaseLabel =
      live.state === 'lobby'
        ? 'Лоби'
        : live.state === 'intro'
          ? 'Интро'
          : live.state === 'video'
            ? `Видео · въпрос ${live.currentQuestionIndex + 1}`
            : live.state === 'final_results'
              ? `${live.totalQuestions} изиграни въпроса`
              : `Въпрос ${question ? question.number : live.currentQuestionIndex + 1} от ${live.totalQuestions}`;
    stateLine.appendChild(h('span', 'pill', phaseLabel));
    copy.appendChild(stateLine);
    copy.appendChild(h('h2', null, live.quiz?.title || 'Коледна викторина'));
    copy.appendChild(h('p', null, STATE_HINTS[live.state] || ''));
    const side = h('div', 'live-hero-side');
    side.append(
      btn('QR код', 'btn-ghost btn-sm', openQrModal),
      btn('Проектор', 'btn-blue btn-sm', openProjector)
    );
    append(hero, copy, side);
    shell.appendChild(hero);

    const metrics = h('div', 'metric-grid');
    append(
      metrics,
      metricCard('Свързани сега', scoreFormatter.format(stats.connectedParticipants ?? 0), 'устройства в реално време', 'connected'),
      metricCard('Регистрирани', scoreFormatter.format(stats.registeredParticipants ?? 0), `${scoreFormatter.format(stats.botParticipants ?? 0)} тестови`, 'registered'),
      metricCard('Отговори на въпроса', scoreFormatter.format(stats.submittedAnswers ?? 0), 'получени от сървъра', 'submitted'),
      metricCard('Въпрос', question ? `${question.number} / ${question.total}` : '—', live.state === 'lobby' ? 'предстои старт' : 'текущ етап', 'question')
    );
    shell.appendChild(metrics);

    const grid = h('div', 'live-grid');
    const controlPanel = h('section', 'control-panel');
    const controlHeader = h('div', 'panel-header');
    const controlHeadCopy = h('div');
    append(
      controlHeadCopy,
      h('h3', null, 'Управление на сцената'),
      h('small', null, 'Само домакинът може да сменя състоянието')
    );
    controlHeader.appendChild(controlHeadCopy);
    controlPanel.appendChild(controlHeader);
    const controlBody = h('div', 'panel-body');
    const stateCopy = h('div', 'control-state-copy');
    const stateIcon = h(
      'span',
      'state-icon',
      {
        lobby: '◉',
        intro: '✦',
        video: '▶',
        question: live.paused ? '❚❚' : '⏱',
        question_closed: '⏳',
        answer_reveal: '✓',
        leaderboard: '🏆',
        final_results: '★'
      }[live.state] || '❄'
    );
    const stateText = h('div');
    append(
      stateText,
      h('strong', null, live.paused ? 'Играта е на пауза' : STATE_LABELS[live.state] || live.state),
      h('span', null, live.paused ? 'Часовникът е спрян. Продължете, когато сте готови.' : STATE_HINTS[live.state] || '')
    );
    append(stateCopy, stateIcon, stateText);
    controlBody.appendChild(stateCopy);

    if (question) {
      const qInfo = h('div', 'control-state-copy');
      qInfo.style.background = 'rgba(79,145,216,.05)';
      qInfo.style.borderColor = 'rgba(79,145,216,.18)';
      const qCopy = h('div');
      append(qCopy, h('strong', null, `Въпрос ${question.number}: ${question.text}`));
      const correct = question.options?.find((option) => option.id === question.correctOptionId);
      if (correct) qCopy.appendChild(h('span', null, `Верен отговор: ${correct.text}`));
      qInfo.appendChild(qCopy);
      controlBody.appendChild(qInfo);
    }

    const groups = h('div', 'control-groups');
    const primaryGroup = h('div');
    primaryGroup.appendChild(h('div', 'control-group-label', 'Основно действие'));
    const primaryRow = h('div', 'control-row');
    if (live.state === 'lobby') {
      primaryRow.appendChild(
        btn('▶ Стартирай играта', 'btn-gold btn-primary-wide', async () => {
          await runAction('start', {}, { successMessage: 'Играта стартира.' });
        })
      );
    } else if (live.state === 'intro') {
      primaryRow.appendChild(
        btn('Към първия въпрос →', 'btn-gold btn-primary-wide', async () => {
          await runAction('next');
        })
      );
    } else if (live.state === 'video') {
      primaryRow.appendChild(
        btn('Пусни въпроса →', 'btn-gold btn-primary-wide', async () => {
          await runAction('next');
        })
      );
    } else if (live.state === 'question') {
      primaryRow.appendChild(
        btn(
          live.paused ? '▶ Продължи' : '❚❚ Пауза',
          'btn-gold btn-primary-wide',
          async () => {
            await runAction(live.paused ? 'resume' : 'pause');
          }
        )
      );
      primaryRow.appendChild(
        btn('Затвори въпроса', 'btn-blue', async () => {
          await runAction('close-question');
        })
      );
    } else if (live.state === 'question_closed') {
      primaryRow.appendChild(
        btn('Покажи верния отговор →', 'btn-gold btn-primary-wide', async () => {
          await runAction('next');
        })
      );
    } else if (live.state === 'answer_reveal') {
      primaryRow.appendChild(
        btn('Покажи класирането →', 'btn-gold btn-primary-wide', async () => {
          await runAction('next');
        })
      );
    } else if (live.state === 'leaderboard') {
      const isLast = live.totalQuestions && live.currentQuestionIndex + 1 >= live.totalQuestions;
      primaryRow.appendChild(
        btn(isLast ? 'Към финала →' : 'Следващ въпрос →', 'btn-gold btn-primary-wide', async () => {
          await runAction('next');
        })
      );
    } else if (live.state === 'final_results') {
      primaryRow.appendChild(btn('Ново лоби', 'btn-gold btn-primary-wide', openNewLobbyPicker));
      const csv = h('a', 'btn btn-blue', 'Изтегли CSV');
      csv.href = `/api/admin/sessions/${live.sessionId}/results.csv`;
      primaryRow.appendChild(csv);
    }
    primaryGroup.appendChild(primaryRow);
    groups.appendChild(primaryGroup);

    if (live.state === 'video') {
      const mediaGroup = h('div', 'media-controls');
      mediaGroup.appendChild(h('div', 'media-controls-label', '▶ Управление на видео/аудио'));
      const mediaRow = h('div', 'control-row');
      append(
        mediaRow,
        btn('▶ Пусни', 'btn-ghost btn-sm', () => sendMediaCommand('play')),
        btn('❚❚ Пауза', 'btn-ghost btn-sm', () => sendMediaCommand('pause')),
        btn('↺ Отначало', 'btn-ghost btn-sm', () => sendMediaCommand('restart')),
        btn('🔇 Заглуши', 'btn-ghost btn-sm', () => sendMediaCommand('mute')),
        btn('🔊 Звук', 'btn-ghost btn-sm', () => sendMediaCommand('unmute'))
      );
      mediaGroup.appendChild(mediaRow);
      groups.appendChild(mediaGroup);
    }

    const secondaryGroup = h('div');
    secondaryGroup.appendChild(h('div', 'control-group-label', 'Сесия'));
    const secondaryRow = h('div', 'control-row');
    if (live.state !== 'final_results') {
      secondaryRow.appendChild(btn('■ Спри играта', 'btn-ghost', confirmStop));
    }
    const qrButton = btn('Покажи QR', 'btn-ghost', openQrModal);
    secondaryRow.appendChild(qrButton);
    secondaryRow.appendChild(btn('⤓ Предзареди медията', 'btn-ghost', preloadProjectorMedia));
    secondaryGroup.appendChild(secondaryRow);
    groups.appendChild(secondaryGroup);
    controlBody.appendChild(groups);

    const danger = h('div', 'danger-zone');
    const dangerCopy = h('div');
    append(
      dangerCopy,
      h('strong', null, 'Опасна зона'),
      h('span', null, 'Нулирането изтрива участниците и резултатите от тази сесия.')
    );
    danger.append(dangerCopy, btn('Нулирай играта', 'btn-red btn-sm', confirmReset));
    controlBody.appendChild(danger);
    if (state.testMode) {
      const test = h('div', 'control-state-copy');
      test.style.borderColor = 'rgba(240,198,103,.22)';
      const testCopy = h('div');
      append(
        testCopy,
        h('strong', null, 'Тестов режим'),
        h('span', null, 'Добавете автоматични участници, за да изпробвате брояча, отговорите и класирането.')
      );
      const testRow = h('div');
      testRow.style.marginTop = '8px';
      if (['lobby', 'intro', 'video', 'question'].includes(live.state)) {
        testRow.appendChild(
          btn('👥 Добави 40 тестови участника', 'btn-ghost btn-sm', async () => {
            await runAction(
              'simulate-bots',
              { count: 40 },
              { successMessage: 'Тестовите участници са добавени.' }
            );
          })
        );
      }
      testCopy.appendChild(testRow);
      test.appendChild(testCopy);
      controlBody.appendChild(test);
    }
    controlPanel.appendChild(controlBody);
    grid.appendChild(controlPanel);

    const joinPanel = h('section', 'panel');
    const joinHeader = h('div', 'panel-header');
    const joinHeadCopy = h('div');
    append(joinHeadCopy, h('h3', null, 'Вход за участници'), h('small', null, 'Споделете адреса или QR кода'));
    joinHeader.appendChild(joinHeadCopy);
    const joinBody = h('div', 'panel-body');
    const joinStrip = h('div', 'join-strip');
    const thumb = h('div', 'join-qr-thumb');
    if (state.joinInfo?.qrDataUrl) {
      const img = h('img');
      img.src = state.joinInfo.qrDataUrl;
      img.alt = 'QR код';
      thumb.appendChild(img);
    }
    const joinCopy = h('div', 'join-copy');
    append(
      joinCopy,
      h('strong', null, live.joinLocked ? 'Присъединяването е затворено' : 'Лобито приема участници'),
      h('code', null, state.joinInfo?.joinUrl || 'Адресът не е зареден')
    );
    const joinButtons = h('div');
    joinButtons.style.display = 'flex';
    joinButtons.style.gap = '5px';
    joinButtons.style.flexWrap = 'wrap';
    append(
      joinButtons,
      btn('Копирай', 'btn-ghost btn-sm', () => copyText(state.joinInfo?.joinUrl)),
      btn('QR', 'btn-ghost btn-sm', openQrModal)
    );
    joinCopy.appendChild(joinButtons);
    append(joinStrip, thumb, joinCopy);
    joinBody.appendChild(joinStrip);
    joinPanel.append(joinHeader, joinBody);
    grid.appendChild(joinPanel);
    shell.appendChild(grid);

    const liveColumns = h('div', 'live-columns');
    const leaderboardPanel = h('section', 'panel');
    const lbHeader = h('div', 'panel-header');
    const lbHeadCopy = h('div');
    append(lbHeadCopy, h('h3', null, 'Топ 10 в реално време'), h('small', null, 'Обновява се от сървъра'));
    lbHeader.appendChild(lbHeadCopy);
    const lbBody = h('div', 'panel-body');
    const lbList = h('div', 'live-leaderboard');
    lbList.id = 'liveLeaderboardList';
    renderLiveLeaderboard(lbList, live.leaderboard || []);
    lbBody.appendChild(lbList);
    leaderboardPanel.append(lbHeader, lbBody);

    const activityPanel = h('section', 'panel');
    const activityHeader = h('div', 'panel-header');
    const actHeadCopy = h('div');
    append(actHeadCopy, h('h3', null, 'Активност на участниците'), h('small', null, 'Последни подадени отговори'));
    activityHeader.appendChild(actHeadCopy);
    const activityBody = h('div', 'panel-body');
    const activityList = h('div', 'activity-list');
    activityList.id = 'liveActivityList';
    activityBody.appendChild(activityList);
    activityPanel.append(activityHeader, activityBody);
    append(liveColumns, leaderboardPanel, activityPanel);
    shell.appendChild(liveColumns);

    container.appendChild(shell);
    renderActivityDom();
    updateLiveStatsDom();
  }

  // ------------------------------------------------------------------ results

  async function loadSessionsSilently() {
    try {
      const data = await api('/api/admin/sessions');
      state.sessions = data.sessions || [];
      if (state.view === 'results') renderResultsLayout();
    } catch {
      // Тихо; основният екран ще покаже грешка при ръчно обновяване.
    }
  }

  async function loadResultsView() {
    const container = $('#resultsContent');
    clear(container);
    const loading = h('div', 'app-loader');
    append(loading, h('div', 'spinner spinner-lg'), h('span', null, 'Зареждаме сесиите…'));
    container.appendChild(loading);
    try {
      const data = await api('/api/admin/sessions');
      state.sessions = data.sessions || [];
      if (!state.sessions.length) {
        const empty = h('div', 'empty-state');
        append(
          empty,
          h('div', 'empty-icon', '🏆'),
          h('h3', null, 'Още няма изиграни игри'),
          h('p', null, 'След първата игра тук ще се появи класирането, а CSV файлът ще е готов за изтегляне.')
        );
        clear(container);
        container.appendChild(empty);
        return;
      }
      if (
        !state.resultsSessionId ||
        !state.sessions.some((session) => session.id === state.resultsSessionId)
      ) {
        state.resultsSessionId = state.sessions[0].id;
      }
      state.resultsData = null;
      renderResultsLayout();
      await fetchResults(state.resultsSessionId);
    } catch (error) {
      clear(container);
      const empty = h('div', 'empty-state');
      append(
        empty,
        h('div', 'empty-icon', '⚡'),
        h('h3', null, 'Резултатите не се заредиха'),
        h('p', null, error.message || 'Опитайте отново.'),
        btn('Опитай отново', 'btn-gold', loadResultsView)
      );
      container.appendChild(empty);
    }
  }

  async function fetchResults(sessionId) {
    state.resultsLoading = true;
    state.resultsData = null;
    renderResultsLayout();
    try {
      const data = await api(`/api/admin/sessions/${sessionId}/results`);
      if (state.resultsSessionId === sessionId) state.resultsData = data.results;
    } catch (error) {
      if (state.resultsSessionId === sessionId) showToast(error.message, 'error');
    } finally {
      state.resultsLoading = false;
      if (state.resultsSessionId === sessionId) renderResultsLayout();
    }
  }

  function selectResultsSession(sessionId) {
    if (state.resultsSessionId === sessionId && state.resultsData) return;
    state.resultsSessionId = sessionId;
    fetchResults(sessionId);
  }

  function resultsSessionLabel(session) {
    if (session.status === 'active') return '● Активна';
    if (session.state === 'final_results') return '✓ Приключила';
    return stateLabel(session.state);
  }

  function stateLabel(value) {
    return STATE_LABELS[value] || value || '—';
  }

  function renderResultsLayout() {
    const container = $('#resultsContent');
    if (!container || !state.sessions.length) return;
    clear(container);
    const layout = h('div', 'results-layout');
    const sessionsPanel = h('section', 'panel');
    const sessionsHeader = h('div', 'panel-header');
    const sessionsCopy = h('div');
    append(
      sessionsCopy,
      h('h3', null, 'Играни сесии'),
      h('small', null, `${state.sessions.length} записа, най-новите първи`)
    );
    sessionsHeader.appendChild(sessionsCopy);
    const list = h('div', 'session-list');
    for (const session of state.sessions) {
      const button = h(
        'button',
        `session-item ${session.id === state.resultsSessionId ? 'is-selected' : ''}`.trim()
      );
      button.type = 'button';
      append(
        button,
        h('span', 'session-state', resultsSessionLabel(session)),
        h('strong', null, session.quizTitle),
        h(
          'span',
          null,
          `${session.participants} участници · ${session.answers} отговора · ${formatDate(session.createdAt)}`
        )
      );
      button.addEventListener('click', () => selectResultsSession(session.id));
      list.appendChild(button);
    }
    sessionsPanel.append(sessionsHeader, list);

    const resultsPanel = h('section', 'panel results-main');
    const selectedSession = state.sessions.find((session) => session.id === state.resultsSessionId);
    if (!state.resultsData) {
      const header = h('div', 'results-head');
      const copy = h('div');
      append(
        copy,
        h('h3', null, selectedSession?.quizTitle || 'Резултати'),
        h('p', null, 'Изчисляваме класирането…')
      );
      header.appendChild(copy);
      const body = h('div', 'app-loader');
      append(body, h('div', 'spinner spinner-lg'), h('span', null, 'Зареждаме участниците…'));
      append(resultsPanel, header, body);
    } else {
      const results = state.resultsData;
      const header = h('div', 'results-head');
      const copy = h('div');
      append(
        copy,
        h('h3', null, results.quizTitle),
        h('p', null, `${results.participants.length} участници · ${resultsSessionLabel(results)}`)
      );
      const actions = h('div', 'results-head-actions');
      const csv = h('a', 'btn btn-gold btn-sm', '↓ CSV за Excel');
      csv.href = `/api/admin/sessions/${results.id}/results.csv`;
      const reopen = btn('Обнови', 'btn-ghost btn-sm', () => fetchResults(results.id));
      actions.append(csv, reopen);
      append(header, copy, actions);
      const summary = h('div', 'results-summary');
      const top = results.top3?.[0];
      append(
        summary,
        append(h('span', 'summary-chip'), 'Победител: ', h('strong', null, top ? top.nickname : '—')),
        append(h('span', 'summary-chip'), 'Точки: ', h('strong', null, top ? scoreFormatter.format(top.totalScore) : '0')),
        append(h('span', 'summary-chip'), 'Участници: ', h('strong', null, results.participants.length)),
        append(
          h('span', 'summary-chip'),
          'Състояние: ',
          h('strong', null, resultsSessionLabel(results))
        )
      );
      const tableWrap = h('div', 'table-wrap');
      const table = h('table', 'results-table');
      const thead = h('thead');
      const headRow = h('tr');
      for (const label of ['Място', 'Участник', 'Точки', 'Верни', 'Отговори', 'Време', 'Бот']) {
        headRow.appendChild(h('th', null, label));
      }
      thead.appendChild(headRow);
      const tbody = h('tbody');
      for (const row of results.participants) {
        const tr = h('tr', row.rank <= 3 ? 'is-top' : '');
        const rankCell = h('td');
        rankCell.appendChild(h('span', `rank-badge rank-${row.rank}`, row.rank));
        const name = h('td', 'name-cell', row.nickname);
        const points = h('td', 'points-cell', scoreFormatter.format(row.totalScore));
        append(
          tr,
          rankCell,
          name,
          points,
          h('td', null, row.correctCount),
          h('td', null, row.answeredCount),
          h('td', null, `${(row.totalResponseMs / 1000).toFixed(1)} сек`),
          h('td', null, row.isBot ? 'да' : '—')
        );
        tbody.appendChild(tr);
      }
      append(table, thead, tbody);
      tableWrap.appendChild(table);
      append(resultsPanel, header, summary, tableWrap);
    }
    append(layout, sessionsPanel, resultsPanel);
    container.appendChild(layout);
  }

  // ------------------------------------------------------------------ init

  function bindEvents() {
    $('#loginForm').addEventListener('submit', handleLogin);
    $('#togglePassword').addEventListener('click', () => {
      const input = $('#adminPassword');
      const isPassword = input.type === 'password';
      input.type = isPassword ? 'text' : 'password';
      $('#togglePassword').setAttribute('aria-label', isPassword ? 'Скрий паролата' : 'Покажи паролата');
    });
    $$('.nav-item').forEach((item) => {
      item.addEventListener('click', () => switchView(item.dataset.nav));
    });
    $('#newQuizBtn').addEventListener('click', createQuiz);
    $('#openScreenSidebar').addEventListener('click', openProjector);
    $('#openScreenTop').addEventListener('click', openProjector);
    $('#logoutBtn').addEventListener('click', logout);
    $('#refreshLiveBtn').addEventListener('click', () => {
      if (state.socket?.connected) {
        state.socket.emit('admin:request-state', {}, () => {});
        showToast('Състоянието е обновено.');
      } else {
        loadBootstrap().catch((error) => showToast(error.message, 'error'));
      }
    });
    $('#refreshResultsBtn').addEventListener('click', loadResultsView);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeModal();
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.socket && !state.socket.connected) state.socket.connect();
    });
  }

  bindEvents();
  checkSession();
})();
