"""Run a synthetic incident through a seeded local CivicEcho installation."""
import argparse
from datetime import datetime, timezone
import json
import os
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
from uuid import uuid4


def run(base_url, password):
    suffix = uuid4().hex[:8]
    location = f"演练小区东门 {suffix}"

    def call(method, path, token=None, payload=None):
        request = Request(f"{base_url}/api/v1{path}", method=method)
        if token:
            request.add_header("Authorization", f"Bearer {token}")
        if payload is not None:
            request.add_header("Content-Type", "application/json")
            request.data = json.dumps(payload, ensure_ascii=False).encode()
        try:
            with urlopen(request, timeout=20) as response:
                return json.load(response)["data"]
        except HTTPError as error:
            reason = json.load(error).get("error", {})
            raise RuntimeError(f"{method} {path}: HTTP {error.code} {reason.get('code')}") from None

    def login(username):
        return call("POST", "/auth/login", payload={"username": username, "password": password})["access_token"]

    agent, admin, citizen = (login(f"{role}_local") for role in ("agent", "admin", "citizen"))
    other_citizen = call("POST", "/auth/register", payload={
        "username": f"incident-demo-{suffix}", "password": f"Demo1-{uuid4().hex}",
        "display_name": "隔离演练居民",
    })["access_token"]
    departments = call("GET", "/departments", agent)
    categories = call("GET", "/categories", agent)
    if isinstance(departments, dict):
        departments = departments["items"]
    if isinstance(categories, dict):
        categories = categories["items"]
    department, support = [row["id"] for row in departments if row.get("is_active", True)][:2]

    def leaf(items):
        for item in items:
            children = item.get("children") or []
            if item.get("is_active", True) and item.get("level") == 3:
                return item["id"]
            result = leaf(children)
            if result is not None:
                return result
        return None

    category = leaf(categories)
    if category is None:
        raise RuntimeError("Demo requires a seeded leaf category")

    tickets = []
    for label, owner in (("东门通行", citizen), ("路面积水", other_citizen)):
        ticket = call("POST", "/tickets", owner, {
            "idempotency_key": uuid4().hex, "request_type": "投诉", "location": location,
            "description": f"{label}受影响，请核查现场排水口", "source": "web",
        })["ticket"]
        path = f"/tickets/{ticket['ticket_id']}"
        tickets.append(call("POST", f"{path}/accept", agent, {
            "version": ticket["version"], "remark": "确认现场设施故障", "category_id": category,
        }))

    incident = call("POST", "/incidents", agent, {
        "idempotency_key": uuid4().hex, "title": "小区东门排水故障", "location": location,
        "category_id": category, "occurred_at": datetime.now(timezone.utc).isoformat(),
    })
    path = f"/incidents/{incident['id']}"
    linked = []
    for ticket in tickets:
        link = call("POST", f"{path}/link", agent, {
            "version": incident["version"], "ticket_id": ticket["ticket_id"],
            "ticket_version": ticket["version"], "reason": "同一设施、时间接近，坐席核实为同一事件",
        })
        linked.append((ticket["ticket_id"], link["ticket_version"]))
        incident = link["incident"]
    call("POST", f"{path}/dispatch", agent, {
        "version": incident["version"], "idempotency_key": uuid4().hex, "primary_department_id": department,
        "support_department_ids": [support], "instructions": "检查排水口并复核现场通行条件",
    })
    facts = "主办与协办完成检查，东门排水口已疏通"
    for task in call("GET", path, agent)["tasks"]:
        call("POST", f"{path}/tasks/{task['id']}/submit", admin, {
            "version": task["version"], "remark": "现场复核通过", "result_summary": "现场积水已处理",
            "result_measures": "清理排水口并试排", "result_outcome": "resolved", "public_content": facts,
        })
    incident = call("GET", path, agent)
    result = call("POST", f"{path}/confirm", agent, {
        "version": incident["version"], "remark": "确认主办公示事实", "public_facts": facts,
    })
    for (ticket_id, version), public_reply in zip(linked, (
        "东门通行条件已恢复，请核对现场或联系坐席。",
        "东门排水已恢复，如该处再积水可提交新的现场材料。",
    ), strict=True):
        prepared = call("POST", f"{path}/tickets/{ticket_id}/prepare-reply", agent, {
            "ticket_version": version, "result_version": result["result_version"],
        })
        call("POST", f"/tickets/{ticket_id}/review-resolve", agent, {
            "version": prepared["ticket_version"], "remark": "审核本单实际影响",
            "resolution_summary": "已验证共同处置事实", "resolution_measures": facts,
            "resolution_outcome": "resolved", "public_reply": public_reply,
        })
    first_id, second_id = (ticket_id for ticket_id, _ in linked)
    first = call("GET", f"/tickets/{first_id}", citizen)
    second = call("GET", f"/tickets/{second_id}", other_citizen)
    if not first.get("public_reply") or not second.get("public_reply") or first["public_reply"] == second["public_reply"]:
        raise RuntimeError("The two citizens did not receive separate replies")
    return {"incident_id": incident["id"], "result_version": result["result_version"],
            "ticket_ids": [ticket_id for ticket_id, _ in linked], "shared_tasks": 2}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", required=True, help="Explicit loopback URL of the seeded demo API")
    args = parser.parse_args()
    address = urlsplit(args.base_url)
    if address.scheme not in {"http", "https"} or address.hostname not in {"127.0.0.1", "localhost", "::1"}:
        parser.error("Use a local demo API URL")
    password = os.environ.get("CIVICECHO_DEMO_PASSWORD")
    if not password:
        parser.error("Set CIVICECHO_DEMO_PASSWORD to the isolated demo seed password")
    print(json.dumps(run(args.base_url.rstrip("/"), password), ensure_ascii=False))


if __name__ == "__main__":
    main()
