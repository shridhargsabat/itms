import json
import subprocess
import tempfile
import uuid
from pathlib import Path

import httpx
import pytest

from itms.errors import AppError
from itms.llm import SESSION_HEADER, SESSION_VALUE
from itms.routes import invoice as invoice_mod
from itms.routes.invoice import (
    _PARSE_SEMAPHORE,
    _http_client,
    configured_opencode_key,
    extract_items,
    extract_text,
    normalize,
    ocr_page,
    ocr_pdf,
    parse_drafts_json,
    rasterize_pages,
    truncate,
)


def _pdf_with_text(text: str) -> bytes:
    """Minimal single-page PDF whose content stream draws ``text`` on one line."""
    stream = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode()
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        (b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
         b"/Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>"),
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, obj in enumerate(objs, 1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + obj + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
    for off in offsets:
        out += f"{off:010d} 00000 n \n".encode()
    out += (f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\n"
            f"startxref\n{xref}\n%%EOF\n").encode()
    return bytes(out)


def _capturing_transport(content: str, captured: list[httpx.Request]):
    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})
    return httpx.MockTransport(handler)


# ── slice 79-221 ──────────────────────────────────────────────────────────

def test_normalize_collapses_whitespace():
    assert normalize("a  b\tc\r\nd  e") == "a b c d e"


def test_truncate_shortens_and_marks():
    assert truncate("hello", 10) == "hello"
    assert truncate("hello world", 5) == "hello…"


def test_extract_text_empty_bytes_is_error_not_panic():
    with pytest.raises(AppError) as e:
        extract_text(b"")
    assert e.value.status == 422
    assert e.value.message.startswith("could not read PDF text layer:")


def test_extract_text_reads_text_layer():
    text = extract_text(_pdf_with_text("Invoice Dell Latitude 5440 Serial SN-X"))
    assert text == "Invoice Dell Latitude 5440 Serial SN-X"


def test_empty_opencode_key_counts_as_not_configured():
    assert configured_opencode_key(None) is None
    assert configured_opencode_key("") is None
    assert configured_opencode_key("   ") is None
    assert configured_opencode_key("sk-test") == "sk-test"


def test_empty_key_gates_at_503_without_upstream_call():
    with pytest.raises(AppError) as e:
        extract_items("", "invoice text", "http://127.0.0.1:1/v1/chat/completions")
    assert e.value.status == 503
    assert e.value.message == "invoice parsing not configured: OPENCODE_GO_API_KEY is not set"
    with pytest.raises(AppError) as e2:
        ocr_page("", Path("unused.png"), "http://127.0.0.1:1/v1/chat/completions")
    assert e2.value.status == 503
    assert e2.value.message == "OCR not configured: OPENCODE_GO_API_KEY is not set"


def test_ocr_page_sends_session_header_and_default_model(tmp_path):
    captured: list[httpx.Request] = []
    transport = _capturing_transport("Serial:  SN-1", captured)
    png = tmp_path / f"llm_ocr_probe_{uuid.uuid4()}.png"
    png.write_bytes(b"fake png bytes")
    out = ocr_page("sk-test", png, "http://mock.test/v1/chat/completions", transport=transport)
    assert out == "Serial: SN-1"
    assert len(captured) == 1
    request = captured[0]
    assert request.headers[SESSION_HEADER] == SESSION_VALUE
    assert request.headers["authorization"] == "Bearer sk-test"
    assert request.headers["user-agent"] == "Mozilla/5.0 (ITMS-Backend/1.0) itms-invoice-parse"
    body = json.loads(request.content)
    assert body["model"] == "mimo-v2.6-flash"
    # OCR envelope unchanged: max_tokens 4000 / temperature 0.1, image_url OBJECT.
    assert body["max_tokens"] == 4000
    assert body["temperature"] == 0.1
    content = body["messages"][0]["content"]
    assert content[0]["type"] == "text"
    encoded = content[1]["image_url"]["url"]
    assert encoded.startswith("data:image/png;base64,")
    import base64 as _b64
    assert _b64.b64decode(encoded.removeprefix("data:image/png;base64,")) == b"fake png bytes"


