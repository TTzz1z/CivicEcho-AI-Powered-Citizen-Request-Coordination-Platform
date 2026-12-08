"""Shared SLA states and deadline predicates for ticket read and worker paths."""
from datetime import timedelta

from sqlalchemy import BigInteger, and_, any_, bindparam, case, exists, func, or_, select
from sqlalchemy.dialects.postgresql import ARRAY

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


def working_calendar_warnings(db, now, due_soon_hours):
    """Use the immutable calendar for open tickets whose deadline still lies ahead."""
    active_calendar_id = case(
        (TicketModel.status == "pending", TicketRoundModel.accept_calendar_id),
        else_=TicketRoundModel.calendar_id,
    )
    rows = db.execute(
        select(TicketModel.id, TicketModel.status, TicketModel.created_at, TicketModel.accepted_at,
               TicketModel.accept_due_at, TicketModel.resolve_due_at, SlaCalendarModel)
        .join(TicketRoundModel, and_(
            TicketRoundModel.ticket_id == TicketModel.ticket_id,
            TicketRoundModel.number == func.coalesce(TicketModel.handling_round, 1),
        ))
        .join(SlaCalendarModel, SlaCalendarModel.id == active_calendar_id)
        .where(SlaCalendarModel.mode == "working", TicketModel.sla_paused_at.is_(None),
               active_deadline_matches(lambda deadline: deadline >= now))
    )
    working, due_soon = [], []
    for row in rows:
        working.append(row.id)
        if _is_due_soon(row, now, due_soon_hours, row.SlaCalendarModel):
            due_soon.append(row.id)
    return working, due_soon


def sla_filter(state, now, due_soon_hours, working_warnings=None):
    if state == "not_applicable":
        return TicketModel.status == "rejected"
    if state in {"completed_late", "completed_on_time"}:
        finished = func.coalesce(TicketModel.resolved_at, TicketModel.closed_at)
        late = func.coalesce(finished > TicketModel.resolve_due_at, False)
        return and_(TicketModel.status.in_(COMPLETED_STATUSES), late if state == "completed_late" else ~late)

    is_open = TicketModel.status.in_(OPEN_STATUSES)
    counting = TicketModel.sla_paused_at.is_(None)
    if state == "paused":
        return and_(is_open, ~counting)
    if state == "overdue":
        return and_(counting, active_deadline_matches(lambda deadline: deadline < now))

    deadline = case((TicketModel.status == "pending", TicketModel.accept_due_at),
                    else_=TicketModel.resolve_due_at)
    start = case((TicketModel.status == "pending", TicketModel.created_at),
                 else_=func.coalesce(TicketModel.accepted_at, TicketModel.created_at))
    continuous_limit = case(
        (deadline > start, func.greatest((deadline - start) / 4, timedelta(seconds=1))),
        else_=timedelta(hours=due_soon_hours),
    )
    warning = deadline - now <= continuous_limit
    if working_warnings:
        working, due_soon = working_warnings
        if working:
            # Array binds keep the statement bounded even with many active tickets.
            warning = case(
                (TicketModel.id == any_(bindparam("working_sla_ids", working, type_=ARRAY(BigInteger))),
                 TicketModel.id == any_(bindparam("warning_sla_ids", due_soon, type_=ARRAY(BigInteger)))),
                else_=warning,
            )

    active = and_(is_open, counting, deadline >= now)
    if state == "due_soon":
        return and_(active, warning)
    return and_(is_open, counting, or_(deadline.is_(None), and_(active, ~warning)))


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
    elif _is_due_soon(ticket, now, due_soon_hours, calendar):
        state = "due_soon"
    else:
        state = "on_track"
    return remaining, state, late


def _is_due_soon(ticket, now, due_soon_hours, calendar):
    from .services.ticket_rounds import service_seconds

    start = getattr(ticket, "created_at", None)
    if ticket.status != "pending":
        start = getattr(ticket, "accepted_at", None) or start
    deadline = active_deadline(ticket)
    budget = service_seconds(start, deadline, calendar) if start else 0
    # The last quarter of the budget, with a fixed window for older records
    # without a usable starting point.
    limit = max(budget / 4, 1) if budget > 0 else due_soon_hours * 3600
    return service_seconds(now, deadline, calendar) <= limit
