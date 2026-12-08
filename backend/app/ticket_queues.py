"""Shared queue predicates so dashboard counts and ticket lists stay aligned."""
from sqlalchemy import and_, func, or_, select

from .models import AppealModel, FollowUpTaskModel, TicketFeedbackModel, TicketModel, WorkOrderHistoryModel, WorkOrderModel


def reviewer_return_condition():
    return and_(
        WorkOrderModel.status == "processing",
        WorkOrderModel.task_type == "primary",
        WorkOrderModel.history.any(and_(
            WorkOrderHistoryModel.action == "return_to_department",
            WorkOrderHistoryModel.created_at >= func.coalesce(WorkOrderModel.accepted_at, WorkOrderModel.created_at),
        )),
    )


def returned_queue_condition():
    return or_(
        and_(
            TicketModel.collaboration_status == "awaiting_dispatch",
            TicketModel.work_orders.any(WorkOrderModel.status == "returned"),
        ),
        and_(
            TicketModel.collaboration_status == "in_progress",
            TicketModel.work_orders.any(reviewer_return_condition()),
        ),
    )


def dissatisfied_followup_condition():
    """Resolved tickets with dissatisfaction still to be followed up this round."""
    latest_rating = (
        select(TicketFeedbackModel.rating)
        .where(
            TicketFeedbackModel.ticket_id == TicketModel.ticket_id,
            or_(TicketModel.resolved_at.is_(None), TicketFeedbackModel.created_at >= TicketModel.resolved_at),
        )
        .order_by(TicketFeedbackModel.created_at.desc(), TicketFeedbackModel.id.desc())
        .limit(1)
        .correlate(TicketModel)
        .scalar_subquery()
    )
    return and_(
        TicketModel.status == "resolved",
        latest_rating == "dissatisfied",
        ~TicketModel.appeals.any(AppealModel.status == "submitted"),
        ~TicketModel.follow_up_tasks.any(and_(
            FollowUpTaskModel.handling_round == TicketModel.handling_round,
            FollowUpTaskModel.status.in_(("completed", "cancelled")),
        )),
    )


def actionable_queue_condition():
    """Handoffs a person can move today, ahead of historical overdue tickets."""
    return or_(
        TicketModel.collaboration_status.in_((
            "awaiting_summary", "awaiting_review", "awaiting_dispatch", "awaiting_citizen",
        )),
        returned_queue_condition(),
    )
