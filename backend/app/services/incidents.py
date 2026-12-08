"""One field response per incident and independent citizen-ticket replies."""
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import re
import unicodedata
from uuid import uuid4

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert

from ..authorization import AuthorizationPolicy
from ..config import get_settings
from ..errors import BusinessError, PermissionDenied, VersionConflict
from ..models import (
    CategoryModel, DepartmentModel, IncidentCommandModel, IncidentLinkModel, IncidentModel,
    IncidentResultModel, NotificationOutboxModel, TicketStatusHistoryModel, UserModel, WorkOrderModel,
)
from ..repositories.identity import AuditRepository
from ..repositories.work_orders import WorkOrderRepository
from .ticket_rounds import add_service_time, latest_calendar
from .ticket_workflow import require_supplement_submitted


COORDINATORS = ("agent", "admin")
ACTIVE_ORDER_STATES = ("pending", "processing", "submitted")
ACTIVE_TICKET_STATES = ("accepted", "assigned", "processing")


def place_key(value):
    return re.sub(r"[^\w\u3400-\u9fff]", "", unicodedata.normalize("NFKC", value).casefold())


def active_link(db, ticket_id):
    return db.scalar(select(IncidentLinkModel).where(
        IncidentLinkModel.ticket_id == ticket_id, IncidentLinkModel.unlinked_at.is_(None),
    ))


def latest_result(db, incident):
    return db.scalar(select(IncidentResultModel).where(
        IncidentResultModel.incident_id == incident.id, IncidentResultModel.round_number == incident.round_number,
    ).order_by(IncidentResultModel.version.desc()).limit(1))


def reviewed_incident_result(db, ticket):
    """Resolve a prepared result under the incident lock, after the ticket lock."""
    link = active_link(db, ticket.ticket_id)
    if not link:
        return None
    incident = db.get(IncidentModel, link.incident_id, with_for_update=True, populate_existing=True)
    result = latest_result(db, incident) if incident.status == "resolved" else None
    if not result or (ticket.review_draft or {}).get("incident_result_version") != result.version:
        raise BusinessError("INCIDENT_RESULT_CHANGED", "共同处置结果尚未确认或版本已变化，请重新核对", 409)
    if db.scalar(select(WorkOrderModel.id).where(
        WorkOrderModel.ticket_id == ticket.ticket_id, WorkOrderModel.verification_incident_id == incident.id,
        WorkOrderModel.status.in_(("pending", "processing", "returned")),
    ).limit(1)):
        raise BusinessError("INDIVIDUAL_CHECK_PENDING", "个人差异事项尚未核实", 409)
    return result


def ticket_incident_summary(db, ticket, principal):
    link = active_link(db, ticket.ticket_id)
    if not link:
        return None
    incident = db.get(IncidentModel, link.incident_id)
    if principal.role in COORDINATORS:
        result = latest_result(db, incident) if incident.status == "resolved" else None
        return {"id": incident.id, "version": incident.version, "status": incident.status,
                "title": incident.title, "result_version": result.version if result else None}
    if principal.role == "citizen":
        # Only generic progress. Actual facts are released through the individual reply.
        return {"status": incident.status}
    return None


