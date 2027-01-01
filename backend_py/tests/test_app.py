import asyncio
import logging

from itms.app import RequestLog


def test_probes(client):
    r = client.get("/api/v1/healthz")
    assert (r.status_code, r.text) == (200, "ok") and r.headers["content-type"].startswith("text/plain")
    assert client.get("/api/v1/readyz").text == "ready"


def _run_request_log(scope):
    sent = []

    async def app(_scope, _receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": []})

    async def receive():
        return {"type": "http.request", "body": b""}

    async def send(msg):
        sent.append(msg)

    asyncio.run(RequestLog(app)(scope, receive, send))
    assert sent and sent[0]["status"] == 200


def test_request_log_uses_raw_path_so_encoded_newline_cannot_forge_lines(caplog):
    # scope["path"] is the DECODED path: %0A becomes a literal newline.
    # The log line must carry the raw (still-encoded) path instead (D12).
    scope = {
        "type": "http", "method": "GET",
        "path": "/api/v1/kb/articles\nFORGED log line",
        "raw_path": b"/api/v1/kb/articles%0AFORGED%20log%20line",
        "headers": [],
    }
    with caplog.at_level(logging.INFO, logger="itms"):
        _run_request_log(scope)
    messages = [r.getMessage() for r in caplog.records if "finished processing request" in r.getMessage()]
    assert len(messages) == 1
    assert "/api/v1/kb/articles%0AFORGED%20log%20line" in messages[0]
    assert "\nFORGED" not in messages[0]
    assert messages[0].count("\n") == 0


def test_request_log_repr_escapes_literal_newline_in_raw_path(caplog):
    # Even a literal newline byte inside raw_path is escaped by repr().
    scope = {
        "type": "http", "method": "GET",
        "path": "/x\nFORGED",
        "raw_path": b"/x\nFORGED",
        "headers": [],
    }
    with caplog.at_level(logging.INFO, logger="itms"):
        _run_request_log(scope)
    messages = [r.getMessage() for r in caplog.records if "finished processing request" in r.getMessage()]
    assert len(messages) == 1
    assert r"/x\nFORGED" in messages[0]
    assert "\nFORGED" not in messages[0]