def test_parse_semaphore_caps_concurrency_at_two():
    assert _PARSE_SEMAPHORE.acquire(blocking=False) is True
    assert _PARSE_SEMAPHORE.acquire(blocking=False) is True
    try:
        assert _PARSE_SEMAPHORE.acquire(blocking=False) is False
    finally:
        _PARSE_SEMAPHORE.release()
        _PARSE_SEMAPHORE.release()


def test_http_client_has_finite_timeouts_on_every_phase():
    client = _http_client(httpx.MockTransport(lambda r: httpx.Response(200)))
    try:
        t = client.timeout
        assert (t.connect, t.read, t.write, t.pool) == (10.0, 60.0, 10.0, 10.0)
        assert all(v is not None and v > 0 for v in (t.connect, t.read, t.write, t.pool))
    finally:
        client.close()
    assert invoice_mod.EXTRACT_TIMEOUT_SECONDS > 0
    assert invoice_mod.RASTERIZE_TIMEOUT_SECONDS > 0
    assert invoice_mod.PARSE_ACQUIRE_TIMEOUT_SECONDS > 0


def test_extract_text_subprocess_timeout_maps_to_422(monkeypatch):
    def fake_run(*args, **kwargs):
        assert kwargs.get("timeout") == invoice_mod.EXTRACT_TIMEOUT_SECONDS
        raise subprocess.TimeoutExpired("pdftotext", kwargs["timeout"])

    monkeypatch.setattr(invoice_mod.subprocess, "run", fake_run)
    with pytest.raises(AppError) as e:
        extract_text(b"%PDF-fake")
    assert e.value.status == 422
    assert e.value.message.startswith("could not read PDF text layer: timed out after")


def test_rasterize_subprocess_timeout_maps_to_422_and_cleans_dir(monkeypatch, tmp_path):
    temp = Path(tempfile.gettempdir())

    def ocr_dirs() -> set[str]:
        return {p.name for p in temp.iterdir() if p.name.startswith("itms_ocr_")}

    def fake_run(*args, **kwargs):
        assert kwargs.get("timeout") == invoice_mod.RASTERIZE_TIMEOUT_SECONDS
        raise subprocess.TimeoutExpired("pdftoppm", kwargs["timeout"])

    monkeypatch.setattr(invoice_mod.subprocess, "run", fake_run)
    before = ocr_dirs()
    with pytest.raises(AppError) as e:
        rasterize_pages(tmp_path / "x.pdf")
    assert e.value.status == 422
    assert e.value.message.startswith("pdftoppm timed out after")
    assert ocr_dirs() - before == set()


# ── slice 223-358 ─────────────────────────────────────────────────────────

def test_parse_drafts_json_plain_array():
    inp = ('[{"name":"Dell Latitude 5440","serialNumber":"SN-X","category":"LAPTOP",'
           '"unitCost":125000,"purchaseDate":"2026-01-15","warrantyExpiry":null,'
           '"vendorGuess":null,"confidence":{"name":1.0,"serialNumber":1.0}}]')
    drafts = parse_drafts_json(inp)
    assert drafts is not None and len(drafts) == 1
    assert drafts[0]["name"] == "Dell Latitude 5440"
    assert drafts[0]["category"] == "LAPTOP"
    assert drafts[0]["unitCost"] == 125000.0
    assert drafts[0]["purchaseDate"] == "2026-01-15"
    assert drafts[0]["warrantyExpiry"] is None
    assert "vendorGuess" not in drafts[0]
    assert drafts[0]["confidence"] == {"name": 1.0, "serialNumber": 1.0}


