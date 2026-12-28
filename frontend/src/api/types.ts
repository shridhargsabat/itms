export type AssetStatus = 'IN_STOCK' | 'ASSIGNED' | 'MAINTENANCE' | 'RETIRED';
export type AssetCategory =
  | 'LAPTOP'
  | 'DESKTOP'
  | 'SERVER'
  | 'NETWORK_DEVICE'
  | 'MONITOR'
  | 'LICENSE';
export type TicketStatus = 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED';
export type TicketType = 'INCIDENT' | 'SERVICE_REQUEST' | 'CHANGE' | 'PROBLEM' | 'ACCESS' | 'OTHER';
export type Priority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: string;
  department: string;
  /** Per-user theme pref (theme manager): light | dark | ledgerly | ledgerly-light | system | paper | console | bold | shell | terminal. */
  theme?: string;
}

/** Master lookup option (lookup_options row from the API). */
export interface LookupOption {
  id: string;
  family: string;
  code: string;
  label: string;
  sort_order: number;
  active: boolean;
  created_at: string;
}

export type MasterFamily =
  | 'department'
  | 'asset_category'
  | 'ticket_type'
  | 'ticket_priority'
  | 'ticket_status';

export type MastersMap = Record<MasterFamily, LookupOption[]>;

/** User row for the Users master (never contains password fields). */
export interface UserRecord {
  id: string;
  email: string;
  name: string;
  role: string;
  department: string;
  active: boolean;
  created_at: string;
}

export interface CreateUserInput {
  email: string;
  name: string;
  role: string;
  department: string;
  password: string;
}

export interface UpdateUserInput {
  email?: string;
  name?: string;
  role?: string;
  department?: string;
  active?: boolean;
  password?: string;
}

/** Role master row from GET /api/v1/roles (backend `RoleRow`). */
export type RoleTier = 'admin' | 'staff' | 'requester';

export interface Role {
  code: string;
  name: string;
  description: string;
  tier: RoleTier;
  is_system: boolean;
  active: boolean;
  user_count: number;
}

export interface CreateRoleInput {
  code: string;
  name: string;
  description?: string;
  tier: RoleTier;
}

export interface UpdateRoleInput {
  name?: string;
  description?: string;
  tier?: RoleTier;
  active?: boolean;
}

export interface LoginResponse {
  token: string;
  expires_at: string;
  user: AuthUser;
}

export const ASSET_STATUSES: AssetStatus[] = ['IN_STOCK', 'ASSIGNED', 'MAINTENANCE', 'RETIRED'];
export const ASSET_CATEGORIES: AssetCategory[] = [
  'LAPTOP',
  'DESKTOP',
  'SERVER',
  'NETWORK_DEVICE',
  'MONITOR',
  'LICENSE',
];

/**
 * GL-CT-05: asset-category options are masters-editable — drive selects
 * from the `asset_category` lookup family whenever it has rows, and only
 * fall back to the static seed list while Masters is loading/empty/failed.
 * The static list is a fallback default, never the source of truth.
 */
export function assetCategoryOptions(
  mastersCats: LookupOption[] | undefined,
): { value: string; label: string }[] {
  if (mastersCats && mastersCats.length > 0) {
    return mastersCats.map((c) => ({ value: c.code, label: c.label }));
  }
  return ASSET_CATEGORIES.map((c) => ({ value: c, label: c.replace(/_/g, ' ') }));
}
export const TICKET_STATUSES: TicketStatus[] = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'];
export const TICKET_TYPES: TicketType[] = [
  'INCIDENT',
  'SERVICE_REQUEST',
  'CHANGE',
  'PROBLEM',
  'ACCESS',
  'OTHER',
];
export const PRIORITIES: Priority[] = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];

export const ALLOWED_TICKET_TRANSITIONS: Record<TicketStatus, TicketStatus[]> = {
  OPEN: ['IN_PROGRESS', 'CLOSED'],
  IN_PROGRESS: ['RESOLVED', 'OPEN'],
  RESOLVED: ['CLOSED', 'OPEN'],
  CLOSED: ['OPEN'],
};

