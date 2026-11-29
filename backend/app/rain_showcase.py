"""Add the synthetic 柳溪巷 case to a local demo without resetting existing work."""

from datetime import datetime, timedelta, timezone
import json
from uuid import NAMESPACE_URL, uuid5

from sqlalchemy import select, text

from .models import (
    AppealModel,
    AuditLogModel,
    CategoryModel,
    DepartmentModel,
    IncidentLinkModel,
    IncidentModel,
    IncidentResultModel,
    InitiativeIncidentModel,
    InitiativeModel,
    InitiativeRoundModel,
    TicketModel,
    TicketRoundModel,
    TicketStatusHistoryModel,
    UserModel,
    WorkOrderModel,
)
from .services.incidents import place_key
from .services.initiative_statistics import MEASURE_VERSION, capture_windows, window_statistics


LOCATION = "柳溪巷东口无障碍坡道"
SECOND_RESIDENT = "citizen_rain_local"


def sample_id(key):
    return str(uuid5(NAMESPACE_URL, "urn:civicecho:demo:liuxi:" + key))


def seed_rain_case(db, password_hash):
    """Install the complete case in the caller's transaction, once per database."""
    db.execute(text("SELECT pg_advisory_xact_lock(438915020)"))
    if db.get(InitiativeModel, sample_id("initiative")):
        return
    users = {
        row.username: row
        for row in db.scalars(
            select(UserModel).where(
                UserModel.username.in_(
                    ["citizen_local", "department_local", "agent_local", "admin_local", SECOND_RESIDENT]
                )
            )
        )
    }
    if SECOND_RESIDENT in users:
        raise ValueError("积水案例居民账号已存在，请先核对其身份")
    citizen, staff, agent, admin = (
        users[name] for name in ("citizen_local", "department_local", "agent_local", "admin_local")
    )
    second = UserModel(
        username=SECOND_RESIDENT, display_name="柳溪巷居民", role="citizen", password_hash=password_hash
    )
    db.add(second)
    db.flush()
    category = db.scalars(select(CategoryModel).where(CategoryModel.code == "CSGL-GS-JS")).one()
    support = db.scalars(select(DepartmentModel).where(DepartmentModel.code == "urban-management")).one()
    start = datetime.now(timezone.utc) - timedelta(days=12)
    day, hour = timedelta(days=1), timedelta(hours=1)
    first_facts = "东口雨水箅子内的落叶已清除，试水后主路积水退去。"
    original = _incident(
        db, "东口雨后积水", category.id, start + day, None, first_facts, staff, support, agent
    )
    recurrence = _incident(
        db,
        "暴雨后坡道再次积水",
        category.id,
        start + 5 * day,
        original.id,
        "坡道低洼处再次积水，现场已排水并记录回流点。",
        staff,
        support,
        agent,
    )
    # Match the existing seed's day-00 range. Live ticket numbers use an actual calendar day.
    _resident_ticket(db, "QT2026110000000019", citizen, original, agent, admin, reopened=True)
    _resident_ticket(db, "QT2026110000000020", second, original, agent, admin, reopened=False)

    row = InitiativeModel(
        id=sample_id("initiative"),
        title="柳溪巷雨后积水治理",
        place_key=place_key(LOCATION),
        category_id=category.id,
        department_id=staff.department_id,
        owner_user_id=staff.id,
        baseline_start=start,
        baseline_end=start + 3 * day,
        created_at=start + 3 * day + hour,
        review_due_at=start + 11 * day,
        status="closed",
        version=8,
    )
    db.add(row)
    db.flush()
    for case in (original, recurrence):
        db.add(
            InitiativeIncidentModel(
                initiative_id=row.id,
                incident_id=case.id,
                linked_at=max(case.created_at + hour, row.created_at),
            )
        )
    db.flush()
    for number, offset, measure, conclusion in (
        (1, 4, "清掏雨水箅子并安排雨后巡查。", "观察期内坡道再次积水一次，继续检查回流成因。"),
        (2, 8, "调整坡道旁截水沟坡度，增加防回流挡片。", "三天观察期内没有新增积水事件，转入日常巡查。"),
    ):
        when = start + offset * day
        observed = when + 3 * day
        captured = capture_windows(
            db,
            row,
            {"baseline": (row.baseline_start, row.baseline_end), "follow_up": (when, observed)},
            observed,
        )
        db.add(
            InitiativeRoundModel(
                initiative_id=row.id,
                number=number,
                implemented_at=when,
                measures=measure,
                conclusion=conclusion,
                reviewed_at=observed,
                snapshot=captured,
            )
        )
        row.implemented_at, row.measures, row.conclusion = when, measure, conclusion
        row.review_snapshot = {
            **{
                name: window_statistics(captured[name], captured[name]["members"])
                for name in ("baseline", "follow_up")
            },
            "metric_version": MEASURE_VERSION,
            "observed_at": observed.isoformat(),
            "aggregate_policy": "all_matching_incidents",
        }
        for action, actor, at, details in (
            ("implement_initiative_measure", staff, when, {"measures": measure}),
            ("review_initiative", admin, observed, {"conclusion": conclusion, "snapshot": row.review_snapshot}),
        ):
            db.add(AuditLogModel(
                actor_user_id=actor.id, actor_type="user", action=action, outcome="success",
                resource_type="initiative", resource_id=row.id, created_at=at,
                details=json.dumps({"demo": True, "round": number, **details}, ensure_ascii=False),
            ))


