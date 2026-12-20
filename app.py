"""Локальный HTTP-сервер ЛабОчереди."""

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import sqlite3
import struct
from urllib.parse import parse_qs, urlsplit
import zlib

from queue_db import CODE_PATTERN, QueueError, QueueStore
from vendor.qrcodegen import QrCode
from web_page import API_CSP, browser_bundle, screen_page


ROOT = Path(__file__).resolve().parent
LESSON = re.compile(rf'/api/lessons/({CODE_PATTERN})(?:/(teacher|join|leave|manage|qr\.png))?')
ORGANIZER_TICKETS = re.compile(rf'/api/organizer/lessons/({CODE_PATTERN})/tickets')
SCREEN = re.compile(rf'/(?:student|teacher)/{CODE_PATTERN}/?')


def png_chunk(kind, data):
    return struct.pack('!I', len(data)) + kind + data + struct.pack('!I', zlib.crc32(kind + data))


def qr_png(url):
    qr = QrCode.encode_text(url, QrCode.Ecc.MEDIUM)
    border = 4
    scale = 6
    size = qr.get_size() + border * 2
    pixels = []
    for y in range(-border, size - border):
        row = b''.join(
            (b'\x00' if qr.get_module(x, y) else b'\xff') * scale
            for x in range(-border, size - border)
        )
        pixels.append((b'\x00' + row) * scale)
    header = struct.pack('!IIBBBBB', size * scale, size * scale, 8, 0, 0, 0, 0)
    return (b'\x89PNG\r\n\x1a\n' + png_chunk(b'IHDR', header)
            + png_chunk(b'IDAT', zlib.compress(b''.join(pixels))) + png_chunk(b'IEND', b''))


class AppServer(ThreadingHTTPServer):
    request_queue_size = 64

    def __init__(self, address, database, *, public_portal=False, local_teacher=False, portal=None):
        self.store = QueueStore(database)
        self.public_portal = public_portal
        self.local_teacher = local_teacher
        self.portal = portal
        super().__init__(address, Handler)


