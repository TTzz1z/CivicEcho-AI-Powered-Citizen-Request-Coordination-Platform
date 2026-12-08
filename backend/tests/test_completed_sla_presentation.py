from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from app.sla import ticket_sla


def _ticket(**overrides):
    resolved = datetime(2026, 11, 19, 2, 56, tzinfo=timezone.utc)
    base = dict(
        status="resolved",
        resolved_at=resolved,
        closed_at=None,
        accept_due_at=resolved - timedelta(hours=2),
        resolve_due_at=resolved + timedelta(hours=1),
        sla_paused_at=None,
    )
    base.update(overrides)
    return SimpleNamespace(**base)


def test_on_time_completion_is_not_a_live_countdown():
    ticket = _ticket()
    later = ticket.resolved_at + timedelta(days=19)
    remaining, state, late = ticket_sla(ticket, later, 4)
    assert state == "completed_on_time"
    assert remaining is None
    assert late is False


def test_late_completion_stays_distinct():
    ticket = _ticket(resolved_at=datetime(2026, 11, 19, 5, tzinfo=timezone.utc))
    remaining, state, late = ticket_sla(ticket, ticket.resolved_at + timedelta(days=1), 4)
    assert state == "completed_late"
    assert late is True
    assert remaining is not None and remaining < 0
