import asyncio
import json
import logging
import time

import httpx
import pytest

from itms.llm import (
    DEFAULT_ENDPOINT,
    DEFAULT_MODEL,
    DEFAULT_TIMEOUT,
    MAX_RESPONSE_BYTES,
    RESPONSE_CHUNK_BYTES,
    SESSION_HEADER,
    SESSION_VALUE,
    LlmConfig,
    LlmError,
    LlmErrorKind,
    chat_completion,
    endpoint,
    extract_content,
    model,
)
from itms.settings import Settings


def _run(coro):
    return asyncio.run(coro)


def _cfg(**overrides):
    kw = {"endpoint": "http://llm.test/v1/chat/completions", "model": DEFAULT_MODEL,
          "timeout": 5.0, "max_retries": 0}
    kw.update(overrides)
    return LlmConfig(**kw)


def _ok(text="fixed text"):
    return httpx.Response(
        200, json={"choices": [{"message": {"content": text}}]}, request=httpx.Request("POST", "http://x")
    )


# --- Rust tests (backend/src/llm.rs), same names for parity.testmap ---


def test_extract_content_string_shape():
    v = {"choices": [{"message": {"content": "hello"}}]}
    assert extract_content(v) == "hello"


def test_extract_content_array_shape_joins_text_parts():
    v = {"choices": [{"message": {"content": [
        {"type": "text", "text": "a"},
        {"type": "text", "text": "b"},
        {"type": "image_url", "image_url": {"url": "x"}},
    ]}}]}
    assert extract_content(v) == "ab"


def test_extract_content_missing_shapes_are_none():
    assert extract_content({}) is None
    assert extract_content({"choices": []}) is None
    assert extract_content({"choices": [{"message": {"content": None}}]}) is None
    assert extract_content({"choices": [{"message": {}}]}) is None


def test_default_model_and_endpoint_are_the_pinned_contract():
    assert DEFAULT_MODEL == "mimo-v2.6-flash"
    assert SESSION_HEADER == "x-opencode-session"
    assert SESSION_VALUE.strip()
    assert DEFAULT_ENDPOINT == "https://opencode.ai/zen/go/v1/chat/completions"
    assert DEFAULT_TIMEOUT == 30.0


def test_chat_completion_sends_session_header_and_default_model():
    captured = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["headers"] = request.headers
        captured["body"] = json.loads(request.content)
        return _ok()

    transport = httpx.MockTransport(handler)
    out = _run(chat_completion(_cfg(), "sk-test", "system prompt", "user prompt", transport=transport))
    assert out == "fixed text"
    assert captured["headers"][SESSION_HEADER] == SESSION_VALUE
    assert captured["headers"]["authorization"] == "Bearer sk-test"
    assert "Mozilla/5.0 (ITMS-Backend/1.0) itms-ai-assist" in captured["headers"]["user-agent"]
    assert captured["body"] == {
        "model": "mimo-v2.6-flash",
        "messages": [
            {"role": "system", "content": "system prompt"},
            {"role": "user", "content": "user prompt"},
        ],
        "max_tokens": 4000,
        "temperature": 0.2,
    }


def test_blank_key_is_not_configured_without_network():
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return _ok()

    cfg = _cfg(endpoint="http://127.0.0.1:1/unreachable", timeout=0.05)
    with pytest.raises(LlmError) as exc:
        _run(chat_completion(cfg, "  ", "sys", "user", transport=httpx.MockTransport(handler)))
    assert exc.value == LlmError.not_configured()
    assert exc.value.kind is LlmErrorKind.NOT_CONFIGURED
    assert calls == []


# --- Extra coverage: error mapping, retries, secrecy ---


def test_llm_error_mapping_matches_ai_rs():
    assert (LlmError.not_configured().status, LlmError.not_configured().message) == (
        503,
        "AI text assist not configured: OPENCODE_GO_API_KEY is not set",
    )
    assert (LlmError.timeout().status, LlmError.timeout().message) == (
        504,
        "AI provider timed out — please try again",
    )
    for err in (LlmError.provider_status_error(500), LlmError.transport(), LlmError.invalid_response()):
        assert err.status == 502
        assert err.message == "AI provider request failed — please try again"
    assert LlmError.provider_status_error(429).provider_status == 429
    assert LlmError.provider_status_error(429) == LlmError.provider_status_error(429)
    assert LlmError.provider_status_error(429) != LlmError.provider_status_error(500)


