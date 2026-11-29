from datetime import datetime, timedelta, timezone

from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import Session
import pytest

from app.ai_schemas import build_conservative_rag_answer
from app.api.kb import _doc_summaries, _doc_summary
from app.authorization import Principal
from app.errors import BusinessError, PermissionDenied
from app.models import KbDocumentModel
from app.services.kb_service import KnowledgeBaseService, _current_publication


def test_effective_handoff_and_withdrawal_across_generations():
    engine = create_engine("sqlite:///:memory:")
    KbDocumentModel.__table__.create(engine)
    now = datetime(2026, 1, 1, tzinfo=timezone.utc)
    with Session(engine) as db:
        first = KbDocumentModel(id=1, title="v1", status="PUBLISHED", visibility="PUBLIC", effective_at=now)
        second = KbDocumentModel(id=2, title="v2", status="PUBLISHED", visibility="PUBLIC", replaces_doc_id=1,
                                 effective_at=now + timedelta(days=1), expires_at=now + timedelta(days=3))
        third = KbDocumentModel(id=3, title="v3", status="PUBLISHED", visibility="PUBLIC", replaces_doc_id=2,
                                effective_at=now + timedelta(days=2))
        db.add_all([first, second, third])
        db.flush()

        def current(day):
            return db.scalars(select(KbDocumentModel.id).where(_current_publication(now + timedelta(days=day)))).all()

        assert current(0) == [1]
        assert current(1) == [2]
        assert current(2) == [3]
        second.status = "WITHDRAWN"
        db.flush()
        assert current(1) == [1]
        assert current(2) == [3]
        third.status = "WITHDRAWN"
        db.flush()
        assert current(2) == [1]
        second.status = "PUBLISHED"
        db.flush()
        assert current(4) == []  # Expiry does not silently resurrect old policy.
        second.status = "EXPIRED"
        second.expires_at = now + timedelta(hours=12)  # cancelled before effective
        db.flush()
        assert current(2) == [1]
        second.expires_at = now + timedelta(days=2)  # expired after taking effect
        db.flush()
        assert current(2) == []


def test_fallback_explains_model_outage_separately_from_citation_failure():
    sources = [{"index": 1, "title": "政策", "excerpt": "原文"}]
    outage = build_conservative_rag_answer(sources, reason="llm_unavailable")
    assert "无法生成模型解答" in outage and "引用未通过" not in outage
    invalid = build_conservative_rag_answer(sources, reason="missing_citations")
    assert "引用未通过校验" in invalid and "[来源1]" in invalid


def test_publishing_future_version_keeps_predecessor_published(monkeypatch):
    engine = create_engine("sqlite:///:memory:")
    KbDocumentModel.__table__.create(engine)
    now = datetime.now(timezone.utc)
    with Session(engine) as db:
        old = KbDocumentModel(id=10, title="v1", status="PUBLISHED", visibility="PUBLIC", raw_content="old")
        new = KbDocumentModel(id=11, title="v2", status="DRAFT", visibility="PUBLIC", raw_content="new",
                              replaces_doc_id=10, effective_at=now + timedelta(days=1))
        db.add_all([old, new])
        db.flush()
        service = KnowledgeBaseService(db)
        monkeypatch.setattr(service, "_parse_and_index", lambda doc, principal: setattr(doc, "index_status", "ready"))
        service._publish_internal(new, Principal("user", 1, "admin", "admin", None))
        assert old.status == new.status == "PUBLISHED"
        assert db.scalars(select(KbDocumentModel.id).where(_current_publication(now))).all() == [10]
        assert db.scalars(select(KbDocumentModel.id).where(_current_publication(now + timedelta(days=2)))).all() == [11]


