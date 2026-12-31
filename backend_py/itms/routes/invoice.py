"""Port of backend/src/routes/invoice.rs (PDF invoice parse + asset documents).

Deviations from the Rust original (behaviour-preserving where noted):
- Text extraction runs the ``pdftotext <tmp> -`` subprocess instead of the
  ``pdf-extract`` crate (plan §5.4 B4); the endpoint swallows extraction
  failures exactly like Rust's ``unwrap_or_default``, so the only visible
  difference is the internal error text of ``extract_text`` itself.
- The HTTP calls keep the bespoke Rust shape (``timeout=None``,
  ``follow_redirects=True``, distinct 502 messages) instead of going through
  ``itms.llm`` — see the note at the top of ``backend/src/llm.rs``.
- ``store_pdf`` roots documents under ``Settings.upload_dir`` (prod default
  ``/app/uploads``, so the stored path string is identical to Rust's).
- Parse concurrency is capped with a semaphore of 2 (plan §5.4 B4).
- Handlers are sync ``def``s (threadpool), so the cap is a
  ``threading.Semaphore``.
"""

import base64
import json
import os
import shutil
import subprocess
import tempfile
import threading
import uuid
from http import HTTPStatus
from pathlib import Path

import httpx

from itms.errors import AppError
from itms.llm import DEFAULT_MODEL, SESSION_HEADER, SESSION_VALUE

# OpenCode Go endpoint + UA (Cloudflare blocks non-browser UAs like Python-urllib).
OPENCODE_GO_URL = "https://opencode.ai/zen/go/v1/chat/completions"
OPENCODE_GO_UA = "Mozilla/5.0 (ITMS-Backend/1.0) itms-invoice-parse"
#: Text-layer below this many BYTES is treated as "scanned / not extractable".
TEXT_LAYER_MIN = 40
#: Max accepted upload (mirrors the CSV import endpoint).
MAX_UPLOAD_BYTES = 10 * 1024 * 1024
#: Cap on concurrent parse pipelines (plan §5.4 B4).
MAX_CONCURRENT_PARSES = 2
_PARSE_SEMAPHORE = threading.BoundedSemaphore(MAX_CONCURRENT_PARSES)


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------

def truncate(s: str, n: int) -> str:
    if len(s) <= n:
        return s
    return s[:n] + "…"


def _status_text(status: int) -> str:
    """reqwest ``StatusCode`` Display form, e.g. ``503 Service Unavailable``."""
    try:
        return f"{status} {HTTPStatus(status).phrase}"
    except ValueError:
        return str(status)


# ---------------------------------------------------------------------------
# Task 2: text extraction + normalization
# ---------------------------------------------------------------------------

def normalize(s: str) -> str:
    """Collapse runs of whitespace/newlines into a single space."""
    return " ".join(s.replace("\r", " ").replace("\t", " ").split())


def extract_text(pdf: bytes) -> str:
    """Extract the embedded text layer via ``pdftotext <tmp> -`` and normalize it."""
    tmp: Path | None = None
    try:
        fd, name = tempfile.mkstemp(prefix="itms_pdf_", suffix=".pdf")
        tmp = Path(name)
        with os.fdopen(fd, "wb") as f:
            f.write(pdf)
        try:
            out = subprocess.run(
                ["pdftotext", str(tmp), "-"], capture_output=True, check=False)
        except OSError as e:
            raise AppError(422, f"could not read PDF text layer: {e}") from None
        if out.returncode != 0:
            detail = out.stderr.decode("utf-8", "replace").strip()
            raise AppError(422, f"could not read PDF text layer: {detail}")
        return normalize(out.stdout.decode("utf-8", "replace"))
    finally:
        if tmp is not None:
            try:
                tmp.unlink()
            except OSError:
                pass


# ---------------------------------------------------------------------------
# Task 3: OCR scanned PDFs with mimo-v2.6-flash
# ---------------------------------------------------------------------------

