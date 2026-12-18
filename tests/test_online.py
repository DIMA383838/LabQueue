from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from app import AppServer, qr_png
from online import Portal, registered_origin, run_online, serving
from queue_db import QueueStore


class OnlineTests(unittest.TestCase):
    def test_only_accept_registrations_for_service_domains(self):
        event = {'type': 'run.localhost.tunnel.registered', 'data': {'address': 'queue.app.lhr.life'}}
        self.assertEqual('https://queue.app.lhr.life', registered_origin(json.dumps(event)))
        self.assertIsNone(registered_origin('Welcome to https://admin.localhost.run/'))
        event['data']['address'] = 'queue.app.lhr.life.example.com'
        self.assertIsNone(registered_origin(json.dumps(event)))

    def request(self, origin, path, *, body=None, token=None, status=200, raw=False):
        headers = {}
        if body is not None:
            body = json.dumps(body).encode('utf-8')
            headers['Content-Type'] = 'application/json'
        if token:
            headers['Authorization'] = f'Bearer {token}'
        request = Request(origin + path, data=body, headers=headers)
        try:
            response = urlopen(request, timeout=5)
        except HTTPError as error:
            response = error
        with response:
            self.assertEqual(status, response.code, path)
            data = response.read()
            return data if raw else json.loads(data)

    def test_multiple_public_students_share_teacher_queue(self):
        with TemporaryDirectory() as directory:
            database = Path(directory) / 'online.sqlite3'
            external_origin = 'https://test-queue.trycloudflare.com'
            portal = Portal(Path(directory))
            portal.set('ready', external_origin)
            with AppServer(('127.0.0.1', 0), database, public_portal=True, portal=portal) as student:
                with AppServer(('127.0.0.1', 0), database, local_teacher=True, portal=portal) as teacher:
                    with serving(student), serving(teacher):
                        self.check_queue(student.server_port, teacher.server_port, external_origin)
                        self.check_instructors(student.server_port, teacher.server_port, portal)

    def check_queue(self, student_port, teacher_port, external_origin):
        public = f'http://127.0.0.1:{student_port}'
        private = f'http://127.0.0.1:{teacher_port}'
        lesson = self.request(private, '/api/lessons', body={'title': 'Интернет-демо'}, status=201)
        code = lesson['code']
        endpoint = f'/api/lessons/{code}'
        teacher_token = lesson['teacherToken']
        student_link = f'{external_origin}/student/{code}'

        self.assertIn(b'data-mode="public"', self.request(public, '/', raw=True))
        self.assertIn(b'data-mode="public"', self.request(public, f'/student/{code}', raw=True))
        with urlopen(f'{public}/lookup?code={code.lower()}', timeout=5) as response:
            self.assertEqual(f'{public}/student/{code}', response.geturl())
        self.request(public, '/api/lessons', body={'demo': True}, status=403)
        self.request(public, endpoint + '/teacher', token=teacher_token, status=403)
        self.request(public, endpoint + '/manage', body={'action': 'close'}, token=teacher_token, status=403)
        self.assertEqual(qr_png(student_link), self.request(private, endpoint + '/qr.png', raw=True))

        students = [('Студент 1', 'a' * 48), ('Студент 2', 'b' * 48), ('Студент 3', 'c' * 48)]

        def join(student):
            name, token = student
            data = self.request(public, endpoint + '/join', body={'name': name, 'lab': 4}, token=token)
            return data['ticket']['id'], token

        with ThreadPoolExecutor(max_workers=3) as executor:
            tokens = dict(executor.map(join, students))
        state = self.request(private, endpoint + '/teacher', token=teacher_token)
        self.assertEqual(student_link, state['studentUrl'])
        self.assertEqual('ready', state['portal']['status'])
        self.assertEqual(3, state['stats']['waiting'])
        self.assertEqual({name for name, _ in students}, {ticket['name'] for ticket in state['waiting']})
        self.assertEqual(sorted(tokens), [ticket['id'] for ticket in state['waiting']])

        first = state['waiting'][0]['id']
        self.request(private, endpoint + '/manage', body={'action': 'call', 'ticketId': first}, token=teacher_token)
        self.assertEqual('called', self.request(public, endpoint, token=tokens[first])['ticket']['status'])
        self.assertIsNone(self.request(public, endpoint)['ticket'])

    def check_instructors(self, public_port, private_port, portal):
        public = f'http://127.0.0.1:{public_port}'
        private = f'http://127.0.0.1:{private_port}'
        profile_path = '/api/instructors'
        self.request(public, profile_path, body={'name': 'Проверка'}, status=404)
        self.request(public, '/api/dashboard', status=403)
        tokens = [self.request(private, profile_path, body={'name': name}, status=201)['url'].split('#')[1]
                  for name in ('Ирина Соколова', 'Сергей Волков')]
        subjects = [self.request(public, '/api/subjects', body={'title': 'Базы данных', 'group': 'ИВТ-21'},
                                 token=token, status=201) for token in tokens]
        self.assertNotEqual(subjects[0]['id'], subjects[1]['id'])
        own = self.request(public, '/api/dashboard', token=tokens[0])
        self.assertEqual([subjects[0]], own['subjects'])
        self.assertFalse(own['organizer'])
        self.assertEqual([], own['instructors'])
        self.request(public, '/api/lessons', body={'subjectId': subjects[0]['id']}, token=tokens[1], status=404)
        body = {'subjectId': subjects[0]['id']}
        first = self.request(public, '/api/lessons', body=body, token=tokens[0], status=201)
        retry = self.request(public, '/api/lessons', body=body, token=tokens[0], status=201)
        self.assertEqual(first['code'], retry['code'])
        second = self.request(public, '/api/lessons', body={'subjectId': subjects[1]['id']}, token=tokens[1], status=201)
        self.assertNotEqual(first['code'], second['code'])
        path_a, path_b = (f"/api/lessons/{lesson['code']}" for lesson in (first, second))
        self.request(public, path_a + '/teacher', token=tokens[1], status=403)
        self.request(public, path_a + '/manage', body={'action': 'close'}, token=tokens[1], status=403)

        student_token = 'b' * 48
        for path, name in ((path_a, 'Студент первого'), (path_b, 'Студент второго')):
            self.request(public, path + '/join', body={'name': name, 'lab': 3}, token=student_token)
        for path, token, name in zip((path_a, path_b), tokens, ('Студент первого', 'Студент второго')):
            state = self.request(public, path + '/teacher', token=token)
            self.assertEqual([name], [ticket['name'] for ticket in state['waiting']])

        portal.set('connecting')
        self.assertIsNone(self.request(public, path_a + '/teacher', token=tokens[0])['studentUrl'])
        self.request(public, path_a + '/qr.png', status=503)
        portal.set('ready', 'https://new-test-queue.app.lhr.life')
        self.assertEqual(f"{portal.origin}/student/{first['code']}",
                         self.request(public, path_a + '/teacher', token=tokens[0])['studentUrl'])

        organizer = self.request(private, '/api/dashboard')
        profile = next(profile for profile in organizer['instructors'] if profile['name'] == 'Ирина Соколова')
        new_invite = self.request(private, profile_path, body={'instructorId': profile['id']}, status=201)
        self.request(public, '/api/dashboard', token=tokens[0], status=403)
        dashboard = self.request(public, '/api/dashboard', token=new_invite['url'].split('#')[1])
        self.assertEqual([subjects[0]], dashboard['subjects'])

    def test_existing_database_migrates_with_original_queue(self):
        from queue_db import token_hash

        with TemporaryDirectory() as directory:
            database = Path(directory) / 'online.sqlite3'
            token = 'c' * 48
            old = sqlite3.connect(database)
            try:
                with old:
                    old.execute('''
                        CREATE TABLE lessons (code TEXT PRIMARY KEY, title TEXT NOT NULL, teacher_hash TEXT NOT NULL,
                            created_at TEXT NOT NULL, is_open INTEGER DEFAULT 1)
                    ''')
                    old.execute('''
                        INSERT INTO lessons (code, title, teacher_hash, created_at) VALUES (?, ?, ?, ?)
                    ''', ('ABC234', 'Старое занятие', token_hash(token), '2026-12-18T10:00:00+00:00'))
            finally:
                old.close()
            store = QueueStore(database)
            self.assertEqual('ABC234', store.dashboard('', True)['lessons'][0]['code'])
            self.assertEqual('Старое занятие', store.get_teacher('ABC234', token, True)['title'])
            self.assertEqual(4, store.join('ABC234', 'a' * 48, 'Студент', 4)['ticket']['lab'])
            self.assertEqual(1, QueueStore(database).get_teacher('ABC234', '', True)['stats']['waiting'])

    def test_second_launch_uses_running_cabinet(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            portal = Portal(root)
            with AppServer(('127.0.0.1', 0), root / 'online.sqlite3', local_teacher=True, portal=portal) as teacher:
                with serving(teacher):
                    run_online(AppServer, root, teacher.server_port, False)
                    self.assertFalse((root / 'data').exists())
