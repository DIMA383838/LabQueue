"""Временный HTTPS-доступ к экрану студента через localhost.run."""

from collections import deque
from contextlib import contextmanager
import hashlib
from http.client import HTTPException
import json
from queue import Empty, Queue
import re
from secrets import token_hex
from shutil import which
import subprocess
from threading import Thread
from time import monotonic, sleep
from urllib.request import urlopen
import webbrowser


TUNNEL_HOST = re.compile(r'(?:[a-z0-9][a-z0-9-]*\.)+lhr\.life')
START_TIMEOUT = 55
HEALTH_INTERVAL = 12
PROBE_RETRY_INTERVAL = 4
MAX_FAILED_PROBES = 3


class Portal:
    def __init__(self, root):
        self.workspace = hashlib.sha256(str(root.resolve()).encode('utf-8')).hexdigest()[:16]
        self.instance = token_hex(12)
        self.last_origin = None
        self.address_changed = False
        self.set('connecting')

    def set(self, status, origin=None):
        if origin:
            if self.last_origin and origin != self.last_origin:
                self.address_changed = True
            self.last_origin = origin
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


def public_portal_ready(origin, instance):
    url = f'{origin}/api/portal'
    try:
        with urlopen(url, timeout=3) as response:
            state = json.loads(response.read(4096))
            return (response.geturl() == url and isinstance(state, dict)
                    and state.get('public') is True and state.get('instance') == instance)
    except (OSError, ValueError, HTTPException):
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


def wait_for_tunnel(process, lines, portal):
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
            if public_portal_ready(origin, portal.instance):
                return origin
            next_check = monotonic() + 1

    details = '\n'.join(recent)
    raise RuntimeError(
        'Внешняя страница не ответила. Проверьте подключение к интернету и попробуйте ещё раз.\n'
        'Если сеть блокирует подключение к localhost.run, попробуйте другую сеть.\n'
        f'{details}'
    )


def watch_tunnel(process, lines, portal):
    active = portal.origin
    pending = None
    pending_deadline = 0
    failures = 0
    next_check = monotonic() + HEALTH_INTERVAL
    while process.poll() is None:
        try:
            address = registered_origin(lines.get(timeout=0.5))
            if address and address != (pending or active):
                pending = address
                pending_deadline = monotonic() + START_TIMEOUT
                next_check = 0
                portal.set('reconnecting')
        except Empty:
            pass
        if monotonic() < next_check:
            continue

        if public_portal_ready(pending or active, portal.instance):
            if pending:
                active = pending
                pending = None
                portal.set('ready', active)
                print(f'Актуальный адрес для студентов и преподавателей: {active}', flush=True)
            failures = 0
            next_check = monotonic() + HEALTH_INTERVAL
        elif pending:
            if monotonic() >= pending_deadline:
                raise RuntimeError('Новый интернет-адрес не отвечает.')
            next_check = monotonic() + PROBE_RETRY_INTERVAL
        else:
            failures += 1
            if failures >= MAX_FAILED_PROBES:
                raise RuntimeError('Публичная страница перестала отвечать через localhost.run.')
            next_check = monotonic() + PROBE_RETRY_INTERVAL
    raise RuntimeError('Подключение к localhost.run прервалось.')


def connect_tunnel(executable, root, port, portal):
    delay = 2
    print('Подключаем интернет-ссылку…', flush=True)
    while True:
        try:
            with quick_tunnel(executable, root, port) as (process, lines):
                address = wait_for_tunnel(process, lines, portal)
                portal.set('ready', address)
                delay = 2
                print(f'Вход для студентов и преподавателей: {address}', flush=True)
                watch_tunnel(process, lines, portal)
        except (OSError, RuntimeError) as error:
            portal.set('reconnecting')
            print(f'{error}\nПовторим подключение через {delay} с.', flush=True)
            sleep(delay)
            delay = min(delay * 2, 30)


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