class Handler(BaseHTTPRequestHandler):
    timeout = 10
    server_version = 'LabQueue'
    sys_version = ''

    def handle(self):
        try:
            super().handle()
        except ConnectionError:
            pass

    def log_request(self, code='-', size='-'):
        if str(code).startswith('5'):
            super().log_request(code, size)

    def log_error(self, message, *args):
        if not message.startswith('Request timed out:'):
            super().log_error(message, *args)

    def respond(self, status, content, mime, *, csp=API_CSP, compressed=False, cache='no-store'):
        self.send_response(status)
        if status >= 400 or mime.startswith(('text/html', 'text/javascript')):
            self.close_connection = True
            self.send_header('Connection', 'close')
        self.send_header('Content-Type', mime)
        if mime.startswith('application/json'):
            self.send_header('X-LabQueue', '1')
        self.send_header('Content-Length', str(len(content)))
        self.send_header('Cache-Control', cache)
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Content-Security-Policy', csp)
        if compressed:
            self.send_header('Content-Encoding', 'gzip')
        if mime.startswith(('text/html', 'text/javascript')):
            self.send_header('Vary', 'Accept-Encoding')
        self.end_headers()
        self.wfile.write(content)

    def respond_json(self, status, content):
        self.respond(status, json.dumps(content, ensure_ascii=False).encode('utf-8'),
                     'application/json; charset=utf-8')

    def wants_gzip(self):
        accept = self.headers.get('Accept-Encoding', '')
        return any(option.strip() == 'gzip' for option in accept.split(','))

    def respond_screen(self, mode):
        content, compressed, csp = screen_page(mode)
        gzip_ok = self.wants_gzip()
        self.respond(200, compressed if gzip_ok else content, 'text/html; charset=utf-8', csp=csp, compressed=gzip_ok)

    def read_json(self):
        if self.headers.get_content_type() != 'application/json':
            raise QueueError(415, 'Ожидается запрос в формате JSON.')
        try:
            size = int(self.headers.get('Content-Length', 0))
        except ValueError:
            size = 0
        if not 0 < size <= 4096:
            raise QueueError(400, 'Недопустимый размер запроса.')
        try:
            data = json.loads(self.rfile.read(size).decode('utf-8'))
        except (ValueError, RecursionError):
            raise QueueError(400, 'Не удалось прочитать запрос.') from None
        if not isinstance(data, dict):
            raise QueueError(400, 'Ожидается объект JSON.')
        return data

    def token(self):
        scheme, _, value = self.headers.get('Authorization', '').partition(' ')
        return value if scheme.lower() == 'bearer' else ''

    def request_origin(self):
        host = self.headers.get('Host', '')
        if not re.fullmatch(r'[A-Za-z0-9.\-]{1,253}(?::[0-9]{1,5})?', host):
            raise QueueError(400, 'Не удалось определить адрес сервера.')
        return f'http://{host}'

    def invite_url(self, code):
        portal = self.server.portal
        origin = portal.origin if portal is not None else self.request_origin()
        return f'{origin}/student/{code}' if origin else None

    def portal_state(self):
        portal = self.server.portal
        state = portal.state if portal is not None else {'origin': self.request_origin(), 'status': 'ready'}
        return {**state, 'organizer': self.server.local_teacher,
                'public': self.server.public_portal,
                'addressChanged': bool(portal is not None and self.server.local_teacher and portal.address_changed),
                'workspace': portal.workspace if portal is not None and self.server.local_teacher else None}

    @staticmethod
    def identifier(value):
        if type(value) is not int or not 1 <= value < 2 ** 63:
            raise QueueError(400, 'Неверный номер записи.')
        return value

    def require_organizer(self):
        if not self.server.local_teacher or self.token():
            raise QueueError(404, 'Действие не найдено.')

    def get(self, path):
        store = self.server.store
        organizer = self.server.local_teacher
        if path == '/lookup':
            query = parse_qs(urlsplit(self.path).query, max_num_fields=6)
            code = query.get('code', [''])[0].strip().upper()
            target = f'/student/{code}' if re.fullmatch(CODE_PATTERN, code) else '/?code=invalid'
            self.send_response(303)
            self.send_header('Location', target)
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        if path == '/api/portal':
            state = self.portal_state()
            if self.server.public_portal and self.server.portal is not None:
                state['instance'] = self.server.portal.instance
            self.respond_json(200, state)
            return
        if path == '/api/dashboard':
            state = store.dashboard(self.token(), organizer)
            self.respond_json(200, {**state, 'portal': self.portal_state()})
            return
        tickets = ORGANIZER_TICKETS.fullmatch(path)
        if tickets:
            self.require_organizer()
            self.respond_json(200, {'tickets': store.organizer_tickets(tickets[1])})
            return
        if path.startswith('/ui/'):
            bundle_path, content, compressed = browser_bundle()
            if path == bundle_path:
                gzip_ok = self.wants_gzip()
                self.respond(200, compressed if gzip_ok else content, 'text/javascript; charset=utf-8',
                             compressed=gzip_ok, cache='public, max-age=31536000, immutable')
                return
        match = LESSON.fullmatch(path)
        if match:
            code, section = match.groups()
            if section is None:
                self.respond_json(200, store.get_student(code, self.token()))
                return
            if section == 'teacher':
                state = store.get_teacher(code, self.token(), organizer)
                state['studentUrl'] = self.invite_url(code)
                state['portal'] = self.portal_state()
                self.respond_json(200, state)
                return
            if section == 'qr.png':
                store.get_student(code, '')
                url = self.invite_url(code)
                if not url:
                    raise QueueError(503, 'Интернет-ссылка ещё подключается.')
                self.respond(200, qr_png(url), 'image/png')
                return

        if path in ('/', '/dashboard', '/dashboard/') or SCREEN.fullmatch(path):
            if self.server.public_portal:
                mode = 'welcome' if path == '/' else 'public'
            else:
                mode = 'online' if organizer else 'local'
            self.respond_screen(mode)
            return
        raise QueueError(404, 'Страница не найдена.')

    def post(self, path):
        store = self.server.store
        organizer = self.server.local_teacher
        token = self.token()
        if path == '/api/organizer/delete':
            self.require_organizer()
            data = self.read_json()
            kind = data.get('type')
            code = data.get('code')
            if kind in ('lesson', 'ticket') and (not isinstance(code, str) or not re.fullmatch(CODE_PATTERN, code)):
                raise QueueError(400, 'Неверный код занятия.')
            record_id = self.identifier(data.get('id')) if kind in ('ticket', 'subject', 'instructor') else None
            if kind == 'all' and data.get('confirmation') != 'УДАЛИТЬ ВСЁ':
                raise QueueError(400, 'Введите УДАЛИТЬ ВСЁ для подтверждения.')
            store.delete_records(kind, code=code, record_id=record_id)
            self.respond_json(200, {'deleted': True})
            return
        if path == '/api/instructors':
            self.require_organizer()
            portal = self.server.portal
            origin = portal.origin if portal is not None else None
            if not origin:
                raise QueueError(503, 'Дождитесь подключения к интернету перед приглашением.')
            data = self.read_json()
            instructor_id = data.get('instructorId')
            if instructor_id is not None:
                instructor_id = self.identifier(instructor_id)
            invite = store.issue_instructor(data.get('name'), instructor_id)
            self.respond_json(201, {'instructor': invite['name'], 'url': f"{origin}/dashboard#{invite['token']}"})
            return
        if path == '/api/subjects':
            data = self.read_json()
            instructor_id = data.get('instructorId')
            if instructor_id is not None:
                instructor_id = self.identifier(instructor_id)
            subject = store.create_subject(token, organizer, data.get('title'), data.get('group'),
                                           instructor_id=instructor_id)
            self.respond_json(201, subject)
            return
        if path == '/api/lessons':
            legacy = not self.server.public_portal and self.server.portal is None
            if organizer and not legacy and not token:
                raise QueueError(403, 'Начать занятие может преподаватель из своего кабинета.')
            data = self.read_json()
            subject_id = data.get('subjectId')
            if subject_id is not None:
                subject_id = self.identifier(subject_id)
            lesson = store.create(data.get('title'), subject_id=subject_id, token=token, organizer=organizer or legacy)
            self.respond_json(201, lesson)
            return
        match = LESSON.fullmatch(path)
        if not match or match[2] not in ('join', 'leave', 'manage'):
            raise QueueError(404, 'Действие не найдено.')
        code, section = match.groups()
        data = self.read_json()
        if section == 'join':
            result = store.join(code, token, data.get('name'), data.get('lab'))
        else:
            ticket_id = data.get('ticketId')
            if ticket_id is not None:
                ticket_id = self.identifier(ticket_id)
            if section == 'leave':
                result = store.leave(code, token, ticket_id)
            else:
                result = store.manage(code, token, data.get('action'), ticket_id, organizer)
        self.respond_json(200, result)

    def dispatch(self, action):
        try:
            has_get_body = self.command == 'GET' and self.headers.get('Content-Length', '0') != '0'
            if self.headers.get('Transfer-Encoding') or has_get_body:
                raise QueueError(400, 'Недопустимый формат запроса.')
            if self.server.local_teacher:
                allowed_hosts = (f'127.0.0.1:{self.server.server_port}', f'localhost:{self.server.server_port}')
                if self.headers.get('Host', '').lower() not in allowed_hosts:
                    raise QueueError(403, 'Откройте преподавательскую панель на компьютере с сервером.')
            action(urlsplit(self.path).path)
        except QueueError as error:
            self.respond_json(error.status, {'error': str(error)})
        except (ValueError, UnicodeError):
            self.respond_json(400, {'error': 'Недопустимый запрос.'})
        except sqlite3.Error as error:
            self.log_error('SQLite: %s', error)
            self.respond_json(503, {'error': 'База данных временно недоступна. Попробуйте ещё раз.'})
        except (ConnectionError, TimeoutError):
            self.close_connection = True

    def do_GET(self):
        self.dispatch(self.get)

    def do_POST(self):
        self.dispatch(self.post)


def main():
    from online import run_online

    parser = argparse.ArgumentParser(description='Запуск интернет-версии ЛабОчереди')
    parser.add_argument('--port', type=int, default=8010, help='порт кабинета на компьютере организатора')
    parser.add_argument('--online', action='store_true', help=argparse.SUPPRESS)
    parser.add_argument('--open', action='store_true', help='открыть страницу в браузере')
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error('порт должен быть в диапазоне от 0 до 65535')
    try:
        screen_page('online')
        run_online(AppServer, ROOT, args.port, args.open)
    except (OSError, sqlite3.Error, RuntimeError) as error:
        parser.exit(1, f'Не удалось запустить ЛабОчередь.\n{error}\n')
    except KeyboardInterrupt:
        print('\nЛабОчередь остановлена.', flush=True)


if __name__ == '__main__':
    main()
