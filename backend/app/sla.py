"""Shared SLA states and deadline predicates for ticket read and worker paths."""
from datetime import timedelta

from sqlalchemy import and_, case, exists, func, or_, select

from .models import SlaCalendarModel, TicketModel, TicketRoundModel


OPEN_STATUSES = ("pending", "accepted", "assigned", "processing")
COMPLETED_STATUSES = ("resolved", "closed")


def active_deadline(ticket):
    return ticket.accept_due_at if ticket.status == "pending" else ticket.resolve_due_at


def active_deadline_matches(predicate):
    # Keep each branch sargable against the corresponding deadline index.
    return or_(
        and_(TicketModel.status == "pending", predicate(TicketModel.accept_due_at)),
        and_(TicketModel.status.in_(OPEN_STATUSES[1:]), predicate(TicketModel.resolve_due_at)),
    )


def calendar_thresholds(db, now, due_soon_hours):
    """Calculate each immutable working-calendar threshold once per query."""
    from .services.ticket_rounds import add_service_time, _intervals
    active_calendar = case((TicketModel.status == "pending", TicketRoundModel.accept_calendar_id),
                           else_=TicketRoundModel.calendar_id)
    used = (select(active_calendar).join(TicketModel, and_(
        TicketRoundModel.ticket_id == TicketModel.ticket_id,
        TicketRoundModel.number == func.coalesce(TicketModel.handling_round, 1),
    )).where(TicketModel.status.in_(OPEN_STATUSES)))
    calendars = db.scalars(select(SlaCalendarModel).where(
        SlaCalendarModel.mode == "working", SlaCalendarModel.id.in_(used),
    )).all()
    thresholds = {}
    for calendar in calendars:
        boundary = add_service_time(now, timedelta(hours=due_soon_hours), calendar)
        # Include non-working gaps after an exact boundary: no service time
        # elapses until the next interval starts.
        thresholds[calendar.id] = next(_intervals(calendar, boundary))[0]
    return thresholds


def sla_filter(state, now, due_soon_hours, thresholds=None):
    if state == "not_applicable":
        return TicketModel.status == "rejected"
    if state == "completed_late":
        return and_(TicketModel.status.in_(COMPLETED_STATUSES),
                    func.coalesce(TicketModel.resolved_at, TicketModel.closed_at) > TicketModel.resolve_due_at)
    is_open = TicketModel.status.in_(OPEN_STATUSES)
    counting = TicketModel.sla_paused_at.is_(None)
    threshold = now + timedelta(hours=due_soon_hours)
    if thresholds:
        calendar_id = case((TicketModel.status == "pending", TicketRoundModel.accept_calendar_id),
                           else_=TicketRoundModel.calendar_id)
        round_calendar = (select(calendar_id).where(
            TicketRoundModel.ticket_id == TicketModel.ticket_id,
            TicketRoundModel.number == func.coalesce(TicketModel.handling_round, 1),
        ).correlate(TicketModel).scalar_subquery())
        threshold = case(*[(round_calendar == key, value) for key, value in thresholds.items()], else_=threshold)
    if state == "paused":
        return and_(is_open, ~counting)
    if state == "overdue":
        return and_(counting, active_deadline_matches(lambda deadline: deadline < now))
    if state == "due_soon":
        fixed = and_(counting, active_deadline_matches(lambda deadline: deadline.between(now, threshold)))
        # Last quarter of a known budget. Unknown budgets keep the fixed window
        # so older rows and tests without a start time stay comparable.
        pending_start = TicketModel.created_at
        resolve_start = func.coalesce(TicketModel.accepted_at, TicketModel.created_at)
        pending_known = and_(
            TicketModel.status == "pending",
            pending_start.is_not(None),
            TicketModel.accept_due_at.is_not(None),
            TicketModel.accept_due_at >= now,
            TicketModel.accept_due_at - now <= (TicketModel.accept_due_at - pending_start) / 4,
        )
        resolve_known = and_(
            TicketModel.status.in_(OPEN_STATUSES[1:]),
            resolve_start.is_not(None),
            TicketModel.resolve_due_at.is_not(None),
            TicketModel.resolve_due_at >= now,
            TicketModel.resolve_due_at - now <= (TicketModel.resolve_due_at - resolve_start) / 4,
        )
        unknown = and_(fixed, or_(
            and_(TicketModel.status == "pending", pending_start.is_(None)),
            and_(TicketModel.status != "pending", TicketModel.accepted_at.is_(None), TicketModel.created_at.is_(None)),
        ))
        return and_(counting, or_(pending_known, resolve_known, unknown))
    if state == "completed_on_time":
        finished = func.coalesce(TicketModel.resolved_at, TicketModel.closed_at)
        return and_(
            TicketModel.status.in_(COMPLETED_STATUSES),
            or_(TicketModel.resolve_due_at.is_(None), finished <= TicketModel.resolve_due_at),
        )
    legacy_on_track = and_(counting, active_deadline_matches(
        lambda deadline: or_(deadline.is_(None), deadline > threshold),
    ), or_(
        and_(TicketModel.status == "pending", TicketModel.created_at.is_(None)),
        and_(TicketModel.status != "pending", TicketModel.accepted_at.is_(None), TicketModel.created_at.is_(None)),
    ))
    known_on_track = and_(counting, or_(
        and_(
            TicketModel.status == "pending",
            TicketModel.created_at.is_not(None),
            TicketModel.accept_due_at.is_not(None),
            TicketModel.accept_due_at > now,
            TicketModel.accept_due_at - now > (TicketModel.accept_due_at - TicketModel.created_at) / 4,
        ),
        and_(
            TicketModel.status.in_(OPEN_STATUSES[1:]),
            func.coalesce(TicketModel.accepted_at, TicketModel.created_at).is_not(None),
            TicketModel.resolve_due_at.is_not(None),
            TicketModel.resolve_due_at > now,
            TicketModel.resolve_due_at - now > (
                TicketModel.resolve_due_at - func.coalesce(TicketModel.accepted_at, TicketModel.created_at)
            ) / 4,
        ),
    ))
    return or_(known_on_track, legacy_on_track)


