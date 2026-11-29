"""Restore regressions; opt in only with a migrated, isolated PostgreSQL DB."""
from concurrent.futures import ThreadPoolExecutor
import os
from threading import Barrier
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select

from app.api.dependencies import get_user_principal
from app.authorization import Principal
from app.database import SessionLocal, engine
from app.errors import BusinessError
from app.main import app
from app.models import AuditLogModel, KbDocumentModel
from app.services.kb_service import KnowledgeBaseService


@pytest.fixture
def isolated_database():
    url = engine.url
    if os.environ.get("RUN_ISOLATED_MODEL_TEST") != "1" or url.get_backend_name() != "postgresql":
        pytest.skip("set RUN_ISOLATED_MODEL_TEST=1 with a migrated isolated PostgreSQL database")


@pytest.fixture
def pg_admin(isolated_database, persisted_kb_admin):
    return persisted_kb_admin


@pytest.fixture
def documents(pg_admin):
    ids = []
    def make(status="WITHDRAWN", parent=None):
        with SessionLocal.begin() as db:
            doc = KbDocumentModel(title="restore-test-" + uuid4().hex, status=status, visibility="PUBLIC",
                                  replaces_doc_id=parent, parse_status="done", index_status="ready", raw_content="test")
            db.add(doc)
            db.flush()
            ids.append(doc.id)
            return doc.id
    yield make
    with SessionLocal.begin() as db:
        db.execute(delete(AuditLogModel).where(AuditLogModel.resource_type == "kb_document", AuditLogModel.resource_id.in_([str(i) for i in ids])))
        db.execute(delete(KbDocumentModel).where(KbDocumentModel.id.in_(ids)))


def test_restore_api_permissions_reason_and_audit(pg_admin, documents):
    doc_id = documents()
    client = TestClient(app)
    try:
        app.dependency_overrides[get_user_principal] = lambda: Principal("user", 1, "citizen", "citizen", None)
        assert client.post(f"/api/v1/kb/documents/{doc_id}/restore", json={"reason": "核实"}).status_code == 403
        app.dependency_overrides[get_user_principal] = lambda: pg_admin
        assert client.post(f"/api/v1/kb/documents/{doc_id}/restore", json={"reason": " "}).status_code == 422
        assert client.post(f"/api/v1/kb/documents/{doc_id}/restore", json={"reason": "政策负责人已核实"}).status_code == 200
        with SessionLocal() as db:
            assert db.get(KbDocumentModel, doc_id).status == "PUBLISHED"
            logs = db.scalars(select(AuditLogModel).where(AuditLogModel.action == "kb_doc_restore", AuditLogModel.resource_id == str(doc_id))).all()
            assert len(logs) == 1 and "政策负责人已核实" in logs[0].details and logs[0].actor_user_id == pg_admin.user_id
    finally:
        app.dependency_overrides.pop(get_user_principal, None)
        client.close()


def test_restore_rejects_published_descendant_of_competing_branch(pg_admin, documents):
    root = documents(status="PUBLISHED")
    candidate = documents(parent=root)
    other_branch = documents(parent=root)
    documents(status="PUBLISHED", parent=other_branch)
    with SessionLocal() as db:
        with pytest.raises(BusinessError, match="其他分支"):
            KnowledgeBaseService(db).restore_withdrawn_document(candidate, pg_admin, "核实")
        db.rollback()
        assert db.get(KbDocumentModel, candidate).status == "WITHDRAWN"


def test_concurrent_restore_of_siblings_allows_only_one(pg_admin, documents):
    root = documents(status="PUBLISHED")
    first, second = documents(parent=root), documents(parent=root)
    barrier = Barrier(2)
    def restore(doc_id):
        with SessionLocal() as db:
            barrier.wait(timeout=10)
            try:
                KnowledgeBaseService(db).restore_withdrawn_document(doc_id, pg_admin, "并发核实")
                return "restored"
            except BusinessError as exc:
                db.rollback()
                return exc.code
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(restore, [first, second]))
    assert sorted(results) == ["VERSION_CONFLICT", "restored"]
    with SessionLocal() as db:
        assert sorted(db.scalars(select(KbDocumentModel.status).where(KbDocumentModel.id.in_([first, second]))).all()) == ["PUBLISHED", "WITHDRAWN"]
        logs = db.scalars(select(AuditLogModel).where(AuditLogModel.action == "kb_doc_restore", AuditLogModel.resource_id.in_([str(first), str(second)]))).all()
        assert len(logs) == 1


