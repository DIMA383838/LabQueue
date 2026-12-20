import { api, byId, feedback, labLabel, liveState, readStorage, showLesson, TOKEN_PATTERN, writeStorage } from './shared.js';

const FINISHED = {
  done: ['Проверка завершена', 'Преподаватель закрыл вашу заявку.', '✓'],
  missed: ['Вызов пропущен', 'Преподаватель отметил, что вы не подошли. Можно записаться снова.', '↻'],
  left: ['Вы вышли из очереди', 'Если нужно сдать работу, можно записаться снова.', '↩'],
};

function ticketStatus(ticket) {
  if (ticket.status === 'waiting') {
    const title = ticket.ahead ? `Ваше место в очереди — ${ticket.ahead + 1}` : 'Вы следующий в очереди';
    return [title, 'Подойдите, когда преподаватель вызовет вас.', String(ticket.ahead + 1)];
  }
  if (ticket.status === 'called') return ['Ваша очередь', 'Подойдите к преподавателю.', '→'];
  return FINISHED[ticket.status];
}

function newToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function startStudent(code, onUnavailable) {
  const key = `labqueue:student:${code}`;
  let token = readStorage(key);
  let showForm = false;
  const endpoint = `/api/lessons/${code}`;
  const form = byId('student-form');
  const joinButton = form.querySelector('button');
  const leaveButton = byId('leave-queue');

  function render(data) {
    showLesson(data, 'Экран студента');
    const instructor = byId('lesson-instructor');
    const teacher = data.instructor === 'Организатор' ? '' : `Преподаватель: ${data.instructor}`;
    instructor.textContent = teacher;
    instructor.hidden = !teacher;
    byId('student').hidden = false;
    byId('student-waiting').textContent = data.stats.waiting;
    byId('student-called').textContent = data.stats.called;

    const ticket = data.ticket;
    const finished = Boolean(ticket && Object.hasOwn(FINISHED, ticket.status));
    const showTicket = ticket && (!showForm || !finished || !data.isOpen);
    byId('student-ticket').hidden = !showTicket;
    byId('student-join').hidden = Boolean(showTicket) || !data.isOpen;
    byId('student-closed').hidden = Boolean(showTicket) || data.isOpen;
    if (!showTicket) return;

    const [title, detail, symbol] = ticketStatus(ticket);
    const card = byId('student-ticket');
    card.dataset.status = ticket.status;
    const values = {
      'ticket-heading': title,
      'ticket-detail': detail,
      'ticket-symbol': symbol,
      'ticket-reference': `${ticket.name} · ${labLabel(ticket)}`,
    };
    for (const [id, value] of Object.entries(values)) {
      const node = byId(id);
      if (node.textContent !== value) node.textContent = value;
    }
    leaveButton.hidden = ticket.status !== 'waiting';
    byId('join-again').hidden = !finished || !data.isOpen;
  }

  const live = await liveState({
    load: () => api(endpoint, { token }),
    render,
    onUnavailable,
    setBusy: (busy) => {
      joinButton.disabled = busy;
      leaveButton.disabled = busy;
    },
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!TOKEN_PATTERN.test(token ?? '')) {
      token = newToken();
      if (!writeStorage(key, token)) {
        token = null;
        feedback('join-error', 'Браузер блокирует сохранение места. Откройте ссылку в обычной вкладке.');
        return;
      }
    }
    const body = { name: byId('student-name').value, lab: Number(byId('student-lab').value) };
    const joined = await live.change(() => api(`${endpoint}/join`, { token, body, retry: true }), 'join-error');
    if (joined) showForm = false;
  });

  leaveButton.addEventListener('click', () => {
    const body = { ticketId: live.state.ticket?.id };
    live.change(() => api(`${endpoint}/leave`, { token, body, retry: true }), 'leave-error');
  });

  byId('join-again').addEventListener('click', () => {
    showForm = true;
    byId('student-name').value = live.state.ticket.name;
    byId('student-lab').value = '';
    render(live.state);
    byId('student-lab').focus();
  });
}