def test_parse_drafts_json_accepts_fenced_output():
    inp = '```json\n[{"name":"HP EliteBook","serialNumber":"SN-HP-2","category":"DESKTOP"}]\n```'
    drafts = parse_drafts_json(inp)
    assert drafts is not None and len(drafts) == 1
    assert drafts[0]["name"] == "HP EliteBook"
    assert drafts[0]["confidence"] == {}


def test_parse_drafts_json_rejects_wrong_shape_and_prose():
    assert parse_drafts_json("just prose no json") is None
    assert parse_drafts_json('{"not":"an array"}') is None
    assert parse_drafts_json("") is None


def test_parse_drafts_json_rejects_nonfinite_constants():
    assert parse_drafts_json('[{"name":"x","unitCost":NaN}]') is None
    assert parse_drafts_json('[{"name":"x","unitCost":Infinity}]') is None
    assert parse_drafts_json('[{"name":"x","unitCost":-Infinity}]') is None


def test_parse_drafts_json_nonfinite_exponent_cost_drops_to_none():
    drafts = parse_drafts_json('[{"name":"x","unitCost":1e999}]')
    assert drafts is not None and len(drafts) == 1
    assert drafts[0]["unitCost"] is None


def test_ocr_page_rejects_nonfinite_json(tmp_path):
    transport = httpx.MockTransport(
        lambda r: httpx.Response(200, content=b'{"choices":[],"usage":NaN}'))
    png = tmp_path / f"llm_ocr_nan_{uuid.uuid4()}.png"
    png.write_bytes(b"fake png bytes")
    with pytest.raises(AppError) as e:
        ocr_page("sk-test", png, "http://mock.test/v1/chat/completions", transport=transport)
    assert e.value.status == 502
    assert e.value.message == "OCR upstream returned invalid JSON"


def test_extract_items_rejects_nonfinite_json():
    transport = httpx.MockTransport(
        lambda r: httpx.Response(200, content=b'{"choices":[],"usage":NaN}'))
    with pytest.raises(AppError) as e:
        extract_items("sk-test", "invoice text", "http://mock.test/v1/chat/completions",
                      transport=transport)
    assert e.value.status == 502
    assert e.value.message == "parse upstream invalid JSON"


def test_parse_drafts_json_multi_item():
    inp = ('[{"name":"Laptop A","serialNumber":"S1","category":"LAPTOP","confidence":{}},'
           '{"name":"Monitor B","serialNumber":"S2","category":"MONITOR","confidence":{}}]')
    drafts = parse_drafts_json(inp)
    assert drafts is not None and len(drafts) == 2
    assert [d["name"] for d in drafts] == ["Laptop A", "Monitor B"]


def test_extract_items_sends_session_header_and_default_model():
    content = ('[{"name":"Dell Latitude 5440","serialNumber":"SN-X","category":"LAPTOP",'
               '"unitCost":125000,"purchaseDate":"2026-01-15","warrantyExpiry":null,'
               '"vendorGuess":null,"confidence":{"name":1.0}}]')
    captured: list[httpx.Request] = []
    transport = _capturing_transport(content, captured)
    drafts = extract_items("sk-test", "invoice text", "http://mock.test/v1/chat/completions",
                           transport=transport)
    assert len(drafts) == 1
    assert drafts[0]["name"] == "Dell Latitude 5440"
    assert len(captured) == 1
    request = captured[0]
    assert request.headers[SESSION_HEADER] == SESSION_VALUE
    body = json.loads(request.content)
    assert body["model"] == "mimo-v2.6-flash"
    assert body["temperature"] == 0.0
    assert body["max_tokens"] == 4000
    assert body["messages"][1] == {"role": "user", "content": "invoice text"}


