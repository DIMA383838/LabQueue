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
    try {
      const response2 = await fetch(path, {
        method: body === void 0 ? "GET" : "POST",
        body: body === void 0 ? void 0 : JSON.stringify(body),
        headers,
        signal: AbortSignal.timeout(9e3)
      });
      if (response2.headers.get("X-LabQueue") !== "1") return { retryable: true };
      const data2 = await response2.json();
      if (!data2 || typeof data2 !== "object" || Array.isArray(data2)) return { retryable: true };
      return { response: response2, data: data2, retryable: TEMPORARY.has(response2.status) };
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
    const error = new Error(data?.error ?? "Нет связи с сервером ЛабОчереди.");
    error.status = response?.status;
    error.retryable = retryable;
    throw error;
  }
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
async function liveState({ load, render, setBusy, onUnavailable, interval = 2e3 }) {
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
    } catch (error) {
      if (version !== revision) return;
      if (onUnavailable && (error.status === 403 || error.status === 404)) {
        window.clearInterval(timer);
        document.removeEventListener("visibilitychange", refreshVisible);
        window.removeEventListener("online", refreshVisible);
        onUnavailable(error);
      } else {
        byId("connection").hidden = false;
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
  document.addEventListener("visibilitychange", refreshVisible);
  window.addEventListener("online", refreshVisible);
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
    TEMPORARY = /* @__PURE__ */ new Set([408, 429, 500, 502, 503, 504]);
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
function deleteButton(label, details, onDelete) {
  const button = node("button", "button danger", "Удалить");
  button.type = "button";
  button.setAttribute("aria-label", label);
  button.addEventListener("click", () => {
    if (window.confirm(`${label}? ${details}Действие необратимо.`)) onDelete();
  });
  return button;
}
function subjectItem(subject, lesson, { canStart = false, remove } = {}) {
  const card = node("article", "subject-item");
  const description = node("div", "subject-description");
  description.append(node("h3", "", subject.title));
  if (subject.group) description.append(node("p", "subtle", subject.group));
  if (subject.instructorName) description.append(node("p", "subtle", subject.instructorName));
  const actions = node("div", "subject-actions button-row");
  if (lesson) {
    description.append(node("p", "subject-code", `Код ${lesson.code}`));
    actions.append(queueLink(lesson, "Открыть очередь", "button secondary"));
  } else if (canStart) {
    const create = node("button", "button secondary", "Начать занятие");
    create.type = "button";
    create.dataset.subject = subject.id;
    create.setAttribute("aria-label", `Начать занятие: ${subject.title}${subject.group ? `, ${subject.group}` : ""}`);
    actions.append(create);
  }
  if (remove) {
    const name = [subject.title, subject.group].filter(Boolean).join(" · ");
    actions.append(deleteButton(
      `Удалить предмет «${name}»`,
      "Все занятия и заявки по нему тоже будут удалены. ",
      () => remove({ type: "subject", id: subject.id }, subject.instructorName ? "managed-subject-error" : "lesson-error")
    ));
  }
  card.append(description, actions);
  return card;
}
function lessonItem(lesson, data, openTickets, remove) {
  const row = node("li");
  const description = node("div", "recent-description");
  const title = lesson.ownerId === data.instructor.id ? queueLink(lesson, lesson.title, "text-link") : node("strong", "lesson-title", lesson.title);
  description.append(title);
  if (data.organizer) description.append(node("span", "subtle lesson-detail", lesson.instructorName));
  description.append(node("span", "subtle lesson-detail", `${lesson.code} · ${lesson.waiting} в очереди · ${lesson.done} проверено`));
  const actions = node("div", "lesson-actions");
  actions.append(node("span", lesson.isOpen ? "pill green" : "pill history-pill", lesson.isOpen ? "Запись открыта" : "Запись закрыта"));
  if (data.organizer) {
    const buttons = node("div", "button-row");
    const tickets = node("button", "button quiet", "Заявки");
    tickets.type = "button";
    tickets.addEventListener("click", () => openTickets(lesson));
    buttons.append(tickets, deleteButton(
      `Удалить занятие «${lesson.title}» (${lesson.code})`,
      "Все заявки занятия тоже будут удалены. ",
      () => remove({ type: "lesson", code: lesson.code }, "recent-error")
    ));
    actions.append(buttons);
  }
  row.append(description, actions);
  return row;
}
function instructorItem(instructor, remove) {
  const row = node("li");
  const button = node("button", "button quiet", "Новая ссылка");
  button.type = "button";
  button.dataset.instructor = instructor.id;
  button.setAttribute("aria-label", `Новая ссылка для ${instructor.name}`);
  const actions = node("div", "button-row");
  actions.append(button, deleteButton(
    `Удалить преподавателя «${instructor.name}»`,
    "Его личная ссылка перестанет открываться. Его предметы, занятия и заявки тоже будут удалены. ",
    () => remove({ type: "instructor", id: instructor.id }, "instructor-error")
  ));
  row.append(node("strong", "", instructor.name), actions);
  return row;
}
function ticketItem(ticket, code, remove) {
  const row = node("li");
  const description = node("div", "recent-description");
  description.append(
    node("strong", "", ticket.name),
    node("span", "subtle lesson-detail", `${labLabel(ticket)} · ${TICKET_STATUS[ticket.status]}`)
  );
  row.append(description, deleteButton(
    `Удалить заявку «${ticket.name}», ${labLabel(ticket)}`,
    "",
    () => remove({ type: "ticket", code, id: ticket.id }, "organizer-ticket-error")
  ));
  return row;
}
async function startDashboard(token, onUnavailable) {
  const load = () => api("/api/dashboard", { token });
  const subjectForm = byId("subject-form");
  const subjectInstructor = byId("subject-instructor");
  const subjectSubmit = byId("subject-submit");
  const instructorForm = byId("instructor-form");
  const instructorField = byId("instructor-url");
  const snapshots = /* @__PURE__ */ new Map();
  const ticketsDialog = byId("organizer-tickets-dialog");
  let ticketRequest = 0;
  let selectedCode;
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
    const title = data.organizer ? "Кабинет организатора" : "Кабинет преподавателя";
    byId("dashboard-title").textContent = title;
    document.title = `${title} — ЛабОчередь`;
    byId("loading").hidden = true;
    byId("dashboard").hidden = false;
    const origin = data.portal.origin;
    const badge = byId("portal-state");
    const pending = data.portal.status === "reconnecting" ? "Восстанавливаем интернет-ссылку" : "Подключаем интернет";
    const text = origin ? "Приём через интернет доступен" : pending;
    if (badge.textContent !== text) badge.textContent = text;
    badge.classList.toggle("live", Boolean(origin));
    const publicLink = byId("public-portal");
    publicLink.hidden = !origin;
    if (origin) publicLink.href = origin;
    byId("portal-address-changed").hidden = !data.organizer || !origin || !data.portal.addressChanged;
    byId("instructor-panel").hidden = !data.organizer;
    byId("subject-assignment").hidden = !data.organizer;
    if (data.organizer) {
      const selected = subjectInstructor.selectedOptions[0];
      const placeholder = data.instructors.length ? "Выберите преподавателя" : "Нет преподавателей";
      renderList(
        "subject-instructor",
        [{ id: "", name: placeholder }, ...data.instructors],
        (instructor) => new Option(instructor.name, instructor.id)
      );
      if (selected && [...subjectInstructor.options].some((option) => option.value === selected.value && option.text === selected.text)) {
        subjectInstructor.value = selected.value;
      }
      byId("subject-no-instructors").hidden = Boolean(data.instructors.length);
    }
    byId("own-subject-panel").hidden = data.organizer && !data.subjects.length;
    byId("subjects-heading").textContent = data.organizer ? "Ранее созданные предметы" : "Мои предметы";
    byId("subject-count").textContent = data.subjects.length;
    byId("empty-subjects").hidden = Boolean(data.subjects.length);
    const openLessons = new Map(data.lessons.filter((lesson) => lesson.isOpen && lesson.ownerId === data.instructor.id).map((lesson) => [lesson.subjectId, lesson]));
    const subjects = data.subjects.map((subject) => ({ subject, code: openLessons.get(subject.id)?.code }));
    renderList("subject-list", subjects, ({ subject }) => subjectItem(
      subject,
      openLessons.get(subject.id),
      { canStart: !data.organizer, remove: data.organizer && remove }
    ));
    byId("managed-subject-panel").hidden = !data.managedSubjects.length;
    byId("managed-subject-count").textContent = data.managedSubjects.length;
    renderList("managed-subject-list", data.managedSubjects, (subject) => subjectItem(subject, null, { remove }));
    byId("recent-heading").textContent = data.organizer ? "Все занятия" : "Занятия";
    byId("recent-panel").hidden = !data.organizer && !data.lessons.length;
    byId("recent-empty").hidden = Boolean(data.lessons.length);
    byId("recent-count").textContent = data.lessons.length;
    renderList("recent-list", data.lessons, (lesson) => lessonItem(lesson, data, openTickets, remove));
    renderList("instructor-list", data.instructors, (instructor) => instructorItem(instructor, remove));
    byId("organizer-reset").hidden = !data.organizer;
    if (ticketsDialog.open && !data.lessons.some((lesson) => lesson.code === selectedCode)) ticketsDialog.close();
    if (origin && instructorField.value) {
      const current = new URL(instructorField.value);
      if (current.origin !== origin) instructorField.value = new URL(current.pathname + current.hash, origin).href;
    }
    updateButtons(false, data);
  }
  function updateButtons(busy, data) {
    for (const button of document.querySelectorAll("#subject-list button, #dashboard .danger, #organizer-ticket-list button")) {
      button.disabled = busy;
    }
    for (const button of document.querySelectorAll("#instructor-form button, #instructor-list [data-instructor]")) {
      button.disabled = busy || !data.portal.origin;
    }
    byId("delete-all").disabled = busy || !(data.subjects.length || data.lessons.length || data.instructors.length);
    byId("refresh-tickets").disabled = busy;
    subjectInstructor.disabled = busy || !data.organizer || !data.instructors.length;
    subjectSubmit.disabled = busy || data.organizer && !data.instructors.length;
  }
  const live = await liveState({ load, render, setBusy: updateButtons, onUnavailable });
  async function refreshTickets() {
    const code = selectedCode;
    const version = ++ticketRequest;
    const isCurrent = () => ticketsDialog.open && code === selectedCode && version === ticketRequest;
    feedback("organizer-ticket-error", "");
    try {
      const { tickets } = await api(`/api/organizer/lessons/${code}/tickets`);
      if (!isCurrent()) return;
      byId("organizer-ticket-status").textContent = tickets.length ? `Заявок: ${tickets.length}` : "Заявок пока нет.";
      renderList("organizer-ticket-list", tickets, (ticket) => ticketItem(ticket, code, remove));
    } catch (error) {
      if (!isCurrent()) return;
      if (error.status === 404) ticketsDialog.close();
      else feedback("organizer-ticket-error", error.message);
    }
  }
  function openTickets(lesson) {
    selectedCode = lesson.code;
    byId("organizer-ticket-lesson").textContent = `${lesson.title} · ${lesson.instructorName} · ${lesson.code}`;
    byId("organizer-ticket-status").textContent = "Загружаем заявки…";
    snapshots.delete("organizer-ticket-list");
    byId("organizer-ticket-list").replaceChildren();
    ticketsDialog.showModal();
    refreshTickets();
  }
  async function remove(body, errorId) {
    if (body.type === "ticket") ticketRequest += 1;
    const deleted = await live.change(async () => {
      await api("/api/organizer/delete", { body });
      return load();
    }, errorId);
    if (deleted && body.type === "ticket" && ticketsDialog.open && selectedCode === body.code) await refreshTickets();
  }
  byId("refresh-tickets").addEventListener("click", refreshTickets);
  byId("delete-all").addEventListener("click", () => {
    const confirmation = window.prompt("Будут удалены все преподаватели, предметы, занятия и заявки. Кабинет организатора останется доступен. Для подтверждения введите УДАЛИТЬ ВСЁ.");
    if (confirmation === null) return;
    if (confirmation !== "УДАЛИТЬ ВСЁ") {
      feedback("delete-all-error", "Введите УДАЛИТЬ ВСЁ без кавычек, чтобы подтвердить удаление.");
      return;
    }
    remove({ type: "all", confirmation }, "delete-all-error");
  });
  subjectForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const body = { title: byId("subject-title").value, group: byId("subject-group").value };
    if (live.state.organizer) body.instructorId = Number(subjectInstructor.value);
    feedback("subject-success", "");
    const saved = await live.change(async () => {
      await api("/api/subjects", { body, token, retry: true });
      return load();
    }, "subject-error");
    if (saved) {
      subjectForm.reset();
      if (live.state.organizer) feedback("subject-success", "Предмет доступен в кабинете преподавателя.");
    }
  });
  function beginLesson(subjectId) {
    live.change(async () => {
      const lesson = await api("/api/lessons", { body: { subjectId }, token, retry: true });
      window.location.assign(instructorPath(`/teacher/${lesson.code}`));
      return live.state;
    }, "lesson-error");
  }
  byId("subject-list").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-subject]");
    if (button) beginLesson(Number(button.dataset.subject));
  });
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
var TICKET_STATUS;
var init_dashboard = __esm({
  "static/dashboard.js"() {
    init_shared();
    TICKET_STATUS = {
      waiting: "В очереди",
      called: "На проверке",
      done: "Проверено",
      missed: "Вызов пропущен",
      left: "Вышел из очереди"
    };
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
async function startTeacher(code, instructorToken2, onUnavailable) {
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
    onUnavailable,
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
async function startStudent(code, onUnavailable) {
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
    onUnavailable,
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
  function showUnavailable(error) {
    for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
    for (const id of ["loading", "dashboard", "lesson", "connection"]) byId(id).hidden = true;
    byId("unavailable").hidden = false;
    byId("unavailable-message").textContent = error.retryable ? `${error.message} Восстанавливаем связь автоматически.` : error.message;
    if (role === "dashboard") document.querySelector("#unavailable h1").textContent = "Доступ к кабинету";
    byId("unavailable-back").href = privatePortal ? "/dashboard" : "/";
    byId("unavailable-retry").hidden = error.status === 403 || error.status === 404;
  }
  byId("unavailable-retry").addEventListener("click", () => window.location.reload());
  async function connect() {
    try {
      if (role === "dashboard") {
        const { startDashboard: startDashboard2 } = await Promise.resolve().then(() => (init_dashboard(), dashboard_exports));
        await startDashboard2(token, showUnavailable);
      } else if (role === "teacher") {
        const { startTeacher: startTeacher2 } = await Promise.resolve().then(() => (init_teacher(), teacher_exports));
        await startTeacher2(code, token, showUnavailable);
        navigation.href = instructorPath("/dashboard");
      } else {
        const { startStudent: startStudent2 } = await Promise.resolve().then(() => (init_student(), student_exports));
        await startStudent2(code, showUnavailable);
      }
      byId("unavailable").hidden = true;
      if (teacherPage && token) byId("sign-out").hidden = false;
    } catch (error) {
      showUnavailable(error);
      if (error.retryable) window.setTimeout(connect, 4e3);
    }
  }
  await connect();
}
main();
