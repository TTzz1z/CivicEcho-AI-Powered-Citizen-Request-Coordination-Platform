from __future__ import annotations

from datetime import datetime, timedelta, timezone
from threading import RLock

from ..authorization import AuthorizationPolicy, Principal
from ..models import TicketFeedbackModel, TicketModel, TicketStatusHistoryModel
from ..schemas import TicketFilterQuery, TicketQuery
from ..config import get_settings
from ..sla import OPEN_STATUSES, active_deadline, ticket_sla
from .base import CreateResult, PageResult, TicketRepository


class InMemoryTicketRepository(TicketRepository):
    """Thread-safe test/local substitute; never used as production persistence."""

    def __init__(self):
        self._tickets: dict[str, TicketModel] = {}
        self._idempotency: dict[str, str] = {}
        self._sequence = 0
        self._lock = RLock()

    def next_sequence(self) -> int:
        with self._lock:
            self._sequence += 1
            return self._sequence

    def create(self, ticket_id, data, creator_user_id=None, anonymous_key=None, *, commit: bool = True) -> CreateResult:
        del commit  # in-memory repo has no transactional boundary
        with self._lock:
            existing_id = self._idempotency.get(data.idempotency_key)
            if existing_id:
                return CreateResult(self._tickets[existing_id], True)
            now = datetime.now(timezone.utc)
            values = data.model_dump(exclude={"creator_reference"})
            values["occurred_at"] = values.get("occurred_at_text")
            ticket = TicketModel(
                id=self._sequence, ticket_id=ticket_id, status="pending", version=1,
                creator_user_id=creator_user_id, anonymous_creator_key=anonymous_key,
                accepted_at=None, resolved_at=None, closed_at=None,
                resolution_summary=None, resolution_measures=None, resolution_outcome=None,
                public_reply=None, internal_note=None, rejection_reason_code=None,
                rejection_detail=None, suggested_channel=None, needs_supplement=False,
                collaboration_status="none", supplement_reason=None,
                supplement_requested_at=None, supplemented_at=None,
                dispatch_return_reason=None, dispute_reason=None, dispute_resolution=None,
                closure_type=None,
                category_id=None, priority_confirmed_at=None, priority_confirmed_by=None,
                accept_due_at=now + timedelta(minutes=120), resolve_due_at=now + timedelta(minutes=4320),
                sla_paused_at=None, sla_pause_reason=None, total_paused_seconds=0, reminder_count=0,
                assigned_department_id=None, assigned_user_id=None,
                created_at=now, updated_at=now, **values,
            )
            ticket.history = [TicketStatusHistoryModel(
                id=1, ticket_id=ticket_id, operator_user_id=creator_user_id,
                operation_type="create", content="创建工单", previous_status=None,
                current_status="pending", remark="创建工单", visibility="public", created_at=now,
            )]
            ticket.feedbacks = []
            self._tickets[ticket_id] = ticket
            self._idempotency[data.idempotency_key] = ticket_id
            return CreateResult(ticket, False)

    def get(self, ticket_id: str):
        return self._tickets.get(ticket_id.upper())

    def _filter_items(self, query: TicketFilterQuery, principal: Principal) -> list[TicketModel]:
        items = [item for item in self._tickets.values() if AuthorizationPolicy.can_view(principal, item)]
        if query.status:
            items = [x for x in items if x.status == query.status]
        if query.request_type:
            items = [x for x in items if x.request_type == query.request_type]
        if query.department_id:
            items = [x for x in items if x.assigned_department_id == query.department_id]
        if query.category_id:
            items = [x for x in items if x.category_id == query.category_id]
        if query.priority:
            items = [x for x in items if x.priority == query.priority]
        if query.created_from:
            items = [x for x in items if x.created_at >= query.created_from]
        if query.created_to:
            items = [x for x in items if x.created_at < query.created_to]
        if query.keyword:
            word = query.keyword.strip().lower()
            # Align with postgres: ticket numbers (QT…) match ticket_id; free text hits description/location/event.
            items = [
                x for x in items
                if word in f"{x.ticket_id} {x.description} {x.location} {x.event or ''}".lower()
            ]
        if query.mine and principal.role != "citizen":
            if principal.role == "department_staff":
                items = [x for x in items if x.assigned_user_id == principal.user_id]
            else:
                items = [x for x in items if x.creator_user_id == principal.user_id]
        if query.my_department:
            items = [x for x in items if x.assigned_department_id == principal.department_id]
        if query.work_queue == "awaiting_summary":
            items = [x for x in items if x.collaboration_status == "awaiting_summary"]
        elif query.work_queue == "awaiting_review":
            items = [x for x in items if x.collaboration_status == "awaiting_review"]
        elif query.work_queue == "awaiting_citizen":
            items = [x for x in items if x.collaboration_status == "awaiting_citizen"]
        elif query.work_queue in {"actionable", "returned", "dissatisfied_followup"}:
            items = [x for x in items if x.collaboration_status in {"awaiting_summary", "awaiting_review", "awaiting_dispatch", "awaiting_citizen"}]
        if query.handling_only:
            items = [x for x in items if x.status in {"assigned", "processing"}]
        if query.exclude_awaiting_review:
            items = [x for x in items if x.collaboration_status != "awaiting_review"]
        reverse = query.order == "desc"
        if query.sort == "deadline":
            items.sort(key=lambda x: (x.accept_due_at if x.status == "pending" else x.resolve_due_at) or x.created_at, reverse=reverse)
        elif query.sort == "handoff":
            rank = {"awaiting_summary": 0, "awaiting_review": 1, "awaiting_dispatch": 2, "awaiting_citizen": 3}
            items.sort(key=lambda x: x.created_at, reverse=True)
            items.sort(key=lambda x: rank.get(getattr(x, "collaboration_status", None), 9))
        else:
            items.sort(key=lambda x: getattr(x, query.sort), reverse=reverse)
        if query.sla_population:
            items = [item for item in items if item.status in OPEN_STATUSES and active_deadline(item) is not None]
        if query.sla_state:
            now = datetime.now(timezone.utc)
            hours = get_settings().worker_due_soon_hours
            items = [item for item in items if ticket_sla(item, now, hours)[1] == query.sla_state]
        return items

    def list(self, query: TicketQuery, principal: Principal) -> PageResult:
        items = self._filter_items(query, principal)
        total = len(items)
        start = (query.page - 1) * query.page_size
        return PageResult(items[start:start + query.page_size], total)

    def list_for_export(self, query: TicketFilterQuery, principal: Principal, *, limit: int = 5000) -> list[TicketModel]:
        return self._filter_items(query, principal)[:limit]

    def transition(self, ticket_id, expected_version, status, operation_type, content, operator_user_id, updates,
                   visibility="internal", *, commit: bool = True):
        del commit  # in-memory repo has no transactional boundary
        with self._lock:
            ticket = self.get(ticket_id)
            if not ticket or ticket.version != expected_version:
                return None
            previous = ticket.status
            ticket.status = status
            ticket.version += 1
            ticket.updated_at = datetime.now(timezone.utc)
            for key, value in updates.items():
                setattr(ticket, key, value)
            ticket.history.append(TicketStatusHistoryModel(
                id=len(ticket.history) + 1, ticket_id=ticket.ticket_id,
                operator_user_id=operator_user_id, operation_type=operation_type,
                content=content, previous_status=previous, current_status=status,
                remark=content, visibility=visibility, created_at=ticket.updated_at,
            ))
            return ticket

    def feedback_transition(self, ticket_id, expected_version, status, content, operator_user_id,
                            updates, rating, comment, result, *, commit: bool = True):
        del commit  # in-memory repo has no transactional boundary
        with self._lock:
            ticket = self.get(ticket_id)
            if not ticket or ticket.version != expected_version:
                return None
            if any(item.resolution_version == expected_version for item in ticket.feedbacks):
                return None
            previous = ticket.status
            ticket.status = status
            ticket.version += 1
            ticket.updated_at = datetime.now(timezone.utc)
            for key, value in updates.items():
                setattr(ticket, key, value)
            ticket.history.append(TicketStatusHistoryModel(
                id=len(ticket.history) + 1, ticket_id=ticket.ticket_id,
                operator_user_id=operator_user_id, operation_type="citizen_feedback",
                content=content, previous_status=previous, current_status=status,
                remark=content, visibility="public", created_at=ticket.updated_at,
            ))
            ticket.feedbacks.append(TicketFeedbackModel(
                id=len(ticket.feedbacks) + 1, ticket_id=ticket.ticket_id,
                citizen_user_id=operator_user_id, resolution_version=expected_version,
                rating=rating, comment=comment, result=result, created_at=ticket.updated_at,
            ))
            return ticket

    def history(self, ticket_id: str):
        ticket = self.get(ticket_id)
        return list(ticket.history) if ticket else []

    def feedbacks(self, ticket_id: str):
        ticket = self.get(ticket_id)
        return list(ticket.feedbacks) if ticket else []
