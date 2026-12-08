from datetime import datetime, timedelta, timezone
from io import BytesIO
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from pypdf import PdfWriter
from sqlalchemy import select

from app.authorization import Principal
from app.database import SessionLocal
from app.document_parser import parse_bytes
from app.main import app
from app.models import AppealModel, CategoryModel, DepartmentModel, InitiativeModel, KbDocumentModel, TicketModel, UserModel
from app.repositories.aftercare import AftercareRepository
from app.repositories.analytics import AnalyticsRepository
from app.repositories.postgres import PostgreSQLTicketRepository
from app.schemas import TicketQuery
from app.security import create_access_token
from app.services.ticket_rounds import add_service_time, resume_deadline
from app.sla import ticket_sla


client = TestClient(app)


@pytest.fixture(scope="module")
def scope():
    with SessionLocal.begin() as db:
        departments = db.scalars(select(DepartmentModel).where(
            DepartmentModel.is_active.is_(True),
        ).order_by(DepartmentModel.id).limit(2)).all()
        category = db.scalar(select(CategoryModel.id).where(
            CategoryModel.level == 3, CategoryModel.is_active.is_(True),
        ).limit(1))
        roles = {}
        for name, role, dept in (
            ("c1", "citizen", None), ("c2", "citizen", None), ("agent", "agent", None), ("admin", "admin", None),
            ("main", "department_staff", departments[0].id), ("support", "department_staff", departments[1].id),
        ):
            actor = UserModel(username=f"verify-{name}-{uuid4().hex}", password_hash="unused", role=role,
                              display_name=name, department_id=dept)
            db.add(actor)
            db.flush()
            roles[name] = actor.id, role, dept
        return dict(actors=roles, main=departments[0].id, support=departments[1].id, category=category)


def call(scope, name, method, path, payload=None, *, expected=200):
    actor, role, _ = scope["actors"][name]
    response = client.request(method, f"/api/v1{path}", json=payload,
                              headers={"Authorization": f"Bearer {create_access_token(actor, role)}"})
    assert response.status_code == expected, response.text
    return response.json().get("data") if expected < 400 else response.json()["error"]


def create_ticket(scope, owner, location):
    payload = {"idempotency_key": uuid4().hex, "request_type": "投诉",
               "description": "现场积水需要检查排水口", "location": location, "source": "pytest"}
    ticket = call(scope, owner, "POST", "/tickets", payload, expected=201)["ticket"]
    return call(scope, "agent", "POST", f"/tickets/{ticket['ticket_id']}/accept",
                {"version": ticket["version"], "remark": "核实分类并受理", "category_id": scope["category"]})


def task_result(version):
    return {"version": version, "remark": "完成检查", "result_summary": "检查完成",
            "result_measures": "清理排水口并试排", "result_outcome": "resolved", "public_content": "排水口已疏通"}


def reply(version, message):
    return {"version": version, "remark": "坐席核实通过", "resolution_summary": "事项已核对",
            "resolution_measures": "清理排水口并试排", "resolution_outcome": "resolved", "public_reply": message}


def test_appeal_summary_counts_beyond_first_page_and_preserves_scope(scope):
    first = create_ticket(scope, "c1", "分页验证地点")
    second = create_ticket(scope, "c2", "分页对照地点")
    now = datetime.now(timezone.utc)
    with SessionLocal.begin() as db:
        ticket_ids = [f'{first["ticket_id"]}-P{seq:03d}' for seq in range(1, 103)]
        db.add_all(TicketModel(
            ticket_id=identifier, idempotency_key=uuid4().hex, request_type="投诉", description="分页夹具案件",
            location="分页夹具", status="resolved", creator_user_id=scope["actors"]["c1"][0],
        ) for identifier in ticket_ids)
        db.flush()
        for seq, identifier in enumerate(ticket_ids, 1):
            db.add(AppealModel(
                id=str(uuid4()), ticket_id=identifier, citizen_user_id=scope["actors"]["c1"][0],
                sequence=1, appeal_no=f"{identifier}-01", reason="核对统计",
                desired_resolution="核对状态计数", status="submitted" if seq <= 2 else "completed",
                created_at=now + timedelta(seconds=seq),
            ))
        db.add(AppealModel(
            id=str(uuid4()), ticket_id=second["ticket_id"], citizen_user_id=scope["actors"]["c2"][0],
            sequence=1, appeal_no=f"{second['ticket_id']}-PRIVATE", reason="另一位居民",
            desired_resolution="独立查看", status="submitted",
        ))
    page = call(scope, "c1", "GET", "/appeals?page_size=100")
    assert page["total"] == 102 and all(item["status"] == "completed" for item in page["items"])
    assert call(scope, "c1", "GET", "/aftercare/summary") == {
        "appeals_by_status": {"completed": 100, "submitted": 2}, "follow_ups_by_status": {},
    }
    assert call(scope, "c1", "GET", "/appeals?status=submitted")["total"] == 2
    assert call(scope, "c2", "GET", "/aftercare/summary")["appeals_by_status"] == {"submitted": 1}


