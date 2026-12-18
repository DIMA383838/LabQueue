var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res) => function __init() {
  return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// static/shared.js
function readStorage(key) {
  for (const storageName of ["localStorage", "sessionStorage"]) {
    try {
      const value = window[storageName].getItem(key);
      if (value !== null) return value;
    } catch {
    }
  }
  return null;
}
function writeStorage(key, value) {
  for (const storageName of ["localStorage", "sessionStorage"]) {
    try {
      window[storageName].setItem(key, value);
      return true;
    } catch {
    }
  }
  return false;
}
function instructorToken() {
  const fragment = window.location.hash.slice(1);
  if (TOKEN_PATTERN.test(fragment)) return fragment;
  return readStorage(INSTRUCTOR_KEY);
}
function rememberInstructor(token) {
  if (token && writeStorage(INSTRUCTOR_KEY, token) && window.location.hash) {
    history.replaceState(null, "", window.location.pathname + window.location.search);
  }
}
function instructorPath(path) {
  if (document.body.dataset.mode === "public" && TOKEN_PATTERN.test(window.location.hash.slice(1))) {
    return path + window.location.hash;
  }
  return path;
}
function signOutInstructor() {
  for (const storageName of ["localStorage", "sessionStorage"]) {
    try {
      window[storageName].removeItem(INSTRUCTOR_KEY);
    } catch {
    }
  }
  window.location.replace("/");
}
async function api(path, { body, token, retry = body === void 0 } = {}) {
  const headers = {};
  if (body !== void 0) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  async function send() {
    return fetch(path, {
      method: body === void 0 ? "GET" : "POST",
      body: body === void 0 ? void 0 : JSON.stringify(body),
      headers,
      signal: AbortSignal.timeout(9e3)
    }).catch(() => null);
  }
  let response = await send();
  if (retry && (!response || TEMPORARY.has(response.status))) {
    await new Promise((resolve) => setTimeout(resolve, 600 + Math.random() * 400));
    response = await send();
  }
  if (!response) throw new Error("Не удалось связаться с сервером. Проверьте интернет и попробуйте ещё раз.");
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.error ?? "Сервер временно недоступен. Попробуйте ещё раз.");
    error.status = response.status;
    throw error;
  }
  if (data === null) throw new Error("Сервер вернул неожиданный ответ. Попробуйте ещё раз.");
  return data;
}
function feedback(id, message) {
  const element = byId(id);
  element.textContent = message;
  element.hidden = !message;
}
function showLesson(data, role) {
  document.title = `${data.title} — ЛабОчередь`;
  byId("lesson-role").textContent = role;
  byId("lesson-title-display").textContent = data.title;
  byId("lesson-code").textContent = data.code;
  const badge = byId("lesson-open");
  badge.textContent = data.isOpen ? "Запись открыта" : "Запись закрыта";
  badge.classList.toggle("live", data.isOpen);
  byId("loading").hidden = true;
  byId("lesson").hidden = false;
}
async function copyField(field, feedbackId) {
  try {
    if (!navigator.clipboard) throw new Error();
    await navigator.clipboard.writeText(field.value);
    feedback(feedbackId, "Ссылка скопирована.");
  } catch {
    field.focus();
    field.select();
    feedback(feedbackId, "Ссылка выделена. Скопируйте её через меню браузера или Ctrl+C.");
  }
}
async function liveState({ load, render, setBusy, interval = 2e3 }) {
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
    byId("connection").hidden = true;
  }
  async function refresh(force = false) {
    if (busy || reading) return;
    if (!force && document.hidden && Date.now() - lastRead < 6e3) return;
    reading = true;
    lastRead = Date.now();
    const version = revision;
    try {
      const next = await load();
      if (version === revision && !busy) apply(next);
    } catch {
      if (version === revision) byId("connection").hidden = false;
    } finally {
      reading = false;
    }
  }
  apply(await load());
  setBusy(false, state);
  window.setInterval(refresh, interval);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refresh(true);
  });
  return {
    get state() {
      return state;
    },
    async change(request, errorId) {
      if (busy) return;
      busy = true;
      revision += 1;
      setBusy(true, state);
      feedback(errorId, "");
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
    }
  };
}
var byId, CODE_PATTERN, TOKEN_PATTERN, INSTRUCTOR_KEY, TEMPORARY, labLabel;
var init_shared = __esm({
  "static/shared.js"() {
    byId = (id) => document.getElementById(id);
    CODE_PATTERN = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/;
    TOKEN_PATTERN = /^[0-9a-f]{48}$/;
    INSTRUCTOR_KEY = "labqueue:instructor";
    TEMPORARY = /* @__PURE__ */ new Set([429, 502, 503, 504]);
    labLabel = (ticket) => `Лабораторная №${ticket.lab}`;
  }
});

