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
from ..models import CategoryModel, DepartmentModel, IncidentModel, InitiativeIncidentModel, InitiativeModel, InitiativeRoundModel, InitiativeLegacyReviewModel, UserModel
from ..repositories.analytics import initiative_stage
from ..repositories.identity import AuditRepository
from ..schemas import InitiativeStage, SuccessResponse
from ..services.incidents import IncidentService, place_key
from ..services.initiative_statistics import MEASURE_VERSION, capture_windows, window_statistics
from .dependencies import get_user_principal
from .incidents import Reason, VersionedAction


router = APIRouter(prefix="/api/v1/initiatives", tags=["initiatives"])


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


def _view(row, principal=None):
    return {
        "id": row.id, "title": row.title, "category_id": row.category_id, "place_key": row.place_key,
        "department_id": row.department_id, "owner_user_id": row.owner_user_id,
        "status": row.status, "version": row.version, "baseline_start": row.baseline_start,
        "baseline_end": row.baseline_end, "implemented_at": row.implemented_at, "review_due_at": row.review_due_at,
        "measures": row.measures, "conclusion": row.conclusion, "review_snapshot": row.review_snapshot if not principal or principal.role == "admin" else None,
        "metric_version": MEASURE_VERSION,
    }


def _commit(db, principal, row, action, **details):
    AuditRepository(db).log(principal, action, resource_type="initiative", resource_id=row.id,
                            details=details, commit=False)
    db.commit()
    return SuccessResponse(data=_view(row, principal))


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




def _visible_members(db, principal, members):
    if principal.role == "admin":
        return members
    ids = [item["id"] for item in members if principal.department_id in item["departments"]]
    if not ids:
        return []
    allowed = set(db.scalars(IncidentService(db, principal)._scope(select(IncidentModel.id).where(IncidentModel.id.in_(ids)))))
    return [item for item in members if item["id"] in allowed and item["id"] in ids]




def _scoped_snapshot(db, principal, snapshot):
    return {name: window_statistics(snapshot[name], _visible_members(db, principal, snapshot[name]["members"]))
            for name in ("baseline", "follow_up")}


def _round_view(db, principal, round):
    result = {"number": round.number, "implemented_at": round.implemented_at, "measures": round.measures,
              "conclusion": round.conclusion, "reviewed_at": round.reviewed_at,
              "snapshot_available": bool(round.snapshot)}
    if round.snapshot:
        result.update(_scoped_snapshot(db, principal, round.snapshot))
    return result


@router.get("")
def list_initiatives(
    page: int = Query(1, ge=1), page_size: int = Query(20, ge=1, le=100),
    stage: InitiativeStage | None = None,
    db: Session = Depends(get_db), principal: Principal = Depends(get_user_principal),
):
    AuthorizationPolicy.require_roles(principal, "admin", "department_staff")
    stage_column = initiative_stage()
    query = select(InitiativeModel, stage_column)
    if principal.role == "department_staff":
        query = query.where(InitiativeModel.department_id == principal.department_id)
    if stage is not None:
        query = query.where(stage_column == stage)
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    if stage == "review_due":
        query = query.order_by(InitiativeModel.review_due_at)
    rows = db.execute(query.order_by(InitiativeModel.created_at.desc(), InitiativeModel.id)
                      .offset((page - 1) * page_size).limit(page_size))
    items = [{**_view(row, principal), "stage": current_stage} for row, current_stage in rows]
    return SuccessResponse(data={"items": items, "page": page, "page_size": page_size, "total": total})


