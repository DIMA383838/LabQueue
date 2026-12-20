export const byId = (id) => document.getElementById(id);

export const CODE_PATTERN = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/;
export const TOKEN_PATTERN = /^[0-9a-f]{48}$/;
const INSTRUCTOR_KEY = 'labqueue:instructor';

export function readStorage(key) {
  for (const storageName of ['localStorage', 'sessionStorage']) {
    try {
      const value = window[storageName].getItem(key);
      if (value !== null) return value;
    } catch {
      // Проверяем второе хранилище, если первое недоступно.
    }
  }
  return null;
}

export function writeStorage(key, value) {
  for (const storageName of ['localStorage', 'sessionStorage']) {
    try {
      window[storageName].setItem(key, value);
      return true;
    } catch {
      // Приватный режим браузера может ограничивать постоянное хранилище.
    }
  }
  return false;
}

export function instructorToken() {
  const fragment = window.location.hash.slice(1);
  if (TOKEN_PATTERN.test(fragment)) return fragment;
  return readStorage(INSTRUCTOR_KEY);
}

export function rememberInstructor(token) {
  if (token && writeStorage(INSTRUCTOR_KEY, token) && window.location.hash) {
    history.replaceState(null, '', window.location.pathname + window.location.search);
  }
}

export function instructorPath(path) {
  if (document.body.dataset.mode === 'public' && TOKEN_PATTERN.test(window.location.hash.slice(1))) {
    return path + window.location.hash;
  }
  return path;
}

export function signOutInstructor() {
  for (const storageName of ['localStorage', 'sessionStorage']) {
    try { window[storageName].removeItem(INSTRUCTOR_KEY); } catch { /* Хранилище недоступно. */ }
  }
  window.location.replace('/');
}

const TEMPORARY = new Set([408, 429, 500, 502, 503, 504]);

export async function api(path, { body, token, retry = body === undefined } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  async function send() {
    try {
      const response = await fetch(path, {
        method: body === undefined ? 'GET' : 'POST',
        body: body === undefined ? undefined : JSON.stringify(body),
        headers,
        signal: AbortSignal.timeout(9000),
      });
      if (response.headers.get('X-LabQueue') !== '1') return { retryable: true };
      const data = await response.json();
      if (!data || typeof data !== 'object' || Array.isArray(data)) return { retryable: true };
      return { response, data, retryable: TEMPORARY.has(response.status) };
    } catch {
      return { retryable: true };
    }
  }

  let result = await send();
  if (retry && result.retryable) {
    await new Promise((resolve) => setTimeout(resolve, 600 + Math.random() * 400));
    result = await send();
  }
  const { response, data, retryable } = result;
  if (!response?.ok) {
    const error = new Error(data?.error ?? 'Нет связи с сервером ЛабОчереди.');
    error.status = response?.status;
    error.retryable = retryable;
    throw error;
  }
  return data;
}

export function feedback(id, message) {
  const element = byId(id);
  element.textContent = message;
  element.hidden = !message;
}

export function showLesson(data, role) {
  document.title = `${data.title} — ЛабОчередь`;
  byId('lesson-role').textContent = role;
  byId('lesson-title-display').textContent = data.title;
  byId('lesson-code').textContent = data.code;
  const badge = byId('lesson-open');
  badge.textContent = data.isOpen ? 'Запись открыта' : 'Запись закрыта';
  badge.classList.toggle('live', data.isOpen);
  byId('loading').hidden = true;
  byId('lesson').hidden = false;
}

export async function copyField(field, feedbackId) {
  try {
    if (!navigator.clipboard) throw new Error();
    await navigator.clipboard.writeText(field.value);
    feedback(feedbackId, 'Ссылка скопирована.');
  } catch {
    field.focus();
    field.select();
    feedback(feedbackId, 'Ссылка выделена. Скопируйте её через меню браузера или Ctrl+C.');
  }
}

export async function liveState({ load, render, setBusy, onUnavailable, interval = 2000 }) {
  let state;
  let currentView;
  let busy = false;
  let reading = false;
  let revision = 0;
  let lastRead = 0;

  function apply(next) {
    state = next;
    const snapshot = JSON.stringify(next);
    if (snapshot !== currentView) {
      currentView = snapshot;
      render(state);
    }
    byId('connection').hidden = true;
  }

  async function refresh(force = false) {
    if (busy || reading) return;
    if (!force && document.hidden && Date.now() - lastRead < 6000) return;
    reading = true;
    lastRead = Date.now();
    const version = revision;
    try {
      const next = await load();
      if (version === revision && !busy) apply(next);
    } catch (error) {
      if (version !== revision) return;
      if (onUnavailable && (error.status === 403 || error.status === 404)) {
        window.clearInterval(timer);
        document.removeEventListener('visibilitychange', refreshVisible);
        window.removeEventListener('online', refreshVisible);
        onUnavailable(error);
      } else {
        byId('connection').hidden = false;
      }
    } finally {
      reading = false;
    }
  }

  function refreshVisible() {
    if (!document.hidden) refresh(true);
  }

  apply(await load());
  setBusy(false, state);
  const timer = window.setInterval(refresh, interval);
  document.addEventListener('visibilitychange', refreshVisible);
  window.addEventListener('online', refreshVisible);
  return {
    get state() { return state; },
    async change(request, errorId) {
      if (busy) return;
      busy = true;
      revision += 1;
      setBusy(true, state);
      feedback(errorId, '');
      let failed = false;
      try {
        apply(await request());
        return true;
      } catch (error) {
        failed = true;
        feedback(errorId, error.message);
        return false;
      } finally {
        busy = false;
        setBusy(false, state);
        if (failed) refresh(true);
      }
    },
  };
}

export const labLabel = (ticket) => `Лабораторная №${ticket.lab}`;