def test_extract_items_retries_once_then_parse_error():
    contents = iter(["prose, not json", "still prose"])
    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(
            200, json={"choices": [{"message": {"content": next(contents)}}]})

    transport = httpx.MockTransport(handler)
    with pytest.raises(AppError) as e:
        extract_items("sk-test", "invoice text", "http://mock.test/v1/chat/completions",
                      transport=transport)
    assert e.value.status == 422
    assert e.value.message == "Couldn't auto-extract this invoice"
    assert len(captured) == 2
    second = json.loads(captured[1].content)
    assert second["messages"][0]["content"].endswith(
        "AGAIN: output ONLY the raw JSON array. No text around it.")


def test_failed_ocr_leaves_no_temp_dir(tmp_path):
    temp = Path(tempfile.gettempdir())

    def ocr_dirs() -> set[str]:
        return {p.name for p in temp.iterdir() if p.name.startswith("itms_ocr_")}

    before = ocr_dirs()
    missing = Path(tempfile.gettempdir()) / f"itms_missing_{uuid.uuid4()}.pdf"
    assert not missing.exists()
    with pytest.raises(AppError):
        ocr_pdf(None, missing)
    leaked = ocr_dirs() - before
    assert not leaked, f"leaked temp dirs: {leaked}"


# ── slice 364-508: parse endpoint + link (DB-backed) ──────────────────────

PARSE_URL = "/api/v1/assets/parse-invoice"
LONG_TEXT = "Invoice Dell Latitude 5440 Serial SN-XYZ Quantity one unit cost 125000"


def test_parse_invoice_digital_no_key_returns_parse_error_and_stores_doc(client, db, as_):
    pdf = _pdf_with_text(LONG_TEXT)
    r = client.post(PARSE_URL, headers=as_("admin"),
                    files={"file": ("inv.pdf", pdf, "application/pdf")})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["drafts"] == []
    assert body["source"] == "digital"
    assert body["rawPreview"] == LONG_TEXT
    assert body["parseError"] == "invoice parsing not configured: OPENCODE_GO_API_KEY is not set"
    doc_id = uuid.UUID(body["documentId"])
    row = db.fetch_one(
        "SELECT filename, content_type, size_bytes, storage_path, asset_id, uploaded_by "
        "FROM asset_documents WHERE id = $1", doc_id)
    assert row["filename"] == "inv.pdf"
    assert row["content_type"] == "application/pdf"
    assert row["size_bytes"] == len(pdf)
    assert row["asset_id"] is None
    assert Path(row["storage_path"]).read_bytes() == pdf
    db.execute("DELETE FROM asset_documents WHERE id = $1", doc_id)


def test_parse_invoice_gates_and_validation(client, as_):
    pdf = _pdf_with_text(LONG_TEXT)
    # unauthenticated
    r = client.post(PARSE_URL, files={"file": ("inv.pdf", pdf, "application/pdf")})
    assert (r.status_code, r.json()) == (401, {"error": "authentication required"})
    # non-admin
    r = client.post(PARSE_URL, headers=as_("emp"),
                    files={"file": ("inv.pdf", pdf, "application/pdf")})
    assert (r.status_code, r.json()) == (403, {"error": "admin role required"})
    # non-PDF bytes
    r = client.post(PARSE_URL, headers=as_("admin"),
                    files={"file": ("inv.txt", b"hello", "text/plain")})
    assert (r.status_code, r.json()) == (400, {"error": "uploaded file is not a PDF"})
    # missing file field (multipart present, wrong field name)
    r = client.post(PARSE_URL, headers=as_("admin"),
                    files={"other": ("inv.pdf", pdf, "application/pdf")})
    assert (r.status_code, r.json()) == (400, {"error": "missing 'file' field"})


def test_parse_invoice_scanned_pdf_reports_no_readable_text(client, db, as_):
    pdf = _pdf_with_text("")
    r = client.post(PARSE_URL, headers=as_("admin"),
                    files={"file": ("scan.pdf", pdf, "application/pdf")})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["source"] == "ocr"
    assert body["drafts"] == []
    assert body["rawPreview"] == ""
    assert body["parseError"] == (
        "No readable text found in the PDF (scanned or empty). "
        "Please fill the form manually.")
    db.execute("DELETE FROM asset_documents WHERE id = $1", uuid.UUID(body["documentId"]))


