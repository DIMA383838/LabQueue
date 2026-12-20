import { api, byId, copyField, feedback, instructorPath, labLabel, liveState, rememberInstructor } from './shared.js';

const TICKET_STATUS = {
  waiting: 'В очереди', called: 'На проверке', done: 'Проверено', missed: 'Вызов пропущен', left: 'Вышел из очереди',
};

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

function deleteButton(label, details, onDelete) {
  const button = node('button', 'button danger', 'Удалить');
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.addEventListener('click', () => {
    if (window.confirm(`${label}? ${details}Действие необратимо.`)) onDelete();
  });
  return button;
}

function subjectItem(subject, lesson, { canStart = false, remove } = {}) {
  const card = node('article', 'subject-item');
  const description = node('div', 'subject-description');
  description.append(node('h3', '', subject.title));
  if (subject.group) description.append(node('p', 'subtle', subject.group));
  if (subject.instructorName) description.append(node('p', 'subtle', subject.instructorName));
  const actions = node('div', 'subject-actions button-row');
  if (lesson) {
    description.append(node('p', 'subject-code', `Код ${lesson.code}`));
    actions.append(queueLink(lesson, 'Открыть очередь', 'button secondary'));
  } else if (canStart) {
    const create = node('button', 'button secondary', 'Начать занятие');
    create.type = 'button';
    create.dataset.subject = subject.id;
    create.setAttribute('aria-label', `Начать занятие: ${subject.title}${subject.group ? `, ${subject.group}` : ''}`);
    actions.append(create);
  }
  if (remove) {
    const name = [subject.title, subject.group].filter(Boolean).join(' · ');
    actions.append(deleteButton(`Удалить предмет «${name}»`, 'Все занятия и заявки по нему тоже будут удалены. ',
      () => remove({ type: 'subject', id: subject.id }, subject.instructorName ? 'managed-subject-error' : 'lesson-error')));
  }
  card.append(description, actions);
  return card;
}

function lessonItem(lesson, data, openTickets, remove) {
  const row = node('li');
  const description = node('div', 'recent-description');
  const title = lesson.ownerId === data.instructor.id ? queueLink(lesson, lesson.title, 'text-link')
    : node('strong', 'lesson-title', lesson.title);
  description.append(title);
  if (data.organizer) description.append(node('span', 'subtle lesson-detail', lesson.instructorName));
  description.append(node('span', 'subtle lesson-detail', `${lesson.code} · ${lesson.waiting} в очереди · ${lesson.done} проверено`));
  const actions = node('div', 'lesson-actions');
  actions.append(node('span', lesson.isOpen ? 'pill green' : 'pill history-pill', lesson.isOpen ? 'Запись открыта' : 'Запись закрыта'));
  if (data.organizer) {
    const buttons = node('div', 'button-row');
    const tickets = node('button', 'button quiet', 'Заявки');
    tickets.type = 'button';
    tickets.addEventListener('click', () => openTickets(lesson));
    buttons.append(tickets, deleteButton(`Удалить занятие «${lesson.title}» (${lesson.code})`,
      'Все заявки занятия тоже будут удалены. ', () => remove({ type: 'lesson', code: lesson.code }, 'recent-error')));
    actions.append(buttons);
  }
  row.append(description, actions);
  return row;
}

function instructorItem(instructor, remove) {
  const row = node('li');
  const button = node('button', 'button quiet', 'Новая ссылка');
  button.type = 'button';
  button.dataset.instructor = instructor.id;
  button.setAttribute('aria-label', `Новая ссылка для ${instructor.name}`);
  const actions = node('div', 'button-row');
  actions.append(button, deleteButton(`Удалить преподавателя «${instructor.name}»`,
    'Его личная ссылка перестанет открываться. Его предметы, занятия и заявки тоже будут удалены. ',
    () => remove({ type: 'instructor', id: instructor.id }, 'instructor-error')));
  row.append(node('strong', '', instructor.name), actions);
  return row;
}

