import json
import tempfile
import uuid
from pathlib import Path

import httpx
import pytest

from itms.errors import AppError
from itms.llm import SESSION_HEADER, SESSION_VALUE
from itms.routes.invoice import (
    _PARSE_SEMAPHORE,
    configured_opencode_key,
    extract_text,
    normalize,
    ocr_page,
    truncate,
)


def _pdf_with_text(text: str) -> bytes:
    """Minimal single-page PDF whose content stream draws ``text`` on one line."""
    stream = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode()
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
        b"/Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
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
    # ocr_page gates before any network call, exactly like extract_items.
    with pytest.raises(AppError) as e:
        ocr_page("", Path("unused.png"), "http://127.0.0.1:1/v1/chat/completions")
    assert e.value.status == 503
    assert e.value.message == "OCR not configured: OPENCODE_GO_API_KEY is not set"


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
    # temp dir hygiene for rasterize failures is asserted in slice 2's
    # test_failed_ocr_leaves_no_temp_dir.
    assert Path(tempfile.gettempdir()).exists()