def test_pause_status_consistent_across_query_projection_and_worker(scope):
    ticket = create_ticket(scope, "c1", "时限核对地点")
    with SessionLocal.begin() as db:
        item = db.scalar(select(TicketModel).where(TicketModel.ticket_id == ticket["ticket_id"]))
        now = datetime.now(timezone.utc)
        item.assigned_department_id = scope["main"]
        item.resolve_due_at = now - timedelta(hours=3)
        item.sla_paused_at = now - timedelta(hours=1)
        db.flush()
        assert ticket_sla(item, now, 4)[1:] == ("paused", False)
        admin = Principal("user", scope["actors"]["admin"][0], role="admin")
        assert PostgreSQLTicketRepository(db).list(TicketQuery(
            keyword=item.ticket_id, sla_state="paused",
        ), admin).total == 1
        assert PostgreSQLTicketRepository(db).list(TicketQuery(
            keyword=item.ticket_id, sla_state="overdue",
        ), admin).total == 0
        assert item not in AftercareRepository(db).overdue_tickets(now=now)
        before = AnalyticsRepository(db).department_sla()
        item.sla_paused_at = None
        db.flush()
        after = AnalyticsRepository(db).department_sla()
        assert sum(row[2] for row in after) == sum(row[2] for row in before) + 1


def test_work_calendar_exception_and_pause():
    schedule = SimpleNamespace(mode="working", timezone="Asia/Shanghai",
                               weekly={str(day): [[540, 1020]] for day in range(5)},
                               overrides={"2026-11-28": [[540, 1020]]})
    friday = datetime.fromisoformat("2026-11-27T16:00:00+08:00")
    saturday = datetime.fromisoformat("2026-11-28T10:00:00+08:00")
    assert add_service_time(friday, timedelta(hours=2), schedule) == saturday
    ticket = SimpleNamespace(sla_paused_at=friday + timedelta(minutes=30), resolve_due_at=saturday)
    monday = datetime.fromisoformat("2026-11-30T09:00:00+08:00")
    assert resume_deadline(ticket, monday, schedule) == monday + timedelta(minutes=90)
    ticket.sla_paused_at = saturday + timedelta(seconds=1)
    assert resume_deadline(ticket, monday, schedule) == saturday