def test_parse_invoice_busy_semaphore_returns_503_and_stores_nothing(
        client, db, as_, monkeypatch):
    pdf = _pdf_with_text(LONG_TEXT)
    filename = f"busy-{uuid.uuid4().hex}.pdf"
    before = db.scalar("SELECT count(*) FROM asset_documents WHERE filename = $1", filename)
    assert _PARSE_SEMAPHORE.acquire(blocking=False) is True
    assert _PARSE_SEMAPHORE.acquire(blocking=False) is True
    monkeypatch.setattr(invoice_mod, "PARSE_ACQUIRE_TIMEOUT_SECONDS", 0.05)
    try:
        r = client.post(PARSE_URL, headers=as_("admin"),
                        files={"file": (filename, pdf, "application/pdf")})
    finally:
        _PARSE_SEMAPHORE.release()
        _PARSE_SEMAPHORE.release()
    assert (r.status_code, r.json()) == (503, {"error": invoice_mod.PARSE_BUSY_MESSAGE})
    assert db.scalar(
        "SELECT count(*) FROM asset_documents WHERE filename = $1", filename) == before


def test_link_document_unknown_asset_is_404_not_500(client, db, as_):
    marker = uuid.uuid4().hex
    user = db.scalar(
        "INSERT INTO users (name, email, role, department, password_hash, active) "
        "VALUES ('Link Tester', $1, 'ADMIN', 'IT', 'test-hash', TRUE) RETURNING id",
        f"link-doc-{marker}@example.com")
    asset_id = db.scalar(
        "INSERT INTO assets (asset_tag, name, category, serial_number) "
        "VALUES ($1, 'link asset', 'LAPTOP', $2) RETURNING id",
        f"ASTLNK-{marker}", f"SNLNK-{marker}")
    doc_id = uuid.uuid4()
    db.execute(
        "INSERT INTO asset_documents (id, asset_id, filename, content_type, size_bytes, "
        "storage_path, uploaded_by) VALUES ($1, NULL, 'r3p2.pdf', 'application/pdf', 10, "
        "'/tmp/r3p2.pdf', $2)", doc_id, user)
    try:
        r = client.post(f"{PARSE_URL}/{doc_id}/link/{uuid.uuid4()}", headers=as_("admin"))
        assert (r.status_code, r.json()) == (404, {"error": "asset not found"})
        assert db.scalar("SELECT asset_id FROM asset_documents WHERE id = $1", doc_id) is None

        r = client.post(f"{PARSE_URL}/{doc_id}/link/{asset_id}", headers=as_("admin"))
        assert (r.status_code, r.json()) == (200, {"ok": True})
        assert db.scalar("SELECT asset_id FROM asset_documents WHERE id = $1", doc_id) == asset_id

        # already linked -> 404 document not found or already linked
        r = client.post(f"{PARSE_URL}/{doc_id}/link/{asset_id}", headers=as_("admin"))
        assert (r.status_code, r.json()) == (
            404, {"error": "document not found or already linked"})

        # non-admin gate + bad path id
        r = client.post(f"{PARSE_URL}/{doc_id}/link/{asset_id}", headers=as_("emp"))
        assert r.status_code == 403
        r = client.post(f"{PARSE_URL}/nope/link/{asset_id}", headers=as_("admin"))
        assert r.status_code == 400
    finally:
        db.execute("DELETE FROM asset_documents WHERE id = $1", doc_id)
        db.execute("DELETE FROM assets WHERE id = $1", asset_id)
        db.execute("DELETE FROM users WHERE id = $1", user)


# ── slice 510-641: documents list/download + staged delete ────────────────


