from datetime import datetime, timedelta, timezone
import csv
import io
from types import SimpleNamespace
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.database import SessionLocal
from app.main import app
from app.models import TicketModel, TicketRoundModel, UserModel
from app.security import create_access_token
from app.sla import historical_completed_late, sla_filter, ticket_sla


NOW = datetime(2026, 1, 1, 12, tzinfo=timezone.utc)


def ticket(status, due, resolved=None, paused=None):
    return SimpleNamespace(status=status, accept_due_at=due, resolve_due_at=due,
                           resolved_at=resolved, closed_at=None, sla_paused_at=paused)


def test_current_status_is_exclusive_and_uses_completion_time():
    due = NOW - timedelta(hours=1)
    assert ticket_sla(ticket('resolved', due, due + timedelta(minutes=5)), NOW, 2) == (-300, 'completed_late', True)
    assert ticket_sla(ticket('resolved', due, due), NOW, 2) == (None, 'completed_on_time', False)
    assert ticket_sla(ticket('processing', due), NOW, 2)[1] == 'overdue'
    assert ticket_sla(ticket('processing', due, paused=NOW), NOW, 2)[1] == 'paused'
    assert ticket_sla(ticket('rejected', due), NOW, 2) == (None, 'not_applicable', False)


def test_sql_states_and_historical_count_cover_reopening_and_legacy():
    prefix = uuid4().hex[:8] + "-"
    due = NOW - timedelta(hours=1)
    late = due + timedelta(minutes=5)
    with SessionLocal() as db:
        rows = [
            ('late', 'resolved', due, late),
            ('reopened', 'processing', NOW + timedelta(hours=4), None),
            ('current_overdue', 'processing', due, None),
            ('rejected', 'rejected', due, None),
            ('on_time', 'closed', due, due),
            ('legacy', 'closed', due, late),
        ]
        for key, status, deadline, resolved in rows:
            db.add(TicketModel(ticket_id=prefix + key, idempotency_key=uuid4().hex,
                               request_type="投诉", description="SLA 历史", location="测试地点",
                               status=status, resolve_due_at=deadline, resolved_at=resolved,
                               created_at=NOW - timedelta(hours=2)))
        db.flush()
        # Two late rounds still represent one ticket; rejected rounds never count.
        for key, number, final in [('reopened', 1, 'resolved'), ('reopened', 2, 'resolved'), ('rejected', 1, 'rejected')]:
            db.add(TicketRoundModel(ticket_id=prefix + key, number=number, started_at=NOW - timedelta(hours=2),
                                    final_status=final, finished_at=late, resolve_due_at=due))
        db.flush()
        scoped = TicketModel.ticket_id.startswith(prefix)

        def ids(state):
            rows = db.scalars(select(TicketModel.ticket_id).where(scoped, sla_filter(state, NOW, 2)))
            return {row.removeprefix(prefix) for row in rows}

        assert ids('completed_late') == {'late', 'legacy'}
        assert ids('completed_on_time') == {'on_time'}
        assert ids('on_track') == {'reopened'}
        assert ids('overdue') == {'current_overdue'}
        assert ids('not_applicable') == {'rejected'}
        assert db.scalar(select(func.count()).select_from(TicketModel).where(scoped, historical_completed_late())) == 3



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
