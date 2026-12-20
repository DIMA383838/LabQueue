import { api, byId, copyField, feedback, labLabel, liveState, rememberInstructor, showLesson, TOKEN_PATTERN } from './shared.js';

const HISTORY_LABELS = { done: 'Проверено', missed: 'Не подошёл', left: 'Вышел' };
const timeFormat = new Intl.DateTimeFormat('ru', { hour: '2-digit', minute: '2-digit' });

function ticketRow(ticket, position) {
  const row = document.createElement('li');
  if (position !== undefined) {
    const index = document.createElement('span');
    index.className = 'position';
    index.textContent = position;
    index.setAttribute('aria-hidden', 'true');
    row.append(index);
  }
  const description = document.createElement('div');
  const name = document.createElement('strong');
  name.textContent = ticket.name;
  const lab = document.createElement('span');
  lab.className = 'subtle';
  lab.textContent = labLabel(ticket);
  description.append(name, lab);
  row.append(description);

  const trailing = document.createElement(position === undefined ? 'span' : 'time');
  if (position === undefined) {
    trailing.className = 'pill history-pill';
    trailing.textContent = HISTORY_LABELS[ticket.status];
  } else {
    trailing.dateTime = ticket.joined_at;
    trailing.textContent = timeFormat.format(new Date(ticket.joined_at));
  }
  row.append(trailing);
  return row;
}

export async function startTeacher(code, instructorToken, onUnavailable) {
  const isPublic = document.body.dataset.mode === 'public';
  const fragment = window.location.hash.slice(1);
  const token = isPublic ? instructorToken : (TOKEN_PATTERN.test(fragment) ? fragment : null);
  const endpoint = `/api/lessons/${code}`;
  const buttons = ['call-next', 'finish', 'mark-missed', 'toggle-queue'];
  const linkField = byId('student-url');
  const dialog = byId('qr-dialog');
  let publishedUrl;

  function renderInvitation(data) {
    byId('invite-ready').hidden = !data.studentUrl;
    byId('invite-wait').hidden = Boolean(data.studentUrl);
    if (publishedUrl === data.studentUrl) return;
    publishedUrl = data.studentUrl;
    feedback('copy-feedback', '');
    if (!publishedUrl) {
      if (dialog.open) dialog.close();
      return;
    }
    const url = new URL(publishedUrl);
    linkField.value = url.href;
    byId('open-student').href = url.href;
    byId('invite-code').textContent = code;
    byId('qr-code').textContent = code;
    byId('qr-lesson').textContent = data.title;
    const image = `${endpoint}/qr.png?host=${encodeURIComponent(url.host)}`;
    byId('qr-image').src = image;
    byId('qr-large').src = image;
  }

  function render(data) {
    if (isPublic) rememberInstructor(token);
    showLesson(data, 'Панель преподавателя');
    renderInvitation(data);
    byId('teacher').hidden = false;
    for (const [status, count] of Object.entries(data.stats)) byId(`stat-${status}`).textContent = count;

    const current = data.current;
    byId('current-badge').hidden = !current;
    byId('review-current').hidden = !current;
    byId('review-empty').hidden = Boolean(current);
    if (current) {
      byId('current-name').textContent = current.name;
      byId('current-lab').textContent = labLabel(current);
    }
    byId('current-empty').textContent = data.waiting.length ? 'Можно вызвать первого в очереди.' : 'Пока никто не записался.';
    byId('call-next').hidden = !data.waiting.length;
    byId('waiting-count').textContent = data.waiting.length;
    byId('line-empty').hidden = Boolean(data.waiting.length);
    byId('waiting-list').replaceChildren(...data.waiting.map((ticket, index) => ticketRow(ticket, index + 1)));
    byId('history').hidden = !data.history.length;
    byId('history-count').textContent = data.history.length;
    byId('history-list').replaceChildren(...data.history.map((ticket) => ticketRow(ticket)));
    byId('toggle-queue').textContent = data.isOpen ? 'Закрыть запись' : 'Открыть запись';
  }

  const live = await liveState({
    load: () => api(`${endpoint}/teacher`, { token }),
    render,
    onUnavailable,
    setBusy: (busy) => {
      for (const id of buttons) byId(id).disabled = busy;
    },
  });
  linkField.addEventListener('click', () => linkField.select());
  byId('copy-link').addEventListener('click', () => copyField(linkField, 'copy-feedback'));
  byId('expand-qr').addEventListener('click', () => dialog.showModal());
  byId('show-qr').addEventListener('click', () => dialog.showModal());

  function manage(action, ticketId, errorId = 'teacher-error') {
    return live.change(() => api(`${endpoint}/manage`, { token, body: { action, ticketId }, retry: true }), errorId);
  }
  byId('call-next').addEventListener('click', () => manage('call', live.state.waiting[0]?.id));
  byId('finish').addEventListener('click', () => manage('finish', live.state.current?.id));
  byId('mark-missed').addEventListener('click', () => manage('missed', live.state.current?.id));
  byId('toggle-queue').addEventListener('click', () => {
    manage(live.state.isOpen ? 'close' : 'open', undefined, 'toggle-error');
  });
}