def test_provider_status_discards_body_and_never_logs_secrets(caplog):
    secret_body = "provider-secret-body sk-test system prompt user prompt"

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, text=secret_body, request=request)

    with caplog.at_level(logging.WARNING, logger="itms.llm"), pytest.raises(LlmError) as exc:
        _run(chat_completion(_cfg(), "sk-test", "system prompt", "user prompt",
                             transport=httpx.MockTransport(handler)))
    err = exc.value
    assert err.kind is LlmErrorKind.PROVIDER_STATUS
    assert err.provider_status == 429
    assert err.status == 502
    assert "provider-secret-body" not in str(err) and "provider-secret-body" not in repr(err)
    for leak in ("sk-test", "system prompt", "user prompt", "provider-secret-body"):
        assert leak not in caplog.text


def test_timeout_is_not_retried():
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        raise httpx.ReadTimeout("slow", request=request)

    with pytest.raises(LlmError) as exc:
        _run(chat_completion(_cfg(max_retries=2), "sk-test", "s", "u",
                             transport=httpx.MockTransport(handler)))
    assert exc.value.kind is LlmErrorKind.TIMEOUT
    assert exc.value.status == 504
    assert len(calls) == 1


def test_overall_deadline_bounds_slow_provider():
    # D5: a provider that takes far longer than the deadline must be cut
    # off at ~the deadline (overall wall-clock), not after its full wait.
    # MockTransport accepts an async handler for AsyncClient (httpx 0.28
    # has no separate AsyncMockTransport); the wait is cancellable, unlike
    # a sync handler which would block the event loop.
    async def handler(request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(5)
        return _ok("too late")

    started = time.monotonic()
    with pytest.raises(LlmError) as exc:
        _run(chat_completion(_cfg(timeout=0.15, max_retries=0), "sk-test", "s", "u",
                             transport=httpx.MockTransport(handler)))
    elapsed = time.monotonic() - started
    assert exc.value.kind is LlmErrorKind.TIMEOUT
    assert exc.value.status == 504
    assert elapsed < 2.0, f"deadline not enforced: took {elapsed:.2f}s for a 0.15s deadline"


def test_overall_deadline_bounds_trickling_body():
    # D5 trickle: body bytes keep arriving (each within any per-read
    # timeout) but the TOTAL exceeds the deadline -> timeout, not success.
    async def handler(request: httpx.Request) -> httpx.AsyncByteStream:
        class Trickle(httpx.AsyncByteStream):
            async def __aiter__(self):
                for _ in range(20):
                    await asyncio.sleep(0.05)
                    yield b"x"
        return httpx.Response(200, headers={"content-type": "application/json"},
                              stream=Trickle(), request=request)

    started = time.monotonic()
    with pytest.raises(LlmError) as exc:
        _run(chat_completion(_cfg(timeout=0.22, max_retries=0), "sk-test", "s", "u",
                             transport=httpx.MockTransport(handler)))
    elapsed = time.monotonic() - started
    assert exc.value.kind is LlmErrorKind.TIMEOUT
    assert elapsed < 2.0, f"trickle not bounded by deadline: {elapsed:.2f}s"


# --- T7: provider response body is streamed with a byte cap ---


class _CountingStream(httpx.AsyncByteStream):
    """Yields fixed-size chunks, recording how many bytes were pulled."""

    def __init__(self, chunks):
        self._chunks = chunks
        self.yielded = 0

    async def __aiter__(self):
        for chunk in self._chunks:
            self.yielded += len(chunk)
            yield chunk


def test_oversized_streaming_response_rejected_without_buffering_full_body():
    # T7: a provider streaming far more than the cap must be rejected
    # early — the remainder of the body is never pulled, so the full
    # body is never buffered.
    cap = 8 * 1024
    chunk = b"x" * 4096
    stream = _CountingStream([chunk] * 100)  # 400 KiB total

    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, headers={"content-type": "application/json"}, stream=stream, request=request
        )

    with pytest.raises(LlmError) as exc:
        _run(chat_completion(_cfg(max_response_bytes=cap), "sk-test", "s", "u",
                             transport=httpx.MockTransport(handler)))
    assert exc.value.kind is LlmErrorKind.INVALID_RESPONSE
    assert exc.value.status == 502
    total = 100 * len(chunk)
    assert stream.yielded < total, "oversized body was fully consumed"
    # At most the cap plus one read chunk may have been pulled: the abort
    # fires as soon as cumulative bytes pass the cap, not at end-of-body.
    assert stream.yielded <= cap + RESPONSE_CHUNK_BYTES
    assert MAX_RESPONSE_BYTES == 4 * 1024 * 1024


def test_oversized_content_length_rejected_without_reading_body():
    cap = 8 * 1024
    stream = _CountingStream([b"x" * 4096] * 10)

    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={"content-type": "application/json", "content-length": "999999999"},
            stream=stream,
            request=request,
        )

    with pytest.raises(LlmError) as exc:
        _run(chat_completion(_cfg(max_response_bytes=cap), "sk-test", "s", "u",
                             transport=httpx.MockTransport(handler)))
    assert exc.value.kind is LlmErrorKind.INVALID_RESPONSE
    assert stream.yielded == 0