// static/dashboard.js
var dashboard_exports = {};
__export(dashboard_exports, {
  startDashboard: () => startDashboard
});
function node(tag, className = "", value = "") {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = value;
  return element;
}
function queueLink(lesson, label, style) {
  const link = node("a", style, label);
  link.href = instructorPath(`/teacher/${lesson.code}`);
  return link;
}
function subjectItem(subject, lesson) {
  const card = node("article", "subject-item");
  const description = node("div", "subject-description");
  description.append(node("h3", "", subject.title));
  if (subject.group) description.append(node("p", "subtle", subject.group));
  const actions = node("div", "subject-actions");
  if (lesson) {
    description.append(node("p", "subject-code", `Код ${lesson.code}`));
    actions.append(queueLink(lesson, "Открыть очередь", "button secondary"));
  } else {
    const create = node("button", "button secondary", "Начать занятие");
    create.type = "button";
    create.dataset.subject = subject.id;
    create.setAttribute("aria-label", `Начать занятие: ${subject.title}${subject.group ? `, ${subject.group}` : ""}`);
    actions.append(create);
  }
  card.append(description, actions);
  return card;
}
function lessonItem(lesson) {
  const row = node("li");
  const description = node("div", "recent-description");
  description.append(queueLink(lesson, lesson.title, "text-link"));
  description.append(node("span", "subtle lesson-detail", `${lesson.code} · ${lesson.waiting} в очереди · ${lesson.done} проверено`));
  row.append(description, node("span", lesson.isOpen ? "pill green" : "pill history-pill", lesson.isOpen ? "Запись открыта" : "Запись закрыта"));
  return row;
}
function instructorItem(instructor) {
  const row = node("li");
  const button = node("button", "button quiet", "Новая ссылка");
  button.type = "button";
  button.dataset.instructor = instructor.id;
  button.setAttribute("aria-label", `Новая ссылка для ${instructor.name}`);
  row.append(node("strong", "", instructor.name), button);
  return row;
}
async function startDashboard(token) {
  const load = () => api("/api/dashboard", { token });
  const subjectForm = byId("subject-form");
  const instructorForm = byId("instructor-form");
  const instructorField = byId("instructor-url");
  const demo = byId("start-demo");
  const snapshots = /* @__PURE__ */ new Map();
  const connection = document.querySelector("#connection");
  byId("dashboard").prepend(connection);
  function renderList(id, value, build) {
    const snapshot = JSON.stringify(value);
    if (snapshots.get(id) === snapshot) return;
    snapshots.set(id, snapshot);
    byId(id).replaceChildren(...value.map(build));
  }
  function render(data) {
    rememberInstructor(token);
    byId("dashboard-person").textContent = data.instructor.name;
    document.title = "Кабинет преподавателя — ЛабОчередь";
    byId("loading").hidden = true;
    byId("dashboard").hidden = false;
    const origin = data.portal.origin;
    const badge = byId("portal-state");
    const text = origin ? "Приём через интернет доступен" : "Подключаем интернет";
    if (badge.textContent !== text) badge.textContent = text;
    badge.classList.toggle("live", Boolean(origin));
    const publicLink = byId("public-portal");
    publicLink.hidden = !origin;
    if (origin) publicLink.href = origin;
    byId("instructor-panel").hidden = !data.organizer;
    byId("subject-count").textContent = data.subjects.length;
    byId("empty-subjects").hidden = Boolean(data.subjects.length);
    const openLessons = new Map(data.lessons.filter((lesson) => lesson.isOpen).map((lesson) => [lesson.subjectId, lesson]));
    const subjects = data.subjects.map((subject) => ({ subject, code: openLessons.get(subject.id)?.code }));
    renderList("subject-list", subjects, ({ subject }) => subjectItem(subject, openLessons.get(subject.id)));
    byId("recent-panel").hidden = !data.lessons.length;
    byId("recent-count").textContent = data.lessons.length;
    renderList("recent-list", data.lessons, lessonItem);
    renderList("instructor-list", data.instructors, instructorItem);
    if (origin && instructorField.value) {
      const current = new URL(instructorField.value);
      if (current.origin !== origin) instructorField.value = new URL(current.pathname + current.hash, origin).href;
    }
    updateButtons(false, data);
  }
  function updateButtons(busy, data) {
    for (const button of document.querySelectorAll("#subject-form button, #subject-list button, #start-demo")) {
      button.disabled = busy;
    }
    for (const button of document.querySelectorAll("#instructor-form button, #instructor-list button")) {
      button.disabled = busy || !data.portal.origin;
    }
  }
  const live = await liveState({ load, render, setBusy: updateButtons, interval: 2e3 });
  subjectForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const body = { title: byId("subject-title").value, group: byId("subject-group").value };
    const saved = await live.change(async () => {
      await api("/api/subjects", { body, token, retry: true });
      return load();
    }, "subject-error");
    if (saved) subjectForm.reset();
  });
  function beginLesson(body, errorId) {
    live.change(async () => {
      const lesson = await api("/api/lessons", { body, token, retry: Boolean(body.subjectId) });
      window.location.assign(instructorPath(`/teacher/${lesson.code}`));
      return live.state;
    }, errorId);
  }
  byId("subject-list").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-subject]");
    if (button) beginLesson({ subjectId: Number(button.dataset.subject) }, "lesson-error");
  });
  demo.addEventListener("click", () => beginLesson({ demo: true }, "demo-error"));
  async function issueInvite(body) {
    return live.change(async () => {
      const { instructor, url } = await api("/api/instructors", { body });
      instructorField.value = url;
      byId("instructor-invite-info").textContent = `Передайте ссылку лично преподавателю ${instructor}. Она даёт доступ к его кабинету.`;
      feedback("copy-instructor-feedback", "");
      byId("instructor-dialog").showModal();
      return load();
    }, "instructor-error");
  }
  instructorForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (await issueInvite({ name: byId("instructor-name").value })) instructorForm.reset();
  });
  byId("instructor-list").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-instructor]");
    if (button && window.confirm("Выдать новую ссылку? Предыдущая ссылка перестанет открывать кабинет.")) {
      issueInvite({ instructorId: Number(button.dataset.instructor) });
    }
  });
  instructorField.addEventListener("click", () => instructorField.select());
  byId("copy-instructor").addEventListener("click", () => copyField(instructorField, "copy-instructor-feedback"));
}
var init_dashboard = __esm({
  "static/dashboard.js"() {
    init_shared();
  }
});

