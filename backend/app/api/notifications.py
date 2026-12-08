import asyncio
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import logging
import threading
import time

from fastapi import APIRouter, Depends, Header, Query, Request
from fastapi.responses import StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import AwareDatetime, BaseModel
from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from ..authorization import AuthorizationPolicy, Principal
from ..config import get_settings
from ..database import SessionLocal, get_db
from ..errors import AuthenticationError, BusinessError, PermissionDenied
from ..models import NotificationOutboxModel, UserModel
from ..repositories.aftercare import (
    NOTIFICATION_PG_CHANNEL,
    AftercareRepository,
    NotificationRepository,
)
from ..repositories.identity import AuditRepository
from ..schemas import NotificationChannelRead, NotificationList, NotificationRead, SuccessResponse
from ..security import decode_access_token
from ..services.aftercare_service import AftercareService
from .dependencies import _authenticate, bearer, get_user_principal


logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/notifications", tags=["notifications"])

_SSE_POLL_INTERVAL_SECONDS = 2.0
_SSE_PING_INTERVAL_SECONDS = 20.0
_SSE_MAX_SECONDS = 240.0
_SSE_MAX_CONCURRENT_PER_USER = 3


class _StreamTokenRevoked(Exception):
    """Raised when a streaming session's JWT token_version is revoked or user disabled."""


@dataclass(frozen=True)
class _StreamAuth:
    principal: Principal
    token_version: int


@dataclass(eq=False)
class _StreamSubscription:
    user_id: int
    loop: asyncio.AbstractEventLoop
    event: asyncio.Event


def _psycopg_dsn(database_url: str) -> str | None:
    if not database_url:
        return None
    if database_url.startswith("postgresql+psycopg://"):
        return "postgresql://" + database_url[len("postgresql+psycopg://"):]
    if database_url.startswith("postgresql://") or database_url.startswith("postgres://"):
        return database_url
    return None