class IncidentService:
    def __init__(self, db, principal):
        self.db = db
        self.principal = principal
        self.audit = AuditRepository(db)
        self.orders = WorkOrderRepository(db)

    def _coordinator(self):
        AuthorizationPolicy.require_roles(self.principal, *COORDINATORS)

    def _audit(self, action, incident_id, **details):
        self.audit.log(self.principal, action, resource_type="incident", resource_id=incident_id,
                       details=details, commit=False)

    def _notify_department(self, order, title):
        recipients = list(self.db.scalars(select(UserModel.id).where(
            UserModel.department_id == order.department_id, UserModel.role == "department_staff",
            UserModel.is_active.is_(True),
        )))
        if recipients:
            rows = [{
                "id": str(uuid4()), "event_type": "incident_task_assigned", "recipient_user_id": user_id,
                "title": title, "content": f"任务 {order.work_order_no} 等待办理。",
                "channel": "in_app", "status": "pending",
                "idempotency_key": f"incident_task:{order.id}:{user_id}",
            } for user_id in recipients]
            self.db.execute(insert(NotificationOutboxModel).values(rows)
                            .on_conflict_do_nothing(index_elements=["idempotency_key"]))

    def _get(self, incident_id, *, lock=False):
        incident = self.db.get(IncidentModel, incident_id, with_for_update=lock, populate_existing=lock)
        if incident is None:
            raise BusinessError("INCIDENT_NOT_FOUND", "公共事件不存在", 404)
        return incident

    def _scope(self, statement):
        if self.principal.role in COORDINATORS:
            return statement
        if self.principal.role == "department_staff" and self.principal.department_id is not None:
            return statement.where(select(WorkOrderModel.id).where(
                WorkOrderModel.incident_id == IncidentModel.id,
                WorkOrderModel.incident_round == IncidentModel.round_number,
                WorkOrderModel.department_id == self.principal.department_id,
                WorkOrderModel.status.in_(ACTIVE_ORDER_STATES),
            ).exists())
        raise PermissionDenied()

    def _check_version(self, item, version):
        if item.version != version:
            raise VersionConflict()

    def _run_once(self, operation, key, fingerprint, action):
        digest = sha256(fingerprint.encode()).hexdigest()
        identity = (self.principal.user_id, operation, key)
        table = IncidentCommandModel
        inserted = self.db.scalar(insert(table).values(
            actor_id=identity[0], operation=operation, key=key, request_hash=digest, response={},
        ).on_conflict_do_nothing(index_elements=["actor_id", "operation", "key"]).returning(table.key))
        record = self.db.get(table, identity)
        if inserted is None:
            if record.request_hash != digest:
                raise BusinessError("IDEMPOTENCY_CONFLICT", "请求编号已用于不同内容", 409)
            return record.response
        record.response = action()
        self.db.commit()
        return record.response

    def authorized_recurrence_ids(self, incident_ids):
        """Check all referenced parents in one query using the normal incident scope."""
        ids = {value for value in incident_ids if value}
        if not ids or self.principal.role in COORDINATORS:
            return ids
        return set(self.db.scalars(self._scope(select(IncidentModel.id).where(IncidentModel.id.in_(ids)))))

    def _summary(self, incident, allowed=None):
        if allowed is None:
            allowed = self.authorized_recurrence_ids([incident.recurrence_of_id])
        return {"id": incident.id, "title": incident.title, "location": incident.location,
                "category_id": incident.category_id, "occurred_at": incident.occurred_at.isoformat(),
                "status": incident.status, "round_number": incident.round_number,
                "version": incident.version, "recurrence_of_id": (incident.recurrence_of_id
                    if incident.recurrence_of_id in allowed else None)}

    def list(self, page, size):
        items = self._scope(select(IncidentModel))
        total = self.db.scalar(select(func.count()).select_from(items.subquery()))
        rows = list(self.db.scalars(items.order_by(IncidentModel.occurred_at.desc(), IncidentModel.id)
                                    .offset((page - 1) * size).limit(size)))
        allowed = self.authorized_recurrence_ids(row.recurrence_of_id for row in rows)
        return {"items": [self._summary(row, allowed) for row in rows], "total": total, "page": page, "page_size": size}

    def detail(self, incident_id):
        incident = self.db.scalar(self._scope(select(IncidentModel).where(IncidentModel.id == incident_id)))
        if not incident:
            raise BusinessError("INCIDENT_NOT_FOUND", "公共事件不存在", 404)
        orders = self._all_orders(incident)
        if self.principal.role == "department_staff":
            orders = [item for item in orders if item.department_id == self.principal.department_id]
        result = latest_result(self.db, incident)
        data = self._summary(incident)
        data["tasks"] = [{"id": item.id, "number": item.work_order_no, "type": item.task_type,
                          "department_id": item.department_id, "assignee_user_id": item.assignee_user_id,
                          "instructions": item.instructions,
                          "status": item.status, "version": item.version, "result_summary": item.result_summary,
                          "result_measures": item.result_measures, "public_content": item.public_content,
                          "return_reason": item.return_reason,
                          "due_at": item.due_at.isoformat() if item.due_at else None} for item in orders]
        data["result"] = {"version": result.version, "public_facts": result.public_facts} if result else None
        if self.principal.role in COORDINATORS:
            data["result_history"] = [
                {"version": item.version, "round": item.round_number, "public_facts": item.public_facts,
                 "confirmed_at": item.confirmed_at.isoformat()}
                for item in self.db.scalars(select(IncidentResultModel).where(
                    IncidentResultModel.incident_id == incident.id,
                ).order_by(IncidentResultModel.version))
            ]
            data["ticket_ids"] = list(self.db.scalars(select(IncidentLinkModel.ticket_id).where(
                IncidentLinkModel.incident_id == incident.id, IncidentLinkModel.unlinked_at.is_(None),
            ).order_by(IncidentLinkModel.ticket_id)))
        return data

    def create(self, payload):
        self._coordinator()

        def persist():
            if not get_settings().incident_creation_enabled:
                raise BusinessError("INCIDENT_CREATION_DISABLED", "已暂停创建新的公共事件，已有事件可继续办理", 409)
            if payload.occurred_at > datetime.now(timezone.utc):
                raise BusinessError("INVALID_EVENT_TIME", "事件发生时间不能晚于当前时间", 422)
            category = self.db.get(CategoryModel, payload.category_id)
            if not category or not category.is_active:
                raise BusinessError("CATEGORY_UNAVAILABLE", "分类不存在或已停用", 422)
            key = place_key(payload.location)
            if not key:
                raise BusinessError("INVALID_LOCATION", "地点须包含可辨识信息", 422)
            if payload.recurrence_of_id:
                previous = self._get(payload.recurrence_of_id, lock=True)
                previous_result = latest_result(self.db, previous)
                if (previous.status != "resolved" or previous.place_key != key or previous.category_id != category.id
                        or not previous_result or previous_result.confirmed_at >= payload.occurred_at):
                    raise BusinessError("INVALID_RECURRENCE", "复发须发生在同地点同类事件确认处置之后", 409)
            incident = IncidentModel(id=str(uuid4()), title=payload.title, location=payload.location, place_key=key,
                                     category_id=category.id, occurred_at=payload.occurred_at,
                                     recurrence_of_id=payload.recurrence_of_id)
            self.db.add(incident)
            self.db.flush()
            self._audit("create_incident", incident.id)
            return self._summary(incident)

        return self._run_once("create", payload.idempotency_key, payload.model_dump_json(), persist)

    def candidates(self, ticket_id):
        self._coordinator()
        ticket = self.orders.ticket(ticket_id)
        if not ticket:
            raise BusinessError("TICKET_NOT_FOUND", "工单不存在", 404)
        key = place_key(ticket.location)
        if not key or not ticket.category_id:
            return []
        at = ticket.occurred_at_start or ticket.created_at
        window = timedelta(days=7)
        rows = self.db.scalars(select(IncidentModel).where(
            IncidentModel.category_id == ticket.category_id, IncidentModel.place_key == key,
            IncidentModel.occurred_at.between(at - window, at + window),
        ).order_by(IncidentModel.occurred_at.desc(), IncidentModel.id).limit(20))
        return [dict(self._summary(row), matches=["same_category", "same_normalized_location", "within_7_days"],
                     advisory_only=True) for row in rows]

    def link(self, incident_id, payload, *, remove=False):
        self._coordinator()
        ticket = self.orders.ticket(payload.ticket_id, for_update=True)
        if not ticket:
            raise BusinessError("TICKET_NOT_FOUND", "工单不存在", 404)
        self._check_version(ticket, payload.ticket_version)
        incident = self._get(incident_id, lock=True)
        self._check_version(incident, payload.version)
        link = active_link(self.db, ticket.ticket_id)
        previous_status = ticket.status
        if remove:
            if not link or link.incident_id != incident.id:
                raise BusinessError("INCIDENT_LINK_NOT_FOUND", "没有此事件关联", 404)
            link.unlinked_at = datetime.now(timezone.utc)
            link.unlink_reason = payload.reason
            if ticket.status in ACTIVE_TICKET_STATES:
                ticket.review_draft = None
                for order in self.orders.list_for_ticket(ticket.ticket_id):
                    if order.verification_incident_id == incident.id and order.status in (*ACTIVE_ORDER_STATES, "returned"):
                        prior = order.status
                        order.status = "cancelled"
                        order.completed_at = datetime.now(timezone.utc)
                        order.version += 1
                        self.orders.record(order, self.principal.user_id, "unlink_incident", prior, payload.reason)
                ticket.status = "accepted"
                ticket.collaboration_status = "awaiting_dispatch"
        else:
            if link:
                raise BusinessError("INCIDENT_LINK_EXISTS", "工单已有有效事件，请先解除原关联", 409)
            require_supplement_submitted(ticket)
            if ticket.status not in ACTIVE_TICKET_STATES:
                raise BusinessError("INCIDENT_TICKET_NOT_ELIGIBLE", "仅可关联已受理且尚未答复的工单", 409)
            tasks = [order for order in self.orders.list_for_ticket(ticket.ticket_id)
                     if order.status in ACTIVE_ORDER_STATES and not order.completed_at]
            if tasks and not payload.transfer_independent:
                raise BusinessError("INDEPENDENT_WORK_ACTIVE", "此工单正在独立办理，确认结束原任务后再关联", 409)
            for order in tasks:
                prior = order.status
                order.status = "cancelled"
                order.completed_at = datetime.now(timezone.utc)
                order.version += 1
                self.orders.record(order, self.principal.user_id, "link_incident", prior, payload.reason)
            self.db.add(IncidentLinkModel(id=str(uuid4()), incident_id=incident.id, ticket_id=ticket.ticket_id,
                                         linked_by=self.principal.user_id, reason=payload.reason))
            ticket.status = "processing"
            ticket.assigned_department_id = None
            ticket.assigned_user_id = None
            ticket.collaboration_status = "in_progress"
            ticket.review_draft = None
        ticket.version += 1
        incident.version += 1
        action = "unlink_incident" if remove else "link_incident"
        self.db.add(TicketStatusHistoryModel(
            ticket_id=ticket.ticket_id, operator_user_id=self.principal.user_id, operation_type=action,
            content="已调整共同处置关联", previous_status=previous_status, current_status=ticket.status,
            remark=payload.reason, visibility="internal",
        ))
        self._audit(action, incident.id, ticket_id=ticket.ticket_id, reason=payload.reason)
        self.db.commit()
        return {"incident": self._summary(incident), "ticket_id": ticket.ticket_id, "ticket_version": ticket.version}

    def _department(self, department_id):
        department = self.db.get(DepartmentModel, department_id)
        if not department or not department.is_active:
            raise BusinessError("INVALID_DEPARTMENT", "目标部门不存在或已停用", 422)
        return department

    def _all_orders(self, incident):
        return list(self.db.scalars(select(WorkOrderModel).where(
            WorkOrderModel.incident_id == incident.id, WorkOrderModel.incident_round == incident.round_number,
        ).order_by(WorkOrderModel.work_order_no)))

    def _active_orders(self, incident):
        return [item for item in self._all_orders(incident) if item.status in ACTIVE_ORDER_STATES]

    def dispatch(self, incident_id, payload):
        self._coordinator()

        def persist():
            incident = self._get(incident_id, lock=True)
            self._check_version(incident, payload.version)
            if incident.status not in {"awaiting_dispatch", "processing"}:
                raise BusinessError("INCIDENT_NOT_DISPATCHABLE", "当前事件无法派发", 409)
            active = self._active_orders(incident)
            if payload.replace_task_id:
                old = next((item for item in self._all_orders(incident)
                            if item.id == payload.replace_task_id and item.status == "returned"), None)
                if not old:
                    raise BusinessError("INCIDENT_TASK_NOT_RETURNED", "只有已退回的任务可以补派", 409)
                assignments = [(old.task_type, payload.primary_department_id)]
                if payload.support_department_ids:
                    raise BusinessError("INVALID_REASSIGNMENT", "补派一次只处理一个退回任务", 422)
                old.status = "transferred"
                old.version += 1
                self.orders.record(old, self.principal.user_id, "redispatch", "returned", payload.instructions)
            else:
                if self._all_orders(incident):
                    raise BusinessError("INCIDENT_ALREADY_DISPATCHED", "本轮已有任务；若已退回请逐项补派", 409)
                assignments = [("primary", payload.primary_department_id),
                               *[("support", item) for item in payload.support_department_ids]]
            department_ids = [department for _, department in assignments]
            if len(set(department_ids)) != len(department_ids) or any(
                item.department_id in department_ids for item in active
            ):
                raise BusinessError("DUPLICATE_DEPARTMENT", "同一部门请只派发一次", 422)
            if any(kind == "primary" for kind, _ in assignments) and any(
                item.task_type == "primary" for item in active
            ):
                raise BusinessError("PRIMARY_WORK_ORDER_EXISTS", "本轮已有主办任务", 409)
            now = datetime.now(timezone.utc)
            category = self.db.get(CategoryModel, incident.category_id)
            due_at = payload.due_at or add_service_time(
                now, timedelta(minutes=category.resolve_sla_minutes), latest_calendar(self.db),
            )
            if due_at <= now:
                raise BusinessError("INVALID_TASK_DEADLINE", "部门任务时限必须晚于派发时间", 422)
            for kind, department_id in assignments:
                self._department(department_id)
                identifier = str(uuid4())
                order = WorkOrderModel(
                    id=identifier, work_order_no=f"IN-{identifier}", incident_id=incident.id,
                    incident_round=incident.round_number, department_id=department_id, task_type=kind,
                    status="pending", instructions=payload.instructions, created_by_user_id=self.principal.user_id,
                    due_at=due_at,
                )
                self.orders.add(order, self.principal.user_id, "create", payload.instructions)
                self._notify_department(order, "共同处置任务已派发")
            incident.status = "processing"
            incident.version += 1
            self._audit("dispatch_incident", incident.id, departments=department_ids)
            return self._summary(incident)

        return self._run_once("dispatch", payload.idempotency_key, incident_id + payload.model_dump_json(), persist)

    def task_action(self, incident_id, task_id, payload, *, returned=False):
        incident = self._get(incident_id, lock=True)
        task = self.orders.get(task_id, for_update=True)
        if not task or task.incident_id != incident.id or task.incident_round != incident.round_number:
            raise BusinessError("INCIDENT_TASK_NOT_FOUND", "事件任务不存在", 404)
        if self.principal.role != "admin" and not (
            self.principal.role == "department_staff" and self.principal.department_id == task.department_id
            and (task.assignee_user_id is None or task.assignee_user_id == self.principal.user_id)
        ):
            raise PermissionDenied()
        self._check_version(task, payload.version)
        if incident.status != "processing" or task.status not in {"pending", "processing"}:
            raise BusinessError("INCIDENT_TASK_NOT_EDITABLE", "此任务当前不能提交或退回", 409)
        prior = task.status
        now = datetime.now(timezone.utc)
        task.accepted_at = task.accepted_at or now
        if returned:
            task.status = "returned"
            task.return_reason = payload.remark
        else:
            task.status = "submitted"
            task.submitted_at = now
            task.result_summary = payload.result_summary
            task.result_measures = payload.result_measures
            task.result_outcome = payload.result_outcome
            task.public_content = payload.public_content
            task.internal_note = payload.internal_note
        task.version += 1
        if task.assignee_user_id is None and self.principal.role == "department_staff":
            task.assignee_user_id = self.principal.user_id
        self.orders.record(task, self.principal.user_id, "return" if returned else "submit", prior, payload.remark)
        active = self._all_orders(incident)
        if any(item.task_type == "primary" and item.status == "submitted" for item in active) and all(
            item.status in {"submitted", "transferred", "cancelled"} for item in active
        ):
            incident.status = "awaiting_review"
        incident.version += 1
        self._audit("return_incident_task" if returned else "submit_incident_task", incident.id, work_order_id=task.id)
        self.db.commit()
        return {"incident": self._summary(incident), "task_version": task.version, "task_status": task.status}

    def confirm(self, incident_id, payload):
        self._coordinator()
        incident = self._get(incident_id, lock=True)
        self._check_version(incident, payload.version)
        if incident.status != "awaiting_review":
            raise BusinessError("INCIDENT_NOT_READY", "共同处置结果尚未提交", 409)
        tasks = self._active_orders(incident)
        primary = next((task for task in tasks if task.task_type == "primary"), None)
        if primary is None or primary.public_content != payload.public_facts:
            raise BusinessError("INCIDENT_FACTS_NOT_SIGNED", "共同事实必须与主办已签认的公示内容一致", 409)
        revision = self.db.scalar(select(func.max(IncidentResultModel.version)).where(
            IncidentResultModel.incident_id == incident.id,
        )) or 0
        self.db.add(IncidentResultModel(incident_id=incident.id, version=revision + 1,
                                       round_number=incident.round_number, public_facts=payload.public_facts,
                                       confirmed_by=self.principal.user_id))
        for task in tasks:
            task.completed_at = datetime.now(timezone.utc)
        incident.status = "resolved"
        incident.version += 1
        self._audit("confirm_incident_result", incident.id, result_version=revision + 1, reason=payload.remark)
        self.db.commit()
        return dict(self._summary(incident), result_version=revision + 1)

    def reopen(self, incident_id, payload):
        self._coordinator()
        incident = self._get(incident_id, lock=True)
        self._check_version(incident, payload.version)
        if incident.status != "resolved":
            raise BusinessError("INCIDENT_NOT_RESOLVED", "仅已处置事件可以重新派发", 409)
        incident.status = "awaiting_dispatch"
        incident.round_number += 1
        incident.version += 1
        self._audit("reopen_incident", incident.id, round_number=incident.round_number, reason=payload.remark)
        self.db.commit()
        return self._summary(incident)

    def prepare_reply(self, incident_id, ticket_id, payload):
        self._coordinator()
        ticket = self.orders.ticket(ticket_id, for_update=True)
        if not ticket:
            raise BusinessError("TICKET_NOT_FOUND", "工单不存在", 404)
        self._check_version(ticket, payload.ticket_version)
        link = active_link(self.db, ticket.ticket_id)
        if not link or link.incident_id != incident_id or ticket.status not in ACTIVE_TICKET_STATES:
            raise BusinessError("INCIDENT_TICKET_NOT_ELIGIBLE", "此工单不在该事件的办理范围", 409)
        incident = self._get(incident_id, lock=True)
        result = latest_result(self.db, incident) if incident.status == "resolved" else None
        if not result or result.version != payload.result_version:
            raise BusinessError("INCIDENT_RESULT_CHANGED", "请选择当前已确认的共同处置结果", 409)
        reviews = [task for task in self.orders.list_for_ticket(ticket.ticket_id)
                   if task.verification_incident_id == incident.id and task.status in (*ACTIVE_ORDER_STATES, "returned")]
        if payload.verification_department_id is not None:
            if any(task.status in {"pending", "processing"} for task in reviews):
                raise BusinessError("INDIVIDUAL_CHECK_EXISTS", "已有进行中的个人差异核实任务", 409)
            for task in reviews:
                if task.status == "returned":
                    task.status = "transferred"
                    task.version += 1
                    self.orders.record(task, self.principal.user_id, "redispatch_verification", "returned",
                                       payload.verification_reason)
            self._department(payload.verification_department_id)
            identifier = str(uuid4())
            order = WorkOrderModel(
                id=identifier, work_order_no=f"IR-{identifier}", ticket_id=ticket.ticket_id,
                task_type="review", status="pending", department_id=payload.verification_department_id,
                verification_incident_id=incident.id,
                instructions=payload.verification_reason, created_by_user_id=self.principal.user_id,
                due_at=ticket.resolve_due_at,
            )
            self.orders.add(order, self.principal.user_id, "verify_individual", payload.verification_reason)
            self._notify_department(order, "个体差异核实任务已派发")
            ticket.collaboration_status = "in_progress"
            ticket.review_draft = None
        else:
            if any(task.status != "submitted" for task in reviews):
                raise BusinessError("INDIVIDUAL_CHECK_PENDING", "个人差异事项尚未核实", 409)
            primary = next((task for task in self._active_orders(incident) if task.task_type == "primary"), None)
            if primary is None:
                raise BusinessError("INCIDENT_RESULT_CHANGED", "未找到该结果对应的主办任务", 409)
            ticket.review_draft = {
                "incident_result_version": result.version,
                "resolution_summary": result.public_facts[:500],
                "resolution_measures": result.public_facts,
                "resolution_outcome": primary.result_outcome,
                "public_reply": result.public_facts,
            }
            ticket.collaboration_status = "awaiting_review"
        ticket.status = "processing"
        ticket.version += 1
        self.db.add(TicketStatusHistoryModel(
            ticket_id=ticket.ticket_id, operator_user_id=self.principal.user_id, operation_type="prepare_incident_reply",
            content=payload.verification_reason or "逐单核对共同处置结果", current_status=ticket.status,
            visibility="internal",
        ))
        self._audit("prepare_incident_reply", incident.id, ticket_id=ticket.ticket_id, result_version=result.version,
                    verification_department_id=payload.verification_department_id)
        self.db.commit()
        return {"ticket_id": ticket.ticket_id, "ticket_version": ticket.version,
                "collaboration_status": ticket.collaboration_status}
