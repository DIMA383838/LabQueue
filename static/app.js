import { byId, CODE_PATTERN, feedback, instructorPath, instructorToken, signOutInstructor } from './shared.js';

const privatePortal = document.body.dataset.mode === 'online';

function showHome() {
  byId('home').hidden = false;
  byId('cabinet-link').hidden = false;
  const input = byId('join-code');
  if (new URLSearchParams(window.location.search).get('code') === 'invalid') {
    feedback('code-error', 'Введите шестисимвольный код занятия.');
  }
  input.addEventListener('input', () => {
    input.value = input.value.toUpperCase();
    feedback('code-error', '');
  });
  byId('code-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const code = input.value.trim().toUpperCase();
    if (!CODE_PATTERN.test(code)) {
      feedback('code-error', 'Введите шестисимвольный код занятия.');
      input.focus();
      return;
    }
    window.location.assign(`/student/${code}`);
  });
}

async function main() {
  const [, role = '', code] = window.location.pathname.split('/');
  if (privatePortal) byId('brand-link').href = '/dashboard';
  if (!role) {
    if (privatePortal) window.location.replace('/dashboard');
    else showHome();
    return;
  }

  const navigation = byId('home-link');
  const teacherPage = role === 'teacher' || role === 'dashboard';
  const token = privatePortal ? null : instructorToken();
  byId('loading').hidden = false;
  if (role !== 'dashboard') {
    navigation.href = teacherPage ? instructorPath('/dashboard') : '/';
    navigation.textContent = teacherPage ? '← К кабинету' : '← К вводу кода';
    navigation.hidden = false;
  }
  if (teacherPage && token) byId('sign-out').addEventListener('click', signOutInstructor);

  function showUnavailable(error) {
    for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
    for (const id of ['loading', 'dashboard', 'lesson', 'connection']) byId(id).hidden = true;
    byId('unavailable').hidden = false;
    byId('unavailable-message').textContent = error.retryable ? `${error.message} Восстанавливаем связь автоматически.` : error.message;
    if (role === 'dashboard') document.querySelector('#unavailable h1').textContent = 'Доступ к кабинету';
    byId('unavailable-back').href = privatePortal ? '/dashboard' : '/';
    byId('unavailable-retry').hidden = error.status === 403 || error.status === 404;
  }

  byId('unavailable-retry').addEventListener('click', () => window.location.reload());
  async function connect() {
    try {
      if (role === 'dashboard') {
        const { startDashboard } = await import('./dashboard.js');
        await startDashboard(token, showUnavailable);
      } else if (role === 'teacher') {
        const { startTeacher } = await import('./teacher.js');
        await startTeacher(code, token, showUnavailable);
        navigation.href = instructorPath('/dashboard');
      } else {
        const { startStudent } = await import('./student.js');
        await startStudent(code, showUnavailable);
      }
      byId('unavailable').hidden = true;
      if (teacherPage && token) byId('sign-out').hidden = false;
    } catch (error) {
      showUnavailable(error);
      if (error.retryable) window.setTimeout(connect, 4000);
    }
  }
  await connect();
}

main();