def test_streaming_completion_within_cap_returns_content():
    payload = json.dumps({"choices": [{"message": {"content": "streamed ok"}}]}).encode()
    # Split the JSON across chunks; a body exactly at the cap is accepted.
    chunks = [payload[:5], payload[5:20], payload[20:]]
    stream = _CountingStream(chunks)

    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, headers={"content-type": "application/json"}, stream=stream, request=request
        )

    out = _run(chat_completion(_cfg(max_response_bytes=len(payload)), "sk-test", "s", "u",
                               transport=httpx.MockTransport(handler)))
    assert out == "streamed ok"
    assert stream.yielded == len(payload)


def test_transport_retries_then_succeeds():
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        if len(calls) < 3:
            raise httpx.ConnectError("refused", request=request)
        return _ok("recovered")

    out = _run(chat_completion(_cfg(max_retries=2), "sk-test", "s", "u",
                               transport=httpx.MockTransport(handler)))
    assert out == "recovered"
    assert len(calls) == 3


def test_remote_protocol_error_retries_then_succeeds():
    # Rust retries hyper IncompleteMessage (server disconnected before a
    # response) via Kind::Request; httpx surfaces that as
    # RemoteProtocolError, so it must be retryable too.
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        if len(calls) < 3:
            raise httpx.RemoteProtocolError("Server disconnected without sending a response.", request=request)
        return _ok("recovered")

    out = _run(chat_completion(_cfg(max_retries=2), "sk-test", "s", "u",
                               transport=httpx.MockTransport(handler)))
    assert out == "recovered"
    assert len(calls) == 3


def test_transport_retries_exhausted_is_transport_error():
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        raise httpx.ConnectError("refused", request=request)

    with pytest.raises(LlmError) as exc:
        _run(chat_completion(_cfg(max_retries=2), "sk-test", "s", "u",
                             transport=httpx.MockTransport(handler)))
    assert exc.value.kind is LlmErrorKind.TRANSPORT
    assert exc.value.status == 502
    assert len(calls) == 3  # first attempt + 2 bounded retries


def test_http_error_status_is_not_retried():
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(500, json={"error": "boom"}, request=request)

    with pytest.raises(LlmError) as exc:
        _run(chat_completion(_cfg(max_retries=2), "sk-test", "s", "u",
                             transport=httpx.MockTransport(handler)))
    assert exc.value.provider_status == 500
    assert len(calls) == 1


def test_invalid_json_and_blank_content_are_invalid_response():
    def bad_json(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="not json", request=request)

    with pytest.raises(LlmError) as exc:
        _run(chat_completion(_cfg(), "sk-test", "s", "u", transport=httpx.MockTransport(bad_json)))
    assert exc.value.kind is LlmErrorKind.INVALID_RESPONSE

    with pytest.raises(LlmError) as exc:
        _run(chat_completion(_cfg(), "sk-test", "s", "u",
                             transport=httpx.MockTransport(lambda r: _ok("   "))))
    assert exc.value.kind is LlmErrorKind.INVALID_RESPONSE

    with pytest.raises(LlmError) as exc:
        _run(chat_completion(
            _cfg(), "sk-test", "s", "u",
            transport=httpx.MockTransport(lambda r: httpx.Response(200, json={}, request=r)),
        ))
    assert exc.value.kind is LlmErrorKind.INVALID_RESPONSE


def test_config_from_env_and_settings_blank_falls_back(monkeypatch):
    monkeypatch.setenv("LLM_ENDPOINT", "  https://gw.test/chat  ")
    monkeypatch.setenv("LLM_MODEL", "custom-model")
    assert endpoint() == "https://gw.test/chat"
    assert model() == "custom-model"
    cfg = LlmConfig.from_env()
    assert (cfg.endpoint, cfg.model, cfg.timeout, cfg.max_retries) == (
        "https://gw.test/chat", "custom-model", 30.0, 2,
    )

    monkeypatch.setenv("LLM_ENDPOINT", "   ")
    monkeypatch.delenv("LLM_MODEL", raising=False)
    assert endpoint() == DEFAULT_ENDPOINT
    assert model() == DEFAULT_MODEL

    s = Settings(database_url="postgres://u:***@h/d", llm_endpoint="https://gw.test/c", llm_model="m2")
    cfg2 = LlmConfig.from_settings(s)
    assert (cfg2.endpoint, cfg2.model) == ("https://gw.test/c", "m2")
    s_blank = Settings(database_url="postgres://u:***@h/d", llm_endpoint=" ", llm_model="")
    cfg3 = LlmConfig.from_settings(s_blank)
    assert (cfg3.endpoint, cfg3.model) == (DEFAULT_ENDPOINT, DEFAULT_MODEL)