def _incident(db, title, category_id, when, previous_id, facts, staff, support, agent):
    case = IncidentModel(
        id=sample_id(title),
        title=title,
        location=LOCATION,
        place_key=place_key(LOCATION),
        category_id=category_id,
        occurred_at=when,
        created_at=when,
        status="resolved",
        recurrence_of_id=previous_id,
        version=7,
    )
    db.add(case)
    db.flush()
    for kind, department, assignee, action in (
        ("primary", staff.department_id, staff.id, facts),
        ("support", support.id, None, "协办复查雨水管网通畅情况并记录现场水位。"),
    ):
        identifier = sample_id(title + kind)
        db.add(
            WorkOrderModel(
                id=identifier,
                work_order_no="IN-" + identifier,
                incident_id=case.id,
                incident_round=1,
                task_type=kind,
                status="submitted",
                department_id=department,
                assignee_user_id=assignee,
                instructions="现场核对积水影响并提交可公开的处置事实。",
                result_summary=action,
                result_measures=action,
                result_outcome="resolved",
                public_content=action,
                created_by_user_id=agent.id,
                created_at=when,
                accepted_at=when + timedelta(minutes=15),
                due_at=when + timedelta(days=1),
                submitted_at=when + timedelta(hours=1),
                completed_at=when + timedelta(hours=2),
                updated_at=when + timedelta(hours=2),
                version=2,
            )
        )
    db.add(
        IncidentResultModel(
            incident_id=case.id,
            version=1,
            round_number=1,
            public_facts=facts,
            confirmed_by=agent.id,
            confirmed_at=when + timedelta(hours=2),
        )
    )
    return case


def _resident_ticket(db, ticket_id, resident, case, agent, admin, *, reopened):
    hour = timedelta(hours=1)
    opened = case.occurred_at - timedelta(minutes=25 if reopened else 15)
    accepted = opened + timedelta(minutes=5)
    answered = case.occurred_at + 3 * hour
    due = answered - hour if reopened else answered + hour
    request = "雨水堵住东口，推轮椅到站点是否能通行？" if reopened else "我家楼栋入口积水，请核实步行通道。"
    reply = "主路已排水，已告知绕行位置。" if reopened else "已复查您所在楼栋入口，步行通道恢复通行。"
    second_reply = "夜间已核实东口坡道可供轮椅通行，并告知雨天巡查安排。"
    resolution = answered + 24 * hour if reopened else answered
    ticket = TicketModel(
        ticket_id=ticket_id,
        idempotency_key="liuxi-demo-" + ticket_id,
        request_type="求助",
        description=request,
        location=LOCATION,
        event="雨后道路积水",
        source="web",
        status="resolved",
        creator_user_id=resident.id,
        category_id=case.category_id,
        collaboration_status="completed",
        created_at=opened,
        accepted_at=accepted,
        accept_due_at=opened + hour,
        resolved_at=resolution,
        resolve_due_at=resolution + hour if reopened else due,
        updated_at=resolution,
        version=9 if reopened else 5,
        resolution_outcome="resolved",
        resolution_measures="清掏雨水箅子并到现场复核",
        resolution_summary="现场核实后逐户答复",
        public_reply=second_reply if reopened else reply,
        appeal_count=int(reopened),
        handling_round=2 if reopened else 1,
    )
    db.add(ticket)
    db.flush()
    db.add(
        IncidentLinkModel(
            id=sample_id(ticket_id),
            incident_id=case.id,
            ticket_id=ticket_id,
            linked_by=agent.id,
            reason="地点、发生时间及受影响设施一致",
            linked_at=case.created_at,
        )
    )

    def finish_round(number, started, finished, deadline, message):
        db.add(
            TicketRoundModel(
                ticket_id=ticket_id,
                number=number,
                started_at=started,
                finished_at=finished,
                initial_resolve_due_at=deadline,
                resolve_due_at=deadline,
                accept_due_at=ticket.accept_due_at,
                final_status="resolved",
                pauses=[],
                legacy=False,
                reply={
                    "public_reply": message,
                    "incident_id": case.id,
                    "incident_result_version": 1,
                    "resolution_summary": ticket.resolution_summary,
                    "resolution_outcome": "resolved",
                    "resolution_measures": ticket.resolution_measures,
                },
            )
        )

    finish_round(1, opened, answered, due, reply)
    history = [
        (opened, resident.id, "create", None, "pending", request),
        (accepted, agent.id, "accept", "pending", "accepted", "坐席核对诉求并受理"),
        (case.created_at, agent.id, "link_incident", "accepted", "processing", "经人工核对，转入共同处置"),
        (answered, agent.id, "review_resolve", "processing", "resolved", reply),
    ]
    if reopened:
        filed, approved = answered + hour, answered + 2 * hour
        db.add(
            AppealModel(
                id=sample_id("appeal"),
                appeal_no=ticket_id + "-SS-1",
                ticket_id=ticket_id,
                citizen_user_id=resident.id,
                sequence=1,
                status="completed",
                reason="请核实夜间坡道通行",
                desired_resolution="重新核对轮椅通行情况",
                review_comment="同意逐单核实",
                reprocess_instructions="夜间现场检查",
                reviewed_by_user_id=admin.id,
                reviewed_at=approved,
                result_summary=second_reply,
                created_at=filed,
                completed_at=resolution,
                updated_at=resolution,
            )
        )
        finish_round(2, approved, resolution, ticket.resolve_due_at, second_reply)
        history.extend(
            [
                (filed, resident.id, "submit_appeal", "resolved", "resolved", "申请复核夜间轮椅通行情况"),
                (approved, admin.id, "appeal_reprocess", "resolved", "processing", "批准本单重新办理"),
                (resolution, agent.id, "review_resolve", "processing", "resolved", second_reply),
            ]
        )
    for when, actor, action, before, after, content in history:
        db.add(
            TicketStatusHistoryModel(
                ticket_id=ticket_id,
                operator_user_id=actor,
                operation_type=action,
                previous_status=before,
                current_status=after,
                content=content,
                created_at=when,
                visibility="public",
            )
        )
