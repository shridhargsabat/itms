"""Response row models ported field by field from backend/src/models.rs.

``#[sqlx(default)]`` fields become ``= None`` (or the type's default, e.g. 0
for i64 counters). ``skip_serializing`` fields are omitted entirely
(``AssetDocument.storage_path``). Field names/types mirror the Rust structs;
JSON ``Value`` maps to ``Any``.
"""

import uuid
from datetime import date, datetime
from typing import Any

from pydantic import BaseModel

from itms.wire import I32, I64

__all__ = [
    "Asset",
    "AssetDocument",
    "AssetMove",
    "AuditLogEntry",
    "CatalogItem",
    "CiRelationship",
    "DashboardMetrics",
    "DashboardMetricsScalars",
    "ImpactResponse",
    "ImpactedAsset",
    "License",
    "LicenseAllocation",
    "LifecycleEvent",
    "Location",
    "LocationWithCount",
    "LookupOption",
    "MetricBucket",
    "Notification",
    "OnboardingEvent",
    "OnboardingTask",
    "ServiceRequest",
    "Ticket",
    "TicketAttachment",
    "TicketComment",
    "TopologyEdge",
    "TopologyNode",
    "TopologyResponse",
    "User",
    "VelocityPoint",
    "VelocityResponse",
    "WarrantyAlert",
]


class User(BaseModel):
    id: uuid.UUID
    email: str
    name: str
    role: str
    department: str
    active: bool
    created_at: datetime


class LookupOption(BaseModel):
    id: uuid.UUID
    family: str
    code: str
    label: str
    sort_order: I32
    active: bool
    created_at: datetime


class Asset(BaseModel):
    id: uuid.UUID
    asset_tag: str
    name: str
    category: str
    serial_number: str
    status: str
    assigned_to_user_id: uuid.UUID | None = None
    specs: Any
    purchase_date: date | None = None
    warranty_expiry: date | None = None
    unit_cost: float | None = None
    currency: str
    expected_eol: date | None = None
    created_at: datetime
    updated_at: datetime
    assigned_user_name: str | None = None
    current_value: float | None = None
    vendor_id: uuid.UUID | None = None
    vendor_name: str | None = None
    location_id: uuid.UUID | None = None
    location_name: str | None = None


class AssetDocument(BaseModel):
    # storage_path is skip_serializing in Rust — omitted, never sent.
    id: uuid.UUID
    asset_id: uuid.UUID | None = None
    filename: str
    content_type: str
    size_bytes: I64
    uploaded_by: uuid.UUID | None = None
    created_at: datetime


class Ticket(BaseModel):
    id: uuid.UUID
    ticket_number: str
    title: str
    description: str
    ticket_type: str
    priority: str
    status: str
    source: str
    requester_id: uuid.UUID
    assignee_id: uuid.UUID | None = None
    asset_id: uuid.UUID | None = None
    license_id: uuid.UUID | None = None
    created_at: datetime
    updated_at: datetime
    sla_due_at: datetime | None = None
    sla_escalated_at: datetime | None = None
    requester_name: str | None = None
    assignee_name: str | None = None
    asset_tag: str | None = None
    asset_name: str | None = None


class CiRelationship(BaseModel):
    id: uuid.UUID
    parent_asset_id: uuid.UUID
    child_asset_id: uuid.UUID
    relationship_type: str
    created_at: datetime


class AuditLogEntry(BaseModel):
    id: uuid.UUID
    actor_id: uuid.UUID | None = None
    action: str
    target_type: str
    target_id: uuid.UUID
    diff: Any
    created_at: datetime
    actor_name: str | None = None


class MetricBucket(BaseModel):
    key: str
    count: I64


class DashboardMetrics(BaseModel):
    asset_count: I64
    open_tickets: I64
    high_priority_count: I64
    in_stock_count: I64
    devices_in_service: I64
    warranty_alerts_count: I64
    onboarding_overdue: I64
    open_requests: I64
    license_alerts: I64
    overdue_tickets: I64
    tickets_by_priority: list[MetricBucket]
    assets_by_status: list[MetricBucket]


class DashboardMetricsScalars(BaseModel):
    asset_count: I64
    open_tickets: I64
    high_priority_count: I64
    in_stock_count: I64
    devices_in_service: I64
    warranty_alerts_count: I64
    onboarding_overdue: I64
    open_requests: I64
    license_alerts: I64
    overdue_tickets: I64


class VelocityPoint(BaseModel):
    day: str
    incidents: I64
    requests: I64
    resolved: I64


class VelocityResponse(BaseModel):
    range: str
    points: list[VelocityPoint]