def test_asset_document_json_omits_storage_path():
    from datetime import UTC, datetime

    from itms.models.rows import AssetDocument
    from itms.wire import project as _project

    row = {
        "id": uuid.uuid4(), "asset_id": uuid.uuid4(), "filename": "invoice.pdf",
        "content_type": "application/pdf", "size_bytes": 1234,
        "storage_path": "/app/uploads/documents/secret.pdf", "uploaded_by": None,
        "created_at": datetime.now(UTC),
    }
    v = _project(AssetDocument, row)
    assert "storage_path" not in v
    assert "storagePath" not in v
    assert v["filename"] == "invoice.pdf"
    back = AssetDocument.model_validate(v)
    assert back.filename == "invoice.pdf"


def _seed_doc_user(db, marker):
    return db.scalar(
        "INSERT INTO users (name, email, role, department, password_hash, active) "
        "VALUES ('Doc424 Tester', $1, 'ADMIN', 'IT', 'test-hash', TRUE) RETURNING id",
        f"doc424-{marker}@example.com")


def _insert_doc(db, doc_id, asset_id, filename, path_str, user):
    db.execute(
        "INSERT INTO asset_documents (id, asset_id, filename, content_type, size_bytes, "
        "storage_path, uploaded_by) VALUES ($1, $2, $3, 'application/pdf', 9, $4, $5)",
        doc_id, asset_id, filename, path_str, user)


def test_delete_staged_document_removes_row_and_file(client, db, as_, tmp_path):
    marker = uuid.uuid4().hex
    user = _seed_doc_user(db, marker)
    doc_id = uuid.uuid4()
    path = tmp_path / f"itms_doc424_{uuid.uuid4()}.pdf"
    path.write_bytes(b"%PDF-fake")
    _insert_doc(db, doc_id, None, "inv424.pdf", str(path), user)
    try:
        r = client.delete(f"{PARSE_URL}/{doc_id}", headers=as_("admin"))
        assert r.status_code == 204, r.text
        assert db.scalar(
            "SELECT EXISTS(SELECT 1 FROM asset_documents WHERE id = $1)", doc_id) is False
        assert not path.exists()
        audit_row = db.fetch_one(
            "SELECT actor_id, diff FROM audit_logs WHERE action = 'DOCUMENT_DELETED' "
            "AND target_type = 'asset_document' AND target_id = $1", doc_id)
        assert audit_row["actor_id"] == uuid.UUID("00000000-0000-0000-0000-0000000000a1")
        assert audit_row["diff"]["via"] == "parse-invoice-delete"
        assert audit_row["diff"]["filename"] == "inv424.pdf"
        # non-admin cannot delete
        doc2 = uuid.uuid4()
        _insert_doc(db, doc2, None, "inv424b.pdf", str(path), user)
        r = client.delete(f"{PARSE_URL}/{doc2}", headers=as_("emp"))
        assert r.status_code == 403
        db.execute("DELETE FROM asset_documents WHERE id = $1", doc2)
    finally:
        db.execute("DELETE FROM audit_logs WHERE target_id = $1", doc_id)
        db.execute("DELETE FROM users WHERE id = $1", user)


def test_delete_linked_document_is_409_and_keeps_row_and_file(client, db, as_, tmp_path):
    marker = uuid.uuid4().hex
    user = _seed_doc_user(db, marker)
    asset_id = db.scalar(
        "INSERT INTO assets (asset_tag, name, category, serial_number) "
        "VALUES ($1, 'doc424 asset', 'LAPTOP', $2) RETURNING id",
        f"AST424-{marker}", f"SN424-{marker}")
    doc_id = uuid.uuid4()
    path = tmp_path / f"itms_doc424_linked_{uuid.uuid4()}.pdf"
    path.write_bytes(b"%PDF-fake")
    _insert_doc(db, doc_id, asset_id, "linked424.pdf", str(path), user)
    try:
        r = client.delete(f"{PARSE_URL}/{doc_id}", headers=as_("admin"))
        assert (r.status_code, r.json()) == (
            409, {"error": "document is linked to an asset — unlink it from the asset instead"})
        assert db.scalar(
            "SELECT EXISTS(SELECT 1 FROM asset_documents WHERE id = $1)", doc_id) is True
        assert path.exists()
    finally:
        path.unlink(missing_ok=True)
        db.execute("DELETE FROM asset_documents WHERE id = $1", doc_id)
        db.execute("DELETE FROM assets WHERE id = $1", asset_id)
        db.execute("DELETE FROM users WHERE id = $1", user)