def test_one_incident_two_independent_replies_and_recurrence(scope):
    location = f"验收小区东门-{uuid4().hex[:8]}"
    one = create_ticket(scope, "c1", location)
    two = create_ticket(scope, "c2", location)
    other = create_ticket(scope, "c2", "另一条街")
    received_at = datetime.now(timezone.utc) - timedelta(days=1)
    payload = {"idempotency_key": uuid4().hex, "title": "同一处排水故障",
               "location": location, "category_id": scope["category"], "occurred_at": received_at.isoformat()}
    incident = call(scope, "agent", "POST", "/incidents", payload, expected=201)
    assert call(scope, "agent", "POST", "/incidents", payload, expected=201) == incident
    assert call(scope, "agent", "POST", "/incidents", {**payload, "title": "另一个事件"}, expected=409)["code"] == "IDEMPOTENCY_CONFLICT"
    iid = incident["id"]
    incident_path = f"/incidents/{iid}"
    assert call(scope, "c1", "GET", incident_path, expected=403)
    assert call(scope, "agent", "GET", f"/incidents/candidates?ticket_id={one['ticket_id']}")[0]["id"] == iid
    assert call(scope, "agent", "GET", f"/incidents/candidates?ticket_id={other['ticket_id']}") == []
    waiting = call(scope, "agent", "POST", f"/tickets/{one['ticket_id']}/supplement-request", {
        "version": one["version"], "remark": "需核对地点", "supplement_reason": "请补充详细门牌号",
    })
    assert call(scope, "agent", "POST", incident_path + "/link", {
        "version": incident["version"], "ticket_id": one["ticket_id"],
        "ticket_version": waiting["version"], "reason": "尝试关联待补充工单",
    }, expected=409)["code"] == "SUPPLEMENT_PENDING"
    one = call(scope, "c1", "POST", f"/tickets/{one['ticket_id']}/supplement", {
        "version": waiting["version"], "remark": "已补充门牌号", "supplement_content": "东门二号门牌",
    })
    for ticket in (one, two):
        linked = call(scope, "agent", "POST", incident_path + "/link", {
            "version": incident["version"], "ticket_id": ticket["ticket_id"],
            "ticket_version": ticket["version"], "reason": "同地点同类别现场故障",
        })
        incident = linked["incident"]
        ticket["version"] = linked["ticket_version"]

    dispatch = {"version": incident["version"], "idempotency_key": uuid4().hex, "primary_department_id": scope["main"],
                "support_department_ids": [scope["support"]], "instructions": "排查并完成一次现场处置"}
    sent = call(scope, "agent", "POST", incident_path + "/dispatch", dispatch)
    assert call(scope, "agent", "POST", incident_path + "/dispatch", dispatch) == sent
    detail = call(scope, "agent", "GET", incident_path)
    assert len(detail["tasks"]) == 2
    main_view = call(scope, "main", "GET", incident_path)
    assert len(main_view["tasks"]) == 1 and "ticket_ids" not in main_view
    path_one, path_two = (f"/tickets/{ticket['ticket_id']}" for ticket in (one, two))
    assert call(scope, "main", "GET", path_two, expected=403)
    assert call(scope, "c1", "GET", path_two, expected=403)
    for order in detail["tasks"]:
        name = "main" if order["type"] == "primary" else "support"
        call(scope, name, "POST", incident_path + f"/tasks/{order['id']}/submit", task_result(order["version"]))
    detail = call(scope, "agent", "GET", incident_path)
    result = call(scope, "agent", "POST", incident_path + "/confirm", {
        "version": detail["version"], "remark": "核对现场记录", "public_facts": "排水口已疏通",
    })
    assert result["result_version"] == 1

    def prepare(ticket, **values):
        return call(scope, "agent", "POST", incident_path + f"/tickets/{ticket['ticket_id']}/prepare-reply",
                    {"ticket_version": ticket["version"], "result_version": 1, **values})
    first = prepare(one)
    draft = call(scope, "agent", "GET", path_one)["review_draft"]
    assert draft["public_reply"] == "排水口已疏通"
    first_reply = call(scope, "agent", "POST", path_one + "/review-resolve",
                       reply(first["ticket_version"], "东门通行已经恢复"))
    verify = prepare(two, verification_department_id=scope["support"], verification_reason="另外核实二号住户损失")
    assert call(scope, "agent", "POST", path_two + "/review-resolve",
                reply(verify["ticket_version"], "尚未完成核实"), expected=409)["code"] == "NOT_AWAITING_REVIEW"
    assert call(scope, "main", "GET", path_two, expected=403)
    tasks = call(scope, "support", "GET", path_two + "/work-orders")
    assert len(tasks) == 1 and tasks[0]["task_type"] == "review"
    call(scope, "support", "POST", path_two + f"/work-orders/{tasks[0]['id']}/submit", task_result(tasks[0]["version"]))
    prepared = prepare(call(scope, "agent", "GET", path_two))
    call(scope, "agent", "POST", path_two + "/review-resolve", reply(prepared["ticket_version"], "单独核实了住户情况"))
    appeal = call(scope, "c1", "POST", path_one + "/appeals",
                  {"reason": "需要补充本位居民受到影响的具体情况", "desired_resolution": "再次核对影响"}, expected=201)
    call(scope, "admin", "POST", f"/appeals/{appeal['id']}/review",
         {"decision": "approved", "review_comment": "需要重办", "reprocess_instructions": "复核个体差异"})
    renewed = call(scope, "c1", "GET", path_one)
    assert renewed["handling_round"] == 2
    assert renewed["rounds"][0]["reply"]["public_reply"] == first_reply["public_reply"]
    assert call(scope, "c2", "GET", path_two)["public_reply"] == "单独核实了住户情况"
    assert len(call(scope, "agent", "GET", incident_path)["tasks"]) == 2

    verify_again = prepare({**renewed, "version": renewed["version"]},
                           verification_department_id=scope["support"], verification_reason="需要核对复办差异")
    scoped_list = f"/tickets?keyword={one['ticket_id']}"
    assert call(scope, "support", "GET", scoped_list)["total"] == 1
    verified_incident = call(scope, "agent", "GET", incident_path)
    call(scope, "agent", "POST", incident_path + "/unlink", {
        "version": verified_incident["version"], "ticket_version": verify_again["ticket_version"],
        "ticket_id": one["ticket_id"], "reason": "复核后改为独立办理",
    })
    assert call(scope, "support", "GET", scoped_list)["total"] == 0
    assert call(scope, "support", "GET", path_one, expected=403)
    # Relink without changing the already released reply or calendar promise.
    detached = call(scope, "agent", "GET", path_one)
    verified_incident = call(scope, "agent", "GET", incident_path)
    call(scope, "agent", "POST", incident_path + "/link", {
        "version": verified_incident["version"], "ticket_version": detached["version"],
        "ticket_id": one["ticket_id"], "reason": "复核现场后确认共同处置",
    })
    assert call(scope, "support", "GET", scoped_list)["total"] == 0

    recurrence = call(scope, "agent", "POST", "/incidents", {
        **payload, "idempotency_key": uuid4().hex, "occurred_at": datetime.now(timezone.utc).isoformat(),
        "recurrence_of_id": iid,
    }, expected=201)
    assert recurrence["id"] != iid
    initiative = call(scope, "admin", "POST", "/initiatives", {
        "title": "排水治理复查", "location": location, "category_id": scope["category"],
        "department_id": scope["main"], "owner_user_id": scope["actors"]["main"][0],
        "baseline_start": (received_at - timedelta(days=1)).isoformat(),
        "baseline_end": datetime.now(timezone.utc).isoformat(),
        "review_due_at": (datetime.now(timezone.utc) + timedelta(days=5)).isoformat(),
    }, expected=201)
    path = f"/initiatives/{initiative['id']}"
    baseline = call(scope, "admin", "GET", path)["baseline"]
    assert baseline["incidents"] == 2 and baseline["recurrences"] == 1 and baseline["reports"] == 2
    assert call(scope, "admin", "GET", path + "/incidents?window=baseline")["total"] == baseline["incidents"]
    assert call(scope, "support", "GET", path, expected=403)
    running = call(scope, "admin", "POST", path + "/start", {"version": 1, "remark": "立项排水复查"})
    assert call(scope, "support", "POST", path + "/implement", {
        "version": running["version"], "remark": "提交修复", "measures": "清理排水沟",
    }, expected=403)
    active = call(scope, "main", "POST", path + "/implement", {
        "version": running["version"], "remark": "提交修复", "measures": "清理排水沟",
    })
    review = {"version": active["version"], "remark": "查看相同观察窗口", "conclusion": "继续记录现场结果"}
    assert call(scope, "admin", "POST", path + "/review", review, expected=409)["code"] == "OBSERVATION_INCOMPLETE"
    with SessionLocal.begin() as db:
        row = db.get(InitiativeModel, initiative["id"])
        row.implemented_at = datetime.now(timezone.utc) - timedelta(days=1) - (row.baseline_end - row.baseline_start)
        row.review_due_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    settled = call(scope, "admin", "POST", path + "/review", review)
    assert settled["status"] == "closed" and settled["review_snapshot"]["baseline"] == baseline
    assert call(scope, "admin", "GET", path)["follow_up"] == settled["review_snapshot"]["follow_up"]