function ticketItem(ticket, code, remove) {
  const row = node('li');
  const description = node('div', 'recent-description');
  description.append(node('strong', '', ticket.name),
    node('span', 'subtle lesson-detail', `${labLabel(ticket)} · ${TICKET_STATUS[ticket.status]}`));
  row.append(description, deleteButton(`Удалить заявку «${ticket.name}», ${labLabel(ticket)}`, '',
    () => remove({ type: 'ticket', code, id: ticket.id }, 'organizer-ticket-error')));
  return row;
}

export async function startDashboard(token, onUnavailable) {
  const load = () => api('/api/dashboard', { token });
  const subjectForm = byId('subject-form');
  const subjectInstructor = byId('subject-instructor');
  const subjectSubmit = byId('subject-submit');
  const instructorForm = byId('instructor-form');
  const instructorField = byId('instructor-url');
  const snapshots = new Map();
  const ticketsDialog = byId('organizer-tickets-dialog');
  let ticketRequest = 0;
  let selectedCode;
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
    const title = data.organizer ? 'Кабинет организатора' : 'Кабинет преподавателя';
    byId('dashboard-title').textContent = title;
    document.title = `${title} — ЛабОчередь`;
    byId('loading').hidden = true;
    byId('dashboard').hidden = false;
    const origin = data.portal.origin;
    const badge = byId('portal-state');
    const pending = data.portal.status === 'reconnecting' ? 'Восстанавливаем интернет-ссылку' : 'Подключаем интернет';
    const text = origin ? 'Приём через интернет доступен' : pending;
    if (badge.textContent !== text) badge.textContent = text;
    badge.classList.toggle('live', Boolean(origin));
    const publicLink = byId('public-portal');
    publicLink.hidden = !origin;
    if (origin) publicLink.href = origin;
    byId('portal-address-changed').hidden = !data.organizer || !origin || !data.portal.addressChanged;
    byId('instructor-panel').hidden = !data.organizer;
    byId('subject-assignment').hidden = !data.organizer;
    if (data.organizer) {
      const selected = subjectInstructor.selectedOptions[0];
      const placeholder = data.instructors.length ? 'Выберите преподавателя' : 'Нет преподавателей';
      renderList('subject-instructor', [{ id: '', name: placeholder }, ...data.instructors],
        (instructor) => new Option(instructor.name, instructor.id));
      if (selected && [...subjectInstructor.options].some((option) => option.value === selected.value && option.text === selected.text)) {
        subjectInstructor.value = selected.value;
      }
      byId('subject-no-instructors').hidden = Boolean(data.instructors.length);
    }
    byId('own-subject-panel').hidden = data.organizer && !data.subjects.length;
    byId('subjects-heading').textContent = data.organizer ? 'Ранее созданные предметы' : 'Мои предметы';
    byId('subject-count').textContent = data.subjects.length;
    byId('empty-subjects').hidden = Boolean(data.subjects.length);

    const openLessons = new Map(data.lessons.filter((lesson) => lesson.isOpen && lesson.ownerId === data.instructor.id)
      .map((lesson) => [lesson.subjectId, lesson]));
    const subjects = data.subjects.map((subject) => ({ subject, code: openLessons.get(subject.id)?.code }));
    renderList('subject-list', subjects, ({ subject }) => subjectItem(subject, openLessons.get(subject.id),
      { canStart: !data.organizer, remove: data.organizer && remove }));
    byId('managed-subject-panel').hidden = !data.managedSubjects.length;
    byId('managed-subject-count').textContent = data.managedSubjects.length;
    renderList('managed-subject-list', data.managedSubjects, (subject) => subjectItem(subject, null, { remove }));
    byId('recent-heading').textContent = data.organizer ? 'Все занятия' : 'Занятия';
    byId('recent-panel').hidden = !data.organizer && !data.lessons.length;
    byId('recent-empty').hidden = Boolean(data.lessons.length);
    byId('recent-count').textContent = data.lessons.length;
    renderList('recent-list', data.lessons, (lesson) => lessonItem(lesson, data, openTickets, remove));
    renderList('instructor-list', data.instructors, (instructor) => instructorItem(instructor, remove));
    byId('organizer-reset').hidden = !data.organizer;
    if (ticketsDialog.open && !data.lessons.some((lesson) => lesson.code === selectedCode)) ticketsDialog.close();

    if (origin && instructorField.value) {
      const current = new URL(instructorField.value);
      if (current.origin !== origin) instructorField.value = new URL(current.pathname + current.hash, origin).href;
    }
    updateButtons(false, data);
  }

  function updateButtons(busy, data) {
    for (const button of document.querySelectorAll('#subject-list button, #dashboard .danger, #organizer-ticket-list button')) {
      button.disabled = busy;
    }
    for (const button of document.querySelectorAll('#instructor-form button, #instructor-list [data-instructor]')) {
      button.disabled = busy || !data.portal.origin;
    }
    byId('delete-all').disabled = busy || !(data.subjects.length || data.lessons.length || data.instructors.length);
    byId('refresh-tickets').disabled = busy;
    subjectInstructor.disabled = busy || !data.organizer || !data.instructors.length;
    subjectSubmit.disabled = busy || (data.organizer && !data.instructors.length);
  }

  const live = await liveState({ load, render, setBusy: updateButtons, onUnavailable });

  async function refreshTickets() {
    const code = selectedCode;
    const version = ++ticketRequest;
    const isCurrent = () => ticketsDialog.open && code === selectedCode && version === ticketRequest;
    feedback('organizer-ticket-error', '');
    try {
      const { tickets } = await api(`/api/organizer/lessons/${code}/tickets`);
      if (!isCurrent()) return;
      byId('organizer-ticket-status').textContent = tickets.length ? `Заявок: ${tickets.length}` : 'Заявок пока нет.';
      renderList('organizer-ticket-list', tickets, (ticket) => ticketItem(ticket, code, remove));
    } catch (error) {
      if (!isCurrent()) return;
      if (error.status === 404) ticketsDialog.close();
      else feedback('organizer-ticket-error', error.message);
    }
  }

  function openTickets(lesson) {
    selectedCode = lesson.code;
    byId('organizer-ticket-lesson').textContent = `${lesson.title} · ${lesson.instructorName} · ${lesson.code}`;
    byId('organizer-ticket-status').textContent = 'Загружаем заявки…';
    snapshots.delete('organizer-ticket-list');
    byId('organizer-ticket-list').replaceChildren();
    ticketsDialog.showModal();
    refreshTickets();
  }

  async function remove(body, errorId) {
    if (body.type === 'ticket') ticketRequest += 1;
    const deleted = await live.change(async () => {
      await api('/api/organizer/delete', { body });
      return load();
    }, errorId);
    if (deleted && body.type === 'ticket' && ticketsDialog.open && selectedCode === body.code) await refreshTickets();
  }

  byId('refresh-tickets').addEventListener('click', refreshTickets);
  byId('delete-all').addEventListener('click', () => {
    const confirmation = window.prompt('Будут удалены все преподаватели, предметы, занятия и заявки. Кабинет организатора останется доступен. Для подтверждения введите УДАЛИТЬ ВСЁ.');
    if (confirmation === null) return;
    if (confirmation !== 'УДАЛИТЬ ВСЁ') {
      feedback('delete-all-error', 'Введите УДАЛИТЬ ВСЁ без кавычек, чтобы подтвердить удаление.');
      return;
    }
    remove({ type: 'all', confirmation }, 'delete-all-error');
  });

  subjectForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const body = { title: byId('subject-title').value, group: byId('subject-group').value };
    if (live.state.organizer) body.instructorId = Number(subjectInstructor.value);
    feedback('subject-success', '');
    const saved = await live.change(async () => {
      await api('/api/subjects', { body, token, retry: true });
      return load();
    }, 'subject-error');
    if (saved) {
      subjectForm.reset();
      if (live.state.organizer) feedback('subject-success', 'Предмет доступен в кабинете преподавателя.');
    }
  });

  function beginLesson(subjectId) {
    live.change(async () => {
      const lesson = await api('/api/lessons', { body: { subjectId }, token, retry: true });
      window.location.assign(instructorPath(`/teacher/${lesson.code}`));
      return live.state;
    }, 'lesson-error');
  }

  byId('subject-list').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-subject]');
    if (button) beginLesson(Number(button.dataset.subject));
  });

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
