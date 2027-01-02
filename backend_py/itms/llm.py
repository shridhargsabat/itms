"""Shared OpenCode Go chat-completions client, ported from ``backend/src/llm.rs``.

Used by the AI writing assistant (``routes/ai.rs``). The invoice-parsing
call sites in ``routes/invoice.rs`` keep their own bespoke requests — port
them in their own module card, not here.

Privacy invariant: this module NEVER logs prompt or completion text, the
API key, or a provider error body. Only outcomes (status class, model,
attempt count) are observable outside the return value.

Deviations from the Rust original (behaviour-preserving):
- ``LlmError`` is an exception carrying a ``kind`` (and ``provider_status``
  for the provider-status kind) instead of a ``Result`` enum variant; the
  HTTP ``status``/``message`` properties carry the exact mapping
  ``map_llm_error`` applies in ``ai.rs`` so that module can raise
  ``AppError(err.status, err.message)`` unchanged.
- ``timeout`` is seconds (``float``) instead of ``Duration``; a
  ``timedelta`` is accepted and converted.
- ``chat_completion`` takes an optional ``transport=`` (httpx transport)
  test seam — the Rust tests used a real mock socket, the Python tests use
  ``httpx.MockTransport``.
"""

import asyncio
import json
import logging
import os
from dataclasses import dataclass
from datetime import timedelta
from enum import Enum
from typing import TYPE_CHECKING, Any

import httpx

if TYPE_CHECKING:
    from itms.settings import Settings

log = logging.getLogger("itms.llm")

#: Default OpenCode Go chat-completions endpoint.
DEFAULT_ENDPOINT = "https://opencode.ai/zen/go/v1/chat/completions"
#: Default model when ``LLM_MODEL`` is unset/blank.
DEFAULT_MODEL = "mimo-v2.6-flash"
#: Header the OpenCode Go relay requires on every request for routing
#: affinity: without ``x-opencode-session`` it answers
#: ``400 MissingSessionID`` instead of routing the call.
SESSION_HEADER = "x-opencode-session"
#: Opaque per-service session value for ``SESSION_HEADER``. Routing
#: affinity only — carries no prompt text, user data, or secret.
SESSION_VALUE = "itms-backend-llm"
#: Overall wall-clock deadline (seconds) for one provider call, retries
#: and body read included. httpx's own timeout is per-read, so a provider
#: trickling bytes could otherwise run unbounded; ``chat_completion``
#: enforces this deadline with ``asyncio.wait_for``.
DEFAULT_TIMEOUT = 30.0
#: Bounded retries for transport-level failures (never for HTTP 4xx/5xx
#: responses, which are provider answers, not transport failures).
MAX_TRANSPORT_RETRIES = 2
#: Cap on the provider response body (bytes). A legitimate completion is
#: bounded by ``max_tokens`` (4000) in the request — a few KiB of text plus
#: JSON overhead — so 4 MiB is generous headroom. The deadline bounds
#: time, not bytes: without this cap a compromised/misconfigured gateway
#: could force the worker to buffer an arbitrarily large body (OOM).
#: The body is streamed and aborted as soon as the cap is exceeded.
MAX_RESPONSE_BYTES = 4 * 1024 * 1024
#: Read chunk size when streaming the provider body. At most one chunk
#: beyond the cap is ever pulled before aborting.
RESPONSE_CHUNK_BYTES = 64 * 1024
#: Cloudflare in front of OpenCode Go blocks non-browser UAs (see invoice.rs).
USER_AGENT = "Mozilla/5.0 (ITMS-Backend/1.0) itms-ai-assist"


def _non_blank_env(name: str) -> str | None:
    value = os.environ.get(name, "").strip()
    return value or None


def endpoint() -> str:
    """Provider endpoint: ``LLM_ENDPOINT`` override (test seam / self-hosted
    gateway), else the OpenCode Go default. Blank counts as unset."""
    return _non_blank_env("LLM_ENDPOINT") or DEFAULT_ENDPOINT