def rasterize_pages(pdf_path: Path) -> list[Path]:
    """Rasterize every page of a PDF to PNGs in a temp dir; returns page paths."""
    dir_path = Path(tempfile.gettempdir()) / f"itms_ocr_{uuid.uuid4()}"
    try:
        dir_path.mkdir(parents=True, exist_ok=False)
    except OSError as e:
        raise AppError(500, f"tmp dir: {e}") from None
    prefix = dir_path / "page"
    # pdftoppm -png -r 300 <pdf> <prefix>  ->  <prefix>-<n>.png
    try:
        out = subprocess.run(
            ["pdftoppm", "-png", "-r", "300", str(pdf_path), str(prefix)],
            capture_output=True, check=False)
    except OSError as e:
        shutil.rmtree(dir_path, ignore_errors=True)
        raise AppError(500, f"pdftoppm not available: {e}") from None
    if out.returncode != 0:
        shutil.rmtree(dir_path, ignore_errors=True)
        raise AppError(
            422, f"pdftoppm failed: {out.stderr.decode('utf-8', 'replace').strip()}") from None
    try:
        entries = list(dir_path.iterdir())
    except OSError as e:
        shutil.rmtree(dir_path, ignore_errors=True)
        raise AppError(500, f"read dir: {e}") from None
    pages = sorted(p for p in entries if p.suffix == ".png")
    if not pages:
        shutil.rmtree(dir_path, ignore_errors=True)
        raise AppError(422, "no pages rendered")
    return pages


def configured_opencode_key(key: str | None) -> str | None:
    """An env var set to "" (or whitespace) counts as NOT configured (R3-SEC-09)."""
    if key is None or not key.strip():
        return None
    return key


def encode_base64(data: bytes) -> str:
    return base64.b64encode(data).decode()


def _http_client(transport: httpx.BaseTransport | None = None) -> httpx.Client:
    # reqwest in invoice.rs: no timeout, follows redirects (trap 10).
    return httpx.Client(
        headers={"User-Agent": OPENCODE_GO_UA},
        timeout=None,
        follow_redirects=True,
        transport=transport,
    )


def ocr_page(api_key: str | None, png_path: Path, endpoint: str,
             transport: httpx.BaseTransport | None = None) -> str:
    """OCR one rasterized page with mimo-v2.6-flash (image_url object envelope)."""
    key = configured_opencode_key(api_key)
    if key is None:
        raise AppError(503, "OCR not configured: OPENCODE_GO_API_KEY is not set")
    try:
        png = Path(png_path).read_bytes()
    except OSError as e:
        raise AppError(500, f"read png: {e}") from None
    b64 = encode_base64(png)
    try:
        client = _http_client(transport)
    except Exception as e:  # noqa: BLE001 - Rust maps client-build failure to 500
        raise AppError(500, f"http client: {e}") from None
    body = {
        "model": DEFAULT_MODEL,
        "messages": [{
            "role": "user",
            "content": [
                {"type": "text",
                 "text": "Transcribe the text in this invoice page exactly. "
                         "Output ONLY the visible text, preserve numbers and serial "
                         "numbers precisely. No commentary."},
                {"type": "image_url",
                 "image_url": {"url": f"data:image/png;base64,{b64}"}},
            ],
        }],
        "max_tokens": 4000,
        "temperature": 0.1,
    }
    try:
        with client:
            resp = client.post(
                endpoint,
                json=body,
                headers={"Authorization": f"Bearer {key}", SESSION_HEADER: SESSION_VALUE},
            )
            text = resp.text
    except httpx.HTTPError as e:
        raise AppError(502, f"opencode go unreachable: {e}") from None
    if not resp.is_success:
        raise AppError(502, f"OCR upstream {_status_text(resp.status_code)}: {truncate(text, 300)}")
    try:
        parsed = json.loads(text)
    except ValueError:
        raise AppError(502, "OCR upstream returned invalid JSON") from None
    content = ""
    if isinstance(parsed, dict):
        choices = parsed.get("choices")
        if isinstance(choices, list) and choices and isinstance(choices[0], dict):
            message = choices[0].get("message")
            if isinstance(message, dict) and isinstance(message.get("content"), str):
                content = message["content"]
    if not content.strip():
        raise AppError(502, "OCR returned empty text")
    return normalize(content)


# ---------------------------------------------------------------------------
# Task 4: pure-LLM line-split + field extraction (slice 223-358)
# ---------------------------------------------------------------------------

def ocr_pdf(api_key: str | None, pdf_path: Path,
            transport: httpx.BaseTransport | None = None) -> str:
    """Rasterize all pages, OCR each, concatenate.

    The page temp dir is removed on EVERY path (R3-OPS-29, #292).
    """
    pages = rasterize_pages(pdf_path)
    dir_path = pages[0].parent if pages else None
    parts: list[str] = []
    try:
        for p in pages:
            parts.append(ocr_page(api_key, p, OPENCODE_GO_URL, transport=transport))
    finally:
        if dir_path is not None:
            shutil.rmtree(dir_path, ignore_errors=True)
    return " ".join(parts)


