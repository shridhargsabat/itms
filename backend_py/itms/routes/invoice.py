"""Port of backend/src/routes/invoice.rs (PDF invoice parse + asset documents).

Deviations from the Rust original (behaviour-preserving where noted):
- Text extraction runs the ``pdftotext <tmp> -`` subprocess instead of the
  ``pdf-extract`` crate (plan §5.4 B4); the endpoint swallows extraction
  failures exactly like Rust's ``unwrap_or_default``, so the only visible
  difference is the internal error text of ``extract_text`` itself.
- The HTTP calls keep the bespoke Rust shape (``follow_redirects=True``,
  distinct 502 messages) instead of going through ``itms.llm`` — see the note
  at the top of ``backend/src/llm.rs``. Timeouts are FINITE (D2, deliberate
  divergence from Rust's unbounded client): a hung provider must not park a
  worker thread forever behind the 2-slot parse semaphore.
- ``store_pdf`` roots documents under ``Settings.upload_dir`` (prod default
  ``/app/uploads``, so the stored path string is identical to Rust's).
- Parse concurrency is capped with a semaphore of 2 (plan §5.4 B4).
- Handlers are sync ``def``s (threadpool), so the cap is a
  ``threading.Semaphore``.
"""

import base64
import json
import math
import os
import shutil
import subprocess
import tempfile
import threading
import uuid
from http import HTTPStatus
from pathlib import Path

import httpx
from fastapi import APIRouter, Request
from starlette.responses import Response

from itms.app import Mount
from itms.auth_ctx import ADMIN, ME, STAFF, Principal
from itms.db import DB, Db
from itms.errors import AppError, Rejection, not_found
from itms.llm import DEFAULT_MODEL, SESSION_HEADER, SESSION_VALUE
from itms.models.rows import AssetDocument
from itms.util import audit
from itms.wire import JsonOut, multipart_file, plain_uuid_path, project

#: 413 rejection raised when the multipart body exceeds MAX_UPLOAD_BYTES.
_BODY_LIMIT_REJECTION = Rejection(413, "Failed to buffer the request body: length limit exceeded")

router = APIRouter()
documents_router = APIRouter()
MOUNTS = [Mount("/assets", router), Mount("", documents_router)]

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
#: Finite per-phase provider timeouts (D2). httpx has no overall deadline;
#: connect/write/pool fail fast and read bounds each provider wait, so a hung
#: upstream releases its parse slot instead of parking a worker thread.
HTTP_TIMEOUT = httpx.Timeout(connect=10.0, read=60.0, write=10.0, pool=10.0)
#: pdftotext on a <=10MB upload normally finishes in well under a second.
EXTRACT_TIMEOUT_SECONDS = 30.0
#: pdftoppm at 300dpi for a multi-page <=10MB PDF.
RASTERIZE_TIMEOUT_SECONDS = 60.0
#: How long a parse request waits for one of the 2 slots before 503 (D2).
PARSE_ACQUIRE_TIMEOUT_SECONDS = 30.0
PARSE_BUSY_MESSAGE = "invoice parsing is busy — try again shortly"


