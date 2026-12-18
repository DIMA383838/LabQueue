"""Временный HTTPS-доступ к экрану студента через localhost.run."""

from collections import deque
from contextlib import contextmanager
import hashlib
import json
from queue import Empty, Queue
import re
from shutil import which
import subprocess
from threading import Thread
from time import monotonic, sleep
from urllib.request import urlopen
import webbrowser


TUNNEL_HOST = re.compile(r'(?:[a-z0-9][a-z0-9-]*\.)+lhr\.life')
START_TIMEOUT = 55


class Portal:
    def __init__(self, root):
        self.workspace = hashlib.sha256(str(root.resolve()).encode('utf-8')).hexdigest()[:16]
        self.set('connecting')

    def set(self, status, origin=None):
        self.state = {'status': status, 'origin': origin}

    @property
    def origin(self):
        return self.state['origin']


def find_ssh():
    command = which('ssh')
    if command:
        return command
    raise RuntimeError('Не найден OpenSSH Client. Установите его по инструкции в README.md.')


@contextmanager
def serving(server):
    worker = Thread(target=server.serve_forever, daemon=True)
    worker.start()
    try:
        yield
    finally:
        server.shutdown()
        worker.join()


@contextmanager
def quick_tunnel(executable, root, student_port):
    command = [
        executable, '-T', '-F', 'none',
        '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
        '-o', 'HostKeyAlgorithms=ssh-ed25519',
        '-o', 'UserKnownHostsFile=localhost-run.known-hosts',
        '-o', 'IdentityFile=none', '-o', 'IdentityAgent=none',
        '-o', 'ExitOnForwardFailure=yes', '-o', 'ConnectTimeout=12',
        '-o', 'ServerAliveInterval=20', '-o', 'ServerAliveCountMax=2',
        '-R', f'80:127.0.0.1:{student_port}', 'nokey@localhost.run', '--', '--output', 'json',
    ]
    with subprocess.Popen(command, cwd=root, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          text=True, encoding='utf-8', errors='replace',
                          creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0)) as process:
        lines = Queue()

        def read_output():
            for line in process.stdout:
                lines.put(line.strip())

        reader = Thread(target=read_output, daemon=True)
        reader.start()
        try:
            yield process, lines
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
            reader.join(timeout=2)


def public_portal_ready(origin):
    url = f'{origin}/api/portal'
    try:
        with urlopen(url, timeout=3) as response:
            state = json.load(response)
            return response.geturl() == url and isinstance(state, dict) and state.get('public') is True
    except (OSError, ValueError):
        return False


def registered_origin(line):
    try:
        event = json.loads(line)
    except ValueError:
        return None
    if not isinstance(event, dict) or event.get('type') != 'run.localhost.tunnel.registered':
        return None
    data = event.get('data')
    if not isinstance(data, dict):
        return None
    host = data.get('address', '')
    if isinstance(host, str) and TUNNEL_HOST.fullmatch(host):
        return f'https://{host}'
    return None


def wait_for_tunnel(process, lines):
    deadline = monotonic() + START_TIMEOUT
    recent = deque(maxlen=6)
    origin = None
    next_check = 0
    while monotonic() < deadline:
        try:
            line = lines.get(timeout=0.25)
            recent.append(line)
            address = registered_origin(line)
            if address:
                origin = address
        except Empty:
            if process.poll() is not None:
                break

        if origin and monotonic() >= next_check:
            if public_portal_ready(origin):
                return origin
            next_check = monotonic() + 1

    details = '\n'.join(recent)
    raise RuntimeError(
        'Внешняя страница не ответила. Проверьте подключение к интернету и попробуйте ещё раз.\n'
        'Если сеть блокирует подключение к localhost.run, попробуйте другую сеть.\n'
        f'{details}'
    )


def watch_tunnel(process, lines, portal):
    pending = None
    next_check = 0
    while process.poll() is None:
        try:
            address = registered_origin(lines.get(timeout=0.5))
            if address and address != portal.origin:
                pending = address
                portal.set('connecting')
        except Empty:
            pass
        if pending and monotonic() >= next_check:
            if public_portal_ready(pending):
                portal.set('ready', pending)
                print(f'Новый вход для студентов: {pending}', flush=True)
                pending = None
            next_check = monotonic() + 2
    raise RuntimeError('Подключение к localhost.run прервалось.')


def connect_tunnel(executable, root, port, portal):
    failures = 0
    while True:
        portal.set('connecting')
        print('Подключаем интернет-ссылку…', flush=True)
        try:
            with quick_tunnel(executable, root, port) as (process, lines):
                address = wait_for_tunnel(process, lines)
                portal.set('ready', address)
                failures = 0
                print(f'Вход для студентов и преподавателей: {address}', flush=True)
                watch_tunnel(process, lines, portal)
        except (OSError, RuntimeError) as error:
            failures += 1
            if failures >= 3:
                portal.set('unavailable')
                raise RuntimeError(str(error)) from error
            portal.set('connecting')
            print(f'Интернет-ссылка недоступна. Повторяем подключение ({failures + 1}/3).', flush=True)
            sleep(2)


def existing_workspace(url, workspace):
    try:
        with urlopen(f'{url}/api/portal', timeout=1) as response:
            return json.load(response).get('workspace') == workspace
    except (OSError, ValueError, AttributeError):
        return False


def run_online(server_class, root, port, open_browser):
    portal = Portal(root)
    teacher_url = f'http://127.0.0.1:{port}'
    if port and existing_workspace(teacher_url, portal.workspace):
        print(f'ЛабОчередь уже запущена: {teacher_url}/dashboard', flush=True)
        if open_browser:
            webbrowser.open(f'{teacher_url}/dashboard')
        return

    executable = find_ssh()
    database = root / 'data' / 'online.sqlite3'
    with server_class(('127.0.0.1', 0), database, public_portal=True, portal=portal) as public:
        with server_class(('127.0.0.1', port), database, local_teacher=True, portal=portal) as teacher:
            with serving(public), serving(teacher):
                teacher_url = f'http://127.0.0.1:{teacher.server_port}/dashboard'
                print(f'Кабинет организатора: {teacher_url}', flush=True)
                print('Оставьте это окно открытым. Для остановки нажмите Ctrl+C.', flush=True)
                if open_browser:
                    webbrowser.open(teacher_url)
                connect_tunnel(executable, root, public.server_port, portal)