class LifecycleEvent(BaseModel):
    id: uuid.UUID
    asset_id: uuid.UUID
    from_status: str | None = None
    to_status: str
    actor_id: uuid.UUID | None = None
    note: str | None = None
    created_at: datetime
    actor_name: str | None = None


class WarrantyAlert(BaseModel):
    id: uuid.UUID
    asset_tag: str
    name: str
    status: str
    warranty_expiry: date | None = None
    days_left: I64 | None = None


class TopologyNode(BaseModel):
    id: uuid.UUID
    asset_tag: str
    name: str
    category: str
    status: str


class TopologyEdge(BaseModel):
    id: uuid.UUID
    parent_asset_id: uuid.UUID
    child_asset_id: uuid.UUID
    relationship_type: str


class TopologyResponse(BaseModel):
    nodes: list[TopologyNode]
    edges: list[TopologyEdge]


class ImpactedAsset(BaseModel):
    asset_id: uuid.UUID
    asset_tag: str
    name: str
    category: str
    depth: I32


class ImpactResponse(BaseModel):
    root_asset_id: uuid.UUID
    impact_count: I64
    impacted: list[ImpactedAsset]


class OnboardingEvent(BaseModel):
    id: uuid.UUID
    event_type: str
    person_name: str
    person_email: str
    start_date: date | None = None
    notes: str | None = None
    status: str
    created_by: uuid.UUID | None = None
    created_at: datetime
    updated_at: datetime
    total_tasks: I64 = 0
    done_tasks: I64 = 0
    overdue_tasks: I64 = 0


class OnboardingTask(BaseModel):
    id: uuid.UUID
    event_id: uuid.UUID
    title: str
    category: str
    due_date: date | None = None
    status: str
    asset_id: uuid.UUID | None = None
    license_id: uuid.UUID | None = None
    note: str | None = None
    completed_by: uuid.UUID | None = None
    completed_at: datetime | None = None
    created_at: datetime
    asset_tag: str | None = None


class CatalogItem(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    description: str | None = None
    category: str
    approval_required: bool
    form_fields: Any
    active: bool
    sort_order: I32
    created_at: datetime
    updated_at: datetime


class ServiceRequest(BaseModel):
    id: uuid.UUID
    request_number: str
    catalog_item_id: uuid.UUID
    requester_id: uuid.UUID
    subject: str
    details: Any
    priority: str
    status: str
    assignee_id: uuid.UUID | None = None
    approved_by: uuid.UUID | None = None
    approved_at: datetime | None = None
    created_at: datetime
    updated_at: datetime
    requester_name: str | None = None
    assignee_name: str | None = None
    catalog_name: str | None = None
    catalog_code: str | None = None


class License(BaseModel):
    id: uuid.UUID
    name: str
    vendor: str | None = None
    license_type: str
    seats_total: I32
    seats_used: I64
    cost_per_seat: float | None = None
    cost_total: float | None = None
    currency: str
    expiry_date: date | None = None
    renewal_cost: float | None = None
    notes: str | None = None
    active: bool
    created_at: datetime
    updated_at: datetime


class LicenseAllocation(BaseModel):
    id: uuid.UUID
    license_id: uuid.UUID
    user_id: uuid.UUID
    assigned_at: datetime
    revoked_at: datetime | None = None
    user_name: str | None = None
    user_email: str | None = None


class TicketComment(BaseModel):
    id: uuid.UUID
    ticket_id: uuid.UUID
    author_id: uuid.UUID
    body: str
    mentions: Any
    created_at: datetime
    author_name: str | None = None
    author_role: str | None = None


class TicketAttachment(BaseModel):
    id: uuid.UUID
    ticket_id: uuid.UUID
    uploader_id: uuid.UUID
    file_name: str
    content_type: str | None = None
    size_bytes: I64
    storage_key: str
    created_at: datetime
    uploader_name: str | None = None


class Notification(BaseModel):
    id: uuid.UUID
    user_id: uuid.UUID
    kind: str
    title: str
    body: str
    ref_type: str | None = None
    ref_id: uuid.UUID | None = None
    read_at: datetime | None = None
    created_at: datetime


class Location(BaseModel):
    id: uuid.UUID
    site: str
    building: str
    floor: str
    room: str
    created_at: datetime


class LocationWithCount(BaseModel):
    id: uuid.UUID
    site: str
    building: str
    floor: str
    room: str
    created_at: datetime
    asset_count: I64


class AssetMove(BaseModel):
    id: uuid.UUID
    asset_id: uuid.UUID
    from_location_id: uuid.UUID | None = None
    to_location_id: uuid.UUID | None = None
    from_location_name: str | None = None
    to_location_name: str | None = None
    actor_id: uuid.UUID | None = None
    actor_name: str | None = None
    note: str
    created_at: datetime