@pytest.mark.parametrize("operation", ["restore", "publish"])
def test_deep_candidate_rejects_published_uncle_branch(pg_admin, documents, monkeypatch, operation):
    root = documents(status="PUBLISHED")
    ancestor = documents(parent=root)
    documents(status="PUBLISHED", parent=root)
    candidate = documents(status="DRAFT" if operation == "publish" else "WITHDRAWN", parent=ancestor)
    with SessionLocal() as db:
        service = KnowledgeBaseService(db)
        if operation == "publish":
            monkeypatch.setattr(service, "_parse_and_index", lambda doc, principal: db.commit())
        with pytest.raises(BusinessError, match="其他分支"):
            if operation == "publish":
                service._publish_internal(db.get(KbDocumentModel, candidate), pg_admin)
            else:
                service.restore_withdrawn_document(candidate, pg_admin, "核实")
        db.rollback()


def test_restore_rejects_pending_ocr_even_when_index_ready(pg_admin, documents):
    candidate = documents()
    with SessionLocal.begin() as db:
        db.get(KbDocumentModel, candidate).meta_json = '{"ocr_required_pages":[2]}'
    with SessionLocal() as db:
        with pytest.raises(BusinessError) as error:
            KnowledgeBaseService(db).restore_withdrawn_document(candidate, pg_admin, "核实")
        assert error.value.code == "OCR_REVIEW_REQUIRED"
        db.rollback()
        assert db.get(KbDocumentModel, candidate).status == "WITHDRAWN"


def test_publish_and_restore_on_different_deep_branches_share_root_lock(pg_admin, documents, monkeypatch):
    root = documents(status="PUBLISHED")
    left, right = documents(parent=root), documents(parent=root)
    publish_id, restore_id = documents(status="DRAFT", parent=left), documents(parent=right)
    barrier = Barrier(2)
    original_lock = KnowledgeBaseService._lock_version_tree
    def synchronized_lock(service, doc_id):
        barrier.wait(timeout=10)
        return original_lock(service, doc_id)
    def index_and_commit(service, doc, principal):
        service.db.commit()
    monkeypatch.setattr(KnowledgeBaseService, "_lock_version_tree", synchronized_lock)
    monkeypatch.setattr(KnowledgeBaseService, "_parse_and_index", index_and_commit)
    def operate(operation):
        with SessionLocal() as db:
            service = KnowledgeBaseService(db)
            try:
                if operation == "publish":
                    service._publish_internal(db.get(KbDocumentModel, publish_id), pg_admin)
                    db.commit()
                else:
                    service.restore_withdrawn_document(restore_id, pg_admin, "核实")
                return "success"
            except BusinessError as exc:
                db.rollback()
                return exc.code
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(operate, ["publish", "restore"]))
    assert sorted(results) == ["VERSION_CONFLICT", "success"]
    with SessionLocal() as db:
        statuses = db.scalars(select(KbDocumentModel.status).where(KbDocumentModel.id.in_([publish_id, restore_id]))).all()
        assert statuses.count("PUBLISHED") == 1


def test_restore_allows_published_ancestors_and_descendants(pg_admin, documents):
    root = documents(status="PUBLISHED")
    candidate = documents(parent=root)
    documents(status="PUBLISHED", parent=candidate)
    with SessionLocal() as db:
        KnowledgeBaseService(db).restore_withdrawn_document(candidate, pg_admin, "核实")
        assert db.get(KbDocumentModel, candidate).status == "PUBLISHED"
