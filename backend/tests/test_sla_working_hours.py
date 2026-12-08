from datetime import datetime, timedelta, timezone
from uuid import uuid4
from types import SimpleNamespace

from sqlalchemy import select
from sqlalchemy.orm import Session

from app import worker
from app.database import engine
from app.models import (
    DepartmentModel, NotificationOutboxModel, SlaCalendarModel, TicketModel, TicketRoundModel, UserModel,
)
from app.repositories.aftercare import AftercareRepository
from app.services.ticket_rounds import add_service_time, service_seconds
from app.sla import sla_filter, ticket_sla, working_calendar_warnings


def test_working_hours_weekend_holiday_and_continuous():
    friday = datetime.fromisoformat('2026-11-27T16:00:00+08:00')
    monday = datetime.fromisoformat('2026-11-30T12:00:00+08:00')
    calendar = SimpleNamespace(timezone='Asia/Shanghai', mode='working',
                               weekly={str(n): [[540, 1020]] for n in range(5)}, overrides={})
    ticket = SimpleNamespace(status='processing', accept_due_at=None, resolve_due_at=monday,
                             resolved_at=None, closed_at=None, sla_paused_at=None)
    assert service_seconds(friday, monday, calendar) == 4 * 3600
    assert ticket_sla(ticket, friday, 4, calendar)[:2] == (4 * 3600, 'due_soon')
    assert ticket_sla(ticket, friday, 4)[:2] == (68 * 3600, 'on_track')
    assert add_service_time(friday, timedelta(hours=4), calendar) == monday
    calendar.overrides = {'2026-11-30': []}
    tuesday = datetime.fromisoformat('2026-12-01T12:00:00+08:00')
    assert add_service_time(friday, timedelta(hours=4), calendar) == tuesday
    assert service_seconds(friday, tuesday, calendar) == 4 * 3600
    assert service_seconds(tuesday, friday, calendar) == -4 * 3600



def test_working_day_warning_matches_list_and_worker_for_both_clocks(monkeypatch):
    started = datetime(2026, 12, 7, 9, tzinfo=timezone.utc)
    now = datetime(2026, 12, 7, 16, tzinfo=timezone.utc)
    deadline = datetime(2026, 12, 8, 10, tzinfo=timezone.utc)
    marker = uuid4().hex[:8]

    class FrozenClock(datetime):
        @classmethod
        def now(cls, tz=None):
            return now.astimezone(tz) if tz is not None else now.replace(tzinfo=None)

    monkeypatch.setattr(worker, "datetime", FrozenClock)

    with engine.connect() as connection, connection.begin(), Session(bind=connection, join_transaction_mode="create_savepoint") as db:
        dept = DepartmentModel(code=marker, name=f"时限测试部门 {marker}")
        calendar = SlaCalendarModel(timezone="UTC", mode="working",
                                    weekly={str(d): [[540, 1020]] for d in range(5)}, overrides={})
        db.add_all([dept, calendar])
        db.flush()
        staff = UserModel(username=f"staff_{marker}", display_name="承办人", password_hash="unused",
                          role="department_staff", department_id=dept.id)
        db.add(staff)
        db.flush()

        def add_ticket(label, status, working, *, paused=False):
            row = TicketModel(ticket_id=f"SLA-{marker}-{label}", idempotency_key=uuid4().hex,
                              request_type="投诉", description="工作日预警", location="测试路", status=status,
                              created_at=started, accepted_at=started if status != "pending" else None,
                              accept_due_at=deadline if status == "pending" else None,
                              resolve_due_at=deadline if status != "pending" else None,
                              sla_paused_at=now if paused else None)
            if status == "processing":
                row.assignee = staff
                row.department = dept
            db.add(row)
            db.flush()
            if working:
                db.add(TicketRoundModel(ticket_id=row.ticket_id, number=1, started_at=started,
                                        accept_calendar_id=calendar.id if status == "pending" else None,
                                        calendar_id=calendar.id if status != "pending" else None))
            return row

        pending = add_ticket("intake", "pending", True)
        awaiting_dispatch = add_ticket("dispatch", "accepted", True)
        department = add_ticket("dept", "processing", True)
        continuous = add_ticket("continuous", "processing", False)
        add_ticket("paused", "processing", True, paused=True)
        db.flush()

        expected = {pending.ticket_id, awaiting_dispatch.ticket_id, department.ticket_id}
        scoped = TicketModel.ticket_id.startswith(f"SLA-{marker}-")
        warnings = working_calendar_warnings(db, now, 4)
        assert set(db.scalars(select(TicketModel.ticket_id).where(scoped, sla_filter("due_soon", now, 4, warnings)))) == expected
        assert set(db.scalars(select(TicketModel.ticket_id).where(scoped, sla_filter("on_track", now, 4, warnings)))) == {
            continuous.ticket_id,
        }
        assert ticket_sla(pending, now, 4, calendar)[:2] == (7200, "due_soon")
        assert ticket_sla(department, now, 4, calendar)[:2] == (7200, "due_soon")
        assert {row.ticket_id for row in AftercareRepository(db).due_soon_tickets(
            now + timedelta(hours=4), now=now,
        ) if marker in row.ticket_id} == expected
        duty = UserModel(username=f"agent_{marker}", display_name="值班坐席", password_hash="unused", role="agent")
        db.add(duty)
        db.flush()
        monkeypatch.setattr(worker, "_duty_agent_ids", lambda _db: [duty.id])

        worker.scan_due_soon(db)
        worker.scan_due_soon(db)
        notified = list(db.scalars(select(NotificationOutboxModel).where(
            NotificationOutboxModel.ticket_id.startswith(f"SLA-{marker}-"),
            NotificationOutboxModel.event_type == "ticket_due_soon",
        )))
        assert {(item.ticket_id, item.recipient_user_id) for item in notified} == {
            (pending.ticket_id, duty.id), (awaiting_dispatch.ticket_id, duty.id), (department.ticket_id, staff.id),
        }
        assert len(notified) == 3 and all("2 小时 0 分钟" in item.content for item in notified)
        connection.rollback()
