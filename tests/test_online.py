from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
from queue import Empty
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, call, patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from app import AppServer, qr_png
from online import Portal, connect_tunnel, public_portal_ready, registered_origin, run_online, serving, watch_tunnel
from queue_db import QueueStore


class OnlineTests(unittest.TestCase):
    def test_only_accept_registrations_for_service_domains(self):
        event = {'type': 'run.localhost.tunnel.registered', 'data': {'address': 'queue.app.lhr.life'}}
        self.assertEqual('https://queue.app.lhr.life', registered_origin(json.dumps(event)))
        self.assertIsNone(registered_origin('Welcome to https://admin.localhost.run/'))
        event['data']['address'] = 'queue.app.lhr.life.example.com'
        self.assertIsNone(registered_origin(json.dumps(event)))

    def test_tunnel_checks_public_route_even_while_ssh_is_running(self):
        portal = Portal(Path('.'))
        portal.set('ready', 'https://queue.app.lhr.life')
        process = Mock(**{'poll.return_value': None})
        elapsed = 0

        def no_events(timeout):
            nonlocal elapsed
            elapsed += timeout
            raise Empty

        with (patch('online.monotonic', side_effect=lambda: elapsed),
              patch('online.public_portal_ready', return_value=False) as probe):
            with self.assertRaisesRegex(RuntimeError, 'Публичная страница перестала отвечать'):
                watch_tunnel(process, Mock(get=no_events), portal)
        self.assertEqual([call(portal.origin, portal.instance)] * 3, probe.call_args_list)
        self.assertIsNone(process.poll())

    def test_tunnel_validates_new_address_before_promoting_it(self):
        portal = Portal(Path('.'))
        portal.set('ready', 'https://old.app.lhr.life')
        event = json.dumps({'type': 'run.localhost.tunnel.registered', 'data': {'address': 'new.app.lhr.life'}})
        lines = Mock(**{'get.side_effect': [event, KeyboardInterrupt]})
        process = Mock(**{'poll.return_value': None})

        def check(origin, instance):
            self.assertEqual('https://new.app.lhr.life', origin)
            self.assertEqual(portal.instance, instance)
            self.assertEqual({'status': 'reconnecting', 'origin': None}, portal.state)
            return True

        with patch('online.public_portal_ready', side_effect=check), patch('builtins.print'):
            with self.assertRaises(KeyboardInterrupt):
                watch_tunnel(process, lines, portal)
        self.assertEqual({'status': 'ready', 'origin': 'https://new.app.lhr.life'}, portal.state)
        self.assertTrue(portal.address_changed)

    def test_reconnect_keeps_trying_after_three_failures(self):
        portal = Portal(Path('.'))
        errors = [OSError('Недоступен интернет')] * 6 + [KeyboardInterrupt]
        with (patch('online.quick_tunnel', side_effect=errors) as tunnel,
              patch('online.sleep') as wait,
              patch('builtins.print')):
            with self.assertRaises(KeyboardInterrupt):
                connect_tunnel('ssh', Path('.'), 12345, portal)
        self.assertEqual(7, tunnel.call_count)
        self.assertEqual([call(2), call(4), call(8), call(16), call(30), call(30)], wait.call_args_list)
        self.assertEqual({'status': 'reconnecting', 'origin': None}, portal.state)

    def test_public_health_check_reaches_the_correct_instance(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            portal = Portal(root)
            with AppServer(('127.0.0.1', 0), root / 'queue.sqlite3', public_portal=True, portal=portal) as server:
                with serving(server):
                    origin = f'http://127.0.0.1:{server.server_port}'
                    self.assertTrue(public_portal_ready(origin, portal.instance))
                    self.assertFalse(public_portal_ready(origin, Portal(root).instance))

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
                        legacy_lesson = teacher.store.create('Интернет-занятие')
                        self.check_queue(student.server_port, teacher.server_port, external_origin, legacy_lesson)
                        self.check_instructors(student.server_port, teacher.server_port, portal)

    def check_queue(self, student_port, teacher_port, external_origin, lesson):
        public = f'http://127.0.0.1:{student_port}'
        private = f'http://127.0.0.1:{teacher_port}'
        code = lesson['code']
        endpoint = f'/api/lessons/{code}'
        teacher_token = lesson['teacherToken']
        student_link = f'{external_origin}/student/{code}'

        self.assertIn(b'data-mode="public"', self.request(public, '/', raw=True))
        self.assertIn(b'data-mode="public"', self.request(public, f'/student/{code}', raw=True))
        with urlopen(f'{public}/lookup?code={code.lower()}', timeout=5) as response:
            self.assertEqual(f'{public}/student/{code}', response.geturl())
        self.request(public, '/api/lessons', body={'title': 'Очередь без преподавателя'}, status=403)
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
        self.assertTrue(self.request(private, '/api/portal')['addressChanged'])
        self.assertFalse(self.request(public, '/api/portal')['addressChanged'])

        self.request(public, path_b + '/manage', body={'action': 'close'}, token=tokens[1])
        organizer = self.request(private, '/api/dashboard')
        self.assertTrue(organizer['organizer'])
        self.assertEqual([], organizer['subjects'])
        lessons = {lesson['code']: lesson for lesson in organizer['lessons']}
        self.assertEqual(3, len(lessons))
        self.assertEqual('Ирина Соколова', lessons[first['code']]['instructorName'])
        self.assertEqual('Сергей Волков', lessons[second['code']]['instructorName'])
        self.assertEqual(1, lessons[first['code']]['waiting'])
        self.assertTrue(lessons[first['code']]['isOpen'])
        self.assertFalse(lessons[second['code']]['isOpen'])
        self.request(private, path_a + '/manage', body={'action': 'close'}, status=403)
        for origin, token, lesson in ((public, tokens[0], first), (public, tokens[1], second),
                                      (private, tokens[0], first)):
            own_dashboard = self.request(origin, '/api/dashboard', token=token)
            self.assertFalse(own_dashboard['organizer'])
            self.assertEqual([lesson['code']], [entry['code'] for entry in own_dashboard['lessons']])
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

    def test_only_organizer_can_delete_records_and_related_data(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            database = root / 'online.sqlite3'
            portal = Portal(root)
            with (AppServer(('127.0.0.1', 0), database, public_portal=True, portal=portal) as student,
                  AppServer(('127.0.0.1', 0), database, local_teacher=True, portal=portal) as organizer,
                  serving(student), serving(organizer)):
                public = f'http://127.0.0.1:{student.server_port}'
                private = f'http://127.0.0.1:{organizer.server_port}'
                portal.set('ready', public)
                self.check_organizer_deletion(public, private)
                with QueueStore(database).transaction() as db:
                    self.assertEqual([], db.execute('PRAGMA foreign_key_check').fetchall())
                    self.assertEqual(0, db.execute('SELECT COUNT(*) FROM tickets').fetchone()[0])

    def check_organizer_deletion(self, public, private):
        request = self.request
        delete = '/api/organizer/delete'
        tokens = [request(private, '/api/instructors', body={'name': name}, status=201)['url'].split('#')[1]
                  for name in ('Первый преподаватель', 'Второй преподаватель')]

        def create_subject(token, name):
            return request(public, '/api/subjects', token=token, body={'title': name}, status=201)['id']

        def create_lesson(token, **body):
            return request(public, '/api/lessons', token=token, body=body, status=201)['code']

        subject_a = create_subject(tokens[0], 'Первый предмет')
        subject_b = create_subject(tokens[1], 'Второй предмет')
        code = create_lesson(tokens[0], subjectId=subject_a)
        protected = create_lesson(tokens[1], subjectId=subject_b)
        standalone = create_lesson(tokens[0], title='Занятие без предмета')
        endpoint = f'/api/lessons/{code}'
        tickets = f'/api/organizer/lessons/{code}/tickets'
        student_token = 'b' * 48
        called = request(public, endpoint + '/join', token=student_token, body={'name': 'Студент один', 'lab': 3})['ticket']
        waiting = request(public, endpoint + '/join', token='c' * 48, body={'name': 'Студент два', 'lab': 4})['ticket']
        protected_path = f'/api/lessons/{protected}'
        request(public, protected_path + '/join', token=student_token, body={'name': 'Студент один', 'lab': 5})
        request(public, endpoint + '/manage', token=tokens[0], body={'action': 'call', 'ticketId': called['id']})
        ticket_removal = {'type': 'ticket', 'code': code, 'id': called['id']}

        for origin, token in ((public, None), (public, student_token), (public, tokens[0]), (private, tokens[0])):
            request(origin, tickets, token=token, status=404)
            request(origin, delete, token=token, body=ticket_removal, status=404)
        dashboard = request(private, '/api/dashboard')
        self.assertEqual({subject_a, subject_b}, {s['id'] for s in dashboard['managedSubjects']})
        self.assertEqual([], request(public, '/api/dashboard', token=tokens[0])['managedSubjects'])
        self.assertEqual({'called', 'waiting'}, {t['status'] for t in request(private, tickets)['tickets']})
        request(private, delete, body={**ticket_removal, 'code': protected}, status=404)
        request(private, delete, body=ticket_removal)
        self.assertIsNone(request(public, endpoint, token=student_token)['ticket'])
        request(public, endpoint + '/manage', token=tokens[0], body={'action': 'call', 'ticketId': waiting['id']})
        request(public, endpoint + '/manage', token=tokens[0], body={'action': 'finish', 'ticketId': waiting['id']})
        self.assertEqual('done', request(private, tickets)['tickets'][0]['status'])
        request(private, delete, body={**ticket_removal, 'id': waiting['id']})
        self.assertEqual([], request(private, tickets)['tickets'])

        request(public, endpoint + '/join', token=student_token, body={'name': 'Студент один', 'lab': 3})
        request(private, delete, body={'type': 'lesson', 'code': code})
        request(public, endpoint, status=404)
        self.assertEqual(subject_a, request(public, '/api/dashboard', token=tokens[0])['subjects'][0]['id'])

        reopened = create_lesson(tokens[0], subjectId=subject_a)
        request(public, f'/api/lessons/{reopened}/join', token=student_token, body={'name': 'Студент один', 'lab': 3})
        request(private, delete, body={'type': 'subject', 'id': subject_a})
        request(public, f'/api/lessons/{reopened}', status=404)
        self.assertEqual([], request(public, '/api/dashboard', token=tokens[0])['subjects'])

        instructor_a = next(person['id'] for person in dashboard['instructors'] if person['name'] == 'Первый преподаватель')
        request(private, delete, body={'type': 'instructor', 'id': dashboard['instructor']['id']}, status=403)
        request(private, delete, body={'type': 'instructor', 'id': instructor_a})
        request(public, '/api/dashboard', token=tokens[0], status=403)
        request(public, f'/api/lessons/{standalone}', status=404)
        self.assertEqual(5, request(public, protected_path, token=student_token)['ticket']['lab'])

        request(private, delete, body={'type': 'all', 'confirmation': 'да'}, status=400)
        self.assertEqual(1, len(request(private, '/api/dashboard')['lessons']))
        request(private, delete, body={'type': 'all', 'confirmation': 'УДАЛИТЬ ВСЁ'})
        empty = request(private, '/api/dashboard')
        for key in ('subjects', 'managedSubjects', 'lessons', 'instructors'):
            self.assertEqual([], empty[key])
        self.assertTrue(empty['organizer'])
        request(public, '/api/dashboard', token=tokens[1], status=403)
        request(public, protected_path, status=404)
        request(private, '/api/instructors', body={'name': 'Новый преподаватель'}, status=201)

    def test_organizer_assigns_subjects_to_teachers(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            database = root / 'online.sqlite3'
            portal = Portal(root)
            with (AppServer(('127.0.0.1', 0), database, public_portal=True, portal=portal) as student,
                  AppServer(('127.0.0.1', 0), database, local_teacher=True, portal=portal) as organizer,
                  serving(student), serving(organizer)):
                public = f'http://127.0.0.1:{student.server_port}'
                private = f'http://127.0.0.1:{organizer.server_port}'
                portal.set('ready', public)
                self.check_subject_assignment(public, private)

    def check_subject_assignment(self, public, private):
        request = self.request
        subjects_path = '/api/subjects'
        body = {'title': 'Программирование', 'group': 'ИВТ-21'}
        request(private, subjects_path, body=body, status=400)
        request(private, '/api/lessons', body={'title': 'Без преподавателя'}, status=403)

        names = ('Анна Орлова', 'Олег Волков')
        tokens = [request(private, '/api/instructors', body={'name': name}, status=201)['url'].split('#')[1]
                  for name in names]
        dashboard = request(private, '/api/dashboard')
        instructors = {person['name']: person['id'] for person in dashboard['instructors']}
        assignment = {**body, 'instructorId': instructors[names[0]]}
        request(private, subjects_path, body={**body, 'instructorId': dashboard['instructor']['id']}, status=404)
        request(private, subjects_path, body={**body, 'instructorId': -1}, status=400)
        request(public, subjects_path, body=assignment, status=403)
        request(public, subjects_path, body=assignment, token=tokens[1], status=403)
        request(private, subjects_path, body=assignment, token=tokens[0], status=403)

        assigned = request(private, subjects_path, body=assignment, status=201)
        self.assertEqual(assigned, request(private, subjects_path, body=assignment, status=201))
        dashboard = request(private, '/api/dashboard')
        self.assertEqual([], dashboard['subjects'])
        self.assertEqual([{**assigned, 'instructorName': names[0]}], dashboard['managedSubjects'])
        self.assertEqual([assigned], request(public, '/api/dashboard', token=tokens[0])['subjects'])
        self.assertEqual([], request(public, '/api/dashboard', token=tokens[1])['subjects'])

        lesson_body = {'subjectId': assigned['id']}
        request(private, '/api/lessons', body=lesson_body, status=403)
        request(public, '/api/lessons', body=lesson_body, token=tokens[1], status=404)
        lesson = request(public, '/api/lessons', body=lesson_body, token=tokens[0], status=201)
        state = request(public, f"/api/lessons/{lesson['code']}")
        self.assertEqual(names[0], state['instructor'])

        other = request(public, subjects_path, body=body, token=tokens[1], status=201)
        self.assertNotEqual(assigned['id'], other['id'])
        request(private, '/api/organizer/delete', body={'type': 'instructor', 'id': instructors[names[1]]})
        request(private, subjects_path, body={**body, 'instructorId': instructors[names[1]]}, status=404)

    def test_second_launch_uses_running_cabinet(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            portal = Portal(root)
            with AppServer(('127.0.0.1', 0), root / 'online.sqlite3', local_teacher=True, portal=portal) as teacher:
                with serving(teacher):
                    run_online(AppServer, root, teacher.server_port, False)
                    self.assertFalse((root / 'data').exists())