/** One GROUP BY bucket of a dashboard breakdown (key = priority/status code). */
export interface MetricBucket {
  key: string;
  count: number;
}

export interface DashboardMetrics {
  overdue_tickets: number;
  asset_count: number;
  open_tickets: number;
  high_priority_count: number;
  in_stock_count: number;
  /** Devices in service (backend definition: status ASSIGNED only).
   * Optional only for stale cached payloads predating the field — the
   * backend always sends it now. */
  devices_in_service?: number;
  warranty_alerts_count: number;
  onboarding_overdue: number;
  open_requests: number;
  license_alerts: number;
  tickets_by_priority: MetricBucket[];
  assets_by_status: MetricBucket[];
}

/** One point of the dashboard velocity chart (Task 2). */
export interface VelocityPoint {
  day: string;
  incidents: number;
  requests: number;
  resolved: number;
}

export interface VelocityResponse {
  range: string;
  points: VelocityPoint[];
}

/** One staff "needs you" item from GET /insights/today (Opus F1, #447). */
export interface TodayItem {
  key: string;
  topic: string;
  title: string;
  why: string;
  action: string;
  link: string;
  savings?: number;
  savings_currency?: string;
  savings_basis?: string;
}

/** One dated upcoming event from GET /insights/today. */
export interface UpcomingItem {
  date: string;
  kind: string;
  text: string;
  link: string;
}

export interface TodayResponse {
  items: TodayItem[];
  upcoming: UpcomingItem[];
  savings_basis: string;
}

/** One calendar day of opened/solved counts from GET /insights/overview (Opus F2, #448). */
export interface OverviewTicketsDaily {
  date: string;
  opened: number;
  solved: number;
}

/** Warranty buckets over non-RETIRED assets with an expiry date (nulls excluded). */
export interface OverviewWarrantyCover {
  covered: number;
  ending_soon: number;
  expired: number;
}

/** One GROUP BY bucket of tickets opened in the window (key = ticket_type code). */
export interface OverviewTicketTypeBucket {
  key: string;
  count: number;
}

/** Open (not RESOLVED/CLOSED) assigned tickets for one agent. */
export interface OverviewOpenByAgent {
  agent_id: string;
  name: string;
  count: number;
}

/** Yearly assigned-seat cost for one user department. */
export interface OverviewSoftwareByDepartment {
  department: string;
  yearly_cost: number;
}

/** One month of upcoming commitments (devices due for replacement + license renewals). */
export interface OverviewCommitment {
  month: string;
  devices: number;
  software: number;
  total: number;
}

export interface InsightsOverviewResponse {
  tickets_daily: OverviewTicketsDaily[];
  warranty_cover: OverviewWarrantyCover;
  tickets_by_type: OverviewTicketTypeBucket[];
  open_by_agent: OverviewOpenByAgent[];
  software_by_department: OverviewSoftwareByDepartment[];
  commitments: OverviewCommitment[];
  generated_at: string;
}

export interface Asset {
  id: string;
  asset_tag: string;
  name: string;
  category: AssetCategory;
  serial_number: string | null;
  status: AssetStatus;
  assigned_to_user_id: string | null;
  assigned_user_name: string | null;
  specs: Record<string, unknown>;
  purchase_date: string | null;
  warranty_expiry: string | null;
  unit_cost: number | null;
  expected_eol: string | null;
  created_at: string;
  updated_at: string;
  current_value?: number | null;
  vendor_id?: string | null;
  vendor_name?: string | null;
  location_id?: string | null;
  location_name?: string | null;
}

export interface LifecycleEvent {
  id: string;
  asset_id: string;
  from_status: AssetStatus | null;
  to_status: AssetStatus;
  actor_id: string | null;
  actor_name: string | null;
  note: string | null;
  created_at: string;
}