def historical_completed_late():
    """Count tickets, not rounds; use current fields for legacy tickets without snapshots."""
    late_round = exists(select(1).where(
        TicketRoundModel.ticket_id == TicketModel.ticket_id,
        TicketRoundModel.final_status.in_(COMPLETED_STATUSES),
        TicketRoundModel.finished_at > TicketRoundModel.resolve_due_at,
    ))
    return or_(late_round, sla_filter("completed_late", None, 0))


def ticket_sla(ticket, now, due_soon_hours, calendar=None):
    from .services.ticket_rounds import service_seconds
    if ticket.status == "rejected":
        return None, "not_applicable", False
    deadline = active_deadline(ticket)
    completed_at = (ticket.resolved_at or ticket.closed_at) if ticket.status in COMPLETED_STATUSES else None
    paused = ticket.status in OPEN_STATUSES and ticket.sla_paused_at is not None
    comparison = completed_at or (ticket.sla_paused_at if paused else now)
    remaining = int(service_seconds(comparison, deadline, calendar)) if deadline else None
    late = bool(completed_at and deadline and completed_at > deadline)
    if paused:
        state = "paused"
    elif late:
        state = "completed_late"
    elif ticket.status in COMPLETED_STATUSES:
        # The leftover time at completion is not a live countdown.
        state = "completed_on_time"
        remaining = None
    elif deadline is None:
        state = "on_track"
    elif deadline < now:
        state = "overdue"
    elif remaining is not None and remaining <= _due_soon_limit(ticket, deadline, calendar, due_soon_hours):
        state = "due_soon"
    else:
        state = "on_track"
    return remaining, state, late


def _due_soon_limit(ticket, deadline, calendar, due_soon_hours):
    """Warn in the last quarter of the current budget.

    A fixed window longer than the budget marks a brand-new ticket as due
    immediately. When the budget cannot be derived, keep the configured window.
    """
    from .services.ticket_rounds import service_seconds
    if ticket.status == "pending":
        start = getattr(ticket, "created_at", None)
    else:
        start = getattr(ticket, "accepted_at", None) or getattr(ticket, "created_at", None)
    if start and deadline:
        budget = int(service_seconds(start, deadline, calendar))
        if budget > 0:
            return max(budget // 4, 1)
    return due_soon_hours * 3600
