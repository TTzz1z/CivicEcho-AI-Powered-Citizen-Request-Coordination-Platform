from io import BytesIO

from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject, NumberObject

from app.document_parser import parse_bytes


def sample_pdf():
    writer = PdfWriter()
    font = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        }
    )
    image = DecodedStreamObject()
    image.set_data(bytes([0, 0, 0]))
    image.update(
        {
            NameObject("/Type"): NameObject("/XObject"),
            NameObject("/Subtype"): NameObject("/Image"),
            NameObject("/Width"): NumberObject(1),
            NameObject("/Height"): NumberObject(1),
            NameObject("/ColorSpace"): NameObject("/DeviceRGB"),
            NameObject("/BitsPerComponent"): NumberObject(8),
        }
    )
    text = b"BT /F1 12 Tf 10 190 Td (A searchable policy header with forty characters and more) Tj ET\n"
    for commands in (
        text,
        b"q 180 0 0 180 10 10 cm /Im1 Do Q",
        text + b"q 180 0 0 140 10 10 cm /Im1 Do Q",
        b"",
        text + b"q 15 0 0 15 10 10 cm /Im1 Do Q",
        text * 20 + b"q 180 0 0 140 10 10 cm /Im1 Do Q",
    ):
        page = writer.add_blank_page(width=200, height=200)
        stream = DecodedStreamObject()
        stream.set_data(commands)
        page[NameObject("/Contents")] = writer._add_object(stream)
        page[NameObject("/Resources")] = DictionaryObject(
            {
                NameObject("/Font"): DictionaryObject({NameObject("/F1"): writer._add_object(font)}),
                NameObject("/XObject"): DictionaryObject({NameObject("/Im1"): writer._add_object(image)}),
            }
        )
    output = BytesIO()
    writer.write(output)
    return output.getvalue()


def test_pdf_raster_body_and_small_logo():
    result = parse_bytes(sample_pdf(), "fixture.pdf", "application/pdf")
    assert result.page_count == 6
    assert result.ocr_required_pages == [2, 3, 4, 6]
    assert result.ocr_status == "required"
    assert len(result.text.split("\f")) == 6


def test_manual_flag_requires_review_before_publish(monkeypatch):
    import json
    from types import SimpleNamespace
    import pytest
    from app.authorization import Principal
    from app.errors import BusinessError, PermissionDenied
    from app.models import KbDocumentModel
    from app.services.kb_service import KnowledgeBaseService

    admin = Principal("user", 1, "admin", "admin", None)
    citizen = Principal("user", 2, "citizen", "citizen", None)
    doc = KbDocumentModel(
        id=5,
        title="Policy",
        status="DRAFT",
        visibility="PUBLIC",
        file_type="pdf",
        raw_content="Header\fOriginal second page",
        index_status="ready",
        ocr_status="none",
        meta_json=json.dumps({"page_count": 2, "ocr_required_pages": [], "source_sha256": "original-hash"}),
    )

    class FakeDb:
        def get(self, model, ident, **kwargs):
            return doc if ident == doc.id else None

        def commit(self):
            pass

        def flush(self):
            pass

    service = KnowledgeBaseService(FakeDb())
    service.audit = SimpleNamespace(log=lambda *a, **kw: None)
    monkeypatch.setattr(service, "_parse_and_index", lambda d, p: setattr(d, "index_status", "ready"))
    with pytest.raises(PermissionDenied):
        service.flag_ocr_pages(5, citizen, [1])
    service.flag_ocr_pages(5, admin, [1])
    with pytest.raises(BusinessError) as error:
        service._publish_internal(doc, admin)
    assert error.value.code == "OCR_REVIEW_REQUIRED"
    service.record_reviewed_ocr(5, admin, {1: "Header and verified body"}, [])
    assert doc.raw_content == "Header and verified body\fOriginal second page"
    assert json.loads(doc.meta_json)["source_sha256"] == "original-hash"
    service._publish_internal(doc, admin)
    assert doc.status == "PUBLISHED"
    with pytest.raises(BusinessError):
        service.flag_ocr_pages(5, admin, [2])


def test_publish_rechecks_pending_pages_after_index_transaction(monkeypatch):
    import json
    from types import SimpleNamespace
    import pytest
    from app.authorization import Principal
    from app.errors import BusinessError, PermissionDenied
    from app.models import KbDocumentModel
    from app.services.kb_service import KnowledgeBaseService

    admin = Principal("user", 1, "admin", "admin", None)
    outsider = Principal("user", 2, "staff", "department_staff", 99)
    doc = KbDocumentModel(
        id=7,
        title="Policy",
        status="DRAFT",
        visibility="PUBLIC",
        department_id=3,
        file_type="pdf",
        raw_content="page one",
        index_status="ready",
        ocr_status="none",
        meta_json=json.dumps({"page_count": 1, "ocr_required_pages": []}),
    )

    class FakeDb:
        def get(self, model, ident, **kwargs):
            return doc if ident == doc.id else None

        def commit(self):
            pass

        def flush(self):
            pass

    service = KnowledgeBaseService(FakeDb())
    service.audit = SimpleNamespace(log=lambda *a, **kw: None)
    with pytest.raises(PermissionDenied):
        service.flag_ocr_pages(7, outsider, [1])
    with pytest.raises(PermissionDenied):
        service.record_reviewed_ocr(7, outsider, {1: "unauthorized"}, [])

    def concurrent_flag(d, principal):
        d.meta_json = json.dumps({"page_count": 1, "ocr_required_pages": [1]})
        d.index_status = "ready"

    monkeypatch.setattr(service, "_parse_and_index", concurrent_flag)
    with pytest.raises(BusinessError) as error:
        service._publish_internal(doc, admin)
    assert error.value.code == "OCR_REVIEW_REQUIRED"
    assert doc.status == "DRAFT"