def test_restore_requires_admin_explicit_reason_and_ready_index(monkeypatch):
    engine = create_engine("sqlite:///:memory:")
    KbDocumentModel.__table__.create(engine)
    with Session(engine) as db:
        doc = KbDocumentModel(id=20, title="historical", status="WITHDRAWN", visibility="PUBLIC",
                              parse_status="done", index_status="ready")
        db.add(doc)
        db.flush()
        service = KnowledgeBaseService(db)
        events = []
        monkeypatch.setattr(service.audit, "log", lambda *args, **kwargs: events.append((args, kwargs)))
        admin = Principal("user", 1, "admin", "admin", None)
        with pytest.raises(PermissionDenied):
            service.restore_withdrawn_document(20, Principal("user", 2, "citizen", "citizen", None), "核实")
        with pytest.raises(BusinessError):
            service.restore_withdrawn_document(20, admin, "  ")
        doc.meta_json = '{"ocr_required_pages":[2]}'
        with pytest.raises(BusinessError) as error:
            service.restore_withdrawn_document(20, admin, "核实")
        assert error.value.code == "OCR_REVIEW_REQUIRED"
        doc.meta_json = None
        service.restore_withdrawn_document(20, admin, "核实历史自动下线")
        assert doc.status == "PUBLISHED"
        assert events[0][0][1] == "kb_doc_restore"


def test_admin_summary_uses_same_publication_state_as_reader_gate():
    engine = create_engine("sqlite:///:memory:")
    KbDocumentModel.__table__.create(engine)
    now = datetime.now(timezone.utc)
    with Session(engine) as db:
        old = KbDocumentModel(id=30, title="old", status="PUBLISHED", visibility="PUBLIC")
        new = KbDocumentModel(id=31, title="new", status="PUBLISHED", visibility="PUBLIC", replaces_doc_id=30,
                              effective_at=now + timedelta(days=1))
        db.add_all([old, new])
        db.flush()
        assert _doc_summary(old)["publication_state"] == "current"
        assert _doc_summary(new)["publication_state"] == "scheduled"
        new.effective_at = now - timedelta(days=1)
        db.flush()
        assert _doc_summary(old)["publication_state"] == "superseded"
        assert _doc_summary(new)["publication_state"] == "current"


def test_multiple_summaries_share_one_publication_query():
    engine = create_engine("sqlite:///:memory:")
    KbDocumentModel.__table__.create(engine)
    with Session(engine) as db:
        now = datetime.now(timezone.utc)
        old = KbDocumentModel(id=40, title="old", status="PUBLISHED", visibility="PUBLIC")
        active = KbDocumentModel(id=41, title="active", status="PUBLISHED", visibility="PUBLIC", replaces_doc_id=40)
        future = KbDocumentModel(id=42, title="future", status="PUBLISHED", visibility="PUBLIC", replaces_doc_id=41,
                                 effective_at=now + timedelta(days=1))
        db.add_all([old, active, future])
        db.flush()
        statements = []
        def record(_connection, _cursor, statement, _parameters, _context, _many):
            if "kb_ancestry" in statement:
                statements.append(statement)
        event.listen(engine, "before_cursor_execute", record)
        try:
            summaries = _doc_summaries([old, active, future], db)
        finally:
            event.remove(engine, "before_cursor_execute", record)
        assert [item["publication_state"] for item in summaries] == ["superseded", "current", "scheduled"]
        assert len(statements) == 1


def test_version_history_reuses_one_publication_query():
    engine = create_engine("sqlite:///:memory:")
    KbDocumentModel.__table__.create(engine)
    with Session(engine) as db:
        old = KbDocumentModel(id=50, title="old", status="PUBLISHED", visibility="PUBLIC")
        new = KbDocumentModel(id=51, title="new", status="PUBLISHED", visibility="PUBLIC", version=2,
                              replaces_doc_id=50, parent_version_id=50)
        db.add_all([old, new])
        db.flush()
        statements = []
        def record(_connection, _cursor, statement, _parameters, _context, _many):
            if "kb_ancestry" in statement:
                statements.append(statement)
        event.listen(engine, "before_cursor_execute", record)
        try:
            versions = KnowledgeBaseService(db).list_versions(50, Principal("user", 1, "admin", "admin", None))
            summaries = _doc_summaries(versions, db)
        finally:
            event.remove(engine, "before_cursor_execute", record)
        assert [item["publication_state"] for item in summaries] == ["superseded", "current"]
        assert len(statements) == 1