def test_pdf_missing_pages_and_reviewed_ocr(scope):
    writer = PdfWriter()
    writer.add_blank_page(width=144, height=144)
    writer.add_blank_page(width=144, height=144)
    out = BytesIO()
    writer.write(out)
    parsed = parse_bytes(out.getvalue(), "sample.pdf", "application/pdf")
    assert parsed.ocr_required_pages == [1, 2]
    assert parsed.ocr_status == "required"
    with SessionLocal.begin() as db:
        doc = KbDocumentModel(title="待复核扫描政策", file_type="pdf", raw_content=parsed.text, status="DRAFT",
                              ocr_status="required", meta_json='{"ocr_required_pages":[1,2],"page_count":2}')
        db.add(doc)
        db.flush()
        doc_id = doc.id
    path = f"/kb/documents/{doc_id}/ocr-review"
    assert call(scope, "c1", "POST", path, {"pages": {"1": "禁止修改的文字"}}, expected=403)
    data = call(scope, "admin", "POST", path, {"pages": {"2": "第二页正式核对内容"}})
    assert data["meta"]["ocr_required_pages"] == [1]
    data = call(scope, "admin", "POST", path, {"pages": {"1": "第一页正式核对内容"}})
    assert data["meta"]["ocr_required_pages"] == []
    assert data["ocr_status"] == "done"


