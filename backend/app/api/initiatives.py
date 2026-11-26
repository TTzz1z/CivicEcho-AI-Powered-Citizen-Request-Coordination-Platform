"""Human-led remediation and comparable before/after observation windows."""
from datetime import datetime, timedelta, timezone
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, Query
from pydantic import AwareDatetime, BaseModel, Field, model_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..authorization import AuthorizationPolicy, Principal
from ..database import get_db
from ..errors import BusinessError, PermissionDenied, VersionConflict
from ..models import CategoryModel, DepartmentModel, IncidentLinkModel, IncidentModel, InitiativeIncidentModel, InitiativeModel, UserModel
from ..repositories.identity import AuditRepository
from ..schemas import SuccessResponse
from ..services.incidents import place_key
from .dependencies import get_user_principal
from .incidents import Reason, VersionedAction


router = APIRouter(prefix="/api/v1/initiatives", tags=["initiatives"])
MEASURE_VERSION = "incident-occurrence-v1"


class InitiativeCreate(BaseModel):
    title: str = Field(min_length=2, max_length=200)
    location: str = Field(min_length=2, max_length=500)
    category_id: int = Field(gt=0)
    department_id: int = Field(gt=0)
    owner_user_id: int = Field(gt=0)
    baseline_start: AwareDatetime
    baseline_end: AwareDatetime
    review_due_at: AwareDatetime

    @model_validator(mode="after")
    def check_dates(self):
        interval = self.baseline_end - self.baseline_start
        if not timedelta() < interval <= timedelta(days=365) or self.review_due_at <= self.baseline_end:
            raise ValueError("观察窗口须为正且不超过 365 天，复查日须在基线窗口之后")
        return self


class InitiativeLink(VersionedAction):
    incident_id: str = Field(min_length=1, max_length=36)


class Measure(VersionedAction):
    measures: Reason


class Review(VersionedAction):
    conclusion: Reason
    continue_work: bool = False


def _find(db, initiative_id, principal, *, version=None, owner=False):
    AuthorizationPolicy.require_roles(principal, "admin", "department_staff")
    row = db.get(InitiativeModel, initiative_id, with_for_update=version is not None)
    if not row:
        raise BusinessError("INITIATIVE_NOT_FOUND", "治理专项不存在", 404)
    if principal.role != "admin" and (
        principal.department_id != row.department_id or (owner and principal.user_id != row.owner_user_id)
    ):
        raise PermissionDenied()
    if version is not None and row.version != version:
        raise VersionConflict()
    return row


def _view(row):
    return {
        "id": row.id, "title": row.title, "category_id": row.category_id, "place_key": row.place_key,
        "department_id": row.department_id, "owner_user_id": row.owner_user_id,
        "status": row.status, "version": row.version, "baseline_start": row.baseline_start,
        "baseline_end": row.baseline_end, "implemented_at": row.implemented_at, "review_due_at": row.review_due_at,
        "measures": row.measures, "conclusion": row.conclusion, "review_snapshot": row.review_snapshot,
        "metric_version": MEASURE_VERSION,
    }


def _commit(db, principal, row, action, **details):
    AuditRepository(db).log(principal, action, resource_type="initiative", resource_id=row.id,
                            details=details, commit=False)
    db.commit()
    return SuccessResponse(data=_view(row))


def _window(row, which):
    if which == "baseline":
        return row.baseline_start, row.baseline_end
    if row.implemented_at is None:
        return None
    return row.implemented_at, row.implemented_at + (row.baseline_end - row.baseline_start)


def _window_query(row, window):
    begin, end = window
    return select(IncidentModel).where(
        IncidentModel.category_id == row.category_id, IncidentModel.place_key == row.place_key,
        IncidentModel.occurred_at >= begin, IncidentModel.occurred_at < end,
    )