export interface WarrantyAlert {
  id: string;
  asset_tag: string;
  name: string;
  status: AssetStatus;
  warranty_expiry: string | null;
  days_left: number | null;
}

export interface UpdateAssetInput {
  name?: string;
  category?: string;
  serial_number?: string;
  status?: string;
  specs?: Record<string, unknown>;
  purchase_date?: string | null;
  warranty_expiry?: string | null;
  unit_cost?: number | null;
  expected_eol?: string | null;
  vendor_id?: string | null;
  location_id?: string | null;
}

export interface Ticket {
  id: string;
  ticket_number: string;
  title: string;
  description: string;
  ticket_type: TicketType;
  priority: Priority;
  status: TicketStatus;
  source?: string;
  sla_due_at: string | null;
  sla_escalated_at: string | null;
  requester_id: string;
  requester_name: string;
  assignee_id: string | null;
  assignee_name: string | null;
  asset_id: string | null;
  asset_tag: string | null;
  asset_name: string | null;
  /** B5 (#446): license linked to an access request. */
  license_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface TopologyNode {
  id: string;
  asset_tag: string;
  name: string;
  category: AssetCategory;
  status: AssetStatus;
}

export interface TopologyEdge {
  id: string;
  parent_asset_id: string;
  child_asset_id: string;
  relationship_type: string;
}

export interface Topology {
  nodes: TopologyNode[];
  edges: TopologyEdge[];
}

/** Row returned by POST /cmdb/relationships (201). */
export interface CiRelationship {
  id: string;
  parent_asset_id: string;
  child_asset_id: string;
  relationship_type: string;
  created_at: string;
}

export interface CreateCiRelationshipInput {
  parent_asset_id: string;
  child_asset_id: string;
  relationship_type: string;
}

export interface ImpactedAsset {
  asset_id: string;
  asset_tag: string;
  name: string;
  category: AssetCategory;
  depth: number;
}

export interface ImpactResult {
  root_asset_id: string;
  impact_count: number;
  impacted: ImpactedAsset[];
}

export interface AuditLogEntry {
  id: string;
  actor_id: string | null;
  actor_name: string | null;
  action: string;
  target_type: string;
  target_id: string;
  diff: Record<string, unknown>;
  created_at: string;
}

export interface CreateAssetInput {
  name: string;
  category: AssetCategory;
  asset_tag?: string;
  serial_number?: string;
  status?: AssetStatus;
  /** Initial assignee — required by the backend when status is ASSIGNED. */
  assigned_to_user_id?: string | null;
  specs?: Record<string, unknown>;
  purchase_date?: string;
  warranty_expiry?: string;
  unit_cost?: number;
  expected_eol?: string;
  vendor_id?: string | null;
  location_id?: string | null;
}

// ---- invoice-parse asset creation ----

export interface InvoiceDraft {
  name?: string | null;
  serialNumber?: string | null;
  category?: string | null;
  unitCost?: number | null;
  purchaseDate?: string | null;
  warrantyExpiry?: string | null;
  vendorGuess?: string | null;
  confidence: Record<string, number>;
}

export interface InvoiceParseResult {
  drafts: InvoiceDraft[];
  source: 'digital' | 'ocr';
  rawPreview: string;
  documentId: string;
  parseError?: string;
}

export interface AssetDocument {
  id: string;
  asset_id: string | null;
  filename: string;
  content_type: string;
  size_bytes: number;
  storage_path: string;
  uploaded_by: string | null;
  created_at: string;
}

export interface CreateTicketInput {
  title: string;
  description?: string;
  ticket_type: TicketType;
  priority: Priority;
  requester_id?: string;
  assignee_id?: string;
  asset_id?: string;
}

export interface UpdateTicketInput {
  // C1: PATCH accepts title/description/ticket_type (staff details edit, TFE-29).
  title?: string;
  description?: string;
  ticket_type?: string;
  priority?: Priority;
  assignee_id?: string | null;
  asset_id?: string | null;
}

// ── Onboarding / offboarding (P0-1, issue #50) ──────────────────────────────

export type OnboardingEventType = 'ONBOARDING' | 'OFFBOARDING';
export type OnboardingStatus = 'OPEN' | 'CLOSED';
export type OnboardingTaskCategory = 'ASSET' | 'LICENSE' | 'ACCESS' | 'RETURN' | 'DATA_WIPE' | 'OTHER';
export type OnboardingTaskStatus = 'PENDING' | 'DONE';

export interface OnboardingEvent {
  id: string;
  event_type: OnboardingEventType;
  person_name: string;
  person_email: string;
  start_date: string | null;
  notes: string | null;
  status: OnboardingStatus;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  total_tasks: number;
  done_tasks: number;
  overdue_tasks: number;
}

export interface OnboardingTask {
  id: string;
  event_id: string;
  title: string;
  category: OnboardingTaskCategory;
  due_date: string | null;
  status: OnboardingTaskStatus;
  asset_id: string | null;
  asset_tag: string | null;
  /** B4 (#445): linked license whose seat is allocated/revoked on DONE. No license name in the API — id only. Optional so pre-B4 fixtures stay valid. */
  license_id?: string | null;
  note: string | null;
  completed_by: string | null;
  completed_at: string | null;
  created_at: string;
}

/** B4 write-through outcome of a PENDING→DONE flip (`PATCH /onboarding/tasks/{id}`):
 *  ASSET_ASSIGNED/ASSET_RELEASED/SEAT_* applied, or SKIPPED with an honest reason. */
export interface OnboardingTaskEffect {
  type: string;
  detail: string;
}

export interface UpdateOnboardingTaskResult {
  task: OnboardingTask;
  effects: OnboardingTaskEffect[];
}

export interface OnboardingDetail {
  event: OnboardingEvent;
  tasks: OnboardingTask[];
}

export interface CreateTaskInput {
  title: string;
  category?: OnboardingTaskCategory;
  due_date?: string | null;
  asset_id?: string | null;
  license_id?: string | null;
  note?: string | null;
}

export interface CreateOnboardingInput {
  event_type: OnboardingEventType;
  person_name: string;
  person_email: string;
  start_date?: string | null;
  notes?: string | null;
  tasks?: CreateTaskInput[];
}

export interface UpdateTaskInput {
  title?: string;
  category?: OnboardingTaskCategory;
  due_date?: string | null;
  asset_id?: string | null;
  license_id?: string | null;
  note?: string | null;
  status?: OnboardingTaskStatus;
}

// ── Service catalog + requests (P0-3, issue #51) ────────────────────────────

export interface CatalogFormField {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'select' | 'date';
  required?: boolean;
  options?: string[];
}

export interface CatalogItem {
  id: string;
  code: string;
  name: string;
  description: string | null;
  category: string;
  approval_required: boolean;
  form_fields: CatalogFormField[];
  active: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export type RequestStatus = 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
export type RequestPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';

export interface ServiceRequest {
  id: string;
  request_number: string;
  catalog_item_id: string;
  requester_id: string;
  subject: string;
  details: Record<string, unknown>;
  priority: RequestPriority;
  status: RequestStatus;
  assignee_id: string | null;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
  requester_name?: string | null;
  assignee_name?: string | null;
  catalog_name?: string | null;
  catalog_code?: string | null;
}

export interface CreateRequestInput {
  catalog_item_id: string;
  subject: string;
  details?: Record<string, unknown>;
  priority?: RequestPriority;
}

// ── License register (P0-2, issue #38) ──────────────────────────────────────

export type LicenseType = 'SUBSCRIPTION' | 'PERPETUAL' | 'OPEN_SOURCE';

export interface License {
  id: string;
  name: string;
  vendor: string | null;
  license_type: LicenseType;
  seats_total: number;
  seats_used: number;
  cost_per_seat: number | null;
  cost_total: number | null;
  currency: string;
  expiry_date: string | null;
  renewal_cost: number | null;
  notes: string | null;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface LicenseAllocation {
  id: string;
  license_id: string;
  user_id: string;
  assigned_at: string;
  /** DB column exists (insights aging) but the licenses API does not send
   * it yet; when present it is the aging basis instead of assigned_at. */
  last_used_at?: string | null;
  revoked_at: string | null;
  user_name?: string | null;
  user_email?: string | null;
}

export interface LicenseAlerts {
  expired: License[];
  expiring_30: License[];
  expiring_60: License[];
  expiring_90: License[];
}

export interface CreateLicenseInput {
  name: string;
  vendor?: string | null;
  license_type?: LicenseType;
  seats_total?: number;
  cost_per_seat?: number | null;
  cost_total?: number | null;
  currency?: string;
  expiry_date?: string | null;
  renewal_cost?: number | null;
  notes?: string | null;
}

// ── Discovered-apps register (Opus B1, #442) ────────────────────────────────

export type AppRisk = 'HIGH' | 'MEDIUM' | 'LOW';
export type AppStatus = 'NEW' | 'IN_REVIEW' | 'APPROVED' | 'BLOCKED';

export interface DiscoveredApp {
  id: string;
  name: string;
  purpose: string;
  uses_ai: boolean;
  users_count: number;
  /** NUMERIC cast to double precision server-side — a plain number here. */
  monthly_cost: number;
  source: string;
  risk: AppRisk;
  risk_note: string;
  status: AppStatus;
  owner_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateAppInput {
  name: string;
  purpose?: string;
  uses_ai?: boolean;
  users_count?: number;
  monthly_cost?: number;
  source?: string;
  risk?: AppRisk;
  risk_note?: string;
  status?: AppStatus;
  owner_id?: string | null;
}

/** PATCH /apps/{id}: absent fields keep stored values; owner_id null/"" clears. */
export interface UpdateAppInput {
  name?: string;
  purpose?: string;
  uses_ai?: boolean;
  users_count?: number;
  monthly_cost?: number;
  source?: string;
  risk?: AppRisk;
  risk_note?: string;
  status?: AppStatus;
  owner_id?: string | null;
}

/** GET /apps/check?q= verdict for the portal "Can I use this app?" (F12 reuse). */
export interface AppCheckResult {
  name: string;
  what: string;
  verdict: 'YES' | 'NO' | 'NOT_YET';
  reason: string;
}

// ── Employee self-service portal (B5, #446; Opus F12, #458) ─────────────────

export interface PortalSeat {
  license_id: string;
  name: string;
  vendor: string | null;
  license_type: string;
  cost_per_seat: number | null;
  currency: string;
  assigned_at: string;
  last_used_at: string | null;
}

export interface PortalCatalogueLicense {
  id: string;
  name: string;
  vendor: string | null;
  license_type: string;
  seats_total: number;
  seats_used: number;
  free_seats: number;
  cost_per_seat: number | null;
  currency: string;
  pending_request_ticket_id: string | null;
}

export interface PortalLicenses {
  mine: PortalSeat[];
  catalogue: PortalCatalogueLicense[];
}

/** Latest-10 ticket row on GET /portal/summary (no assignee/created_at —
 *  the conversation sheet loads the full Ticket for detail). */
export interface PortalRecentTicket {
  id: string;
  ticket_number: string;
  title: string;
  status: TicketStatus;
  priority: Priority;
  updated_at: string;
}

export interface PortalOnboarding {
  event_type: string;
  start_date: string | null;
  tasks: OnboardingTask[];
}

export interface PortalSummary {
  user: { id: string; name: string; email: string; department: string };
  devices: Asset[];
  seats: PortalSeat[];
  open_requests: number;
  recent_tickets: PortalRecentTicket[];
  onboarding: PortalOnboarding | null;
}

export interface PortalCreateTicketInput {
  title: string;
  description?: string;
  priority?: Priority;
  ticket_type?: TicketType;
  asset_id?: string;
  license_id?: string;
}

export interface PortalNextMove {
  kind: 'ONBOARDING' | 'OFFBOARDING';
  date: string | null;
}

export interface PortalTeamPerson {
  id: string;
  name: string;
  email: string;
  department: string;
  role_code: string;
  role: string;
  site: string | null;
  next_move: PortalNextMove | null;
}

export interface PortalItContact {
  id: string;
  name: string;
  email: string;
  role_code: string;
  role: string;
  site: string | null;
  next_move: PortalNextMove | null;
}

export interface PortalTeam {
  department: string;
  colleagues: PortalTeamPerson[];
  it_contacts: PortalItContact[];
}

// ── Ticket comments + attachments (P1-1, issue #42) ─────────────────────────

export interface TicketComment {
  id: string;
  ticket_id: string;
  author_id: string;
  body: string;
  mentions: string[];
  created_at: string;
  author_name?: string | null;
  author_role?: string | null;
}

export interface TicketAttachment {
  id: string;
  ticket_id: string;
  uploader_id: string;
  file_name: string;
  content_type: string | null;
  size_bytes: number;
  storage_key: string;
  created_at: string;
  uploader_name?: string | null;
}

export interface TicketTimelineEntry {
  id?: string;
  kind: 'change';
  actor: string;
  action: string;
  at: string;
  details: Record<string, unknown>;
}

export interface TicketTimeline {
  comments: TicketComment[];
  changes: TicketTimelineEntry[];
  attachments: TicketAttachment[];
}

// ── Notifications (P1-2, issue #43) ─────────────────────────────────────────

export interface Notification {
  id: string;
  user_id: string;
  kind: string;
  title: string;
  body: string;
  ref_type: string | null;
  ref_id: string | null;
  read_at: string | null;
  created_at: string;
}

// ── SLA (P1-4, issue #45) ────────────────────────────────────────────────────

export interface SlaPolicy {
  [priority: string]: { hours: number; label: string };
}

// ── Knowledge base (P1-7, issue #48) ────────────────────────────────────────

export interface KbArticle {
  id: string;
  ticket_type: string;
  title: string;
  body: string;
  source_ticket_id: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  created_by_name?: string | null;
  updated_by_name?: string | null;
}

export interface CannedResponse {
  id: string;
  title: string;
  body: string;
  created_by: string | null;
  created_at: string;
}

// ── Ticket templates (#46) ──────────────────────────────────────────────────

export interface TicketTemplate {
  id: string;
  name: string;
  ticket_type: string;
  priority: string;
  description: string;
  active: boolean;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  created_by_name?: string | null;
}

// ── Phase 2: vendors + claims (#39) ─────────────────────────────────────────

export interface Vendor {
  id: string;
  name: string;
  contact_name: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  support_link: string | null;
  amc_expiry: string | null;
  created_at: string;
  updated_at: string;
}

/** Derived vendor coverage (GET /vendors/{id}/coverage) — computed from
 *  current assets/claims server-side; there is no stored vendor scope.
 *  `by_department` groups by the asset assignee's `users.department`;
 *  assets with no assignee / no location land in the `unassigned_*` counters. */
export interface VendorCoverageCategoryBucket {
  category: string;
  label: string;
  count: number;
}

export interface VendorCoverageLocationBucket {
  location_id: string;
  label: string;
  count: number;
}

export interface VendorCoverageDepartmentBucket {
  department: string;
  count: number;
}

export interface VendorCoverage {
  vendor_id: string;
  vendor_name: string;
  amc_expiry: string | null;
  total_assets: number;
  by_category: VendorCoverageCategoryBucket[];
  by_location: VendorCoverageLocationBucket[];
  unassigned_location: number;
  by_department: VendorCoverageDepartmentBucket[];
  unassigned_department: number;
  claims_total: number;
  claims_replacement: number;
  active_tickets: number;
}

export interface VendorClaim {
  id: string;
  vendor_id: string;
  asset_id: string | null;
  ticket_id: string | null;
  issue: string;
  outcome: string | null;
  replacement: boolean;
  created_at: string;
  asset_tag: string | null;
  asset_name: string | null;
  ticket_number: string | null;
  vendor_name: string | null;
}

export interface VendorInput {
  name: string;
  contact_name?: string | null;
  contact_email?: string | null;
  contact_phone?: string | null;
  support_link?: string | null;
  amc_expiry?: string | null;
}

export interface ClaimInput {
  vendor_id: string;
  asset_id?: string | null;
  ticket_id?: string | null;
  issue: string;
  outcome?: string | null;
  replacement: boolean;
}

// ── Phase 2: repeat-incident report (#49) ───────────────────────────────────

export interface RepeatIncident {
  title: string;
  ticketType: string;
  count: number;
  lastAt: string;
  assetTag: string | null;
  assetId: string | null;
  ticketNumbers: string[];
}

// ── B3 report suite (#444): GET /reports/{id} ───────────────────────────────
// Wire shape mirrors backend ReportResponse (reports.rs) — note `generated_for`
// is snake_case on the wire (no rename_all) and `ReportColumn.type` is the
// serde-renamed `type` field, not `col_type`.

export type ReportColumnType = 'text' | 'number' | 'money' | 'date' | 'percent';

export interface ReportColumn {
  name: string;
  type: ReportColumnType;
}

export type ReportCell = string | number | null;

export type ReportGroup = 'Tickets' | 'Devices' | 'Software' | 'People';

export interface ReportPayload {
  id: string;
  title: string;
  about: string;
  group: ReportGroup;
  dated: boolean;
  columns: ReportColumn[];
  rows: ReportCell[][];
  summary: string;
  generated_for: string;
}

// ── Phase 2 (#65): QR scan audit ────────────────────────────────────────────

export interface QrScanResult {
  asset_tag: string;
  name: string;
  status: string;
  serial_number: string;
}


// ── Phase 2 (#40 multi-location) ────────────────────────────────────────────

export interface Location {
  id: string;
  site: string;
  building: string;
  floor: string;
  room: string;
  created_at: string;
}

export interface LocationWithCount extends Location {
  asset_count: number;
}

export interface AssetMove {
  id: string;
  asset_id: string;
  from_location_id: string | null;
  to_location_id: string | null;
  from_location_name: string | null;
  to_location_name: string | null;
  actor_id: string | null;
  actor_name: string | null;
  note: string;
  created_at: string;
}

export interface LocationInput {
  site: string;
  building: string;
  floor: string;
  room: string;
}


// ── #53 Google SSO ──────────────────────────────────────────────────────────
export interface OAuthStatus {
  enabled: boolean;
  provider: 'google';
  client_id_set: boolean;
  /** True only when the server has DEMO_LOGIN_ENABLED=true; absent/false = hide the demo affordance. */
  demo_enabled?: boolean;
}

export interface OAuthConfig {
  provider: 'google';
  enabled: boolean;
  client_id: string;
  has_secret: boolean;
  allowed_domains: string[];
}

export interface OAuthConfigUpdate {
  enabled?: boolean;
  client_id?: string;
  client_secret?: string;
  allowed_domains?: string[];
}

// ── AI writing assistant (POST /ai/text-assist) ─────────────────────────────
// The backend owns prompts/provider routing; the frontend sends only the
// pinned mode/text/field triple and renders the returned suggestion.
export type AiAssistMode = 'proofread' | 'reframe' | 'concise' | 'formal';
export type AiAssistField = 'ticket_description' | 'ticket_reply' | 'kb_body' | 'portal_request';

export interface AiTextAssistInput {
  mode: AiAssistMode;
  text: string;
  field: AiAssistField;
}

export interface AiTextAssistResult {
  suggestion: string;
  mode: AiAssistMode;
  model: string;
}