def test_incident_concurrent_link_and_manual_correction(scope):
    from concurrent.futures import ThreadPoolExecutor

    ticket = create_ticket(scope, "c1", "并发核对地点")
    payload = {"title": "核对工单关联", "location": "并发核对地点", "category_id": scope["category"],
               "occurred_at": datetime.now(timezone.utc).isoformat()}
    incidents = [call(scope, "agent", "POST", "/incidents", {
        **payload, "idempotency_key": uuid4().hex,
    }, expected=201) for _ in range(2)]
    actor_id, role, _ = scope["actors"]["agent"]

    def attach(incident):
        return client.post(
            f"/api/v1/incidents/{incident['id']}/link",
            headers={"Authorization": f"Bearer {create_access_token(actor_id, role)}"},
            json={"version": 1, "ticket_id": ticket["ticket_id"], "ticket_version": ticket["version"],
                  "reason": "并发核对后拟关联"},
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(attach, incidents))
    assert sorted(item.status_code for item in outcomes) == [200, 409]
    winner, other = sorted(zip(outcomes, incidents, strict=True), key=lambda pair: pair[0].status_code)
    ledger = winner[0].json()["data"]
    identifier = ticket["ticket_id"]
    detached = call(scope, "agent", "POST", f"/incidents/{winner[1]['id']}/unlink", {
        "version": ledger["incident"]["version"], "ticket_id": identifier,
        "ticket_version": ledger["ticket_version"], "reason": "现场确认原关联识别有误",
    })
    reattached = call(scope, "agent", "POST", f"/incidents/{other[1]['id']}/link", {
        "version": 1, "ticket_id": identifier, "ticket_version": detached["ticket_version"], "reason": "现场确认后重关联",
    })
    assert reattached["incident"]["id"] == other[1]["id"]
    assert not call(scope, "agent", "GET", f"/incidents/{winner[1]['id']}")["ticket_ids"]
    latest = call(scope, "agent", "GET", f"/tickets/{identifier}")
    assert latest["resolve_due_at"] == ticket["resolve_due_at"]