def _stat(db, row, window, observed_at):
    matched = _window_query(row, window).where(IncidentModel.created_at <= observed_at).subquery()
    total, recurrences = db.execute(select(
        func.count(), func.count().filter(matched.c.recurrence_of_id.is_not(None)),
    ).select_from(matched)).one()
    # Reproduce review-time link membership even after later corrections.
    reports = db.scalar(select(func.count(func.distinct(IncidentLinkModel.ticket_id)))
                         .join(matched, matched.c.id == IncidentLinkModel.incident_id)
                         .where(IncidentLinkModel.linked_at <= observed_at,
                                (IncidentLinkModel.unlinked_at.is_(None) | (IncidentLinkModel.unlinked_at > observed_at))))
    return {"start": window[0].isoformat(), "end": window[1].isoformat(),
            "incidents": total, "recurrences": recurrences, "reports": reports}


@router.get("")
def list_initiatives(
    page: int = Query(1, ge=1), page_size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db), principal: Principal = Depends(get_user_principal),
):
    AuthorizationPolicy.require_roles(principal, "admin", "department_staff")
    query = select(InitiativeModel)
    if principal.role == "department_staff":
        query = query.where(InitiativeModel.department_id == principal.department_id)
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    rows = db.scalars(query.order_by(InitiativeModel.created_at.desc(), InitiativeModel.id)
                     .offset((page - 1) * page_size).limit(page_size))
    return SuccessResponse(data={"items": [_view(row) for row in rows], "page": page, "page_size": page_size, "total": total})


@router.post("", status_code=201)
def create_initiative(payload: InitiativeCreate, db: Session = Depends(get_db),
                      principal: Principal = Depends(get_user_principal)):
    AuthorizationPolicy.require_roles(principal, "admin")
    user = db.get(UserModel, payload.owner_user_id)
    category = db.get(CategoryModel, payload.category_id)
    department = db.get(DepartmentModel, payload.department_id)
    key = place_key(payload.location)
    if not key or payload.baseline_end > datetime.now(timezone.utc):
        raise BusinessError("INVALID_INITIATIVE_SCOPE", "地点与已完成的基线窗口必填", 422)
    if not category or not category.is_active or not department or not department.is_active:
        raise BusinessError("INVALID_INITIATIVE_SCOPE", "分类和责任部门须启用", 422)
    if not user or not user.is_active or user.role != "department_staff" or user.department_id != department.id:
        raise BusinessError("INVALID_ASSIGNEE", "专项责任人须属于责任部门", 422)
    row = InitiativeModel(id=str(uuid4()), place_key=key, **payload.model_dump(exclude={"location"}))
    db.add(row)
    return _commit(db, principal, row, "create_initiative")


@router.get("/{initiative_id}")
def get_initiative(initiative_id: str, db: Session = Depends(get_db),
                   principal: Principal = Depends(get_user_principal)):
    row = _find(db, initiative_id, principal)
    data = _view(row)
    if row.status == "closed" and row.review_snapshot:
        data.update(baseline=row.review_snapshot["baseline"], follow_up=row.review_snapshot["follow_up"])
        return SuccessResponse(data=data)
    now = datetime.now(timezone.utc)
    data["baseline"] = _stat(db, row, _window(row, "baseline"), now)
    follow_up = _window(row, "follow_up")
    data["follow_up"] = _stat(db, row, follow_up, now) if follow_up else None
    return SuccessResponse(data=data)


@router.get("/{initiative_id}/incidents")
def incidents(
    initiative_id: str, window: Literal["baseline", "follow_up", "linked"],
    page: int = Query(1, ge=1), page_size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db), principal: Principal = Depends(get_user_principal),
):
    row = _find(db, initiative_id, principal)
    if window == "linked":
        query = select(IncidentModel).join(InitiativeIncidentModel).where(
            InitiativeIncidentModel.initiative_id == row.id,
        )
    else:
        bounds = _window(row, window)
        if not bounds:
            raise BusinessError("OBSERVATION_NOT_STARTED", "专项措施尚未实施", 409)
        query = _window_query(row, bounds)
        if row.review_snapshot and row.status == "closed":
            query = query.where(IncidentModel.created_at <= datetime.fromisoformat(row.review_snapshot["observed_at"]))
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    rows = db.scalars(query.order_by(IncidentModel.occurred_at.desc(), IncidentModel.id)
                     .offset((page - 1) * page_size).limit(page_size))
    return SuccessResponse(data={"items": [{"id": item.id, "title": item.title, "occurred_at": item.occurred_at,
                                           "recurrence_of_id": item.recurrence_of_id} for item in rows],
                                 "page": page, "page_size": page_size, "total": total})