def test_delete_unknown_document_is_404(client, db, as_):
    r = client.delete(f"{PARSE_URL}/{uuid.uuid4()}", headers=as_("admin"))
    assert (r.status_code, r.json()) == (404, {"error": "document not found"})
    r = client.delete(f"{PARSE_URL}/{uuid.uuid4()}")
    assert r.status_code == 401


def test_delete_staged_document_missing_file_still_204(client, db, as_, tmp_path):
    marker = uuid.uuid4().hex
    user = _seed_doc_user(db, marker)
    doc_id = uuid.uuid4()
    missing = tmp_path / f"itms_doc424_missing_{uuid.uuid4()}.pdf"
    assert not missing.exists()
    _insert_doc(db, doc_id, None, "gone424.pdf", str(missing), user)
    try:
        r = client.delete(f"{PARSE_URL}/{doc_id}", headers=as_("admin"))
        assert r.status_code == 204, r.text
        assert db.scalar(
            "SELECT EXISTS(SELECT 1 FROM asset_documents WHERE id = $1)", doc_id) is False
    finally:
        db.execute("DELETE FROM audit_logs WHERE target_id = $1", doc_id)
        db.execute("DELETE FROM users WHERE id = $1", user)


def test_list_and_download_documents(client, db, as_, tmp_path):
    marker = uuid.uuid4().hex
    user = _seed_doc_user(db, marker)
    asset_id = db.scalar(
        "INSERT INTO assets (asset_tag, name, category, serial_number) "
        "VALUES ($1, 'docs asset', 'LAPTOP', $2) RETURNING id",
        f"ASTDOC-{marker}", f"SNDOC-{marker}")
    doc_old, doc_new = uuid.uuid4(), uuid.uuid4()
    p_old = tmp_path / f"old_{uuid.uuid4()}.pdf"
    p_new = tmp_path / f"new_{uuid.uuid4()}.pdf"
    p_old.write_bytes(b"%PDF-old")
    p_new.write_bytes(b"%PDF-new")
    try:
        db.execute(
            "INSERT INTO asset_documents (id, asset_id, filename, content_type, size_bytes, "
            "storage_path, uploaded_by, created_at) VALUES "
            "($1, $2, 'old.pdf', 'application/pdf', 8, $3, $4, '2026-01-01T00:00:00Z'),"
            "($5, $2, 'new.pdf', 'application/pdf', 8, $6, $4, '2026-01-02T00:00:00Z')",
            doc_old, asset_id, str(p_old), user, doc_new, str(p_new))
        # P-2: staff/admin only; employee -> 403, unauth -> 401
        assert client.get(f"/api/v1/assets/{asset_id}/documents").status_code == 401
        r = client.get(f"/api/v1/assets/{asset_id}/documents", headers=as_("emp"))
        assert (r.status_code, r.json()) == (403, {"error": "staff role required"})
        r = client.get(f"/api/v1/assets/{asset_id}/documents", headers=as_("agent"))
        assert r.status_code == 200, r.text
        docs = r.json()
        assert [d["filename"] for d in docs] == ["new.pdf", "old.pdf"]  # created_at DESC
        assert all("storage_path" not in d and "storagePath" not in d for d in docs)
        assert docs[0]["asset_id"] == str(asset_id)

        r = client.get(f"/api/v1/assets/{asset_id}/documents/{doc_new}/download",
                       headers=as_("emp"))
        assert (r.status_code, r.json()) == (403, {"error": "staff role required"})
        r = client.get(f"/api/v1/assets/{asset_id}/documents/{doc_new}/download",
                       headers=as_("agent"))
        assert r.status_code == 200
        assert r.content == b"%PDF-new"
        assert r.headers["content-type"] == "application/pdf"
        assert r.headers["content-disposition"] == 'attachment; filename="new.pdf"'

        # cross-asset / unknown doc -> 404; bad path id -> 400
        r = client.get(f"/api/v1/assets/{uuid.uuid4()}/documents/{doc_new}/download",
                       headers=as_("agent"))
        assert (r.status_code, r.json()) == (404, {"error": "document not found"})
        assert client.get("/api/v1/assets/nope/documents",
                          headers=as_("agent")).status_code == 400
        assert client.get(f"/api/v1/assets/{asset_id}/documents/nope/download",
                          headers=as_("agent")).status_code == 400
    finally:
        db.execute("DELETE FROM asset_documents WHERE asset_id = $1", asset_id)
        db.execute("DELETE FROM assets WHERE id = $1", asset_id)
        db.execute("DELETE FROM users WHERE id = $1", user)