// static/teacher.js
var teacher_exports = {};
__export(teacher_exports, {
  startTeacher: () => startTeacher
});
function ticketRow(ticket, position) {
  const row = document.createElement("li");
  if (position !== void 0) {
    const index = document.createElement("span");
    index.className = "position";
    index.textContent = position;
    index.setAttribute("aria-hidden", "true");
    row.append(index);
  }
  const description = document.createElement("div");
  const name = document.createElement("strong");
  name.textContent = ticket.name;
  const lab = document.createElement("span");
  lab.className = "subtle";
  lab.textContent = labLabel(ticket);
  description.append(name, lab);
  row.append(description);
  const trailing = document.createElement(position === void 0 ? "span" : "time");
  if (position === void 0) {
    trailing.className = "pill history-pill";
    trailing.textContent = HISTORY_LABELS[ticket.status];
  } else {
    trailing.dateTime = ticket.joined_at;
    trailing.textContent = timeFormat.format(new Date(ticket.joined_at));
  }
  row.append(trailing);
  return row;
}
async function startTeacher(code, instructorToken2) {
  const isPublic = document.body.dataset.mode === "public";
  const fragment = window.location.hash.slice(1);
  const token = isPublic ? instructorToken2 : TOKEN_PATTERN.test(fragment) ? fragment : null;
  const endpoint = `/api/lessons/${code}`;
  const buttons = ["call-next", "finish", "mark-missed", "toggle-queue"];
  const linkField = byId("student-url");
  const dialog = byId("qr-dialog");
  let publishedUrl;
  function renderInvitation(data) {
    byId("invite-ready").hidden = !data.studentUrl;
    byId("invite-wait").hidden = Boolean(data.studentUrl);
    if (publishedUrl === data.studentUrl) return;
    publishedUrl = data.studentUrl;
    feedback("copy-feedback", "");
    if (!publishedUrl) {
      if (dialog.open) dialog.close();
      return;
    }
    const url = new URL(publishedUrl);
    linkField.value = url.href;
    byId("open-student").href = url.href;
    byId("invite-code").textContent = code;
    byId("qr-code").textContent = code;
    byId("qr-lesson").textContent = data.title;
    const image = `${endpoint}/qr.png?host=${encodeURIComponent(url.host)}`;
    byId("qr-image").src = image;
    byId("qr-large").src = image;
  }
  function render(data) {
    if (isPublic) rememberInstructor(token);
    showLesson(data, "Панель преподавателя");
    renderInvitation(data);
    byId("teacher").hidden = false;
    for (const [status, count] of Object.entries(data.stats)) byId(`stat-${status}`).textContent = count;
    const current = data.current;
    byId("current-badge").hidden = !current;
    byId("review-current").hidden = !current;
    byId("review-empty").hidden = Boolean(current);
    if (current) {
      byId("current-name").textContent = current.name;
      byId("current-lab").textContent = labLabel(current);
    }
    byId("current-empty").textContent = data.waiting.length ? "Можно вызвать первого в очереди." : "Пока никто не записался.";
    byId("call-next").hidden = !data.waiting.length;
    byId("waiting-count").textContent = data.waiting.length;
    byId("line-empty").hidden = Boolean(data.waiting.length);
    byId("waiting-list").replaceChildren(...data.waiting.map((ticket, index) => ticketRow(ticket, index + 1)));
    byId("history").hidden = !data.history.length;
    byId("history-count").textContent = data.history.length;
    byId("history-list").replaceChildren(...data.history.map((ticket) => ticketRow(ticket)));
    byId("toggle-queue").textContent = data.isOpen ? "Закрыть запись" : "Открыть запись";
  }
  const live = await liveState({
    load: () => api(`${endpoint}/teacher`, { token }),
    render,
    setBusy: (busy) => {
      for (const id of buttons) byId(id).disabled = busy;
    }
  });
  linkField.addEventListener("click", () => linkField.select());
  byId("copy-link").addEventListener("click", () => copyField(linkField, "copy-feedback"));
  byId("expand-qr").addEventListener("click", () => dialog.showModal());
  byId("show-qr").addEventListener("click", () => dialog.showModal());
  function manage(action, ticketId, errorId = "teacher-error") {
    return live.change(() => api(`${endpoint}/manage`, { token, body: { action, ticketId }, retry: true }), errorId);
  }
  byId("call-next").addEventListener("click", () => manage("call", live.state.waiting[0]?.id));
  byId("finish").addEventListener("click", () => manage("finish", live.state.current?.id));
  byId("mark-missed").addEventListener("click", () => manage("missed", live.state.current?.id));
  byId("toggle-queue").addEventListener("click", () => {
    manage(live.state.isOpen ? "close" : "open", void 0, "toggle-error");
  });
}
var HISTORY_LABELS, timeFormat;
var init_teacher = __esm({
  "static/teacher.js"() {
    init_shared();
    HISTORY_LABELS = { done: "Проверено", missed: "Не подошёл", left: "Вышел" };
    timeFormat = new Intl.DateTimeFormat("ru", { hour: "2-digit", minute: "2-digit" });
  }
});