def _bad_constant(_x):
    # Mirror assets.py: reject NaN/Infinity/-Infinity in provider JSON (D13)
    # instead of letting non-finite floats reach money/serialization later.
    raise ValueError("invalid constant")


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
                ["pdftotext", str(tmp), "-"], capture_output=True, check=False,
                timeout=EXTRACT_TIMEOUT_SECONDS)
        except subprocess.TimeoutExpired:
            raise AppError(
                422, f"could not read PDF text layer: "
                     f"timed out after {EXTRACT_TIMEOUT_SECONDS:g}s") from None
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
            capture_output=True, check=False, timeout=RASTERIZE_TIMEOUT_SECONDS)
    except subprocess.TimeoutExpired:
        shutil.rmtree(dir_path, ignore_errors=True)
        raise AppError(
            422, f"pdftoppm timed out after {RASTERIZE_TIMEOUT_SECONDS:g}s") from None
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
    # D2 divergence: finite HTTP_TIMEOUT instead of Rust's unbounded client.
    return httpx.Client(
        headers={"User-Agent": OPENCODE_GO_UA},
        timeout=HTTP_TIMEOUT,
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
        parsed = json.loads(text, parse_constant=_bad_constant)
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
        v = json.loads(trimmed, parse_constant=_bad_constant)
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
        unit_cost = None
        if isinstance(raw_cost, (int, float)) and not isinstance(raw_cost, bool):
            try:
                candidate = float(raw_cost)
            except (OverflowError, ValueError):
                candidate = None
            # parse_constant rejects NaN/Infinity literals; a `1e999` literal
            # still parses to inf, so non-finite costs drop to None (D13).
            if candidate is not None and math.isfinite(candidate):
                unit_cost = candidate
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
                parsed = json.loads(raw, parse_constant=_bad_constant)
            except ValueError:
                raise AppError(502, "parse upstream invalid JSON") from None
            drafts = parse_drafts_json(_completion_content(parsed))
            if drafts is not None:
                return drafts
    raise AppError(422, "Couldn't auto-extract this invoice")


# ---------------------------------------------------------------------------
# Task 5/6: multipart endpoint, document storage, link-on-create (slice 364-508)
# ---------------------------------------------------------------------------

def store_pdf(db, data: bytes, filename: str, uploaded_by: uuid.UUID,
              upload_root: str) -> uuid.UUID:
    doc_id = uuid.uuid4()
    dir_path = Path(upload_root) / "documents"
    try:
        dir_path.mkdir(parents=True, exist_ok=True)
    except OSError as e:
        raise AppError(500, f"doc dir: {e}") from None
    path = dir_path / f"{doc_id}.pdf"
    try:
        path.write_bytes(data)
    except OSError as e:
        raise AppError(500, f"write doc: {e}") from None
    try:
        db.execute(
            "INSERT INTO asset_documents (id, asset_id, filename, content_type, size_bytes, "
            "storage_path, uploaded_by) VALUES ($1, NULL, $2, 'application/pdf', $3, $4, $5)",
            doc_id, filename, len(data), str(path), uploaded_by)
    except Exception:
        # R3-OPS-28 (#292): remove the file on DB failure so failed stores
        # don't orphan PDFs. The DB error itself maps to 500 upstream.
        try:
            path.unlink()
        except OSError:
            pass
        raise
    return doc_id


def link_document(db, doc_id: uuid.UUID, asset_id: uuid.UUID) -> dict:
    """Bind a staged doc to an asset on create (R3-OPS-15 asset check)."""
    if not db.scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE id = $1)", asset_id):
        raise not_found("asset not found")
    updated = db.execute(
        "UPDATE asset_documents SET asset_id = $2 WHERE id = $1 AND asset_id IS NULL",
        doc_id, asset_id)
    if updated == 0:
        raise not_found("document not found or already linked")
    return {"ok": True}


def _parse_pipeline(data: bytes, api_key: str | None) -> tuple[str, str, list[dict] | None, str | None]:
    """extract -> (digital | ocr) -> LLM drafts. Returns (source, raw_preview, drafts, parse_error)."""
    try:
        text = extract_text(data)
    except AppError:
        text = ""
    if len(text.strip().encode()) >= TEXT_LAYER_MIN:
        source, final_text = "digital", text
    else:
        tmp: Path | None = None
        try:
            fd, name = tempfile.mkstemp(prefix="itms_pdf_pdf_", suffix=".pdf")
            tmp = Path(name)
            with os.fdopen(fd, "wb") as f:
                f.write(data)
        except OSError as e:
            raise AppError(500, f"write tmp: {e}") from None
        try:
            ocr_text = ocr_pdf(api_key, tmp)
        except AppError:
            ocr_text = ""
        finally:
            try:
                tmp.unlink()
            except OSError:
                pass
        source, final_text = "ocr", ocr_text
    raw_preview = truncate(final_text, 600)
    if not final_text.strip():
        return source, raw_preview, None, (
            "No readable text found in the PDF (scanned or empty). "
            "Please fill the form manually.")
    try:
        drafts = extract_items(api_key, final_text, OPENCODE_GO_URL)
    except AppError as e:
        return source, raw_preview, None, e.message
    return source, raw_preview, drafts, None


@router.post("/parse-invoice", dependencies=[ADMIN])
def parse_invoice(request: Request, me: Principal = ME,
                  upload=multipart_file(MAX_UPLOAD_BYTES, _BODY_LIMIT_REJECTION),  # noqa: B008 - FastAPI Depends-in-default pattern
                  db: Db = DB):
    if upload is None:
        raise AppError(400, "missing 'file' field")
    data = upload.data
    if len(data) > MAX_UPLOAD_BYTES:
        raise AppError(413, "file exceeds 10MB limit")
    if not data.startswith(b"%PDF"):
        raise AppError(400, "uploaded file is not a PDF")
    filename = upload.filename or "invoice.pdf"
    settings = request.app.state.settings
    # D2: bounded wait for a parse slot; on timeout 503 BEFORE storing, so a
    # busy rejection leaves no orphan staged document behind.
    if not _PARSE_SEMAPHORE.acquire(timeout=PARSE_ACQUIRE_TIMEOUT_SECONDS):
        raise AppError(503, PARSE_BUSY_MESSAGE)
    try:
        document_id = store_pdf(db, data, filename, me.id, settings.upload_dir)
        source, raw_preview, drafts, parse_error = _parse_pipeline(
            data, settings.opencode_api_key)
    finally:
        _PARSE_SEMAPHORE.release()
    body: dict = {
        "drafts": drafts or [],
        "source": source,
        "rawPreview": raw_preview,
        "documentId": document_id,
    }
    if parse_error is not None:
        body["parseError"] = parse_error
    return JsonOut(body)


