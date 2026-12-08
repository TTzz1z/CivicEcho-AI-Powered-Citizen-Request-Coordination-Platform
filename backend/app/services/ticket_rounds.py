"""Snapshot service promises and public results within the owning transaction."""
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import select

from ..models import SlaCalendarModel, TicketRoundModel


def validate_calendar(timezone_name, mode, weekly, overrides):
    try:
        ZoneInfo(timezone_name)
    except (ValueError, ZoneInfoNotFoundError) as exc:
        raise ValueError("无效时区") from exc
    if mode == "continuous" and (weekly or overrides):
        raise ValueError("连续服务策略无需配置工作时段")
    if mode == "working" and not any(weekly.values()):
        raise ValueError("工作日策略至少需要一个每周工作时段")
    for day in weekly:
        if day not in tuple(str(n) for n in range(7)):
            raise ValueError("星期键须为 0 至 6")
    for day in overrides:
        if date.fromisoformat(day).isoformat() != day:
            raise ValueError("例外日期须为 YYYY-MM-DD")
    for slots in [*weekly.values(), *overrides.values()]:
        previous_end = 0
        for start, end in slots:
            if not previous_end <= start < end <= 1440:
                raise ValueError("每天的时段必须按分钟排序、不重叠，且处于 0 到 1440 分钟内")
            previous_end = end


def _intervals(calendar, start, stop=None):
    zone = ZoneInfo(calendar.timezone)
    current = start.astimezone(zone).date()
    last = stop.astimezone(zone).date() if stop else None
    while last is None or current <= last:
        slots = calendar.overrides.get(current.isoformat(), calendar.weekly.get(str(current.weekday()), []))
        midnight = datetime.combine(current, time.min, tzinfo=zone)
        for left, right in slots:
            left_at = max(start, (midnight + timedelta(minutes=left)).astimezone(timezone.utc))
            end_at = (midnight + timedelta(minutes=right)).astimezone(timezone.utc)
            right_at = min(stop, end_at) if stop else end_at
            if left_at < right_at:
                yield left_at, right_at
        current += timedelta(days=1)


def service_day(calendar) -> timedelta:
    """Length of one working day on this calendar, used for summary reminders."""
    if calendar is None or getattr(calendar, "mode", None) != "working":
        return timedelta(hours=24)
    weekly = getattr(calendar, "weekly", None) or {}
    spans = [sum(end - start for start, end in slots) for slots in weekly.values() if slots]
    minutes = max(spans) if spans else 8 * 60
    return timedelta(minutes=max(minutes, 1))


def add_service_time(start, duration, calendar=None):
    if calendar is None or calendar.mode == "continuous" or duration <= timedelta():
        return start + duration
    seconds = duration.total_seconds()
    for left, right in _intervals(calendar, start):
        available = (right - left).total_seconds()
        if seconds <= available:
            return left + timedelta(seconds=seconds)
        seconds -= available
    raise RuntimeError("calendar has no available service time")


def latest_calendar(db):
    return db.scalar(select(SlaCalendarModel).order_by(SlaCalendarModel.id.desc()).limit(1)) if db is not None else None


def get_round(db, ticket):
    return db.get(TicketRoundModel, (ticket.ticket_id, ticket.handling_round or 1)) if db is not None else None


def round_calendar(db, ticket):
    record = get_round(db, ticket)
    return db.get(SlaCalendarModel, record.calendar_id) if record and record.calendar_id else None


def save_round(db, ticket, *, start=None, calendar=None, original_deadline=False):
    if db is None:
        return None
    record = get_round(db, ticket)
    if record is None:
        record = TicketRoundModel(
            ticket_id=ticket.ticket_id, number=ticket.handling_round or 1,
            started_at=start or ticket.accepted_at or ticket.created_at,
            accept_calendar_id=calendar.id if calendar and not original_deadline else None,
            pauses=[], legacy=start is None,
        )
        db.add(record)
    if start is not None:
        record.started_at = start
    ending = ticket.status in {"resolved", "closed", "rejected"}
    if ending and record.finished_at is None and ticket.sla_paused_at:
        stopped_at = ticket.resolved_at or ticket.closed_at or datetime.now(timezone.utc)
        schedule = db.get(SlaCalendarModel, record.calendar_id) if record.calendar_id else None
        if ticket.status != "rejected":
            ticket.resolve_due_at = resume_deadline(ticket, stopped_at, schedule)
        ticket.total_paused_seconds = (ticket.total_paused_seconds or 0) + max(
            0, int((stopped_at - ticket.sla_paused_at).total_seconds()),
        )
        pauses = record.pauses
        if not pauses or pauses[-1]["end"] is not None:
            record.pauses = [*pauses, {"start": ticket.sla_paused_at.isoformat(), "end": stopped_at.isoformat()}]
        ticket.sla_paused_at = None
        ticket.sla_pause_reason = None
    record.accept_due_at = ticket.accept_due_at
    record.resolve_due_at = ticket.resolve_due_at
    if original_deadline:
        record.initial_resolve_due_at = ticket.resolve_due_at
        record.calendar_id = calendar.id if calendar else None
    if ending:
        record.finished_at = record.finished_at or ticket.resolved_at or ticket.closed_at or datetime.now(timezone.utc)
        record.final_status = ticket.status
        if ticket.status != "rejected":
            reply = dict(record.reply or {})
            reply.update(
                public_reply=ticket.public_reply, resolution_summary=ticket.resolution_summary,
                resolution_measures=ticket.resolution_measures, resolution_outcome=ticket.resolution_outcome,
            )
            record.reply = reply
        if record.pauses and record.pauses[-1]["end"] is None:
            record.pauses = [*record.pauses[:-1], {**record.pauses[-1], "end": record.finished_at.isoformat()}]
    return record


def service_seconds(start, stop, calendar=None):
    """Signed service time between two instants, using the round snapshot."""
    if calendar is None or calendar.mode == "continuous":
        return (stop - start).total_seconds()
    if stop < start:
        return -service_seconds(stop, start, calendar)
    return sum((end - begin).total_seconds() for begin, end in _intervals(calendar, start, stop))


def active_round_calendar(db, ticket):
    if "current_round" in ticket.__dict__:
        record = ticket.__dict__["current_round"]
        if record is None:
            return None
        return record.accept_calendar if ticket.status == "pending" else record.calendar
    record = get_round(db, ticket)
    calendar_id = (record.accept_calendar_id if ticket.status == "pending" else record.calendar_id) if record else None
    return db.get(SlaCalendarModel, calendar_id) if calendar_id else None


def resume_deadline(ticket, now, calendar):
    start = ticket.sla_paused_at
    deadline = ticket.resolve_due_at
    if deadline is None or deadline < start:
        return deadline
    remaining = (deadline - start) if calendar is None or calendar.mode == "continuous" else sum(
        (end - begin for begin, end in _intervals(calendar, start, deadline)), timedelta(),
    )
    return add_service_time(now, remaining, calendar)
