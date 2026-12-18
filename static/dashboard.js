import { api, byId, copyField, feedback, instructorPath, liveState, rememberInstructor } from './shared.js';

function node(tag, className = '', value = '') {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = value;
  return element;
}

function queueLink(lesson, label, style) {
  const link = node('a', style, label);
  link.href = instructorPath(`/teacher/${lesson.code}`);
  return link;
}

function subjectItem(subject, lesson) {
  const card = node('article', 'subject-item');
  const description = node('div', 'subject-description');
  description.append(node('h3', '', subject.title));
  if (subject.group) description.append(node('p', 'subtle', subject.group));
  const actions = node('div', 'subject-actions');
  if (lesson) {
    description.append(node('p', 'subject-code', `Код ${lesson.code}`));
    actions.append(queueLink(lesson, 'Открыть очередь', 'button secondary'));
  } else {
    const create = node('button', 'button secondary', 'Начать занятие');
    create.type = 'button';
    create.dataset.subject = subject.id;
    create.setAttribute('aria-label', `Начать занятие: ${subject.title}${subject.group ? `, ${subject.group}` : ''}`);
    actions.append(create);
  }
  card.append(description, actions);
  return card;
}

function lessonItem(lesson) {
  const row = node('li');
  const description = node('div', 'recent-description');
  description.append(queueLink(lesson, lesson.title, 'text-link'));
  description.append(node('span', 'subtle lesson-detail', `${lesson.code} · ${lesson.waiting} в очереди · ${lesson.done} проверено`));
  row.append(description, node('span', lesson.isOpen ? 'pill green' : 'pill history-pill', lesson.isOpen ? 'Запись открыта' : 'Запись закрыта'));
  return row;
}

function instructorItem(instructor) {
  const row = node('li');
  const button = node('button', 'button quiet', 'Новая ссылка');
  button.type = 'button';
  button.dataset.instructor = instructor.id;
  button.setAttribute('aria-label', `Новая ссылка для ${instructor.name}`);
  row.append(node('strong', '', instructor.name), button);
  return row;
}

export async function startDashboard(token) {
  const load = () => api('/api/dashboard', { token });
  const subjectForm = byId('subject-form');
  const instructorForm = byId('instructor-form');
  const instructorField = byId('instructor-url');
  const demo = byId('start-demo');
  const snapshots = new Map();
  const connection = document.querySelector('#connection');
  byId('dashboard').prepend(connection);

  function renderList(id, value, build) {
    const snapshot = JSON.stringify(value);
    if (snapshots.get(id) === snapshot) return;
    snapshots.set(id, snapshot);
    byId(id).replaceChildren(...value.map(build));
  }

  function render(data) {
    rememberInstructor(token);
    byId('dashboard-person').textContent = data.instructor.name;
    document.title = 'Кабинет преподавателя — ЛабОчередь';
    byId('loading').hidden = true;
    byId('dashboard').hidden = false;
    const origin = data.portal.origin;
    const badge = byId('portal-state');
    const text = origin ? 'Приём через интернет доступен' : 'Подключаем интернет';
    if (badge.textContent !== text) badge.textContent = text;
    badge.classList.toggle('live', Boolean(origin));
    const publicLink = byId('public-portal');
    publicLink.hidden = !origin;
    if (origin) publicLink.href = origin;
    byId('instructor-panel').hidden = !data.organizer;
    byId('subject-count').textContent = data.subjects.length;
    byId('empty-subjects').hidden = Boolean(data.subjects.length);

    const openLessons = new Map(data.lessons.filter((lesson) => lesson.isOpen).map((lesson) => [lesson.subjectId, lesson]));
    const subjects = data.subjects.map((subject) => ({ subject, code: openLessons.get(subject.id)?.code }));
    renderList('subject-list', subjects, ({ subject }) => subjectItem(subject, openLessons.get(subject.id)));
    byId('recent-panel').hidden = !data.lessons.length;
    byId('recent-count').textContent = data.lessons.length;
    renderList('recent-list', data.lessons, lessonItem);
    renderList('instructor-list', data.instructors, instructorItem);

    if (origin && instructorField.value) {
      const current = new URL(instructorField.value);
      if (current.origin !== origin) instructorField.value = new URL(current.pathname + current.hash, origin).href;
    }
    updateButtons(false, data);
  }

  function updateButtons(busy, data) {
    for (const button of document.querySelectorAll('#subject-form button, #subject-list button, #start-demo')) {
      button.disabled = busy;
    }
    for (const button of document.querySelectorAll('#instructor-form button, #instructor-list button')) {
      button.disabled = busy || !data.portal.origin;
    }
  }

  const live = await liveState({ load, render, setBusy: updateButtons, interval: 2000 });

  subjectForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const body = { title: byId('subject-title').value, group: byId('subject-group').value };
    const saved = await live.change(async () => {
      await api('/api/subjects', { body, token, retry: true });
      return load();
    }, 'subject-error');
    if (saved) subjectForm.reset();
  });

  function beginLesson(body, errorId) {
    live.change(async () => {
      const lesson = await api('/api/lessons', { body, token, retry: Boolean(body.subjectId) });
      window.location.assign(instructorPath(`/teacher/${lesson.code}`));
      return live.state;
    }, errorId);
  }

  byId('subject-list').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-subject]');
    if (button) beginLesson({ subjectId: Number(button.dataset.subject) }, 'lesson-error');
  });
  demo.addEventListener('click', () => beginLesson({ demo: true }, 'demo-error'));

  async function issueInvite(body) {
    return live.change(async () => {
      const { instructor, url } = await api('/api/instructors', { body });
      instructorField.value = url;
      byId('instructor-invite-info').textContent = `Передайте ссылку лично преподавателю ${instructor}. Она даёт доступ к его кабинету.`;
      feedback('copy-instructor-feedback', '');
      byId('instructor-dialog').showModal();
      return load();
    }, 'instructor-error');
  }

  instructorForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (await issueInvite({ name: byId('instructor-name').value })) instructorForm.reset();
  });
  byId('instructor-list').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-instructor]');
    if (button && window.confirm('Выдать новую ссылку? Предыдущая ссылка перестанет открывать кабинет.')) {
      issueInvite({ instructorId: Number(button.dataset.instructor) });
    }
  });
  instructorField.addEventListener('click', () => instructorField.select());
  byId('copy-instructor').addEventListener('click', () => copyField(instructorField, 'copy-instructor-feedback'));
}