def model() -> str:
    """Model name: ``LLM_MODEL`` override, else ``mimo-v2.6-flash``.
    Blank counts as unset."""
    return _non_blank_env("LLM_MODEL") or DEFAULT_MODEL


@dataclass(frozen=True)
class LlmConfig:
    """Runtime knobs for one provider call. Built from the environment by
    ``from_env`` / ``from_settings``; tests construct it directly to point
    at a mock transport with a short timeout."""

    endpoint: str = DEFAULT_ENDPOINT
    model: str = DEFAULT_MODEL
    timeout: float = DEFAULT_TIMEOUT
    max_retries: int = MAX_TRANSPORT_RETRIES
    max_response_bytes: int = MAX_RESPONSE_BYTES

    def __post_init__(self) -> None:
        if isinstance(self.timeout, timedelta):
            object.__setattr__(self, "timeout", self.timeout.total_seconds())
        if self.max_response_bytes <= 0:
            raise ValueError("max_response_bytes must be positive")

    @classmethod
    def from_env(cls) -> "LlmConfig":
        return cls(
            endpoint=endpoint(),
            model=model(),
            timeout=DEFAULT_TIMEOUT,
            max_retries=MAX_TRANSPORT_RETRIES,
        )

    @classmethod
    def from_settings(cls, settings: "Settings") -> "LlmConfig":
        """Build from ``itms.settings.Settings`` (``llm_endpoint`` /
        ``llm_model`` are already env-resolved there; blank falls back)."""
        return cls(
            endpoint=settings.llm_endpoint.strip() or DEFAULT_ENDPOINT,
            model=settings.llm_model.strip() or DEFAULT_MODEL,
            timeout=DEFAULT_TIMEOUT,
            max_retries=MAX_TRANSPORT_RETRIES,
        )


class LlmErrorKind(Enum):
    NOT_CONFIGURED = "not_configured"
    TIMEOUT = "timeout"
    PROVIDER_STATUS = "provider_status"
    TRANSPORT = "transport"
    INVALID_RESPONSE = "invalid_response"


# Client-facing mapping, copied verbatim from ``map_llm_error`` in
# ``backend/src/routes/ai.rs`` — provider bodies are never surfaced.
_KIND_HTTP: dict[LlmErrorKind, tuple[int, str]] = {
    LlmErrorKind.NOT_CONFIGURED: (
        503,
        "AI text assist not configured: OPENCODE_GO_API_KEY is not set",
    ),
    LlmErrorKind.TIMEOUT: (504, "AI provider timed out — please try again"),
    LlmErrorKind.PROVIDER_STATUS: (502, "AI provider request failed — please try again"),
    LlmErrorKind.TRANSPORT: (502, "AI provider request failed — please try again"),
    LlmErrorKind.INVALID_RESPONSE: (502, "AI provider request failed — please try again"),
}


class LlmError(Exception):
    """Why a provider call failed, in caller-actionable terms. Carries no
    provider body and no prompt/completion text — safe to log and to map
    onto a clean client-facing message (see ``status`` / ``message``)."""

    def __init__(self, kind: LlmErrorKind, provider_status: int | None = None) -> None:
        super().__init__(kind.value)
        self.kind = kind
        self.provider_status = provider_status

    @classmethod
    def not_configured(cls) -> "LlmError":
        return cls(LlmErrorKind.NOT_CONFIGURED)

    @classmethod
    def timeout(cls) -> "LlmError":
        return cls(LlmErrorKind.TIMEOUT)

    @classmethod
    def provider_status_error(cls, status: int) -> "LlmError":
        return cls(LlmErrorKind.PROVIDER_STATUS, provider_status=status)

    @classmethod
    def transport(cls) -> "LlmError":
        return cls(LlmErrorKind.TRANSPORT)

    @classmethod
    def invalid_response(cls) -> "LlmError":
        return cls(LlmErrorKind.INVALID_RESPONSE)

    @property
    def status(self) -> int:
        """HTTP status the caller maps this error onto (ai.rs mapping)."""
        return _KIND_HTTP[self.kind][0]

    @property
    def message(self) -> str:
        """Client-facing message for this error (ai.rs mapping)."""
        return _KIND_HTTP[self.kind][1]

    def __eq__(self, other: object) -> bool:
        return (
            isinstance(other, LlmError)
            and self.kind is other.kind
            and self.provider_status == other.provider_status
        )

    def __hash__(self) -> int:
        return hash((self.kind, self.provider_status))

    def __repr__(self) -> str:
        if self.provider_status is not None:
            return f"LlmError({self.kind.name}, {self.provider_status})"
        return f"LlmError({self.kind.name})"


