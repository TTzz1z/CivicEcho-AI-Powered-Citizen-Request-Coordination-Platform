"""Shared SLA states and deadline predicates for ticket read and worker paths."""
from datetime import timedelta

from sqlalchemy import and_, exists, func, or_, select

from .models import TicketModel, TicketRoundModel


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


def sla_filter(state, now, due_soon_hours):
    if state == "not_applicable":
        return TicketModel.status == "rejected"
    if state == "completed_late":
        return and_(TicketModel.status.in_(COMPLETED_STATUSES),
                    func.coalesce(TicketModel.resolved_at, TicketModel.closed_at) > TicketModel.resolve_due_at)
    is_open = TicketModel.status.in_(OPEN_STATUSES)
    counting = TicketModel.sla_paused_at.is_(None)
    threshold = now + timedelta(hours=due_soon_hours)
    if state == "paused":
        return and_(is_open, ~counting)
    if state == "overdue":
        return and_(counting, active_deadline_matches(lambda deadline: deadline < now))
    if state == "due_soon":
        return and_(counting, active_deadline_matches(lambda deadline: deadline.between(now, threshold)))
    completed_late = sla_filter("completed_late", now, due_soon_hours)
    return or_(and_(TicketModel.status.in_(COMPLETED_STATUSES), ~func.coalesce(completed_late, False)), and_(counting, active_deadline_matches(
        lambda deadline: or_(deadline.is_(None), deadline > threshold),
    )))


def historical_completed_late():
    """Count tickets, not rounds; use current fields for legacy tickets without snapshots."""
    late_round = exists(select(1).where(
        TicketRoundModel.ticket_id == TicketModel.ticket_id,
        TicketRoundModel.final_status.in_(COMPLETED_STATUSES),
        TicketRoundModel.finished_at > TicketRoundModel.resolve_due_at,
    ))
    return or_(late_round, sla_filter("completed_late", None, 0))


def ticket_sla(ticket, now, due_soon_hours):
    if ticket.status == "rejected":
        return None, "not_applicable", False
    deadline = active_deadline(ticket)
    completed_at = (ticket.resolved_at or ticket.closed_at) if ticket.status in COMPLETED_STATUSES else None
    paused = ticket.status in OPEN_STATUSES and ticket.sla_paused_at is not None
    comparison = completed_at or (ticket.sla_paused_at if paused else now)
    remaining = int((deadline - comparison).total_seconds()) if deadline else None
    late = bool(completed_at and deadline and completed_at > deadline)
    if paused:
        state = "paused"
    elif late:
        state = "completed_late"
    elif ticket.status not in OPEN_STATUSES or deadline is None:
        state = "on_track"
    elif deadline < now:
        state = "overdue"
    elif deadline <= now + timedelta(hours=due_soon_hours):
        state = "due_soon"
    else:
        state = "on_track"
    return remaining, state, late
