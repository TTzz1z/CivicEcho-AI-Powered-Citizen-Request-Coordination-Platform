"""Administrative publication of immutable SLA calendar versions."""
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, status
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..authorization import AuthorizationPolicy, Principal
from ..database import get_db
from ..models import SlaCalendarModel
from ..repositories.identity import AuditRepository
from ..schemas import SuccessResponse
from ..services.ticket_rounds import validate_calendar
from .dependencies import get_user_principal


router = APIRouter(prefix="/api/v1/sla/calendars", tags=["sla"])


class CalendarInput(BaseModel):
    timezone: str = Field(default="Asia/Shanghai", max_length=64)
    mode: Literal["continuous", "working"]
    weekly: dict[str, list[tuple[int, int]]] = Field(default_factory=dict, max_length=7)
    overrides: dict[str, list[tuple[int, int]]] = Field(default_factory=dict, max_length=3660)

    @model_validator(mode="after")
    def check_schedule(self):
        validate_calendar(self.timezone, self.mode, self.weekly, self.overrides)
        return self


class CalendarRead(CalendarInput):
    id: int
    published_at: datetime


@router.get("", response_model=SuccessResponse[list[CalendarRead]])
def list_calendars(principal: Principal = Depends(get_user_principal), db: Session = Depends(get_db)):
    AuthorizationPolicy.require_roles(principal, "admin")
    rows = db.scalars(select(SlaCalendarModel).order_by(SlaCalendarModel.id.desc()).limit(100)).all()
    return SuccessResponse(data=[CalendarRead.model_validate(row, from_attributes=True) for row in rows])


@router.post("", status_code=status.HTTP_201_CREATED, response_model=SuccessResponse[CalendarRead])
def publish_calendar(
    payload: CalendarInput, principal: Principal = Depends(get_user_principal), db: Session = Depends(get_db),
):
    AuthorizationPolicy.require_roles(principal, "admin")
    calendar = SlaCalendarModel(**payload.model_dump(mode="json"))
    with db.begin_nested():
        db.add(calendar)
        db.flush()
        AuditRepository(db).log(principal, "publish_sla_calendar", resource_type="sla_calendar",
                                resource_id=str(calendar.id), commit=False)
    db.commit()
    return SuccessResponse(data=CalendarRead.model_validate(calendar, from_attributes=True))