class NotificationStreamBroker:
    """Shared PostgreSQL LISTEN/NOTIFY fan-out with per-user concurrency caps and poll fallback."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subscribers: dict[int, set[_StreamSubscription]] = defaultdict(set)
        self._listener_thread: threading.Thread | None = None
        self._stop_event = threading.Event()
        self._listen_enabled = True

    def active_count(self, user_id: int) -> int:
        with self._lock:
            return len(self._subscribers.get(user_id, ()))

    def subscribe(self, user_id: int, loop: asyncio.AbstractEventLoop) -> _StreamSubscription:
        sub = _StreamSubscription(user_id=user_id, loop=loop, event=asyncio.Event())
        with self._lock:
            current = self._subscribers[user_id]
            if len(current) >= _SSE_MAX_CONCURRENT_PER_USER:
                raise BusinessError(
                    "SSE_TOO_MANY_CONNECTIONS",
                    f"实时通知连接数已达上限（最多 {_SSE_MAX_CONCURRENT_PER_USER} 个），请关闭多余标签页",
                    429,
                    {"retry_after": 10, "max_connections": _SSE_MAX_CONCURRENT_PER_USER},
                )
            current.add(sub)
            self._ensure_listener_locked()
        return sub

    def unsubscribe(self, sub: _StreamSubscription) -> None:
        with self._lock:
            subs = self._subscribers.get(sub.user_id)
            if subs is not None:
                subs.discard(sub)
                if not subs:
                    self._subscribers.pop(sub.user_id, None)

    def notify_local(self, user_id: int) -> None:
        with self._lock:
            targets = list(self._subscribers.get(user_id, ()))
        for sub in targets:
            try:
                if not sub.loop.is_closed():
                    sub.loop.call_soon_threadsafe(sub.event.set)
            except RuntimeError:
                pass

    def reset_for_tests(self) -> None:
        with self._lock:
            self._subscribers.clear()

    def _ensure_listener_locked(self) -> None:
        if not self._listen_enabled:
            return
        if self._listener_thread is not None and self._listener_thread.is_alive():
            return
        dsn = _psycopg_dsn(get_settings().database_url)
        if not dsn:
            return
        self._stop_event.clear()
        thread = threading.Thread(
            target=self._listen_loop,
            name="pg-notification-listener",
            daemon=True,
        )
        self._listener_thread = thread
        thread.start()

    def _listen_loop(self) -> None:
        try:
            import psycopg
        except ImportError:
            logger.warning("psycopg unavailable for PG LISTEN; using polling fallback")
            return
        backoff = 1.0
        while not self._stop_event.is_set():
            with self._lock:
                has_subs = bool(self._subscribers)
            if not has_subs:
                time.sleep(0.5)
                continue
            dsn = _psycopg_dsn(get_settings().database_url)
            if not dsn:
                return
            try:
                with psycopg.connect(dsn, autocommit=True, connect_timeout=5) as conn:
                    conn.execute(f"LISTEN {NOTIFICATION_PG_CHANNEL}")
                    backoff = 1.0
                    while not self._stop_event.is_set():
                        with self._lock:
                            if not self._subscribers:
                                break
                        for notify in conn.notifies(timeout=1.0):
                            try:
                                uid = int((notify.payload or "").strip())
                            except ValueError:
                                continue
                            self.notify_local(uid)
            except Exception as exc:
                logger.debug("PG LISTEN reconnect after error: %s", type(exc).__name__)
                self._stop_event.wait(backoff)
                backoff = min(backoff * 2.0, 10.0)


_notification_broker = NotificationStreamBroker()


def get_service(db: Session = Depends(get_db)) -> AftercareService:
    return AftercareService(AftercareRepository(db), NotificationRepository(db), AuditRepository(db))


async def get_stream_auth(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
) -> _StreamAuth:
    """Authenticate SSE caller using a short-lived DB session that closes before streaming."""
    def _auth() -> _StreamAuth:
        with SessionLocal() as db:
            principal = _authenticate(credentials, db)
        if principal.kind == "service":
            raise PermissionDenied()
        if principal.kind != "user" or credentials is None:
            raise AuthenticationError()
        payload = decode_access_token(credentials.credentials)
        token_ver = int(payload.get("ver", 1))
        return _StreamAuth(principal=principal, token_version=token_ver)

    return await run_in_threadpool(_auth)


async def get_stream_principal(
    auth: _StreamAuth = Depends(get_stream_auth),
) -> Principal:
    return auth.principal


def _format_sse(event: str, data: object, event_id: str | None = None) -> str:
    lines: list[str] = []
    if event_id:
        lines.append(f"id: {event_id}")
    lines.append(f"event: {event}")
    payload = data if isinstance(data, str) else json.dumps(data, ensure_ascii=False, default=str)
    for line in payload.splitlines() or [""]:
        lines.append(f"data: {line}")
    return "\n".join(lines) + "\n\n"


def _fetch_stream_batch(
    user_id: int,
    raw_last_id: str | None,
    cursor: tuple[datetime, str] | None,
    *,
    initial: bool,
    expected_token_version: int | None = None,
) -> tuple[int, list[tuple[str, dict]], tuple[datetime, str] | None]:
    with SessionLocal() as db:
        if expected_token_version is not None:
            user = db.get(UserModel, user_id)
            if (
                not user
                or not user.is_active
                or int(getattr(user, "token_version", 1) or 1) != expected_token_version
            ):
                raise _StreamTokenRevoked()
        repo = NotificationRepository(db)
        effective_cursor = repo.resolve_stream_cursor(user_id, raw_last_id) if initial else cursor
        unread_count, items, next_cursor = repo.stream_updates(user_id, effective_cursor)
        serialized = [
            (
                f"{item.created_at.isoformat()}|{item.id}",
                NotificationRead.model_validate(item).model_dump(mode="json"),
            )
            for item in items
        ]
        return unread_count, serialized, next_cursor


@router.get("/stream")
async def stream_notifications(
    request: Request,
    last_event_id_header: str | None = Header(default=None, alias="Last-Event-ID"),
    last_event_id_query: str | None = Query(default=None, alias="last_event_id"),
    auth: _StreamAuth = Depends(get_stream_auth),
):
    principal = auth.principal
    expected_ver = auth.token_version
    raw_last_id = (last_event_id_header or last_event_id_query or "").strip() or None
    subscription = _notification_broker.subscribe(principal.user_id, asyncio.get_running_loop())

    async def event_generator():
        started_at = time.monotonic()
        poll_interval = max(0.05, _SSE_POLL_INTERVAL_SECONDS)
        ping_interval = max(0.1, _SSE_PING_INTERVAL_SECONDS)
        max_seconds = max(0.1, _SSE_MAX_SECONDS)
        cursor: tuple[datetime, str] | None = None
        last_unread: int | None = None
        last_ping_at = started_at

        try:
            unread_count, items, cursor = await run_in_threadpool(
                _fetch_stream_batch,
                principal.user_id,
                raw_last_id,
                None,
                initial=True,
                expected_token_version=expected_ver,
            )
            yield _format_sse("unread_count", {"unread_count": unread_count})
            last_unread = unread_count
            for event_id, item_payload in items:
                yield _format_sse("notification", item_payload, event_id=event_id)
                last_ping_at = time.monotonic()

            while (time.monotonic() - started_at) < max_seconds:
                if await request.is_disconnected():
                    break
                remaining = max_seconds - (time.monotonic() - started_at)
                if remaining <= 0:
                    break
                wait_timeout = min(poll_interval, remaining)
                try:
                    await asyncio.wait_for(subscription.event.wait(), timeout=wait_timeout)
                    subscription.event.clear()
                except asyncio.TimeoutError:
                    pass
                if await request.is_disconnected():
                    break

                unread_count, items, cursor = await run_in_threadpool(
                    _fetch_stream_batch,
                    principal.user_id,
                    None,
                    cursor,
                    initial=False,
                    expected_token_version=expected_ver,
                )
                if unread_count != last_unread:
                    yield _format_sse("unread_count", {"unread_count": unread_count})
                    last_unread = unread_count
                for event_id, item_payload in items:
                    yield _format_sse("notification", item_payload, event_id=event_id)
                    last_ping_at = time.monotonic()

                now_mono = time.monotonic()
                if (now_mono - last_ping_at) >= ping_interval:
                    yield _format_sse("ping", {"ts": datetime.now(timezone.utc).isoformat()})
                    last_ping_at = now_mono
        except _StreamTokenRevoked:
            yield _format_sse(
                "error",
                {"code": "TOKEN_REVOKED", "message": "登录凭据已失效，请重新登录"},
            )
        except SQLAlchemyError:
            yield _format_sse(
                "error",
                {"code": "STREAM_UNAVAILABLE", "message": "通知流暂时不可用，请回退轮询"},
            )
        except asyncio.CancelledError:
            return
        finally:
            _notification_broker.unsubscribe(subscription)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream; charset=utf-8",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("", response_model=SuccessResponse[NotificationList], response_model_exclude_none=True)
def list_notifications(
    page: int = Query(default=1, ge=1), page_size: int = Query(default=20, ge=1, le=100),
    unread_only: bool = False, principal: Principal = Depends(get_user_principal),
    service: AftercareService = Depends(get_service),
):
    return SuccessResponse(data=service.list_notifications(principal, page, page_size, unread_only))


@router.post("/{notification_id}/read", response_model=SuccessResponse[NotificationRead], response_model_exclude_none=True)
def read_notification(notification_id: str, principal: Principal = Depends(get_user_principal),
                      service: AftercareService = Depends(get_service)):
    return SuccessResponse(data=service.read_notification(notification_id, principal))


@router.post("/read-all", response_model=SuccessResponse[dict])
def read_all(principal: Principal = Depends(get_user_principal), service: AftercareService = Depends(get_service)):
    return SuccessResponse(data={"read_count": service.read_all_notifications(principal)})


@router.get("/channels", response_model=SuccessResponse[list[NotificationChannelRead]])
def channels(_: Principal = Depends(get_user_principal)):
    return SuccessResponse(data=[
        NotificationChannelRead(channel="in_app", label="站内通知", enabled=True, phase="P1"),
        NotificationChannelRead(channel="sms", label="短信", enabled=False, phase="reserved"),
        NotificationChannelRead(channel="wechat", label="微信公众号/小程序", enabled=False, phase="reserved"),
        NotificationChannelRead(channel="email", label="邮件", enabled=False, phase="reserved"),
        NotificationChannelRead(channel="government_message", label="政务消息中心", enabled=False, phase="reserved"),
    ])


class DeliveryStatus(BaseModel):
    id: str
    title: str
    ticket_id: str | None
    event_type: str | None = None
    status: str
    retry_count: int
    error_message: str | None = None
    created_at: datetime
    next_retry_at: datetime | None
    sent_at: datetime | None


class FailedDeliveries(BaseModel):
    items: list[DeliveryStatus]
    total: int


class ReplayDelivery(BaseModel):
    # Older exhausted deliveries may have no retry timestamp.
    observed_retry_at: AwareDatetime | None


def delivery_for_admin(db: Session, delivery_id: str, *, lock: bool = False):
    statement = select(NotificationOutboxModel).where(
        NotificationOutboxModel.id == delivery_id, NotificationOutboxModel.channel == "in_app",
    )
    item = db.scalar(statement.with_for_update() if lock else statement)
    if item is None:
        raise BusinessError("DELIVERY_NOT_FOUND", "未找到该站内通知投递记录", 404)
    return item


@router.get("/delivery/failed", response_model=SuccessResponse[FailedDeliveries])
def failed_deliveries(page: int = Query(1, ge=1), page_size: int = Query(10, ge=1, le=100),
                      principal: Principal = Depends(get_user_principal), db: Session = Depends(get_db)):
    AuthorizationPolicy.require_roles(principal, "admin")
    failed = select(NotificationOutboxModel).where(
        NotificationOutboxModel.status == "failed", NotificationOutboxModel.channel == "in_app",
    )
    total = db.scalar(select(func.count()).select_from(failed.subquery()))
    items = db.scalars(failed.order_by(NotificationOutboxModel.created_at.desc(), NotificationOutboxModel.id)
                       .offset((page - 1) * page_size).limit(page_size))
    return SuccessResponse(data=FailedDeliveries(
        items=[DeliveryStatus.model_validate(item, from_attributes=True) for item in items], total=total,
    ))


@router.get("/delivery/items/{delivery_id}", response_model=SuccessResponse[DeliveryStatus])
def delivery_status(delivery_id: str, principal: Principal = Depends(get_user_principal), db: Session = Depends(get_db)):
    AuthorizationPolicy.require_roles(principal, "admin")
    item = delivery_for_admin(db, delivery_id)
    return SuccessResponse(data=DeliveryStatus.model_validate(item, from_attributes=True))


@router.post("/delivery/items/{delivery_id}/replay", response_model=SuccessResponse[DeliveryStatus])
def replay_delivery(delivery_id: str, body: ReplayDelivery, principal: Principal = Depends(get_user_principal),
                    db: Session = Depends(get_db)):
    AuthorizationPolicy.require_roles(principal, "admin")
    item = delivery_for_admin(db, delivery_id, lock=True)
    if item.status == "failed":
        if item.next_retry_at != body.observed_retry_at:
            raise BusinessError("DELIVERY_CHANGED", "投递结果已更新，请刷新后重试", 409)
        AuditRepository(db).log(principal, "notification_replay", resource_type="notification_outbox",
                                resource_id=item.id, details={"previous_attempts": item.retry_count}, commit=False)
        item.status = "pending"
        item.retry_count = 0
        item.error_message = None
        item.next_retry_at = datetime.now(timezone.utc)
        db.commit()
    return SuccessResponse(data=DeliveryStatus.model_validate(item, from_attributes=True))