@router.post("/parse-invoice/{doc_id}/link/{asset_id}", dependencies=[ADMIN])
def link_document_endpoint(doc_id=plain_uuid_path("doc_id"),  # noqa: B008
                           asset_id=plain_uuid_path("asset_id"),  # noqa: B008
                           db: Db = DB):
    return JsonOut(link_document(db, doc_id, asset_id))


# ---------------------------------------------------------------------------
# Task 6 (cont.): document list/download + staged delete (slice 510-641)
# ---------------------------------------------------------------------------

DOC_COLS = "id, asset_id, filename, content_type, size_bytes, storage_path, uploaded_by, created_at"
LINKED_DELETE_MESSAGE = "document is linked to an asset — unlink it from the asset instead"


def list_documents(db, asset_id: uuid.UUID) -> list[dict]:
    rows = db.fetch_all(
        f"SELECT {DOC_COLS} FROM asset_documents WHERE asset_id = $1 ORDER BY created_at DESC",
        asset_id)
    return [project(AssetDocument, r) for r in rows]


def _header_value_ok(value: str) -> bool:
    return all(c == "\t" or " " <= c <= "~" for c in value)


def download_document(db, asset_id: uuid.UUID, doc_id: uuid.UUID) -> Response:
    """Stream the PDF. The doc must belong to the asset in the path, otherwise 404."""
    doc = db.fetch_optional(
        f"SELECT {DOC_COLS} FROM asset_documents WHERE id = $1 AND asset_id = $2",
        doc_id, asset_id)
    if doc is None:
        raise not_found("document not found")
    try:
        data = Path(doc["storage_path"]).read_bytes()
    except OSError as e:
        raise AppError(500, f"read: {e}") from None
    content_type = doc["content_type"] if _header_value_ok(doc["content_type"]) else "application/pdf"
    disposition_value = f'attachment; filename="{doc["filename"]}"'
    disposition = disposition_value if _header_value_ok(disposition_value) else "attachment"
    return Response(content=data, media_type=content_type,
                    headers={"content-disposition": disposition})


def delete_staged_document(db, actor_id: uuid.UUID, doc_id: uuid.UUID) -> None:
    """Remove a STAGED (unlinked) document (#424). Row first, file best-effort after."""
    row = db.fetch_optional(
        "SELECT asset_id, storage_path, filename FROM asset_documents WHERE id = $1", doc_id)
    if row is None:
        raise not_found("document not found")
    if row["asset_id"] is not None:
        raise AppError(409, LINKED_DELETE_MESSAGE)
    deleted = db.execute(
        "DELETE FROM asset_documents WHERE id = $1 AND asset_id IS NULL", doc_id)
    if deleted != 1:
        raise AppError(409, LINKED_DELETE_MESSAGE)
    try:
        os.remove(row["storage_path"])
    except OSError:
        pass
    audit(db, actor_id, "DOCUMENT_DELETED", "asset_document", doc_id,
          {"via": "parse-invoice-delete", "filename": row["filename"]})


# P-2 (deliberate security divergence from Rust): invoice documents are
# staff/admin surfaces like the parse/link/delete lifecycle above, not
# employee surfaces. `storage_path` was never on the wire (AssetDocument is
# skip-serialized in both backends), so only the role gate diverges.
@documents_router.get("/assets/{asset_id}/documents", dependencies=[STAFF])
def list_documents_endpoint(asset_id=plain_uuid_path("asset_id"), db: Db = DB):  # noqa: B008
    return JsonOut(list_documents(db, asset_id))


@documents_router.get("/assets/{asset_id}/documents/{doc_id}/download", dependencies=[STAFF])
def download_document_endpoint(asset_id=plain_uuid_path("asset_id"),  # noqa: B008
                               doc_id=plain_uuid_path("doc_id"),  # noqa: B008
                               db: Db = DB):
    return download_document(db, asset_id, doc_id)


@router.delete("/parse-invoice/{doc_id}", dependencies=[ADMIN])
def delete_staged_document_endpoint(me: Principal = ME,
                                    doc_id=plain_uuid_path("doc_id"),  # noqa: B008
                                    db: Db = DB):
    delete_staged_document(db, me.id, doc_id)
    return Response(status_code=204)