@router.post("/{initiative_id}/link")
def link_incident(initiative_id: str, payload: InitiativeLink, db: Session = Depends(get_db),
                  principal: Principal = Depends(get_user_principal)):
    AuthorizationPolicy.require_roles(principal, "admin")
    row = _find(db, initiative_id, principal, version=payload.version)
    incident = db.get(IncidentModel, payload.incident_id)
    if (row.status == "closed" or not incident or incident.category_id != row.category_id
            or incident.place_key != row.place_key or incident.occurred_at < row.baseline_start):
        raise BusinessError("INITIATIVE_LINK_NOT_ALLOWED", "事件须位于专项范围内", 409)
    if db.get(InitiativeIncidentModel, (row.id, incident.id)):
        raise BusinessError("INITIATIVE_LINK_EXISTS", "该事件已纳入专项", 409)
    db.add(InitiativeIncidentModel(initiative_id=row.id, incident_id=incident.id))
    row.version += 1
    return _commit(db, principal, row, "link_initiative_incident", incident_id=incident.id, reason=payload.remark)


@router.post("/{initiative_id}/start")
def start(initiative_id: str, payload: VersionedAction, db: Session = Depends(get_db),
          principal: Principal = Depends(get_user_principal)):
    AuthorizationPolicy.require_roles(principal, "admin")
    row = _find(db, initiative_id, principal, version=payload.version)
    if row.status != "draft":
        raise BusinessError("INVALID_INITIATIVE_STATE", "专项已开始", 409)
    row.status = "active"
    row.version += 1
    return _commit(db, principal, row, "start_initiative", reason=payload.remark)


@router.post("/{initiative_id}/implement")
def implement_measure(initiative_id: str, payload: Measure, db: Session = Depends(get_db),
                      principal: Principal = Depends(get_user_principal)):
    row = _find(db, initiative_id, principal, version=payload.version, owner=True)
    if row.status != "active":
        raise BusinessError("INVALID_INITIATIVE_STATE", "专项当前不可提交措施", 409)
    row.implemented_at = datetime.now(timezone.utc)
    row.review_due_at = max(row.review_due_at, _window(row, "follow_up")[1])
    row.measures = payload.measures
    row.status = "awaiting_review"
    row.version += 1
    return _commit(db, principal, row, "implement_initiative_measure", reason=payload.remark)


@router.post("/{initiative_id}/review")
def review(initiative_id: str, payload: Review, db: Session = Depends(get_db),
           principal: Principal = Depends(get_user_principal)):
    AuthorizationPolicy.require_roles(principal, "admin")
    row = _find(db, initiative_id, principal, version=payload.version)
    now = datetime.now(timezone.utc)
    if row.status != "awaiting_review" or row.review_due_at > now:
        raise BusinessError("OBSERVATION_INCOMPLETE", "复查期尚未结束", 409)
    snapshot = {"baseline": _stat(db, row, _window(row, "baseline"), now),
                "follow_up": _stat(db, row, _window(row, "follow_up"), now),
                "observed_at": now.isoformat(), "metric_version": MEASURE_VERSION}
    row.review_snapshot = snapshot
    row.conclusion = payload.conclusion
    row.status = "active" if payload.continue_work else "closed"
    row.version += 1
    return _commit(db, principal, row, "review_initiative", reason=payload.remark,
                   conclusion=payload.conclusion, snapshot=snapshot)
