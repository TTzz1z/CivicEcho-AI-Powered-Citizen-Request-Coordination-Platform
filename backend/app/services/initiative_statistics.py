"""Frozen observation membership and statistics shared by reviews and demo data."""

from datetime import datetime
from sqlalchemy import and_, or_, select
from ..models import IncidentLinkModel, IncidentModel, InitiativeIncidentModel, WorkOrderModel
from .incidents import ACTIVE_ORDER_STATES

MEASURE_VERSION = "incident-occurrence-v1"


def capture_windows(db, row, windows, observed_at):
    # One statement gives both windows and their incident/link/task membership the
    # same database snapshot. Timestamps alone cannot exclude a late commit.
    conditions = [
        and_(IncidentModel.occurred_at >= a, IncidentModel.occurred_at < b) for a, b in windows.values()
    ]
    query = (
        select(
            IncidentModel,
            IncidentLinkModel.ticket_id,
            WorkOrderModel.department_id,
            InitiativeIncidentModel.incident_id,
        )
        .outerjoin(
            IncidentLinkModel,
            and_(
                IncidentLinkModel.incident_id == IncidentModel.id,
                IncidentLinkModel.linked_at <= observed_at,
                or_(IncidentLinkModel.unlinked_at.is_(None), IncidentLinkModel.unlinked_at > observed_at),
            ),
        )
        .outerjoin(
            InitiativeIncidentModel,
            and_(
                InitiativeIncidentModel.incident_id == IncidentModel.id,
                InitiativeIncidentModel.initiative_id == row.id,
                InitiativeIncidentModel.linked_at <= observed_at,
            ),
        )
        .outerjoin(
            WorkOrderModel,
            and_(
                WorkOrderModel.incident_id == IncidentModel.id,
                WorkOrderModel.incident_round == IncidentModel.round_number,
                WorkOrderModel.status.in_(ACTIVE_ORDER_STATES),
            ),
        )
        .where(
            IncidentModel.category_id == row.category_id,
            IncidentModel.place_key == row.place_key,
            IncidentModel.created_at <= observed_at,
            or_(*conditions, InitiativeIncidentModel.incident_id.is_not(None)),
        )
    )
    entries = {}
    for incident, ticket_id, department_id, linked_id in db.execute(query):
        item = entries.setdefault(
            incident.id,
            {
                "id": incident.id,
                "title": incident.title,
                "occurred_at": incident.occurred_at.isoformat(),
                "recurrence_of_id": incident.recurrence_of_id,
                "departments": [],
                "reports": [],
                "linked": bool(linked_id),
            },
        )
        if ticket_id and ticket_id not in item["reports"]:
            item["reports"].append(ticket_id)
        if department_id is not None and department_id not in item["departments"]:
            item["departments"].append(department_id)
    captured = {
        name: {
            "start": a.isoformat(),
            "end": b.isoformat(),
            "members": [
                item for item in entries.values() if a <= datetime.fromisoformat(item["occurred_at"]) < b
            ],
        }
        for name, (a, b) in windows.items()
    }
    captured["linked"] = {"members": [item for item in entries.values() if item["linked"]]}
    return captured


def window_statistics(window, members):
    return {
        "start": window["start"],
        "end": window["end"],
        "incidents": len(members),
        "recurrences": sum(bool(item["recurrence_of_id"]) for item in members),
        "reports": len({ticket for item in members for ticket in item["reports"]}),
    }
