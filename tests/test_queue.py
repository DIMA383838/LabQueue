from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from app import AppServer


class QueueTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = TemporaryDirectory(ignore_cleanup_errors=True)
        cls.server = AppServer(('127.0.0.1', 0), Path(cls.temp.name) / 'queue.sqlite3', local_teacher=True)
        cls.thread = Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.root = f'http://127.0.0.1:{cls.server.server_port}'

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()
        cls.temp.cleanup()

    def request(self, path, body=None, token='', status=200, raw=False):
        headers = {}
        if token:
            headers['Authorization'] = f'Bearer {token}'
        if body is not None:
            headers['Content-Type'] = 'application/json'
            body = json.dumps(body).encode('utf-8')
        request = Request(self.root + path, data=body, headers=headers)
        try:
            response = urlopen(request, timeout=5)
        except HTTPError as error:
            response = error
        with response:
            self.assertEqual(status, response.code, path)
            data = response.read()
            return data if raw else json.loads(data)

    def create(self):
        lesson = self.request('/api/lessons', {'title': 'Программирование'}, status=201)
        return f"/api/lessons/{lesson['code']}", lesson['teacherToken']

    def join(self, url, token, name='Алексей', lab=4, status=200):
        return self.request(url + '/join', {'name': name, 'lab': lab}, token, status=status)

    def manage(self, url, teacher, action, ticket_id=None, status=200):
        return self.request(url + '/manage', {'action': action, 'ticketId': ticket_id}, teacher, status=status)

    def test_complete_queue_flow(self):
        url, teacher = self.create()
        self.assertEqual([], self.request(url + '/teacher', token=teacher)['waiting'])
        first = self.join(url, 'e' * 48, name='Анна', lab=3)['ticket']
        student = 'a' * 48
        own = self.join(url, student)['ticket']
        self.assertEqual(1, own['ahead'])

        self.manage(url, teacher, 'call', first['id'])
        self.assertEqual(1, self.request(url, token=student)['ticket']['ahead'])
        self.manage(url, teacher, 'finish', first['id'])
        self.assertEqual(0, self.request(url, token=student)['ticket']['ahead'])
        self.manage(url, teacher, 'call', own['id'])
        self.assertEqual('called', self.request(url, token=student)['ticket']['status'])
        self.request(url + '/leave', {'ticketId': own['id']}, student, status=409)

        result = self.manage(url, teacher, 'finish', own['id'])
        self.assertEqual({'waiting': 0, 'called': 0, 'done': 2}, result['stats'])
        self.assertEqual('done', self.request(url, token=student)['ticket']['status'])
        self.manage(url, teacher, 'finish', own['id'])

    def test_public_view_only_returns_own_ticket(self):
        url, teacher = self.create()
        student = 'b' * 48
        own = self.join(url, student)['ticket']
        self.assertEqual(own, self.request(url, token=student)['ticket'])
        self.assertIsNone(self.request(url)['ticket'])
        self.assertNotIn('waiting', self.request(url))
        self.request(url + '/teacher', token=student, status=403)
        self.manage(url, 'e' * 48, 'call', own['id'], status=403)
        self.request(url + '/leave', {'ticketId': own['id']}, 'f' * 48, status=404)
        self.assertEqual('waiting', self.request(url + '/teacher', token=teacher)['waiting'][0]['status'])

    def test_concurrent_retries_keep_one_position(self):
        url, teacher = self.create()
        student = 'c' * 48
        with ThreadPoolExecutor(max_workers=4) as executor:
            responses = list(executor.map(lambda _: self.join(url, student), range(8)))
        ids = {result['ticket']['id'] for result in responses}
        self.assertEqual(1, len(ids))
        self.assertEqual(1, self.request(url + '/teacher', token=teacher)['stats']['waiting'])

    def test_closing_preserves_waiting_and_stale_call_cannot_skip_queue(self):
        url, teacher = self.create()
        first_token, second_token = 'd' * 48, 'e' * 48
        first = self.join(url, first_token)['ticket']
        second = self.join(url, second_token)['ticket']
        self.manage(url, teacher, 'close')
        self.join(url, 'f' * 48, status=409)
        self.manage(url, teacher, 'call', second['id'], status=409)
        self.request(url + '/leave', {'ticketId': first['id']}, first_token)
        self.manage(url, teacher, 'call', first['id'], status=409)
        self.manage(url, teacher, 'call', second['id'])
        self.manage(url, teacher, 'missed', second['id'])
        self.assertEqual('missed', self.request(url, token=second_token)['ticket']['status'])
        self.manage(url, teacher, 'open')
        again = self.join(url, second_token, lab=5)['ticket']
        self.assertGreater(again['id'], second['id'])

    def test_input_validation_and_invitation(self):
        url, _ = self.create()
        student = 'a' * 48
        self.join(url, student, lab=True, status=400)
        self.join(url, student, lab=100, status=400)
        self.join(url, student, name='  ', status=400)
        self.request('/api/lessons', {'title': ' '}, status=400)
        self.request('/api/lessons', {'demo': True}, status=400)
        self.assertIn(b'<!doctype html>', self.request('/student/' + url.rsplit('/', 1)[1], raw=True))
        self.assertTrue(self.request(url + '/qr.png', raw=True).startswith(b'\x89PNG\r\n\x1a\n'))


if __name__ == '__main__':
    unittest.main()
