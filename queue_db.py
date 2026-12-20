"""Хранение занятий и правила работы очереди."""

from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import re
import secrets
import sqlite3


CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
CODE_PATTERN = f'[{CODE_ALPHABET}]{{6}}'
TOKEN_PATTERN = r'[0-9a-f]{48}'
ORGANIZER_ID = 1


class QueueError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def now():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def token_hash(token):
    return hashlib.sha256(token.encode('ascii')).hexdigest()


def valid_token(token):
    return isinstance(token, str) and re.fullmatch(TOKEN_PATTERN, token) is not None


def clean_text(value, label, maximum):
    if not isinstance(value, str):
        raise QueueError(400, f'Заполните поле «{label}».')
    value = ' '.join(value.split())
    if not value or len(value) > maximum or not value.isprintable():
        raise QueueError(400, f'Поле «{label}» должно содержать от 1 до {maximum} символов.')
    return value


class QueueStore:
    def __init__(self, path):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        with self.transaction(write=True) as db:
            db.execute('''
                CREATE TABLE IF NOT EXISTS instructors (
                    id INTEGER PRIMARY KEY,
                    name TEXT NOT NULL,
                    token_hash TEXT UNIQUE
                )
            ''')
            db.execute('''
                INSERT INTO instructors (id, name) VALUES (?, ?) ON CONFLICT(id) DO NOTHING
            ''', (ORGANIZER_ID, 'Организатор'))
            db.execute('''
                CREATE TABLE IF NOT EXISTS subjects (
                    id INTEGER PRIMARY KEY,
                    owner_id INTEGER NOT NULL REFERENCES instructors(id),
                    title TEXT NOT NULL,
                    group_name TEXT NOT NULL,
                    identity TEXT NOT NULL,
                    UNIQUE (owner_id, identity)
                )
            ''')
            db.execute('''
                CREATE TABLE IF NOT EXISTS lessons (
                    code TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    teacher_hash TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    is_open INTEGER NOT NULL DEFAULT 1 CHECK (is_open IN (0, 1)),
                    owner_id INTEGER REFERENCES instructors(id),
                    subject_id INTEGER REFERENCES subjects(id)
                )
            ''')
            columns = {row['name'] for row in db.execute('PRAGMA table_info(lessons)')}
            if 'owner_id' not in columns:
                db.execute('ALTER TABLE lessons ADD COLUMN owner_id INTEGER REFERENCES instructors(id)')
            if 'subject_id' not in columns:
                db.execute('ALTER TABLE lessons ADD COLUMN subject_id INTEGER REFERENCES subjects(id)')
            db.execute('UPDATE lessons SET owner_id = ? WHERE owner_id IS NULL', (ORGANIZER_ID,))
            db.execute('CREATE INDEX IF NOT EXISTS lessons_owner ON lessons(owner_id, is_open)')
            db.execute('CREATE INDEX IF NOT EXISTS lessons_subject ON lessons(subject_id, is_open)')
            db.execute('''
                CREATE TABLE IF NOT EXISTS tickets (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    lesson_code TEXT NOT NULL REFERENCES lessons(code),
                    student_hash TEXT NOT NULL,
                    name TEXT NOT NULL,
                    lab INTEGER NOT NULL CHECK (lab BETWEEN 1 AND 99),
                    status TEXT NOT NULL DEFAULT 'waiting'
                        CHECK (status IN ('waiting', 'called', 'done', 'missed', 'left')),
                    joined_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
            ''')
            db.execute('CREATE INDEX IF NOT EXISTS ticket_queue ON tickets(lesson_code, status, id)')
            db.execute('CREATE INDEX IF NOT EXISTS student_tickets ON tickets(lesson_code, student_hash, id)')
            db.execute('''
                CREATE UNIQUE INDEX IF NOT EXISTS one_active_ticket
                ON tickets(lesson_code, student_hash) WHERE status IN ('waiting', 'called')
            ''')
            db.execute('''
                CREATE UNIQUE INDEX IF NOT EXISTS one_called_ticket
                ON tickets(lesson_code) WHERE status = 'called'
            ''')

    @contextmanager
    def transaction(self, write=False):
        db = sqlite3.connect(self.path, timeout=5)
        db.row_factory = sqlite3.Row
        try:
            db.execute('PRAGMA foreign_keys = ON')
            db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
            with db:
                yield db
        finally:
            db.close()

    @staticmethod
    def lesson(db, code):
        row = db.execute('SELECT * FROM lessons WHERE code = ?', (code,)).fetchone()
        if row is None:
            raise QueueError(404, 'Очередь не найдена. Проверьте код занятия.')
        return row

    @staticmethod
    def instructor(db, token, organizer):
        if organizer and not token:
            return db.execute('SELECT id, name FROM instructors WHERE id = ?', (ORGANIZER_ID,)).fetchone()
        if valid_token(token):
            row = db.execute('SELECT id, name FROM instructors WHERE token_hash = ?', (token_hash(token),)).fetchone()
            if row is not None:
                return row
        raise QueueError(403, 'Откройте личную ссылку, которую вам выдал организатор.')

    def teacher_lesson(self, db, code, token, organizer):
        lesson = self.lesson(db, code)
        if organizer and valid_token(token) and secrets.compare_digest(lesson['teacher_hash'], token_hash(token)):
            return lesson
        instructor = self.instructor(db, token, organizer)
        if instructor['id'] != lesson['owner_id']:
            raise QueueError(403, 'Эта очередь принадлежит другому преподавателю.')
        return lesson

    def create_subject(self, token, organizer, title, group, *, instructor_id=None):
        title = clean_text(title, 'Предмет', 70)
        group = clean_text(group, 'Группа', 35) if isinstance(group, str) and group.strip() else ''
        identity = f'{title.casefold()}\n{group.casefold()}'
        with self.transaction(write=True) as db:
            owner = self.instructor(db, token, organizer)['id']
            if owner == ORGANIZER_ID:
                if instructor_id is None:
                    raise QueueError(400, 'Выберите преподавателя для предмета.')
                selected = db.execute('SELECT id FROM instructors WHERE id = ? AND id != ?',
                                      (instructor_id, ORGANIZER_ID)).fetchone()
                if selected is None:
                    raise QueueError(404, 'Преподаватель не найден. Выберите другого преподавателя.')
                owner = selected['id']
            elif instructor_id is not None:
                raise QueueError(403, 'Назначать преподавателя на предмет может только организатор.')
            db.execute('''
                INSERT INTO subjects (owner_id, title, group_name, identity) VALUES (?, ?, ?, ?)
                ON CONFLICT(owner_id, identity) DO NOTHING
            ''', (owner, title, group, identity))
            row = db.execute('''
                SELECT id, title, group_name AS "group" FROM subjects WHERE owner_id = ? AND identity = ?
            ''', (owner, identity)).fetchone()
            return dict(row)

    def dashboard(self, token, organizer):
        with self.transaction() as db:
            instructor = self.instructor(db, token, organizer)
            owner = instructor['id']
            is_organizer = organizer and owner == ORGANIZER_ID
            subjects = [dict(row) for row in db.execute('''
                SELECT id, title, group_name AS "group" FROM subjects WHERE owner_id = ? ORDER BY id DESC
            ''', (owner,))]
            lesson_filter = '' if is_organizer else 'WHERE l.owner_id = ?'
            lesson_params = () if is_organizer else (owner,)
            lessons = [dict(row) for row in db.execute(f'''
                SELECT l.code, l.title, l.subject_id AS subjectId, l.is_open AS isOpen,
                    l.owner_id AS ownerId, i.name AS instructorName,
                    SUM(CASE WHEN t.status = 'waiting' THEN 1 ELSE 0 END) AS waiting,
                    SUM(CASE WHEN t.status = 'called' THEN 1 ELSE 0 END) AS called,
                    SUM(CASE WHEN t.status = 'done' THEN 1 ELSE 0 END) AS done
                FROM lessons l JOIN instructors i ON i.id = l.owner_id
                LEFT JOIN tickets t ON l.code = t.lesson_code
                {lesson_filter}
                GROUP BY l.code ORDER BY l.is_open DESC, l.rowid DESC
            ''', lesson_params)]
            instructors = []
            managed_subjects = []
            if is_organizer:
                instructors = [dict(row) for row in db.execute('''
                    SELECT id, name FROM instructors WHERE id != ? ORDER BY id DESC
                ''', (ORGANIZER_ID,))]
                managed_subjects = [dict(row) for row in db.execute('''
                    SELECT s.id, s.title, s.group_name AS "group", i.name AS instructorName
                    FROM subjects s JOIN instructors i ON i.id = s.owner_id
                    WHERE s.owner_id != ? ORDER BY s.id DESC
                ''', (ORGANIZER_ID,))]
            return {'instructor': dict(instructor), 'subjects': subjects, 'lessons': lessons,
                    'instructors': instructors, 'managedSubjects': managed_subjects, 'organizer': is_organizer}

    def organizer_tickets(self, code):
        with self.transaction() as db:
            self.lesson(db, code)
            return [dict(row) for row in db.execute('''
                SELECT id, name, lab, status FROM tickets WHERE lesson_code = ? ORDER BY id DESC
            ''', (code,))]

    @staticmethod
    def delete_lessons(db, predicate, parameters):
        db.execute(f'''
            DELETE FROM tickets WHERE lesson_code IN (SELECT code FROM lessons WHERE {predicate})
        ''', parameters)
        return db.execute(f'DELETE FROM lessons WHERE {predicate}', parameters).rowcount

    def delete_records(self, kind, *, code=None, record_id=None):
        with self.transaction(write=True) as db:
            if kind == 'ticket':
                if not db.execute('DELETE FROM tickets WHERE lesson_code = ? AND id = ?',
                                  (code, record_id)).rowcount:
                    raise QueueError(404, 'Заявка не найдена.')
            elif kind == 'lesson':
                if not self.delete_lessons(db, 'code = ?', (code,)):
                    raise QueueError(404, 'Занятие не найдено.')
            elif kind == 'subject':
                self.delete_lessons(db, 'subject_id = ?', (record_id,))
                if not db.execute('DELETE FROM subjects WHERE id = ?', (record_id,)).rowcount:
                    raise QueueError(404, 'Предмет не найден.')
            elif kind == 'instructor':
                if record_id == ORGANIZER_ID:
                    raise QueueError(403, 'Кабинет организатора нельзя удалить.')
                self.delete_lessons(db, '''
                    owner_id = ? OR subject_id IN (SELECT id FROM subjects WHERE owner_id = ?)
                ''', (record_id, record_id))
                db.execute('DELETE FROM subjects WHERE owner_id = ?', (record_id,))
                if not db.execute('DELETE FROM instructors WHERE id = ?', (record_id,)).rowcount:
                    raise QueueError(404, 'Преподаватель не найден.')
            elif kind == 'all':
                db.execute('DELETE FROM tickets')
                db.execute('DELETE FROM lessons')
                db.execute('DELETE FROM subjects')
                db.execute('DELETE FROM instructors WHERE id != ?', (ORGANIZER_ID,))
            else:
                raise QueueError(400, 'Неизвестный тип записи.')

    def issue_instructor(self, name, instructor_id=None):
        token = secrets.token_hex(24)
        with self.transaction(write=True) as db:
            if instructor_id is None:
                name = clean_text(name, 'Имя преподавателя', 60)
                cursor = db.execute('INSERT INTO instructors (name, token_hash) VALUES (?, ?)', (name, token_hash(token)))
                instructor_id = cursor.lastrowid
            else:
                row = db.execute('SELECT name FROM instructors WHERE id = ? AND id != ?',
                                 (instructor_id, ORGANIZER_ID)).fetchone()
                if row is None:
                    raise QueueError(404, 'Преподаватель не найден.')
                name = row['name']
                db.execute('UPDATE instructors SET token_hash = ? WHERE id = ?', (token_hash(token), instructor_id))
        return {'id': instructor_id, 'name': name, 'token': token}

    def create(self, title, *, subject_id=None, token='', organizer=True):
        legacy_token = secrets.token_hex(24)
        with self.transaction(write=True) as db:
            owner = self.instructor(db, token, organizer)['id']
            if subject_id is not None:
                subject = db.execute('SELECT title, group_name FROM subjects WHERE id = ? AND owner_id = ?',
                                     (subject_id, owner)).fetchone()
                if subject is None:
                    raise QueueError(404, 'Предмет не найден в вашем кабинете.')
                existing = db.execute('''
                    SELECT code, title FROM lessons WHERE subject_id = ? AND is_open = 1 ORDER BY rowid DESC LIMIT 1
                ''', (subject_id,)).fetchone()
                if existing is not None:
                    return dict(existing)
                title = ' · '.join(part for part in (subject['title'], subject['group_name']) if part)
            else:
                title = clean_text(title, 'Название занятия', 80)
            while True:
                code = ''.join(secrets.choice(CODE_ALPHABET) for _ in range(6))
                cursor = db.execute('''
                    INSERT INTO lessons (code, title, teacher_hash, created_at, owner_id, subject_id)
                    VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT(code) DO NOTHING
                ''', (code, title, token_hash(legacy_token), now(), owner, subject_id))
                if cursor.rowcount:
                    break
        return {'code': code, 'title': title, 'teacherToken': legacy_token}

    @staticmethod
    def insert_ticket(db, code, token, name, lab):
        timestamp = now()
        db.execute('''
            INSERT INTO tickets (lesson_code, student_hash, name, lab, joined_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
        ''', (code, token_hash(token), name, lab, timestamp, timestamp))

    @staticmethod
    def latest_ticket(db, code, token):
        if not valid_token(token):
            return None
        return db.execute('''
            SELECT id, name, lab, status, joined_at, updated_at FROM tickets
            WHERE lesson_code = ? AND student_hash = ? ORDER BY id DESC LIMIT 1
        ''', (code, token_hash(token))).fetchone()

    @staticmethod
    def summary(db, lesson):
        stats = {'waiting': 0, 'called': 0, 'done': 0}
        counts = db.execute('''
            SELECT status, COUNT(*) AS amount FROM tickets
            WHERE lesson_code = ? AND status IN ('waiting', 'called', 'done') GROUP BY status
        ''', (lesson['code'],))
        for row in counts:
            stats[row['status']] = row['amount']
        return {
            'code': lesson['code'], 'title': lesson['title'],
            'isOpen': bool(lesson['is_open']), 'stats': stats,
            'instructor': db.execute('SELECT name FROM instructors WHERE id = ?', (lesson['owner_id'],)).fetchone()['name'],
        }

    def student_state(self, db, lesson, token):
        code = lesson['code']
        state = self.summary(db, lesson)
        state['ticket'] = None
        ticket = self.latest_ticket(db, code, token)
        if ticket is not None:
            state['ticket'] = dict(ticket)
            if ticket['status'] == 'waiting':
                state['ticket']['ahead'] = db.execute('''
                    SELECT COUNT(*) FROM tickets WHERE lesson_code = ?
                    AND (status = 'called' OR (status = 'waiting' AND id < ?))
                ''', (code, ticket['id'])).fetchone()[0]
        return state

    def get_student(self, code, token):
        with self.transaction() as db:
            return self.student_state(db, self.lesson(db, code), token)

    def join(self, code, token, name, lab):
        if not valid_token(token):
            raise QueueError(400, 'Не удалось сохранить место. Откройте ссылку в обычной вкладке браузера.')
        with self.transaction(write=True) as db:
            lesson = self.lesson(db, code)
            existing = self.latest_ticket(db, code, token)
            if existing is not None and existing['status'] in ('waiting', 'called'):
                return self.student_state(db, lesson, token)
            if not lesson['is_open']:
                raise QueueError(409, 'Запись в эту очередь закрыта.')
            name = clean_text(name, 'Имя и фамилия', 60)
            if type(lab) is not int or not 1 <= lab <= 99:
                raise QueueError(400, 'Введите номер лабораторной от 1 до 99.')
            self.insert_ticket(db, code, token, name, lab)
            return self.student_state(db, lesson, token)

    def leave(self, code, token, ticket_id):
        with self.transaction(write=True) as db:
            lesson = self.lesson(db, code)
            ticket = self.latest_ticket(db, code, token)
            if ticket is None or ticket['id'] != ticket_id:
                raise QueueError(404, 'Заявка не найдена.')
            if ticket['status'] not in ('waiting', 'left'):
                raise QueueError(409, 'Статус заявки уже изменился.')
            if ticket['status'] == 'waiting':
                self.set_status(db, ticket_id, 'left')
            return self.student_state(db, lesson, token)

    @staticmethod
    def set_status(db, ticket_id, status):
        db.execute('UPDATE tickets SET status = ?, updated_at = ? WHERE id = ?', (status, now(), ticket_id))

    def teacher_state(self, db, lesson):
        code = lesson['code']
        state = self.summary(db, lesson)
        rows = db.execute('''
            SELECT id, name, lab, status, joined_at, updated_at FROM tickets
            WHERE lesson_code = ? AND status IN ('waiting', 'called') ORDER BY id
        ''', (code,))
        state['waiting'] = []
        state['current'] = None
        for row in rows:
            if row['status'] == 'called':
                state['current'] = dict(row)
            else:
                state['waiting'].append(dict(row))
        state['history'] = [dict(row) for row in db.execute('''
            SELECT id, name, lab, status, joined_at, updated_at FROM tickets
            WHERE lesson_code = ? AND status IN ('done', 'missed', 'left')
            ORDER BY updated_at DESC, id DESC LIMIT 20
        ''', (code,))]
        return state

    def get_teacher(self, code, token, organizer=False):
        with self.transaction() as db:
            return self.teacher_state(db, self.teacher_lesson(db, code, token, organizer))

    def call_next(self, db, code, ticket_id):
        current = db.execute('''
            SELECT id FROM tickets WHERE lesson_code = ? AND status = 'called'
        ''', (code,)).fetchone()
        if current is not None:
            if current['id'] != ticket_id:
                raise QueueError(409, 'Сначала завершите текущую проверку.')
            return
        first = db.execute('''
            SELECT id FROM tickets WHERE lesson_code = ? AND status = 'waiting' ORDER BY id LIMIT 1
        ''', (code,)).fetchone()
        if first is None or first['id'] != ticket_id:
            raise QueueError(409, 'Очередь изменилась. Выберите действие ещё раз.')
        self.set_status(db, ticket_id, 'called')

    def finish_ticket(self, db, code, ticket_id, status):
        row = db.execute('SELECT status FROM tickets WHERE lesson_code = ? AND id = ?', (code, ticket_id)).fetchone()
        if row is None or row['status'] not in ('called', status):
            raise QueueError(409, 'Эта заявка уже изменилась.')
        if row['status'] == 'called':
            self.set_status(db, ticket_id, status)

    def manage(self, code, token, action, ticket_id, organizer=False):
        with self.transaction(write=True) as db:
            lesson = self.teacher_lesson(db, code, token, organizer)
            if action == 'call':
                self.call_next(db, code, ticket_id)
            elif action in ('finish', 'missed'):
                self.finish_ticket(db, code, ticket_id, 'done' if action == 'finish' else 'missed')
            elif action in ('open', 'close'):
                if action == 'open' and lesson['subject_id'] is not None:
                    other = db.execute('''
                        SELECT code FROM lessons WHERE subject_id = ? AND is_open = 1 AND code != ?
                    ''', (lesson['subject_id'], code)).fetchone()
                    if other is not None:
                        raise QueueError(409, 'У предмета уже есть открытая очередь.')
                db.execute('UPDATE lessons SET is_open = ? WHERE code = ?', (action == 'open', code))
                lesson = self.lesson(db, code)
            else:
                raise QueueError(400, 'Неизвестное действие.')
            return self.teacher_state(db, lesson)
