from datetime import datetime, timedelta
from types import SimpleNamespace

from sqlalchemy import create_engine, select, text

from app.models import TicketModel
from app.services.ticket_rounds import add_service_time, service_seconds
from app.sla import calendar_thresholds, sla_filter, ticket_sla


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
    # A non-working interval after an exact threshold is still within four hours.
    calendar.id = 4
    calendar.overrides = {}
    calendar.weekly = {str(n): [[540, 720], [840, 1020]] for n in range(5)}
    class Calendars:
        def scalars(self, _query):
            return SimpleNamespace(all=lambda: [calendar])
    assert calendar_thresholds(Calendars(), friday, 4)[4] == datetime.fromisoformat('2026-11-30T14:00:00+08:00')


def test_sql_uses_the_snapshot_for_each_deadline_and_keeps_continuous_fallback():
    friday = datetime.fromisoformat('2026-11-27T08:00:00+00:00')
    monday = datetime.fromisoformat('2026-11-30T04:00:00+00:00')
    tuesday = datetime.fromisoformat('2026-12-01T04:00:00+00:00')
    engine = create_engine('sqlite://')
    with engine.begin() as db:
        db.execute(text('CREATE TABLE tickets (id INTEGER, ticket_id TEXT, handling_round INTEGER, status TEXT, accept_due_at DATETIME, resolve_due_at DATETIME, sla_paused_at DATETIME, resolved_at DATETIME, closed_at DATETIME, created_at DATETIME, accepted_at DATETIME)'))
        db.execute(text('CREATE TABLE ticket_rounds (ticket_id TEXT, number INTEGER, accept_calendar_id INTEGER, calendar_id INTEGER)'))
        for ident, status, deadline, accept_cal, resolve_cal in [
            (1, 'pending', monday, 1, None), (2, 'processing', tuesday, None, 2),
            (3, 'processing', monday, None, None), (4, 'processing', friday + timedelta(hours=2), None, None),
        ]:
            db.execute(text('INSERT INTO tickets VALUES (:id,:key,1,:status,:accept,:resolve,NULL,NULL,NULL,NULL,NULL)'),
                       dict(id=ident, key=str(ident), status=status, accept=deadline if status == 'pending' else None,
                            resolve=deadline if status != 'pending' else None))
            db.execute(text('INSERT INTO ticket_rounds VALUES (:key,1,:accept,:resolve)'),
                       dict(key=str(ident), accept=accept_cal, resolve=resolve_cal))
        thresholds = {1: monday, 2: tuesday}
        def ids(state):
            return set(db.scalars(select(TicketModel.id).where(sla_filter(state, friday, 4, thresholds))))
        assert ids('due_soon') == {1, 2, 4}
        assert ids('on_track') == {3}