@router.get("/showcase")
def showcase(db: Session = Depends(get_db), principal: Principal = Depends(get_user_principal)):
    # The demo identifier is stable, while the content always comes from the database.
    from ..rain_showcase import sample_id
    AuthorizationPolicy.require_roles(principal, "admin", "department_staff")
    row = db.get(InitiativeModel, sample_id("initiative"))
    if not row or (principal.role == "department_staff" and principal.department_id != row.department_id):
        return SuccessResponse(data=None)
    return SuccessResponse(data={"id": row.id, "title": row.title})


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
    data = _view(row, principal)
    rounds = list(db.scalars(select(InitiativeRoundModel).where(InitiativeRoundModel.initiative_id == row.id)
                             .order_by(InitiativeRoundModel.number)))
    data["rounds"] = [_round_view(db, principal, item) for item in rounds]
    category = db.get(CategoryModel, row.category_id)
    department = db.get(DepartmentModel, row.department_id)
    owner = db.get(UserModel, row.owner_user_id)
    data.update(category_name=category.name if category else None,
                department_name=department.name if department else None,
                owner_name=owner.display_name if owner else None)
    data["aggregate_policy"] = "all_matching_incidents" if principal.role == "admin" else "authorized_department_incidents"
    legacy = db.get(InitiativeLegacyReviewModel, row.id)
    data["legacy_history"] = bool(legacy or (row.review_snapshot and not rounds))
    if legacy:
        data["legacy_review"] = {"conclusion": legacy.conclusion,
                                 "snapshot": legacy.snapshot if principal.role == "admin" else None}
    if rounds and rounds[-1].snapshot and row.status == "closed":
        data.update(_scoped_snapshot(db, principal, rounds[-1].snapshot))
        data["review_snapshot"] = {**_scoped_snapshot(db, principal, rounds[-1].snapshot),
            "observed_at": rounds[-1].reviewed_at.isoformat(), "metric_version": MEASURE_VERSION}
    elif row.status == "closed" and row.review_snapshot:
        # Old aggregate totals are known, but old membership was never saved.
        if principal.role == "admin":
            data.update(baseline=row.review_snapshot["baseline"], follow_up=row.review_snapshot["follow_up"])
        else:
            data.update(baseline=None, follow_up=None)
    else:
        now = datetime.now(timezone.utc)
        windows = {"baseline": _window(row, "baseline")}
        follow_up = _window(row, "follow_up")
        if follow_up:
            windows["follow_up"] = follow_up
        captured = capture_windows(db, row, windows, now)
        for name, window in captured.items():
            if name == "linked":
                continue
            data[name] = window_statistics(window, _visible_members(db, principal, window["members"]))
        data.setdefault("follow_up", None)
    return SuccessResponse(data=data)


@router.get("/{initiative_id}/post-closure-check")
def post_closure_check(initiative_id: str, page: int = Query(1, ge=1),
                       page_size: int = Query(10, ge=1, le=100),
                       db: Session = Depends(get_db), principal: Principal = Depends(get_user_principal)):
    row = _find(db, initiative_id, principal)
    last = db.scalar(select(InitiativeRoundModel).where(
        InitiativeRoundModel.initiative_id == row.id, InitiativeRoundModel.reviewed_at.is_not(None)
    ).order_by(InitiativeRoundModel.number.desc()).limit(1))
    if row.status != "closed" or not last or not last.reviewed_at:
        raise BusinessError("POST_CLOSURE_UNAVAILABLE", "结项复查记录不可用", 409)
    now = datetime.now(timezone.utc)
    captured = capture_windows(db, row, {"check": (last.reviewed_at + timedelta(microseconds=1), now)}, now)["check"]
    members = _visible_members(db, principal, captured["members"])
    stats = window_statistics(captured, members)
    members.sort(key=lambda item: (item["occurred_at"], item["id"]), reverse=True)
    items = members[(page - 1) * page_size:page * page_size]
    allowed = IncidentService(db, principal).authorized_recurrence_ids(
        [item["recurrence_of_id"] for item in items if item["recurrence_of_id"]])
    result = [{"id": item["id"], "title": item["title"], "occurred_at": item["occurred_at"],
               "recurrence_of_id": item["recurrence_of_id"] if item["recurrence_of_id"] in allowed else None,
               "is_recurrence": bool(item["recurrence_of_id"])} for item in items]
    return SuccessResponse(data={"stats": stats, "items": result, "page": page,
                                 "page_size": page_size, "total": len(members), "checked_at": now})


