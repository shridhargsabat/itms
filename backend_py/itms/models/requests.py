"""Request-body models ported field by field from backend/src/models.rs.

All are ``In`` subclasses (strict, ``extra="ignore"``). Mapping per plan
F11: ``double_option`` / ``double_option_uuid`` become a plain optional
field whose presence is tested with ``body.given("<field>")`` (absent =
unchanged, explicit null/"" = clear); ``empty_string_as_none_uuid``
becomes ``BlankUuid``. JSON ``Value`` maps to ``Any``.
"""

import uuid
from datetime import date
from typing import Any

from pydantic import Field

from itms.wire import I32, BlankUuid, In

__all__ = [
    "AssignAssetRequest",
    "AssignSeatRequest",
    "CreateAssetRequest",
    "CreateCatalogRequest",
    "CreateCommentRequest",
    "CreateLicenseRequest",
    "CreateOnboardingRequest",
    "CreateRequestInput",
    "CreateTaskInput",
    "CreateTicketRequest",
    "UpdateAssetRequest",
    "UpdateCatalogRequest",
    "UpdateLicenseRequest",
    "UpdateOnboardingRequest",
    "UpdateRequestInput",
    "UpdateTaskRequest",
    "UpdateTicketRequest",
    "UpdateTicketStatusRequest",
    "normalize_currency_code",
]


def normalize_currency_code(raw: str) -> str | None:
    """Trim + uppercase; valid iff exactly 3 ASCII letters (models.rs)."""
    v = raw.strip().upper()
    if len(v) == 3 and v.isascii() and v.isalpha():
        return v
    return None


class CreateAssetRequest(In):
    name: str
    category: str
    serial_number: str
    status: str | None = None
    specs: Any = None
    purchase_date: date | None = None
    warranty_expiry: date | None = None
    unit_cost: float | None = None
    currency: str | None = None
    expected_eol: date | None = None
    vendor_id: BlankUuid = None
    location_id: BlankUuid = None
    assigned_to_user_id: BlankUuid = None


class AssignAssetRequest(In):
    assigned_to_user_id: BlankUuid = None


class UpdateAssetRequest(In):
    name: str | None = None
    category: str | None = None
    serial_number: str | None = None
    status: str | None = None
    specs: Any = None
    purchase_date: date | None = None
    warranty_expiry: date | None = None
    unit_cost: float | None = None
    currency: str | None = None
    expected_eol: date | None = None
    vendor_id: BlankUuid = None
    location_id: BlankUuid = None


class CreateTicketRequest(In):
    title: str
    description: str = ""
    ticket_type: str | None = None
    priority: str | None = None
    requester_id: BlankUuid = None
    assignee_id: BlankUuid = None
    asset_id: BlankUuid = None
    license_id: BlankUuid = None


class UpdateTicketStatusRequest(In):
    status: str


class UpdateTicketRequest(In):
    title: str | None = None
    description: str | None = None
    ticket_type: str | None = None
    priority: str | None = None
    assignee_id: BlankUuid = None
    asset_id: BlankUuid = None


class CreateTaskInput(In):
    title: str
    category: str = ""
    due_date: date | None = None
    asset_id: BlankUuid = None
    license_id: BlankUuid = None
    note: str | None = None


class CreateOnboardingRequest(In):
    event_type: str
    person_name: str
    person_email: str
    start_date: date | None = None
    notes: str | None = None
    tasks: list[CreateTaskInput] | None = None


class UpdateOnboardingRequest(In):
    person_name: str | None = None
    person_email: str | None = None
    start_date: date | None = None
    notes: str | None = None
    status: str | None = None


class UpdateTaskRequest(In):
    title: str | None = None
    category: str | None = None
    due_date: date | None = None
    asset_id: BlankUuid = None
    license_id: BlankUuid = None
    note: str | None = None
    status: str | None = None


class CreateCatalogRequest(In):
    code: str
    name: str
    description: str | None = None
    category: str = ""
    approval_required: bool = False
    form_fields: Any = None
    active: bool = False
    sort_order: I32 = 0


class UpdateCatalogRequest(In):
    name: str | None = None
    description: str | None = None
    category: str | None = None
    approval_required: bool | None = None
    form_fields: Any = None
    active: bool | None = None
    sort_order: I32 | None = None


class CreateRequestInput(In):
    catalog_item_id: uuid.UUID
    subject: str
    details: Any = None
    priority: str = "MEDIUM"


class UpdateRequestInput(In):
    status: str | None = None
    assignee_id: BlankUuid = None
    priority: str | None = None
    subject: str | None = None


class CreateLicenseRequest(In):
    name: str
    vendor: str | None = None
    license_type: str = "SUBSCRIPTION"
    seats_total: I32 = 1
    cost_per_seat: float | None = None
    cost_total: float | None = None
    currency: str = ""
    expiry_date: date | None = None
    renewal_cost: float | None = None
    notes: str | None = None


class UpdateLicenseRequest(In):
    name: str | None = None
    vendor: str | None = None
    license_type: str | None = None
    seats_total: I32 | None = None
    cost_per_seat: float | None = None
    cost_total: float | None = None
    currency: str | None = None
    expiry_date: date | None = None
    renewal_cost: float | None = None
    notes: str | None = None
    active: bool | None = None


class AssignSeatRequest(In):
    user_id: uuid.UUID


class CreateCommentRequest(In):
    body: str
    mentions: list[uuid.UUID] = Field(default_factory=list)