def extract_content(payload: Any) -> str | None:
    """Extract ``choices[0].message.content`` from a chat-completions payload.
    A string content is returned as-is; an array of parts (multimodal shape)
    is joined over its ``text`` fields. Anything else yields ``None``."""
    if not isinstance(payload, dict):
        return None
    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices:
        return None
    first = choices[0]
    if not isinstance(first, dict):
        return None
    message = first.get("message")
    if not isinstance(message, dict) or "content" not in message:
        return None
    content = message["content"]
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return None
    joined = "".join(
        part["text"]
        for part in content
        if isinstance(part, dict) and isinstance(part.get("text"), str)
    )
    return joined or None


def _is_retryable_send_error(exc: httpx.HTTPError) -> bool:
    # Timeouts are not retried: the request may already be running (and
    # billable) server-side, and the caller wants a prompt 504.
    if isinstance(exc, httpx.TimeoutException):
        return False
    # Matches Rust llm.rs retry predicate (!is_timeout && (is_connect ||
    # is_request)): reqwest maps hyper send errors, incl. a server
    # disconnect before any response (IncompleteMessage -> Kind::Request),
    # and connect-phase/proxy failures (Kind::Connect) to those kinds.
    # httpx splits those across NetworkError (connect/read/write errors),
    # RemoteProtocolError (peer disconnected without a response) and
    # ProxyError (proxy connect-phase failure); all three are retryable
    # here. Other transport errors (e.g. LocalProtocolError, a client-side
    # misuse no retry can fix) stay non-retryable.
    return isinstance(exc, (httpx.NetworkError, httpx.RemoteProtocolError, httpx.ProxyError))


