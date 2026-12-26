use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

// ---------------------------------------------------------------------------
// Row models (serde + sqlx::FromRow)
// ---------------------------------------------------------------------------

/// Reserved for future user-facing endpoints (e.g. GET /users); returned by
/// queries once those land, so dead_code is expected for now.
#[allow(dead_code)]
#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct User {
    pub id: Uuid,
    pub email: String,
    pub name: String,
    pub role: String,
    pub department: String,
    pub active: bool,
    pub created_at: DateTime<Utc>,
}

/// One row of master data (lookup_options). `family` is one of
/// department | asset_category | ticket_type | ticket_priority | ticket_status.
#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct LookupOption {
    pub id: Uuid,
    pub family: String,
    pub code: String,
    pub label: String,
    pub sort_order: i32,
    pub active: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct Asset {
    pub id: Uuid,
    pub asset_tag: String,
    pub name: String,
    pub category: String,
    pub serial_number: String,
    pub status: String,
    pub assigned_to_user_id: Option<Uuid>,
    pub specs: Value,
    pub purchase_date: Option<NaiveDate>,
    pub warranty_expiry: Option<NaiveDate>,
    pub unit_cost: Option<f64>,
    /// A8/A9 (migration 0038): ISO code for unit_cost, default INR.
    pub currency: String,
    pub expected_eol: Option<NaiveDate>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    /// Populated via LEFT JOIN users; NULL when unassigned.
    #[sqlx(default)]
    pub assigned_user_name: Option<String>,
    /// Straight-line depreciation (3y from purchase_date or expected_eol),
    /// computed in SQL; NULL when no cost/date basis exists.
    #[sqlx(default)]
    pub current_value: Option<f64>,
    /// #39: vendor master link (NULL until a vendor is assigned)
    #[sqlx(default)]
    pub vendor_id: Option<Uuid>,
    #[sqlx(default)]
    pub vendor_name: Option<String>,
    /// #40: current location (NULL until placed); name is the formatted
    /// "Site / Building / Floor / Room" path computed in SQL.
    #[sqlx(default)]
    pub location_id: Option<Uuid>,
    #[sqlx(default)]
    pub location_name: Option<String>,
}