// static/student.js
var student_exports = {};
__export(student_exports, {
  startStudent: () => startStudent
});
function ticketStatus(ticket) {
  if (ticket.status === "waiting") {
    const title = ticket.ahead ? `Ваше место в очереди — ${ticket.ahead + 1}` : "Вы следующий в очереди";
    return [title, "Подойдите, когда преподаватель вызовет вас.", String(ticket.ahead + 1)];
  }
  if (ticket.status === "called") return ["Ваша очередь", "Подойдите к преподавателю.", "→"];
  return FINISHED[ticket.status];
}
function newToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function startStudent(code) {
  const key = `labqueue:student:${code}`;
  let token = readStorage(key);
  let showForm = false;
  const endpoint = `/api/lessons/${code}`;
  const form = byId("student-form");
  const joinButton = form.querySelector("button");
  const leaveButton = byId("leave-queue");
  function render(data) {
    showLesson(data, "Экран студента");
    const instructor = byId("lesson-instructor");
    const teacher = data.instructor === "Организатор" ? "" : `Преподаватель: ${data.instructor}`;
    instructor.textContent = teacher;
    instructor.hidden = !teacher;
    byId("student").hidden = false;
    byId("student-waiting").textContent = data.stats.waiting;
    byId("student-called").textContent = data.stats.called;
    const ticket = data.ticket;
    const finished = Boolean(ticket && Object.hasOwn(FINISHED, ticket.status));
    const showTicket = ticket && (!showForm || !finished || !data.isOpen);
    byId("student-ticket").hidden = !showTicket;
    byId("student-join").hidden = Boolean(showTicket) || !data.isOpen;
    byId("student-closed").hidden = Boolean(showTicket) || data.isOpen;
    if (!showTicket) return;
    const [title, detail, symbol] = ticketStatus(ticket);
    const card = byId("student-ticket");
    card.dataset.status = ticket.status;
    const values = {
      "ticket-heading": title,
      "ticket-detail": detail,
      "ticket-symbol": symbol,
      "ticket-reference": `${ticket.name} · ${labLabel(ticket)}`
    };
    for (const [id, value] of Object.entries(values)) {
      const node2 = byId(id);
      if (node2.textContent !== value) node2.textContent = value;
    }
    leaveButton.hidden = ticket.status !== "waiting";
    byId("join-again").hidden = !finished || !data.isOpen;
  }
  const live = await liveState({
    load: () => api(endpoint, { token }),
    render,
    setBusy: (busy) => {
      joinButton.disabled = busy;
      leaveButton.disabled = busy;
    }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!TOKEN_PATTERN.test(token ?? "")) {
      token = newToken();
      if (!writeStorage(key, token)) {
        token = null;
        feedback("join-error", "Браузер блокирует сохранение места. Откройте ссылку в обычной вкладке.");
        return;
      }
    }
    const body = { name: byId("student-name").value, lab: Number(byId("student-lab").value) };
    const joined = await live.change(() => api(`${endpoint}/join`, { token, body, retry: true }), "join-error");
    if (joined) showForm = false;
  });
  leaveButton.addEventListener("click", () => {
    const body = { ticketId: live.state.ticket?.id };
    live.change(() => api(`${endpoint}/leave`, { token, body, retry: true }), "leave-error");
  });
  byId("join-again").addEventListener("click", () => {
    showForm = true;
    byId("student-name").value = live.state.ticket.name;
    byId("student-lab").value = "";
    render(live.state);
    byId("student-lab").focus();
  });
}
var FINISHED;
var init_student = __esm({
  "static/student.js"() {
    init_shared();
    FINISHED = {
      done: ["Проверка завершена", "Преподаватель закрыл вашу заявку.", "✓"],
      missed: ["Вызов пропущен", "Преподаватель отметил, что вы не подошли. Можно записаться снова.", "↻"],
      left: ["Вы вышли из очереди", "Если нужно сдать работу, можно записаться снова.", "↩"]
    };
  }
});