EXTRACT_SYSTEM_PROMPT = (
    "You extract IT asset line-items from invoice text. "
    "Return ONLY a JSON array. Each element: {"
    '"name": string|null, "serialNumber": string|null, "category": string|null, '
    '"unitCost": number|null, "purchaseDate": "YYYY-MM-DD"|null, '
    '"warrantyExpiry": "YYYY-MM-DD"|null, "vendorGuess": string|null, '
    '"confidence": {"name":0..1,"serialNumber":0..1,"category":0..1,'
    '"unitCost":0..1,"purchaseDate":0..1,"warrantyExpiry":0..1}}. '
    "Category must be one of: LAPTOP, DESKTOP, SERVER, NETWORK_DEVICE, MONITOR, LICENSE (or null). "
    "Put each invoice line-item in a separate array element. No prose, no markdown fences."
)


def get_str(obj: dict, key: str) -> str | None:
    v = obj.get(key)
    if isinstance(v, str) and v and v != "null":
        return v
    return None


def parse_drafts_json(content: str) -> list[dict] | None:
    """Best-effort tolerant parse of the model's JSON, allowing a leading/trailing ```json fence."""
    if not content.strip():
        return None
    trimmed = content.strip()
    while trimmed.startswith("```json"):
        trimmed = trimmed[len("```json"):]
    while trimmed.startswith("```"):
        trimmed = trimmed[len("```"):]
    while trimmed.endswith("```"):
        trimmed = trimmed[:-len("```")]
    trimmed = trimmed.strip()
    try:
        v = json.loads(trimmed)
    except ValueError:
        return None
    if not isinstance(v, list):
        return None
    out: list[dict] = []
    for item in v:
        if not isinstance(item, dict):
            return None
        conf = item.get("confidence", {})
        raw_cost = item.get("unitCost")
        unit_cost = (
            float(raw_cost)
            if isinstance(raw_cost, (int, float)) and not isinstance(raw_cost, bool)
            else None
        )
        draft: dict = {
            "name": get_str(item, "name"),
            "serialNumber": get_str(item, "serialNumber"),
            "category": get_str(item, "category"),
            "unitCost": unit_cost,
            "purchaseDate": get_str(item, "purchaseDate"),
            "warrantyExpiry": get_str(item, "warrantyExpiry"),
        }
        vendor_guess = get_str(item, "vendorGuess")
        if vendor_guess is not None:
            draft["vendorGuess"] = vendor_guess
        draft["confidence"] = conf
        out.append(draft)
    return out


def _completion_content(parsed: object) -> str:
    if isinstance(parsed, dict):
        choices = parsed.get("choices")
        if isinstance(choices, list) and choices and isinstance(choices[0], dict):
            message = choices[0].get("message")
            if isinstance(message, dict) and isinstance(message.get("content"), str):
                return message["content"]
    return ""


def extract_items(api_key: str | None, text: str, endpoint: str,
                  transport: httpx.BaseTransport | None = None) -> list[dict]:
    """Ask the model to split the invoice text into line items as strict JSON.

    Runs at most 2 attempts (initial + one retry); on persistent failure
    returns the ``parse_error`` message, never a regex guess.
    """
    key = configured_opencode_key(api_key)
    if key is None:
        raise AppError(503, "invoice parsing not configured: OPENCODE_GO_API_KEY is not set")
    try:
        client = _http_client(transport)
    except Exception as e:  # noqa: BLE001 - Rust maps client-build failure to 500
        raise AppError(500, f"http client: {e}") from None
    instructions = [
        EXTRACT_SYSTEM_PROMPT,
        f"{EXTRACT_SYSTEM_PROMPT} AGAIN: output ONLY the raw JSON array. No text around it.",
    ]
    with client:
        for instruction in instructions:
            body = {
                "model": DEFAULT_MODEL,
                "messages": [
                    {"role": "system", "content": instruction},
                    {"role": "user", "content": text},
                ],
                "max_tokens": 4000,
                "temperature": 0.0,
            }
            try:
                resp = client.post(
                    endpoint, json=body,
                    headers={"Authorization": f"Bearer {key}",
                             SESSION_HEADER: SESSION_VALUE})
                raw = resp.text
            except httpx.HTTPError as e:
                raise AppError(502, f"opencode go unreachable: {e}") from None
            if not resp.is_success:
                raise AppError(
                    502, f"parse upstream {_status_text(resp.status_code)}: {truncate(raw, 300)}")
            try:
                parsed = json.loads(raw)
            except ValueError:
                raise AppError(502, "parse upstream invalid JSON") from None
            drafts = parse_drafts_json(_completion_content(parsed))
            if drafts is not None:
                return drafts
    raise AppError(422, "Couldn't auto-extract this invoice")