def test_returned_incident_must_be_redispatched_and_can_confirm(scope):
    payload = {"title": "退回补派", "location": "事项退回测试地", "category_id": scope["category"],
               "occurred_at": datetime.now(timezone.utc).isoformat(), "idempotency_key": uuid4().hex}
    incident = call(scope, "agent", "POST", "/incidents", payload, expected=201)
    path = f"/incidents/{incident['id']}"
    dispatch = {"version": 1, "idempotency_key": uuid4().hex, "primary_department_id": scope["main"],
                "instructions": "核对责任部门"}
    call(scope, "agent", "POST", path + "/dispatch", dispatch)
    order = call(scope, "agent", "GET", path)["tasks"][0]
    returned = call(scope, "main", "POST", f"{path}/tasks/{order['id']}/return",
                    {"version": order["version"], "remark": "请求转交实际主管部门"})
    retry = {**dispatch, "version": returned["incident"]["version"], "idempotency_key": uuid4().hex,
             "primary_department_id": scope["support"]}
    assert call(scope, "agent", "POST", path + "/dispatch", retry, expected=409)["code"] == "INCIDENT_ALREADY_DISPATCHED"
    call(scope, "agent", "POST", path + "/dispatch", {**retry, "replace_task_id": order["id"]})
    new_task = next(item for item in call(scope, "agent", "GET", path)["tasks"] if item["status"] == "pending")
    submitted = call(scope, "support", "POST", f"{path}/tasks/{new_task['id']}/submit", task_result(new_task["version"]))
    result = call(scope, "agent", "POST", path + "/confirm", {
        "version": submitted["incident"]["version"], "public_facts": "排水口已疏通", "remark": "确认签认事实",
    })
    assert result["status"] == "resolved"


def test_paused_resolution_freezes_service_time_and_clears_pause(scope):
    from app.models import TicketRoundModel
    from app.services.ticket_rounds import save_round

    ticket = create_ticket(scope, "c1", "暂停期间完成处置")
    with SessionLocal.begin() as db:
        model = db.scalar(select(TicketModel).where(TicketModel.ticket_id == ticket["ticket_id"]))
        record = db.get(TicketRoundModel, (model.ticket_id, 1))
        stopped_at = datetime.now(timezone.utc)
        paused_at = stopped_at - timedelta(hours=2)
        model.sla_paused_at = paused_at
        model.resolve_due_at = stopped_at - timedelta(hours=1)
        record.pauses = [{"start": paused_at.isoformat(), "end": None, "reason": "待材料"}]
        model.status = "resolved"
        model.resolved_at = stopped_at
        updated = save_round(db, model)
        assert (model.resolve_due_at - stopped_at) == timedelta(hours=1)
        assert model.sla_paused_at is None
        assert ticket_sla(model, stopped_at, 4)[2] is False
        assert updated.pauses[0]["end"] == stopped_at.isoformat()


def test_policy_page_number_uses_source_position_with_repeated_text():
    from app.services.kb_service import KnowledgeBaseService

    repeated = "办理材料清单请提交现场照片。"
    pages = list(KnowledgeBaseService._split_source(f"{repeated}\f\f{repeated}"))
    assert [(text, page) for text, page, _ in pages] == [(repeated, 1), (repeated, 3)]
    assert pages[1][2] == len(repeated) + 2


def test_calendar_versions_lock_each_service_commitment(scope):
    payload = {"mode": "working", "weekly": {str(day): [[540, 1020]] for day in range(5)}}
    assert call(scope, "c1", "POST", "/sla/calendars", payload, expected=403)
    intake = call(scope, "admin", "POST", "/sla/calendars", payload, expected=201)
    ticket = call(scope, "c1", "POST", "/tickets", {
        "idempotency_key": uuid4().hex, "request_type": "投诉", "description": "验证旧承诺和新办结时限",
        "location": "测试地点", "source": "pytest",
    }, expected=201)["ticket"]
    accepted = call(scope, "admin", "POST", "/sla/calendars", {"mode": "continuous"}, expected=201)
    path = f"/tickets/{ticket['ticket_id']}"
    call(scope, "agent", "POST", path + "/accept", {
        "version": ticket["version"], "remark": "坐席确认受理", "category_id": scope["category"],
    })
    row = call(scope, "c1", "GET", path)["rounds"][0]
    assert row["accept_calendar_id"] == intake["id"]
    assert row["calendar_id"] == accepted["id"]
    assert row["accept_due_at"] == ticket["accept_due_at"]
    assert row["initial_resolve_due_at"] == row["resolve_due_at"]