/// One stored document (invoice PDF) attached to an asset. `asset_id` is NULL
/// while the document is in staging (parsed but not yet linked to a created
/// asset); it is set when the parsed asset is created (invoice-parse feature).
#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct AssetDocument {
    pub id: Uuid,
    pub asset_id: Option<Uuid>,
    pub filename: String,
    pub content_type: String,
    pub size_bytes: i64,
    // Never serialize: internal filesystem path, not for API consumers.
    #[serde(skip_serializing, default)]
    pub storage_path: String,
    pub uploaded_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct Ticket {
    pub id: Uuid,
    pub ticket_number: String,
    pub title: String,
    pub description: String,
    pub ticket_type: String,
    pub priority: String,
    pub status: String,
    pub source: String,
    pub requester_id: Uuid,
    pub assignee_id: Option<Uuid>,
    pub asset_id: Option<Uuid>,
    /// B5 (#446): optional seat-request license link (migration 0036).
    /// `#[sqlx(default)]` keeps SELECT lists that omit the column decoding.
    #[sqlx(default)]
    pub license_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    // P1-4 SLA (only in TICKET_SELECT-based queries; #[sqlx(default)] keeps
    // any other SELECT mapping into Ticket working)
    #[sqlx(default)]
    pub sla_due_at: Option<DateTime<Utc>>,
    #[sqlx(default)]
    pub sla_escalated_at: Option<DateTime<Utc>>,
    /// Populated via LEFT JOINs on users + assets.
    #[sqlx(default)]
    pub requester_name: Option<String>,
    #[sqlx(default)]
    pub assignee_name: Option<String>,
    #[sqlx(default)]
    pub asset_tag: Option<String>,
    #[sqlx(default)]
    pub asset_name: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct CiRelationship {
    pub id: Uuid,
    pub parent_asset_id: Uuid,
    pub child_asset_id: Uuid,
    pub relationship_type: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct AuditLogEntry {
    pub id: Uuid,
    pub actor_id: Option<Uuid>,
    pub action: String,
    pub target_type: String,
    pub target_id: Uuid,
    pub diff: Value,
    pub created_at: DateTime<Utc>,
    /// Populated via LEFT JOIN users.
    #[sqlx(default)]
    pub actor_name: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct MetricBucket {
    pub key: String,
    pub count: i64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DashboardMetrics {
    pub asset_count: i64,
    pub open_tickets: i64,
    pub high_priority_count: i64,
    pub in_stock_count: i64,
    /// Devices in service: assets ASSIGNED to a user. IN_STOCK (unassigned,
    /// on the shelf), MAINTENANCE (in repair) and RETIRED are excluded —
    /// the one shared definition the Dashboard card renders, so it can
    /// never count shelf stock as in service.
    pub devices_in_service: i64,
    /// Assets whose warranty expires within 90 days or has already expired
    /// (excludes RETIRED — same filter as the Warranty view).
    pub warranty_alerts_count: i64,
    /// Open onboarding/offboarding events with at least one overdue task.
    pub onboarding_overdue: i64,
    /// Open service requests (SUBMITTED/APPROVED/IN_PROGRESS).
    pub open_requests: i64,
    /// Active licenses expiring within 90 days or already expired.
    pub license_alerts: i64,
    /// Open/IN_PROGRESS tickets whose SLA deadline has passed.
    pub overdue_tickets: i64,
    /// Open tickets grouped by priority (sums to open_tickets).
    pub tickets_by_priority: Vec<MetricBucket>,
    /// Assets grouped by status (IN_STOCK bucket equals in_stock_count).
    pub assets_by_status: Vec<MetricBucket>,
}

// scalar-only FromRow target (keeps the existing single SELECT untouched;
// FromRow cannot decode a Vec field, hence the split)
#[derive(Debug, sqlx::FromRow)]
pub struct DashboardMetricsScalars {
    pub asset_count: i64,
    pub open_tickets: i64,
    pub high_priority_count: i64,
    pub in_stock_count: i64,
    pub devices_in_service: i64,
    pub warranty_alerts_count: i64,
    pub onboarding_overdue: i64,
    pub open_requests: i64,
    pub license_alerts: i64,
    pub overdue_tickets: i64,
}

/// One point of the dashboard velocity chart (Task 2).
#[derive(Debug, Serialize)]
pub struct VelocityPoint {
    pub day: String,
    pub incidents: i64,
    pub requests: i64,
    pub resolved: i64,
}

/// GET /dashboard/velocity response: echo of the range + ordered points.
#[derive(Debug, Serialize)]
pub struct VelocityResponse {
    pub range: String,
    pub points: Vec<VelocityPoint>,
}

// ---------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct CreateAssetRequest {
    pub name: String,
    pub category: String,
    pub serial_number: String,
    pub status: Option<String>,
    pub specs: Option<Value>,
    pub purchase_date: Option<NaiveDate>,
    pub warranty_expiry: Option<NaiveDate>,
    pub unit_cost: Option<f64>,
    /// A8/A9 (migration 0038): ISO code for unit_cost; absent/empty → INR.
    #[serde(default)]
    pub currency: Option<String>,
    pub expected_eol: Option<NaiveDate>,
    /// #39: vendor master link (validated against vendors table).
    /// GL-CT-04 (#346): "" from a cleared select = None, like ticket payloads.
    #[serde(default, deserialize_with = "empty_string_as_none_uuid")]
    pub vendor_id: Option<Uuid>,
    /// #40: optional initial location
    #[serde(default, deserialize_with = "empty_string_as_none_uuid")]
    pub location_id: Option<Uuid>,
    /// Optional initial assignee: Some → asset is created ASSIGNED to this
    /// user (IN_STOCK/status-omitted derives ASSIGNED, import parity);
    /// "" from a cleared select = None.
    #[serde(default, deserialize_with = "empty_string_as_none_uuid")]
    pub assigned_to_user_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct AssignAssetRequest {
    #[serde(default, deserialize_with = "empty_string_as_none_uuid")]
    pub assigned_to_user_id: Option<Uuid>,
}

/// PATCH /assets/{id} — partial update. All fields optional; None = leave
/// unchanged. `status` is validated against the lifecycle transition map.
#[derive(Debug, Deserialize)]
pub struct UpdateAssetRequest {
    pub name: Option<String>,
    pub category: Option<String>,
    pub serial_number: Option<String>,
    pub status: Option<String>,
    pub specs: Option<Value>,
    #[serde(default, deserialize_with = "double_option")]
    pub purchase_date: Option<Option<NaiveDate>>,
    #[serde(default, deserialize_with = "double_option")]
    pub warranty_expiry: Option<Option<NaiveDate>>,
    #[serde(default, deserialize_with = "double_option")]
    pub unit_cost: Option<Option<f64>>,
    /// A8/A9: absent/empty = unchanged (never clearable to empty).
    pub currency: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub expected_eol: Option<Option<NaiveDate>>,
    /// #39: None = unchanged, Some(None) = clear the vendor link.
    /// GL-CT-04 (#346): "" = clear too (double_option_uuid, not generic).
    #[serde(default, deserialize_with = "double_option_uuid")]
    pub vendor_id: Option<Option<Uuid>>,
    /// #40: None = unchanged, Some(None) = unplaced.
    #[serde(default, deserialize_with = "double_option_uuid")]
    pub location_id: Option<Option<Uuid>>,
}

/// serde does NOT distinguish `"field": null` (→ None, same as absent) in
/// Option<Option<T>> — JSON null collapses into the outer None, so explicit
/// "clear this field" becomes indistinguishable from "leave unchanged".
/// This wrapper forces null → Some(None); absent → None (via #[serde(default)]).
pub(crate) fn double_option<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::Deserialize<'de>,
{
    Ok(Some(Option::<T>::deserialize(d)?))
}

/// A8/A9 (migration 0038): normalize an ISO currency code — trim +
/// uppercase, valid iff exactly 3 ASCII letters (`^[A-Z]{3}$`, mirroring
/// the DB CHECK). Empty/invalid → None; callers decide default vs 422.
pub(crate) fn normalize_currency_code(raw: &str) -> Option<String> {
    let v = raw.trim().to_uppercase();
    if v.len() == 3 && v.bytes().all(|b| b.is_ascii_alphabetic()) {
        Some(v)
    } else {
        None
    }
}

/// Empty-string-tolerant UUID: missing/absent/"" → None, otherwise parse.
/// GL-CT-04 (#346): pub(crate) so non-ticket payloads (vendors.rs claims)
/// share the exact ticket-payload semantics instead of forking them.
pub(crate) fn empty_string_as_none_uuid<'de, D>(d: D) -> Result<Option<Uuid>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let opt = Option::<String>::deserialize(d)?;
    match opt {
        None => Ok(None),
        Some(s) => {
            if s.trim().is_empty() {
                Ok(None)
            } else {
                Uuid::parse_str(s.trim()).map(Some).map_err(serde::de::Error::custom)
            }
        }
    }
}

/// Double-option UUID with empty-string tolerance: explicit null or "" →
/// Some(None) (clear), absent → None (unchanged), otherwise parse.
pub(crate) fn double_option_uuid<'de, D>(d: D) -> Result<Option<Option<Uuid>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let opt = Option::<String>::deserialize(d)?;
    match opt {
        None => Ok(Some(None)),
        Some(s) => {
            if s.trim().is_empty() {
                Ok(Some(None))
            } else {
                Uuid::parse_str(s.trim()).map(|u| Some(Some(u))).map_err(serde::de::Error::custom)
            }
        }
    }
}

/// Row from asset_lifecycle_events (+ actor name).
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct LifecycleEvent {
    pub id: Uuid,
    pub asset_id: Uuid,
    pub from_status: Option<String>,
    pub to_status: String,
    pub actor_id: Option<Uuid>,
    pub note: Option<String>,
    pub created_at: DateTime<Utc>,
    #[sqlx(default)]
    pub actor_name: Option<String>,
}

/// Warranty alert row: asset + warranty context (computed in SQL).
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct WarrantyAlert {
    pub id: Uuid,
    pub asset_tag: String,
    pub name: String,
    pub status: String,
    pub warranty_expiry: Option<NaiveDate>,
    pub days_left: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct CreateTicketRequest {
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub ticket_type: Option<String>,
    pub priority: Option<String>,
    #[serde(default, deserialize_with = "empty_string_as_none_uuid")]
    pub requester_id: Option<Uuid>,
    #[serde(default, deserialize_with = "empty_string_as_none_uuid")]
    pub assignee_id: Option<Uuid>,
    #[serde(default, deserialize_with = "empty_string_as_none_uuid")]
    pub asset_id: Option<Uuid>,
    /// B5 (#446): optional seat-request license; "" = None like asset_id.
    #[serde(default, deserialize_with = "empty_string_as_none_uuid")]
    pub license_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateTicketStatusRequest {
    pub status: String,
}

#[derive(Debug, Deserialize)]
pub struct UpdateTicketRequest {
    // C1 (TFE-29): title/description/type are staff-editable like the other
    // fields; None = unchanged, validated exactly like create when present.
    pub title: Option<String>,
    pub description: Option<String>,
    pub ticket_type: Option<String>,
    pub priority: Option<String>,
    #[serde(default, deserialize_with = "double_option_uuid")]
    pub assignee_id: Option<Option<Uuid>>,
    #[serde(default, deserialize_with = "double_option_uuid")]
    pub asset_id: Option<Option<Uuid>>,
}

// ---------------------------------------------------------------------------
// CMDB topology / impact response shapes
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct TopologyNode {
    pub id: Uuid,
    pub asset_tag: String,
    pub name: String,
    pub category: String,
    pub status: String,
}

#[derive(Debug, Serialize)]
pub struct TopologyEdge {
    pub id: Uuid,
    pub parent_asset_id: Uuid,
    pub child_asset_id: Uuid,
    pub relationship_type: String,
}

#[derive(Debug, Serialize)]
pub struct TopologyResponse {
    pub nodes: Vec<TopologyNode>,
    pub edges: Vec<TopologyEdge>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct ImpactedAsset {
    pub asset_id: Uuid,
    pub asset_tag: String,
    pub name: String,
    pub category: String,
    pub depth: i32,
}

#[derive(Debug, Serialize)]
pub struct ImpactResponse {
    pub root_asset_id: Uuid,
    pub impact_count: i64,
    pub impacted: Vec<ImpactedAsset>,
}

// ── Onboarding / offboarding (P0-1, issue #50) ──────────────────────────────

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct OnboardingEvent {
    pub id: Uuid,
    pub event_type: String,
    pub person_name: String,
    pub person_email: String,
    pub start_date: Option<NaiveDate>,
    pub notes: Option<String>,
    pub status: String,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    /// task progress columns (list/detail/update/create responses)
    #[sqlx(default)]
    pub total_tasks: i64,
    #[sqlx(default)]
    pub done_tasks: i64,
    #[sqlx(default)]
    pub overdue_tasks: i64,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct OnboardingTask {
    pub id: Uuid,
    pub event_id: Uuid,
    pub title: String,
    pub category: String,
    pub due_date: Option<NaiveDate>,
    pub status: String,
    pub asset_id: Option<Uuid>,
    /// B4 (#445): optional license link — completing the task allocates /
    /// revokes a seat on this license. `#[sqlx(default)]` so pre-0035
    /// SELECT lists that omit the column still decode.
    #[sqlx(default)]
    pub license_id: Option<Uuid>,
    pub note: Option<String>,
    pub completed_by: Option<Uuid>,
    pub completed_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    /// joined for display (list queries only)
    #[sqlx(default)]
    pub asset_tag: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateOnboardingRequest {
    pub event_type: String,
    pub person_name: String,
    pub person_email: String,
    pub start_date: Option<NaiveDate>,
    pub notes: Option<String>,
    /// optional custom task list; when omitted, the standard checklist for
    /// the event type is generated server-side
    #[serde(default)]
    pub tasks: Option<Vec<CreateTaskInput>>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateTaskInput {
    pub title: String,
    #[serde(default)]
    pub category: String,
    pub due_date: Option<NaiveDate>,
    /// GL-CT-04 (#346): "" = None, same as ticket payloads.
    #[serde(default, deserialize_with = "empty_string_as_none_uuid")]
    pub asset_id: Option<Uuid>,
    /// B4 (#445): "" = None, same semantics as asset_id.
    #[serde(default, deserialize_with = "empty_string_as_none_uuid")]
    pub license_id: Option<Uuid>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateOnboardingRequest {
    pub person_name: Option<String>,
    pub person_email: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub start_date: Option<Option<NaiveDate>>,
    #[serde(default, deserialize_with = "double_option")]
    pub notes: Option<Option<String>>,
    pub status: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateTaskRequest {
    pub title: Option<String>,
    pub category: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub due_date: Option<Option<NaiveDate>>,
    /// GL-CT-04 (#346): "" = clear, same as ticket payloads.
    #[serde(default, deserialize_with = "double_option_uuid")]
    pub asset_id: Option<Option<Uuid>>,
    /// B4 (#445): None = unchanged, Some(None) = clear, "" = clear.
    #[serde(default, deserialize_with = "double_option_uuid")]
    pub license_id: Option<Option<Uuid>>,
    #[serde(default, deserialize_with = "double_option")]
    pub note: Option<Option<String>>,
    pub status: Option<String>,
}

// ── Service catalog + requests (P0-3, issue #51) ────────────────────────────

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct CatalogItem {
    pub id: Uuid,
    pub code: String,
    pub name: String,
    pub description: Option<String>,
    pub category: String,
    pub approval_required: bool,
    pub form_fields: Value,
    pub active: bool,
    pub sort_order: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct ServiceRequest {
    pub id: Uuid,
    pub request_number: String,
    pub catalog_item_id: Uuid,
    pub requester_id: Uuid,
    pub subject: String,
    pub details: Value,
    pub priority: String,
    pub status: String,
    pub assignee_id: Option<Uuid>,
    pub approved_by: Option<Uuid>,
    pub approved_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    /// joined display fields (list queries only)
    #[sqlx(default)]
    pub requester_name: Option<String>,
    #[sqlx(default)]
    pub assignee_name: Option<String>,
    #[sqlx(default)]
    pub catalog_name: Option<String>,
    #[sqlx(default)]
    pub catalog_code: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateCatalogRequest {
    pub code: String,
    pub name: String,
    pub description: Option<String>,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub approval_required: bool,
    #[serde(default)]
    pub form_fields: Value,
    #[serde(default)]
    pub active: bool,
    #[serde(default)]
    pub sort_order: i32,
}

#[derive(Debug, Deserialize)]
pub struct UpdateCatalogRequest {
    pub name: Option<String>,
    pub description: Option<Option<String>>,
    pub category: Option<String>,
    pub approval_required: Option<bool>,
    pub form_fields: Option<Value>,
    pub active: Option<bool>,
    pub sort_order: Option<i32>,
}

#[derive(Debug, Deserialize)]
pub struct CreateRequestInput {
    pub catalog_item_id: Uuid,
    pub subject: String,
    pub details: Option<Value>,
    #[serde(default = "default_priority")]
    pub priority: String,
}

fn default_priority() -> String {
    "MEDIUM".to_string()
}

#[derive(Debug, Deserialize)]
pub struct UpdateRequestInput {
    pub status: Option<String>,
    pub assignee_id: Option<Option<Uuid>>,
    pub priority: Option<String>,
    pub subject: Option<String>,
}

// ── License register (P0-2, issue #38) ──────────────────────────────────────

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct License {
    pub id: Uuid,
    pub name: String,
    pub vendor: Option<String>,
    pub license_type: String,
    pub seats_total: i32,
    pub seats_used: i64,
    pub cost_per_seat: Option<f64>,
    pub cost_total: Option<f64>,
    pub currency: String,
    pub expiry_date: Option<NaiveDate>,
    pub renewal_cost: Option<f64>,
    pub notes: Option<String>,
    pub active: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct LicenseAllocation {
    pub id: Uuid,
    pub license_id: Uuid,
    pub user_id: Uuid,
    pub assigned_at: DateTime<Utc>,
    pub revoked_at: Option<DateTime<Utc>>,
    #[sqlx(default)]
    pub user_name: Option<String>,
    #[sqlx(default)]
    pub user_email: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateLicenseRequest {
    pub name: String,
    pub vendor: Option<String>,
    #[serde(default = "default_license_type")]
    pub license_type: String,
    #[serde(default = "default_one")]
    pub seats_total: i32,
    pub cost_per_seat: Option<f64>,
    pub cost_total: Option<f64>,
    #[serde(default)]
    pub currency: String,
    pub expiry_date: Option<NaiveDate>,
    pub renewal_cost: Option<f64>,
    pub notes: Option<String>,
}

fn default_one() -> i32 { 1 }

fn default_license_type() -> String {
    "SUBSCRIPTION".to_string()
}

#[derive(Debug, Deserialize)]
pub struct UpdateLicenseRequest {
    pub name: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub vendor: Option<Option<String>>,
    pub license_type: Option<String>,
    pub seats_total: Option<i32>,
    #[serde(default, deserialize_with = "double_option")]
    pub cost_per_seat: Option<Option<f64>>,
    #[serde(default, deserialize_with = "double_option")]
    pub cost_total: Option<Option<f64>>,
    pub currency: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub expiry_date: Option<Option<NaiveDate>>,
    #[serde(default, deserialize_with = "double_option")]
    pub renewal_cost: Option<Option<f64>>,
    #[serde(default, deserialize_with = "double_option")]
    pub notes: Option<Option<String>>,
    pub active: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct AssignSeatRequest {
    pub user_id: Uuid,
}

// ── Ticket comments + attachments (P1-1, issue #42) ─────────────────────────

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct TicketComment {
    pub id: Uuid,
    pub ticket_id: Uuid,
    pub author_id: Uuid,
    pub body: String,
    pub mentions: Value,
    pub created_at: DateTime<Utc>,
    #[sqlx(default)]
    pub author_name: Option<String>,
    #[sqlx(default)]
    pub author_role: Option<String>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct TicketAttachment {
    pub id: Uuid,
    pub ticket_id: Uuid,
    pub uploader_id: Uuid,
    pub file_name: String,
    pub content_type: Option<String>,
    pub size_bytes: i64,
    pub storage_key: String,
    pub created_at: DateTime<Utc>,
    #[sqlx(default)]
    pub uploader_name: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateCommentRequest {
    pub body: String,
    #[serde(default)]
    pub mentions: Vec<Uuid>,
}

// ── Notifications (P1-2, issue #43) ─────────────────────────────────────────

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Notification {
    pub id: Uuid,
    pub user_id: Uuid,
    pub kind: String,
    pub title: String,
    pub body: String,
    pub ref_type: Option<String>,
    pub ref_id: Option<Uuid>,
    pub read_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}


// ── #40 multi-location ───────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct Location {
    pub id: Uuid,
    pub site: String,
    pub building: String,
    pub floor: String,
    pub room: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct LocationWithCount {
    pub id: Uuid,
    pub site: String,
    pub building: String,
    pub floor: String,
    pub room: String,
    pub created_at: DateTime<Utc>,
    pub asset_count: i64,
}

/// One entry of an asset's move history (joined names for display).
#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct AssetMove {
    pub id: Uuid,
    pub asset_id: Uuid,
    pub from_location_id: Option<Uuid>,
    pub to_location_id: Option<Uuid>,
    #[sqlx(default)]
    pub from_location_name: Option<String>,
    #[sqlx(default)]
    pub to_location_name: Option<String>,
    pub actor_id: Option<Uuid>,
    #[sqlx(default)]
    pub actor_name: Option<String>,
    pub note: String,
    pub created_at: DateTime<Utc>,
}

// GL-CT-01 (#331): AssetDocument must serialize snake_case — the frontend
// type (api/types.ts AssetDocument) uses snake_case.
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asset_document_serializes_snake_case() {
        let doc = AssetDocument {
            id: Uuid::from_u128(1),
            asset_id: Some(Uuid::from_u128(2)),
            filename: "invoice.pdf".to_string(),
            content_type: "application/pdf".to_string(),
            size_bytes: 1234,
            storage_path: "/app/uploads/documents/secret.pdf".to_string(),
            uploaded_by: Some(Uuid::from_u128(3)),
            created_at: "2026-01-01T00:00:00Z".parse().unwrap(),
        };
        let val = serde_json::to_value(&doc).unwrap();
        for key in [
            "id",
            "asset_id",
            "filename",
            "content_type",
            "size_bytes",
            "uploaded_by",
            "created_at",
        ] {
            assert!(val.get(key).is_some(), "missing snake_case key {key}");
        }
        for key in [
            "assetId",
            "contentType",
            "sizeBytes",
            "uploadedBy",
            "createdAt",
            "storagePath",
        ] {
            assert!(val.get(key).is_none(), "unexpected camelCase key {key}");
        }
        assert!(val.get("storage_path").is_none());
        let back: AssetDocument = serde_json::from_value(val).unwrap();
        assert_eq!(back.filename, "invoice.pdf");
        assert_eq!(back.content_type, "application/pdf");
    }

    /// GL-CT-04 (#346): "" UUID tolerance must not be ticket-only — asset
    /// create/update and onboarding task payloads accept "" like tickets do.
    #[test]
    fn empty_string_uuid_tolerance_is_consistent() {
        let create: CreateAssetRequest = serde_json::from_value(serde_json::json!({
            "name": "x", "category": "LAPTOP", "serial_number": "s",
            "vendor_id": "", "location_id": "  ", "assigned_to_user_id": ""
        }))
        .expect("empty-string UUIDs on asset create must parse as None");
        assert_eq!(create.vendor_id, None);
        assert_eq!(create.location_id, None);
        assert_eq!(create.assigned_to_user_id, None);

        let assign: AssignAssetRequest =
            serde_json::from_value(serde_json::json!({ "assigned_to_user_id": "" })).unwrap();
        assert_eq!(assign.assigned_to_user_id, None);

        let upd: UpdateAssetRequest =
            serde_json::from_value(serde_json::json!({ "vendor_id": "", "location_id": null }))
                .expect("empty-string UUID on asset update must parse as clear");
        assert_eq!(upd.vendor_id, Some(None));
        assert_eq!(upd.location_id, Some(None));
        let upd_absent: UpdateAssetRequest = serde_json::from_value(serde_json::json!({})).unwrap();
        assert_eq!(upd_absent.vendor_id, None);

        let task: CreateTaskInput =
            serde_json::from_value(serde_json::json!({ "title": "t", "asset_id": "" })).unwrap();
        assert_eq!(task.asset_id, None);

        let upd_task: UpdateTaskRequest =
            serde_json::from_value(serde_json::json!({ "asset_id": "" })).unwrap();
        assert_eq!(upd_task.asset_id, Some(None));

        // A real UUID still parses (tolerance must not swallow valid input).
        let id = Uuid::new_v4();
        let ok: CreateAssetRequest = serde_json::from_value(serde_json::json!({
            "name": "x", "category": "LAPTOP", "serial_number": "s", "vendor_id": id.to_string()
        }))
        .unwrap();
        assert_eq!(ok.vendor_id, Some(id));
        let ok_assignee: CreateAssetRequest = serde_json::from_value(serde_json::json!({
            "name": "x", "category": "LAPTOP", "serial_number": "s",
            "assigned_to_user_id": id.to_string()
        }))
        .unwrap();
        assert_eq!(ok_assignee.assigned_to_user_id, Some(id));
    }
}
