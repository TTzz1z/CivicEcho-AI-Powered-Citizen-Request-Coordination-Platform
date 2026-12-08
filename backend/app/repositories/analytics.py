from datetime import date, datetime, time, timezone
from zoneinfo import ZoneInfo

from sqlalchemy import and_, case, func, select
from sqlalchemy.orm import Session, joinedload

from ..config import get_settings
from ..models import (
    AppealModel, CategoryModel, DepartmentModel, InitiativeModel, TicketModel, TicketRoundModel,
)
from ..sla import active_deadline_matches, working_calendar_warnings, historical_completed_late, sla_filter
from ..ticket_queues import dissatisfied_followup_condition, returned_queue_condition


def initiative_stage():
    """Use the same review deadline for dashboard counts and the filtered ledger."""
    awaiting = InitiativeModel.status == "awaiting_review"
    return case(
        (and_(awaiting, InitiativeModel.review_due_at <= func.now()), "review_due"),
        (awaiting, "observing"),
        else_=InitiativeModel.status,
    ).label("initiative_stage")


class AnalyticsRepository:
    def __init__(self, db: Session):
        self.db = db

    def counts_by(self, column):
        return [(str(name), int(value)) for name, value in self.db.execute(
            select(column, func.count(TicketModel.id)).group_by(column)
        ).all()]

    def intervention_counts(self):
        def count_where(condition):
            return int(self.db.scalar(select(func.count()).select_from(TicketModel).where(condition)) or 0)
        pending_appeals = int(self.db.scalar(select(func.count()).select_from(AppealModel).where(
            AppealModel.status == "submitted"
        )) or 0)
        return {
            "awaiting_summary": count_where(TicketModel.collaboration_status == "awaiting_summary"),
            "awaiting_review": count_where(TicketModel.collaboration_status == "awaiting_review"),
            "returned": count_where(returned_queue_condition()),
            "awaiting_citizen": count_where(TicketModel.collaboration_status == "awaiting_citizen"),
            "dissatisfied_followup": count_where(dissatisfied_followup_condition()),
            "pending_appeals": pending_appeals,
        }

    def initiative_counts(self):
        rows = self.db.execute(select(initiative_stage(), func.count())
                               .select_from(InitiativeModel).group_by("initiative_stage"))
        return dict(rows.all())

    def department_counts(self):
        rows = self.db.execute(
            select(DepartmentModel.name, func.count(TicketModel.id))
            .join(TicketModel, TicketModel.assigned_department_id == DepartmentModel.id)
            .group_by(DepartmentModel.id, DepartmentModel.name)
            .order_by(func.count(TicketModel.id).desc())
        ).all()
        return [(name, int(value)) for name, value in rows]

    def daily_intake(self, start: date, stop: date, timezone_name: str):
        zone = ZoneInfo(timezone_name)
        day = func.date(func.timezone(timezone_name, TicketModel.created_at))
        rows = self.db.execute(
            select(day, func.count(TicketModel.id))
            .where(
                TicketModel.created_at >= datetime.combine(start, time.min, tzinfo=zone),
                TicketModel.created_at < datetime.combine(stop, time.min, tzinfo=zone),
            )
            .group_by(day)
        ).all()
        return {key: int(value) for key, value in rows}

    def recent(self, limit=8):
        return list(self.db.scalars(
            select(TicketModel).options(
                joinedload(TicketModel.department),
                joinedload(TicketModel.creator),
                joinedload(TicketModel.assignee),
                joinedload(TicketModel.current_round).joinedload(TicketRoundModel.calendar),
                joinedload(TicketModel.current_round).joinedload(TicketRoundModel.accept_calendar),
                joinedload(TicketModel.category).joinedload(CategoryModel.parent).joinedload(CategoryModel.parent),
            ).order_by(TicketModel.created_at.desc()).limit(limit)
        ).all())

    def sla_summary(self):
        now = datetime.now(timezone.utc)
        hours = get_settings().worker_due_soon_hours
        working_warnings = working_calendar_warnings(self.db, now, hours)
        soon, overdue = self.db.execute(select(
            func.count().filter(sla_filter("due_soon", now, hours, working_warnings)),
            func.count().filter(sla_filter("overdue", now, hours)),
        ).select_from(TicketModel)).one()
        avg_accept = self.db.scalar(select(func.avg(func.extract("epoch", TicketModel.accepted_at - TicketModel.created_at) / 60)).where(
            TicketModel.accepted_at.is_not(None)
        ))
        avg_resolve = self.db.scalar(select(func.avg(func.extract("epoch", TicketModel.resolved_at - TicketModel.accepted_at) / 60)).where(
            TicketModel.resolved_at.is_not(None), TicketModel.accepted_at.is_not(None)
        ))
        return (
            soon, overdue,
            round(float(avg_accept), 1) if avg_accept is not None else None,
            round(float(avg_resolve), 1) if avg_resolve is not None else None,
        )

    def sla_history(self):
        now = func.now()
        hours = get_settings().worker_due_soon_hours
        paused, completed_late = self.db.execute(select(
            func.count().filter(sla_filter("paused", now, hours)),
            func.count().filter(historical_completed_late()),
        ).select_from(TicketModel)).one()
        return {"paused": paused, "completed_late": completed_late}

    def department_sla(self):
        active_overdue = sla_filter("overdue", func.now(), get_settings().worker_due_soon_hours)
        rows = self.db.execute(
            select(DepartmentModel.name, func.count(TicketModel.id), func.count().filter(active_overdue), DepartmentModel.id)
            .join(TicketModel, TicketModel.assigned_department_id == DepartmentModel.id)
            .where(active_deadline_matches(lambda deadline: deadline.is_not(None)))
            .group_by(DepartmentModel.id, DepartmentModel.name)
            .order_by(DepartmentModel.name)
        ).all()
        return [(name, int(total), int(overdue), department_id) for name, total, overdue, department_id in rows]
