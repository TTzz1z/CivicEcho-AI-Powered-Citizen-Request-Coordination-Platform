from datetime import datetime, timedelta, timezone
import csv
import io
from types import SimpleNamespace
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, select, text

from app.database import SessionLocal
from app.main import app
from app.models import TicketModel, UserModel
from app.security import create_access_token
from app.sla import historical_completed_late, sla_filter, ticket_sla


NOW = datetime(2026, 1, 1, 12, tzinfo=timezone.utc)


def ticket(status, due, resolved=None, paused=None):
    return SimpleNamespace(status=status, accept_due_at=due, resolve_due_at=due,
                           resolved_at=resolved, closed_at=None, sla_paused_at=paused)


def test_current_status_is_exclusive_and_uses_completion_time():
    due = NOW - timedelta(hours=1)
    assert ticket_sla(ticket('resolved', due, due + timedelta(minutes=5)), NOW, 2) == (-300, 'completed_late', True)
    assert ticket_sla(ticket('resolved', due, due), NOW, 2) == (0, 'on_track', False)
    assert ticket_sla(ticket('processing', due), NOW, 2)[1] == 'overdue'
    assert ticket_sla(ticket('processing', due, paused=NOW), NOW, 2)[1] == 'paused'
    assert ticket_sla(ticket('rejected', due), NOW, 2) == (None, 'not_applicable', False)


def test_sql_states_and_historical_count_cover_reopening_and_legacy():
    engine = create_engine('sqlite://')
    due = NOW - timedelta(hours=1)
    late = due + timedelta(minutes=5)
    with engine.begin() as db:
        db.execute(text('CREATE TABLE tickets (id INTEGER PRIMARY KEY, ticket_id TEXT, status TEXT, accept_due_at DATETIME, resolve_due_at DATETIME, resolved_at DATETIME, closed_at DATETIME, sla_paused_at DATETIME)'))
        db.execute(text('CREATE TABLE ticket_rounds (ticket_id TEXT, number INTEGER, final_status TEXT, finished_at DATETIME, resolve_due_at DATETIME)'))
        rows = [
            (1, 'late', 'resolved', due, late),
            (2, 'reopened', 'processing', NOW + timedelta(hours=4), None),
            (3, 'current_overdue', 'processing', due, None),
            (4, 'rejected', 'rejected', due, None),
            (5, 'on_time', 'closed', due, due),
            (6, 'legacy', 'closed', due, late),
        ]
        for id_, key, status, deadline, resolved in rows:
            db.execute(text('INSERT INTO tickets (id,ticket_id,status,resolve_due_at,resolved_at) VALUES (:id,:key,:status,:due,:resolved)'),
                       dict(id=id_, key=key, status=status, due=deadline, resolved=resolved))
        # Two late rounds still represent one ticket; rejected rounds never count.
        for number in (1, 2):
            db.execute(text('INSERT INTO ticket_rounds VALUES (:key,:number,:status,:finished,:due)'),
                       dict(key='reopened', number=number, status='resolved', finished=late, due=due))
        db.execute(text('INSERT INTO ticket_rounds VALUES (:key,1,:status,:finished,:due)'),
                   dict(key='rejected', status='rejected', finished=late, due=due))
        def ids(state):
            return set(db.scalars(select(TicketModel.ticket_id).where(sla_filter(state, NOW, 2))))
        assert ids('completed_late') == {'late', 'legacy'}
        assert ids('on_track') == {'reopened', 'on_time'}
        assert ids('overdue') == {'current_overdue'}
        assert ids('not_applicable') == {'rejected'}
        assert db.scalar(select(func.count()).select_from(TicketModel).where(historical_completed_late())) == 3


def test_late_completion_api_export_and_appeal_preserve_history():
    """Run against the suite's migrated, isolated PostgreSQL DATABASE_URL."""
    now = datetime.now(timezone.utc)
    ticket_id = f'SLA-{uuid4().hex[:20].upper()}'
    with SessionLocal.begin() as db:
        admin = UserModel(username=f'sla-admin-{uuid4().hex}', password_hash='unused', role='admin', display_name='SLA admin')
        citizen = UserModel(username=f'sla-citizen-{uuid4().hex}', password_hash='unused', role='citizen', display_name='SLA citizen')
        db.add_all([admin, citizen])
        db.flush()
        citizen_id = citizen.id
        admin_token = create_access_token(admin.id, 'admin')
        citizen_token = create_access_token(citizen.id, 'citizen')

    client = TestClient(app)
    admin_headers = {'Authorization': f'Bearer {admin_token}'}
    citizen_headers = {'Authorization': f'Bearer {citizen_token}'}

    def get(path):
        response = client.get(f'/api/v1{path}', headers=admin_headers)
        assert response.status_code == 200, response.text
        return response.json()['data']

    baseline = get('/admin/dashboard')
    with SessionLocal.begin() as db:
        db.add(TicketModel(ticket_id=ticket_id, idempotency_key=uuid4().hex, request_type='投诉',
                           description='SLA 逾期完成回归测试', location='测试地点', status='resolved',
                           creator_user_id=citizen_id, created_at=now-timedelta(hours=2),
                           accepted_at=now-timedelta(hours=1), resolved_at=now,
                           resolve_due_at=now-timedelta(minutes=5)))
    before = get('/admin/dashboard')
    assert before['sla_history']['completed_late'] == baseline['sla_history']['completed_late'] + 1
    assert get(f'/tickets?keyword={ticket_id}&sla_state=on_track')['total'] == 0
    assert get(f'/tickets?keyword={ticket_id}&sla_state=overdue')['total'] == 0
    selected = get(f'/tickets?keyword={ticket_id}&sla_state=completed_late')
    assert selected['total'] == 1
    assert selected['items'][0]['sla_state'] == 'completed_late'
    assert selected['items'][0]['remaining_seconds'] == -300
    csv_response = client.get(f'/api/v1/tickets/export?keyword={ticket_id}', headers=admin_headers)
    assert csv_response.status_code == 200, csv_response.text
    row = list(csv.DictReader(io.StringIO(csv_response.content.decode('utf-8-sig'))))
    assert len(row) == 1 and row[0]['SLA状态'] == 'completed_late' and row[0]['是否超时'] == '是'

    response = client.post(f'/api/v1/tickets/{ticket_id}/appeals', headers=citizen_headers,
                           json={'reason': '首次处理结果仍未解决问题需要重新核查', 'desired_resolution': '请安排现场重新核查'})
    assert response.status_code == 201, response.text
    appeal_id = response.json()['data']['id']
    response = client.post(f'/api/v1/appeals/{appeal_id}/review', headers=admin_headers,
                           json={'decision': 'approved', 'review_comment': '同意重新核查',
                                 'reprocess_instructions': '安排再次现场核查'})
    assert response.status_code == 200, response.text
    assert response.json()['data']['status'] == 'reprocessing'
    after = get('/admin/dashboard')
    assert after['sla_history']['completed_late'] == before['sla_history']['completed_late']
    assert next(m['value'] for m in after['metrics'] if m['key'] == 'overdue') == next(
        m['value'] for m in before['metrics'] if m['key'] == 'overdue')
    assert get(f'/tickets?keyword={ticket_id}&sla_state=completed_late')['total'] == 0
    assert get(f'/tickets?keyword={ticket_id}&sla_state=overdue')['total'] == 0
    reopened = get(f'/tickets?keyword={ticket_id}&sla_state=on_track')
    assert reopened['total'] == 1 and reopened['items'][0]['handling_round'] == 2
