from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

from app.authorization import Principal
from app.errors import PermissionDenied, VersionConflict
from app.models import TicketModel
from app.repositories.analytics import AnalyticsRepository
from app.repositories.postgres import PostgreSQLTicketRepository
from app.schemas import TicketQuery
from app.services.work_order_service import WorkOrderService


def test_primary_assignee_updates_master_and_enqueues_in_unit():
    repo, users, audit, aftercare = Mock(), Mock(), Mock(), Mock()
    ticket = SimpleNamespace(status='assigned', assigned_user_id=1, version=4)
    order = SimpleNamespace(status='pending', task_type='primary', department_id=7,
                            assignee_user_id=1, version=3, id='wo')
    repo.lock_ticket_for_order.return_value = ticket
    repo.get.return_value = order
    users.get.return_value = SimpleNamespace(is_active=True, role='department_staff', department_id=7)
    service = WorkOrderService(repo, Mock(), users, audit, aftercare)
    service._present = lambda item: item
    admin = Principal('user', 9, role='admin')
    with pytest.raises(PermissionDenied):
        service.assign('wo', 999, 2, '测试', Principal('user', 8, role='citizen'))
    with pytest.raises(VersionConflict):
        service.assign('wo', 2, 2, '测试', admin)
    service.assign('wo', 3, 2, '测试', admin)
    assert (ticket.assigned_user_id, ticket.version, order.assignee_user_id, order.version) == (2, 5, 2, 4)
    aftercare.enqueue.assert_called_once_with('ticket_assigned', ticket, recipient_ids={2})
    repo.commit.assert_called_once()


def test_department_sla_population_matches_filtered_sql_with_date_range():
    engine = create_engine('sqlite://')
    now = datetime.now(timezone.utc)
    with engine.begin() as db:
        db.execute(text('CREATE TABLE departments (id INTEGER PRIMARY KEY, name TEXT)'))
        db.execute(text('CREATE TABLE tickets (id INTEGER PRIMARY KEY, ticket_id TEXT, assigned_department_id INTEGER, status TEXT, accept_due_at DATETIME, resolve_due_at DATETIME, sla_paused_at DATETIME, created_at DATETIME)'))
        db.execute(text("INSERT INTO departments VALUES (7, '同名'), (8, '同名')"))
        rows = [(1,7,'processing',now-timedelta(hours=1),None,now), (2,7,'processing',now+timedelta(hours=1),now,now), (3,7,'resolved',now,None,now), (4,7,'processing',None,None,now), (5,8,'processing',now,None,now)]
        for ident, dept, status, due, paused, created in rows:
            db.execute(text('INSERT INTO tickets VALUES (:id,:key,:dept,:status,NULL,:due,:paused,:created)'), dict(id=ident,key=str(ident),dept=dept,status=status,due=due,paused=paused,created=created))
    with Session(engine) as db:
        ranking = AnalyticsRepository(db).department_sla()
        assert next(row for row in ranking if row[3] == 7)[1:3] == (2, 1)
        repo = PostgreSQLTicketRepository(db)
        query = TicketQuery(department_id=7, sla_population=True, created_from=now-timedelta(days=1), created_to=now+timedelta(days=1))
        stmt = repo._filtered(query, Principal('user', 1, role='admin')).with_only_columns(TicketModel.id)
        assert set(db.scalars(stmt)) == {1, 2}
        query.created_to = now-timedelta(seconds=1)
        assert list(db.scalars(repo._filtered(query, Principal('user', 1, role='admin')).with_only_columns(TicketModel.id))) == []