def _seed_download_doc(db, tmp_path, filename, marker):
    user = _seed_doc_user(db, marker)
    asset_id = db.scalar(
        "INSERT INTO assets (asset_tag, name, category, serial_number) "
        "VALUES ($1, 'cd asset', 'LAPTOP', $2) RETURNING id",
        f"ASTCD-{marker}", f"SNCD-{marker}")
    doc_id = uuid.uuid4()
    path = tmp_path / f"cd_{uuid.uuid4()}.pdf"
    path.write_bytes(b"%PDF-cd")
    _insert_doc(db, doc_id, asset_id, filename, str(path), user)
    return user, asset_id, doc_id


def _cleanup_download_doc(db, user, asset_id, doc_id):
    db.execute("DELETE FROM asset_documents WHERE id = $1", doc_id)
    db.execute("DELETE FROM assets WHERE id = $1", asset_id)
    db.execute("DELETE FROM users WHERE id = $1", user)


def test_download_document_sanitizes_quote_and_semicolon_in_filename(client, db, as_, tmp_path):
    # T6: a stored filename with a quote must not break out of the quoted
    # filename parameter (the semicolon then stays inside the one value).
    from email.message import Message

    marker = uuid.uuid4().hex
    user, asset_id, doc_id = _seed_download_doc(
        db, tmp_path, 'evil";inj.pdf', marker)
    try:
        r = client.get(
            f"/api/v1/assets/{asset_id}/documents/{doc_id}/download",
            headers=as_("agent"))
        assert r.status_code == 200, r.text
        header = r.headers["content-disposition"]
        assert header == 'attachment; filename="evil_;inj.pdf"'
        assert header.count("filename=") == 1
        assert header.count('"') == 2
        msg = Message()
        msg["Content-Disposition"] = header
        # A breakout would make the parser see filename="evil" plus a stray
        # `inj.pdf"` token; the sanitized header parses as one filename value.
        assert msg.get_filename() == "evil_;inj.pdf"
    finally:
        _cleanup_download_doc(db, user, asset_id, doc_id)


def test_download_document_preserves_normal_filename(client, db, as_, tmp_path):
    marker = uuid.uuid4().hex
    user, asset_id, doc_id = _seed_download_doc(
        db, tmp_path, "quarterly report.pdf", marker)
    try:
        r = client.get(
            f"/api/v1/assets/{asset_id}/documents/{doc_id}/download",
            headers=as_("agent"))
        assert r.status_code == 200, r.text
        assert r.headers["content-disposition"] == (
            'attachment; filename="quarterly report.pdf"')
    finally:
        _cleanup_download_doc(db, user, asset_id, doc_id)