@router.get("/{initiative_id}/incidents")
def incidents(
    initiative_id: str, window: Literal["baseline", "follow_up", "linked"],
    round_number: int | None = Query(None, ge=1),
    page: int = Query(1, ge=1), page_size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db), principal: Principal = Depends(get_user_principal),
):
    row = _find(db, initiative_id, principal)
    selected_round = None
    if round_number is not None:
        selected_round = db.get(InitiativeRoundModel, (row.id, round_number))
        if not selected_round:
            raise BusinessError("INITIATIVE_ROUND_NOT_FOUND", "专项轮次不存在", 404)
    elif row.status == "closed":
        selected_round = db.scalar(select(InitiativeRoundModel).where(InitiativeRoundModel.initiative_id == row.id)
                                   .order_by(InitiativeRoundModel.number.desc()).limit(1))
    if selected_round and selected_round.snapshot:
        members = _visible_members(db, principal, selected_round.snapshot[window]["members"])
        members.sort(key=lambda item: (item["occurred_at"], item["id"]), reverse=True)
        total = len(members)
        items = members[(page - 1) * page_size:page * page_size]
    elif window != "linked" and row.status == "closed" and not selected_round:
        raise BusinessError("LEGACY_SNAPSHOT_MEMBERS_UNAVAILABLE", "历史复查未保存事件明细", 409)
    else:
        if window == "linked":
            query = select(IncidentModel).join(InitiativeIncidentModel).where(InitiativeIncidentModel.initiative_id == row.id)
        else:
            if selected_round:
                bounds = ((row.baseline_start, row.baseline_end) if window == "baseline" else
                          (selected_round.implemented_at, selected_round.implemented_at + row.baseline_end - row.baseline_start))
            else:
                bounds = _window(row, window)
            if not bounds:
                raise BusinessError("OBSERVATION_NOT_STARTED", "专项措施尚未实施", 409)
            query = _window_query(row, bounds)
        query = IncidentService(db, principal)._scope(query)
        total = db.scalar(select(func.count()).select_from(query.subquery()))
        rows = db.scalars(query.order_by(IncidentModel.occurred_at.desc(), IncidentModel.id)
                          .offset((page - 1) * page_size).limit(page_size))
        items = [{"id": item.id, "title": item.title, "occurred_at": item.occurred_at,
                  "recurrence_of_id": item.recurrence_of_id} for item in rows]
    targets = [item["recurrence_of_id"] for item in items if item["recurrence_of_id"]]
    allowed = IncidentService(db, principal).authorized_recurrence_ids(targets)
    result = [{"id": item["id"], "title": item["title"], "occurred_at": item["occurred_at"],
               "recurrence_of_id": item["recurrence_of_id"] if item["recurrence_of_id"] in allowed else None,
               "is_recurrence": bool(item["recurrence_of_id"])} for item in items]
    return SuccessResponse(data={"items": result, "page": page, "page_size": page_size, "total": total})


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
    number = (db.scalar(select(func.max(InitiativeRoundModel.number)).where(InitiativeRoundModel.initiative_id == row.id)) or 0) + 1
    db.add(InitiativeRoundModel(initiative_id=row.id, number=number, implemented_at=row.implemented_at, measures=payload.measures))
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
    round = db.scalar(select(InitiativeRoundModel).where(InitiativeRoundModel.initiative_id == row.id)
                      .order_by(InitiativeRoundModel.number.desc()).limit(1))
    # Legacy in-progress initiatives have one known current measure, not invented older rounds.
    if round is None:
        round = InitiativeRoundModel(initiative_id=row.id, number=1, implemented_at=row.implemented_at,
                                     measures=row.measures or "")
        db.add(round)
    frozen = capture_windows(db, row, {"baseline": _window(row, "baseline"), "follow_up": _window(row, "follow_up")}, now)
    round.snapshot = frozen
    round.conclusion = payload.conclusion
    round.reviewed_at = now
    snapshot = {name: window_statistics(frozen[name], frozen[name]["members"]) for name in ("baseline", "follow_up")}
    snapshot.update(observed_at=now.isoformat(), metric_version=MEASURE_VERSION,
                    aggregate_policy="all_matching_incidents")
    row.review_snapshot = snapshot
    row.conclusion = payload.conclusion
    row.status = "active" if payload.continue_work else "closed"
    if payload.continue_work:
        row.implemented_at = None
        row.measures = None
    row.version += 1
    return _commit(db, principal, row, "review_initiative", reason=payload.remark,
                   conclusion=payload.conclusion, snapshot=snapshot)