// static/app.js
init_shared();
var privatePortal = document.body.dataset.mode === "online";
function showHome() {
  byId("home").hidden = false;
  byId("cabinet-link").hidden = false;
  const input = byId("join-code");
  if (new URLSearchParams(window.location.search).get("code") === "invalid") {
    feedback("code-error", "Введите шестисимвольный код занятия.");
  }
  input.addEventListener("input", () => {
    input.value = input.value.toUpperCase();
    feedback("code-error", "");
  });
  byId("code-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const code = input.value.trim().toUpperCase();
    if (!CODE_PATTERN.test(code)) {
      feedback("code-error", "Введите шестисимвольный код занятия.");
      input.focus();
      return;
    }
    window.location.assign(`/student/${code}`);
  });
}
async function main() {
  const [, role = "", code] = window.location.pathname.split("/");
  if (privatePortal) byId("brand-link").href = "/dashboard";
  if (!role) {
    if (privatePortal) window.location.replace("/dashboard");
    else showHome();
    return;
  }
  const navigation = byId("home-link");
  const teacherPage = role === "teacher" || role === "dashboard";
  const token = privatePortal ? null : instructorToken();
  byId("loading").hidden = false;
  if (role !== "dashboard") {
    navigation.href = teacherPage ? instructorPath("/dashboard") : "/";
    navigation.textContent = teacherPage ? "← К кабинету" : "← К вводу кода";
    navigation.hidden = false;
  }
  if (teacherPage && token) byId("sign-out").addEventListener("click", signOutInstructor);
  try {
    if (role === "dashboard") {
      const { startDashboard: startDashboard2 } = await Promise.resolve().then(() => (init_dashboard(), dashboard_exports));
      await startDashboard2(token);
    } else if (role === "teacher") {
      const { startTeacher: startTeacher2 } = await Promise.resolve().then(() => (init_teacher(), teacher_exports));
      await startTeacher2(code, token);
      navigation.href = instructorPath("/dashboard");
    } else {
      const { startStudent: startStudent2 } = await Promise.resolve().then(() => (init_student(), student_exports));
      await startStudent2(code);
    }
    if (teacherPage && token) byId("sign-out").hidden = false;
  } catch (error) {
    byId("loading").hidden = true;
    byId("unavailable").hidden = false;
    byId("unavailable-message").textContent = error.message;
    if (role === "dashboard") document.querySelector("#unavailable h1").textContent = "Доступ к кабинету";
    byId("unavailable-back").href = privatePortal ? "/dashboard" : "/";
    byId("unavailable-retry").hidden = error.status === 403 || error.status === 404;
    byId("unavailable-retry").addEventListener("click", () => window.location.reload());
  }
}
main();
