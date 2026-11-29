from datetime import datetime, timezone
from uuid import uuid4

import pytest
from sqlalchemy import func, select

from app.api.notifications import ReplayDelivery, delivery_status, failed_deliveries, replay_delivery
from app.authorization import Principal
from app.database import SessionLocal
from app.errors import BusinessError, PermissionDenied
from app.models import AuditLogModel, NotificationModel, NotificationOutboxModel
from app.worker import process_outbox


def test_failed_in_app_delivery_replays_once_and_preserves_recipient(persisted_kb_admin, monkeypatch):
    admin = persisted_kb_admin
    item_id = str(uuid4())
    event_key = f"test-recovery-{item_id}"
    with SessionLocal() as db:
        db.add(NotificationOutboxModel(
            id=item_id, event_type="ticket_assigned", recipient_user_id=admin.user_id,
            title="办理任务", content="请查看任务", channel="in_app", status="pending",
            max_retries=1, idempotency_key=event_key,
            created_at=datetime(2000, 1, 1, tzinfo=timezone.utc),
        ))
        db.commit()
        execute = db.execute

        def transient_failure(statement, *args, **kwargs):
            if (getattr(getattr(statement, "table", None), "name", "") == "notifications"
                    and statement.compile().params.get("event_key") == event_key):
                raise RuntimeError("isolated notification delivery failure")
            return execute(statement, *args, **kwargs)

        with monkeypatch.context() as patch:
            patch.setattr(db, "execute", transient_failure)
            process_outbox(db)
        failed = delivery_status(item_id, admin, db).data
        assert failed.status == "failed" and failed.retry_count == 1
        assert item_id in [row.id for row in failed_deliveries(1, 100, admin, db).data.items]
        retry = ReplayDelivery(observed_retry_at=failed.next_retry_at)
        for role in ("citizen", "department_staff", "agent"):
            other = Principal("user", role=role)
            with pytest.raises(PermissionDenied):
                failed_deliveries(1, 10, other, db)
            with pytest.raises(PermissionDenied):
                delivery_status(item_id, other, db)
            with pytest.raises(PermissionDenied):
                replay_delivery(item_id, retry, other, db)
        with pytest.raises(BusinessError, match="投递结果已更新"):
            replay_delivery(item_id, ReplayDelivery(observed_retry_at=datetime(2000, 1, 1, tzinfo=timezone.utc)), admin, db)
        assert replay_delivery(item_id, retry, admin, db).data.status == "pending"
        assert replay_delivery(item_id, retry, admin, db).data.status == "pending"
        process_outbox(db)
        assert replay_delivery(item_id, retry, admin, db).data.status == "sent"
        process_outbox(db)
        delivered = db.scalars(select(NotificationModel).where(NotificationModel.event_key == event_key)).all()
        assert len(delivered) == 1 and delivered[0].recipient_user_id == admin.user_id
        assert db.scalar(select(func.count()).select_from(AuditLogModel).where(
            AuditLogModel.resource_id == item_id, AuditLogModel.action == "notification_replay",
            AuditLogModel.actor_user_id == admin.user_id,
        )) == 1
