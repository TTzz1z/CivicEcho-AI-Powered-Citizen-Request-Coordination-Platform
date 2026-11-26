"""Incident coordination APIs. Citizen replies stay on the ticket APIs."""
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, model_validator
from sqlalchemy.orm import Session

from ..authorization import Principal
from ..database import get_db
from ..schemas import SuccessResponse, WorkOrderAction, WorkOrderResult
from ..services.incidents import IncidentService
from .dependencies import get_user_principal


router = APIRouter(prefix="/api/v1/incidents", tags=["incidents"])
Reason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=2000)]
Key = Annotated[str, StringConstraints(strip_whitespace=True, min_length=8, max_length=128)]


class IncidentCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    idempotency_key: Key
    title: str = Field(min_length=2, max_length=200)
    location: str = Field(min_length=2, max_length=500)
    category_id: int = Field(gt=0)
    occurred_at: AwareDatetime
    recurrence_of_id: str | None = Field(default=None, max_length=36)


class VersionedAction(BaseModel):
    version: int = Field(ge=1)
    remark: Reason


class LinkAction(BaseModel):
    version: int = Field(ge=1)
    ticket_version: int = Field(ge=1)
    ticket_id: str = Field(min_length=1, max_length=32)
    reason: Reason
    transfer_independent: bool = False


class DispatchAction(BaseModel):
    idempotency_key: Key
    version: int = Field(ge=1)
    primary_department_id: int = Field(gt=0)
    support_department_ids: list[Annotated[int, Field(gt=0)]] = Field(default_factory=list, max_length=12)
    instructions: Reason
    replace_task_id: str | None = Field(default=None, max_length=36)
    due_at: AwareDatetime | None = None


class ConfirmAction(VersionedAction):
    public_facts: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=5000)]


class PrepareReply(BaseModel):
    ticket_version: int = Field(ge=1)
    result_version: int = Field(ge=1)
    verification_department_id: int | None = Field(default=None, gt=0)
    verification_reason: Reason | None = None

    @model_validator(mode="after")
    def check_verification(self):
        if (self.verification_department_id is None) != (self.verification_reason is None):
            raise ValueError("个人差异核实须同时填写部门与原因")
        return self


class IncidentRead(BaseModel):
    id: str
    title: str
    location: str
    category_id: int
    occurred_at: datetime
    status: Literal["awaiting_dispatch", "processing", "awaiting_review", "resolved"]
    round_number: int
    version: int
    recurrence_of_id: str | None
    result_version: int | None = None


class IncidentTaskRead(BaseModel):
    id: str
    number: str
    type: str
    department_id: int
    assignee_user_id: int | None
    instructions: str
    status: str
    version: int
    result_summary: str | None
    result_measures: str | None
    public_content: str | None
    return_reason: str | None
    due_at: datetime | None


class IncidentResultRead(BaseModel):
    version: int
    public_facts: str


class IncidentResultHistoryRead(IncidentResultRead):
    round: int
    confirmed_at: datetime


class IncidentDetail(IncidentRead):
    tasks: list[IncidentTaskRead]
    result: IncidentResultRead | None
    result_history: list[IncidentResultHistoryRead] | None = None
    ticket_ids: list[str] | None = None


class IncidentCandidate(IncidentRead):
    matches: list[str]
    advisory_only: Literal[True]


class IncidentPage(BaseModel):
    items: list[IncidentRead]
    total: int
    page: int
    page_size: int


class IncidentLinkRead(BaseModel):
    incident: IncidentRead
    ticket_id: str
    ticket_version: int


class IncidentTaskActionRead(BaseModel):
    incident: IncidentRead
    task_version: int
    task_status: str


class ReplyPreparationRead(BaseModel):
    ticket_id: str
    ticket_version: int
    collaboration_status: str


def get_service(db: Session = Depends(get_db), principal: Principal = Depends(get_user_principal)):
    return IncidentService(db, principal)


@router.get("", response_model=SuccessResponse[IncidentPage])
def list_incidents(page: int = Query(1, ge=1), page_size: int = Query(20, ge=1, le=100),
                   service: IncidentService = Depends(get_service)):
    return SuccessResponse(data=service.list(page, page_size))


@router.get("/candidates", response_model=SuccessResponse[list[IncidentCandidate]])
def candidates(ticket_id: str = Query(min_length=1, max_length=32),
               service: IncidentService = Depends(get_service)):
    return SuccessResponse(data=service.candidates(ticket_id))


@router.post("", status_code=201, response_model=SuccessResponse[IncidentRead])
def create_incident(payload: IncidentCreate, service: IncidentService = Depends(get_service)):
    return SuccessResponse(data=service.create(payload))


@router.get("/{incident_id}", response_model=SuccessResponse[IncidentDetail], response_model_exclude_unset=True)
def incident_detail(incident_id: str, service: IncidentService = Depends(get_service)):
    return SuccessResponse(data=service.detail(incident_id))


@router.post("/{incident_id}/link", response_model=SuccessResponse[IncidentLinkRead])
def link_ticket(incident_id: str, payload: LinkAction, service: IncidentService = Depends(get_service)):
    return SuccessResponse(data=service.link(incident_id, payload))


@router.post("/{incident_id}/unlink", response_model=SuccessResponse[IncidentLinkRead])
def unlink_ticket(incident_id: str, payload: LinkAction, service: IncidentService = Depends(get_service)):
    return SuccessResponse(data=service.link(incident_id, payload, remove=True))


@router.post("/{incident_id}/dispatch", response_model=SuccessResponse[IncidentRead])
def dispatch_incident(incident_id: str, payload: DispatchAction, service: IncidentService = Depends(get_service)):
    return SuccessResponse(data=service.dispatch(incident_id, payload))


@router.post("/{incident_id}/tasks/{task_id}/submit", response_model=SuccessResponse[IncidentTaskActionRead])
def submit_task(incident_id: str, task_id: str, payload: WorkOrderResult,
                service: IncidentService = Depends(get_service)):
    return SuccessResponse(data=service.task_action(incident_id, task_id, payload))


@router.post("/{incident_id}/tasks/{task_id}/return", response_model=SuccessResponse[IncidentTaskActionRead])
def return_task(incident_id: str, task_id: str, payload: WorkOrderAction,
                service: IncidentService = Depends(get_service)):
    return SuccessResponse(data=service.task_action(incident_id, task_id, payload, returned=True))


@router.post("/{incident_id}/confirm", response_model=SuccessResponse[IncidentRead])
def confirm_result(incident_id: str, payload: ConfirmAction, service: IncidentService = Depends(get_service)):
    return SuccessResponse(data=service.confirm(incident_id, payload))


@router.post("/{incident_id}/reopen", response_model=SuccessResponse[IncidentRead])
def reopen_incident(incident_id: str, payload: VersionedAction, service: IncidentService = Depends(get_service)):
    return SuccessResponse(data=service.reopen(incident_id, payload))


@router.post("/{incident_id}/tickets/{ticket_id}/prepare-reply", response_model=SuccessResponse[ReplyPreparationRead])
def prepare_reply(incident_id: str, ticket_id: str, payload: PrepareReply,
                  service: IncidentService = Depends(get_service)):
    return SuccessResponse(data=service.prepare_reply(incident_id, ticket_id, payload))