async def chat_completion(
    config: LlmConfig,
    api_key: str,
    system: str,
    user: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> str:
    """One chat-completions call: system + user messages in, completion text out.

    Retries (bounded by ``config.max_retries``) apply ONLY to transport-level
    send failures. HTTP error statuses are raised immediately as
    ``ProviderStatus`` without leaking the provider body.

    ``config.timeout`` is an OVERALL wall-clock deadline for the whole
    call (all attempts, backoffs and the body read), enforced with
    ``asyncio.wait_for``: the httpx per-read timeout alone would let a
    provider that trickles bytes run unbounded. Expiry maps to the same
    ``Timeout`` error (504) as an httpx read timeout.

    The body is streamed with a byte cap (``config.max_response_bytes``,
    default ``MAX_RESPONSE_BYTES``): past the cap the read is aborted and
    ``InvalidResponse`` is raised, so a runaway provider cannot force the
    worker to buffer an arbitrarily large response.
    """
    if not api_key.strip():
        raise LlmError.not_configured()
    body = {
        "model": config.model,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
        "max_tokens": 4000,
        "temperature": 0.2,
    }
    headers = {
        "Authorization": f"Bearer {api_key}",
        SESSION_HEADER: SESSION_VALUE,
        "User-Agent": USER_AGENT,
    }
    try:
        client = httpx.AsyncClient(
            timeout=config.timeout,
            headers=headers,
            follow_redirects=True,
            transport=transport,
        )
    except Exception:  # noqa: BLE001 - Rust maps client-build failure to Transport
        raise LlmError.transport() from None

    # Overall wall-clock deadline (D5): httpx timeouts are per-read, so a
    # provider trickling bytes one chunk per read-timeout would run
    # unbounded. Every await below (post, retry backoff, body read) is
    # bounded by the time REMAINING until the deadline, and the per-call
    # httpx timeout is set to that remainder as well.
    loop = asyncio.get_running_loop()
    deadline = loop.time() + config.timeout if config.timeout is not None else None

    def _remaining() -> float | None:
        return None if deadline is None else deadline - loop.time()

    async def _within_deadline(coro):
        remaining = _remaining()
        if remaining is None:
            return await coro
        if remaining <= 0:
            raise LlmError.timeout()
        try:
            return await asyncio.wait_for(coro, timeout=remaining)
        except TimeoutError:
            raise LlmError.timeout() from None

    async def _read_capped(resp: httpx.Response) -> bytes:
        """Stream the body, aborting as soon as cumulative bytes exceed the
        cap. At most cap + one chunk is buffered; the remainder of an
        oversized body is never pulled from the provider."""
        chunks: list[bytes] = []
        total = 0
        async for chunk in resp.aiter_bytes(chunk_size=RESPONSE_CHUNK_BYTES):
            total += len(chunk)
            if total > config.max_response_bytes:
                log.warning(
                    "llm provider response exceeded size cap cap=%s model=%s",
                    config.max_response_bytes,
                    config.model,
                )
                raise LlmError.invalid_response()
            chunks.append(chunk)
        return b"".join(chunks)

    # Phase of the current attempt ("send" until response headers arrive,
    # then "read"): transport errors are retryable only while sending,
    # matching the old post/aread split (read errors were never retried).
    phase = ["send"]

    async def _attempt_once(request_timeout: float | None) -> bytes:
        phase[0] = "send"
        async with client.stream(
            "POST",
            config.endpoint,
            json=body,
            timeout=request_timeout,
        ) as resp:
            if not resp.is_success:
                # Discard the provider body unread: it must never reach logs
                # or the client response.
                log.warning(
                    "llm provider non-success status=%s model=%s",
                    resp.status_code,
                    config.model,
                )
                raise LlmError.provider_status_error(resp.status_code)
            phase[0] = "read"
            declared = resp.headers.get("content-length")
            if declared is not None:
                try:
                    declared_len: int | None = int(declared)
                except ValueError:
                    declared_len = None
                if declared_len is not None and declared_len > config.max_response_bytes:
                    log.warning(
                        "llm provider response too large declared=%s cap=%s model=%s",
                        declared_len,
                        config.max_response_bytes,
                        config.model,
                    )
                    raise LlmError.invalid_response()
            return await _read_capped(resp)

    attempt = 0
    async with client:
        while True:
            attempt += 1
            remaining = _remaining()
            if remaining is not None and remaining <= 0:
                raise LlmError.timeout()
            phase[0] = "send"
            try:
                raw = await _within_deadline(
                    _attempt_once(config.timeout if remaining is None else remaining)
                )
            except LlmError:
                raise
            except httpx.TimeoutException:
                raise LlmError.timeout() from None
            except httpx.HTTPError as exc:
                if (
                    phase[0] == "send"
                    and _is_retryable_send_error(exc)
                    and attempt <= config.max_retries
                ):
                    # Small linear backoff; never log the error detail beyond
                    # its class — keep the log surface minimal by design.
                    await _within_deadline(asyncio.sleep(0.1 * attempt))
                    continue
                log.warning("llm provider transport failure attempt=%s", attempt)
                raise LlmError.transport() from None

            try:
                payload = json.loads(raw)
            except ValueError:
                raise LlmError.invalid_response() from None
            content = extract_content(payload)
            if content is None or not content.strip():
                raise LlmError.invalid_response()
            return content
