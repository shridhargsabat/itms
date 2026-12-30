// Opus B2 (#443): insights endpoints for the Opus Today / Dashboard views.
// Rules mirror the prototype's `attention()` (design/opus-prototype
// src/lib/domain.ts:67-94) over ITMS tables. Both endpoints are staff-tier
// (route_layer require_staff, like the apps register in apps.rs).
//
// Honesty note (licenses): `license_allocations.last_used_at` (migration
// 0034) is NULL for every pre-existing row, so an "inactive" seat is then
// really only "assigned >60 days ago". A trim item's saving counts ALL
// free + inactive seats, so its basis is "unused" only when EVERY counted
// inactive seat is backed by a real last_used_at (`inactive_unused ==
// inactive`; free-only licenses, 0 == 0, are vacuously "unused"), and
// "assigned" otherwise — copy must never claim "unused" for a saving that
// includes assigned_at-only seats. The top-level `savings_basis` is
// "unused" only when there is ≥1 trim item and every trim item is
// "unused", else "assigned".

use axum::{
    extract::{Query, State},
    http::StatusCode,
    routing::get,
    Json, Router,
};
use chrono::{DateTime, Datelike, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use uuid::Uuid;

use super::AppError;
use crate::db::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/today", get(today))
        .route("/overview", get(overview))
        .route_layer(axum::middleware::from_fn(crate::routes::auth::require_staff))
}

// ── shared formatting (prototype domain.ts helpers) ─────────────────────────

/// Callers pass the full plural word ("seats", "people", "steps").
fn plural(n: i64, one: &str, many: &str) -> String {
    if n == 1 {
        format!("{n} {one}")
    } else {
        format!("{n} {many}")
    }
}

/// Prototype `relative()` (domain.ts:29-35): "today" / "in 4 days" /
/// "12 days ago", collapsing >60 days into rounded months.
fn relative_days(days_until: i32) -> String {
    if days_until == 0 {
        return "today".to_string();
    }
    let n = days_until.abs();
    let span = if n > 60 {
        plural((n as f64 / 30.4).round() as i64, "month", "months")
    } else {
        plural(n as i64, "day", "days")
    };
    if days_until > 0 {
        format!("in {span}")
    } else {
        format!("{span} ago")
    }
}

/// Day-first short date: "24 Dec" (no year, en-GB — matches reports.rs).
fn fmt_short(d: NaiveDate) -> String {
    format!("{} {}", d.day(), d.format("%b"))
}

/// Money string in the licence's own currency: `₹` + en-IN for INR
/// (incl. empty, the licenses-table default), `$` + en-US for USD,
/// `<CODE>` + en-IN otherwise — mirrors the frontend `money()` helper.
fn fmt_money_currency(n: f64, currency: &str) -> String {
    crate::money::format_money(n, Some(currency))
}

fn lower_first(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        Some(c) => c.to_lowercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}

/// Minimal percent-encoding for a query-string value (asset tags in the
/// `/assets?search=` deep links).
fn encode_query_value(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

// ── GET /today ──────────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct TodayItem {
    pub key: String,
    pub topic: String,
    pub title: String,
    pub why: String,
    pub action: String,
    pub link: String,
    /// LICENSES trim items only: yearly saving of free + inactive seats.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub savings: Option<f64>,
    /// LICENSES trim items only: currency code of `savings` (the licence's
    /// own currency, normalised — empty defaults to INR), so FE clients
    /// never have to guess. Absent on non-trim items.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub savings_currency: Option<String>,
    /// LICENSES trim items only: "unused" only when every counted
    /// inactive seat has last_used_at evidence (inactive_unused ==
    /// inactive), else "assigned" (assigned_at-only evidence — see
    /// module note).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub savings_basis: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct UpcomingItem {
    pub date: NaiveDate,
    pub kind: String,
    pub text: String,
    pub link: String,
}

#[derive(Debug, Serialize)]
pub struct TodayResponse {
    pub items: Vec<TodayItem>,
    pub upcoming: Vec<UpcomingItem>,
    /// Basis behind every LICENSES saving in `items` (see module note):
    /// "unused" only when there is ≥1 trim item and every trim item is
    /// "unused", else "assigned".
    pub savings_basis: String,
}

/// Internal ordering holder: topic order is fixed by concatenation below,
/// `due` breaks ties inside a topic (ascending, NULLs last).
struct Scored {
    due: Option<NaiveDate>,
    item: TodayItem,
}

fn sort_scored(mut v: Vec<Scored>) -> Vec<TodayItem> {
    // Option's own ordering puts None FIRST; the contract here is
    // NULLs last, so compare explicitly instead of sort_by_key.
    v.sort_by(|a, b| match (a.due, b.due) {
        (None, None) => std::cmp::Ordering::Equal,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (Some(_), None) => std::cmp::Ordering::Less,
        (Some(x), Some(y)) => x.cmp(&y),
    });
    v.into_iter().map(|s| s.item).collect()
}

fn item(
    key: impl Into<String>,
    topic: &str,
    title: String,
    why: String,
    action: &str,
    link: String,
    due: Option<NaiveDate>,
) -> Scored {
    Scored {
        due,
        item: TodayItem {
            key: key.into(),
            topic: topic.to_string(),
            title,
            why,
            action: action.to_string(),
            link,
            savings: None,
            savings_currency: None,
            savings_basis: None,
        },
    }
}

type TicketRow = (Uuid, String, String, bool, Option<DateTime<Utc>>);
type LicenseRow = (
    Uuid,
    String,
    i32,
    f64,
    Option<NaiveDate>,
    String,
    i64,
    i64,
    i64,
    Option<i32>,
);
type WarrantyRow = (Uuid, String, String, String, Option<String>, NaiveDate, i32);

/// GET /api/v1/insights/today — staff tier (route_layer).
async fn today(State(state): State<AppState>) -> Result<Json<TodayResponse>, AppError> {
    let pool = &state.pool;
    // Top-level basis aggregation: "unused" only if ≥1 trim item fired
    // and every trim item is "unused" (see module note).
    let mut trim_any = false;
    let mut trim_all_unused = true;

    // PEOPLE — prototype: Leaver with daysUntil <= 3 and open steps.
    // ITMS spelling: event_type 'OFFBOARDING', start_date is the last day.
    let people_rows: Vec<(Uuid, String, NaiveDate, i32, i64)> = sqlx::query_as(
        "SELECT e.id, e.person_name, e.start_date, \
                (e.start_date - CURRENT_DATE)::int AS days_until, \
                (SELECT COUNT(*) FROM onboarding_tasks t \
                  WHERE t.event_id = e.id AND t.status <> 'DONE') AS steps_left \
         FROM onboarding_events e \
         WHERE e.event_type = 'OFFBOARDING' AND e.status = 'OPEN' \
           AND e.start_date IS NOT NULL AND e.start_date <= CURRENT_DATE + 3 \
         ORDER BY e.start_date ASC",
    )
    .fetch_all(pool)
    .await?;
    let people: Vec<Scored> = people_rows
        .into_iter()
        .filter(|r| r.4 > 0)
        .map(|(id, name, date, days_until, left)| {
            let was = if days_until < 0 { "was " } else { "" };
            item(
                id.to_string(),
                "PEOPLE",
                format!("Finish offboarding {name}"),
                format!(
                    "Last day {was}{}, {} left",
                    relative_days(days_until),
                    plural(left, "step", "steps")
                ),
                "Open checklist",
                format!("/onboarding?tab=OFFBOARDING&open={id}"),
                Some(date),
            )
        })
        .collect();

    // TICKETS — prototype slaOf(): Overdue, or Due today && Urgent. The
    // card spec narrows the due-today arm to HIGH priority. Overdue reuses
    // the existing definition (dashboard.rs tickets overdue count /
    // tickets.rs ?overdue= filter): sla_due_at < NOW() — never recompute
    // SLA policy here.
    let ticket_rows: Vec<TicketRow> = sqlx::query_as(
        "SELECT t.id, t.title, COALESCE(u.name, 'Requester') AS requester_name, \
                (t.sla_due_at < NOW()) AS overdue, t.sla_due_at \
         FROM tickets t LEFT JOIN users u ON u.id = t.requester_id \
         WHERE t.status NOT IN ('RESOLVED', 'CLOSED') AND t.sla_due_at IS NOT NULL \
           AND (t.sla_due_at < NOW() \
                OR (t.priority = 'HIGH' AND t.sla_due_at::date = CURRENT_DATE)) \
         ORDER BY t.sla_due_at ASC",
    )
    .fetch_all(pool)
    .await?;
    let tickets: Vec<Scored> = ticket_rows
        .into_iter()
        .map(|(id, title, requester, overdue, due_at)| {
            let due = due_at.map(|d| d.date_naive());
            item(
                id.to_string(),
                "TICKETS",
                title,
                format!(
                    "{requester}, {}",
                    if overdue { "reply overdue" } else { "due today" }
                ),
                "Reply",
                format!("/tickets?open={id}"),
                due,
            )
        })
        .collect();

    // LICENSES — prototype seatsOf(): over-limit wins; otherwise a renewal
    // within 30 days with (free + inactive) savings fires the trim item.
    // Inactive = COALESCE(last_used_at, assigned_at) older than 60 days.
    let lic_rows: Vec<LicenseRow> = sqlx::query_as(
        "SELECT l.id, l.name, l.seats_total, \
                COALESCE(l.cost_per_seat, 0)::double precision AS cost_per_seat, \
                l.expiry_date, COALESCE(l.currency, '') AS currency, \
                (SELECT COUNT(*) FROM license_allocations a \
                  WHERE a.license_id = l.id AND a.revoked_at IS NULL) AS used, \
                (SELECT COUNT(*) FROM license_allocations a \
                  WHERE a.license_id = l.id AND a.revoked_at IS NULL \
                    AND COALESCE(a.last_used_at, a.assigned_at) < NOW() - INTERVAL '60 days') AS inactive, \
                (SELECT COUNT(*) FROM license_allocations a \
                  WHERE a.license_id = l.id AND a.revoked_at IS NULL \
                    AND a.last_used_at IS NOT NULL \
                    AND a.last_used_at < NOW() - INTERVAL '60 days') AS inactive_unused, \
                (l.expiry_date - CURRENT_DATE)::int AS days_until_expiry \
         FROM licenses l WHERE l.active = TRUE \
         ORDER BY l.expiry_date ASC NULLS LAST, l.name ASC",
    )
    .fetch_all(pool)
    .await?;
    let mut licenses: Vec<Scored> = Vec::new();
    for (id, name, seats_total, cost_per_seat, expiry, currency, used, inactive, inactive_unused, days_until_expiry) in
        lic_rows
    {
        let total = seats_total as i64;
        let over = (used - total).max(0);
        if over > 0 {
            licenses.push(item(
                id.to_string(),
                "LICENSES",
                format!("{name} is {} over", plural(over, "seat", "seats")),
                format!("{used} people assigned to {total} paid seats"),
                "Fix seats",
                format!("/licenses?open={id}"),
                expiry,
            ));
            continue;
        }
        let free = (total - used).max(0);
        let saving = (free + inactive) as f64 * cost_per_seat;
        // Prototype: renewal today..today+30 (daysUntil >= 0 && <= 30),
        // delta computed in SQL against CURRENT_DATE like every other rule.
        let renews_soon = days_until_expiry.map(|d| (0..=30).contains(&d)).unwrap_or(false);
        if saving > 0.0 && renews_soon {
            // The saving counts free + ALL inactive seats, so "unused"
            // is honest only when every inactive seat has last_used_at
            // evidence. Free-only (inactive == inactive_unused == 0)
            // satisfies that vacuously; a mixed license does not.
            let basis = if inactive_unused == inactive {
                "unused"
            } else {
                "assigned"
            };
            trim_any = true;
            if basis != "unused" {
                trim_all_unused = false;
            }
            let why = if basis == "unused" {
                format!(
                    "Renews {}, {} a year on unused seats",
                    expiry.map(fmt_short).unwrap_or_default(),
                    fmt_money_currency(saving, &currency)
                )
            } else {
                format!(
                    "Renews {}, {} a year on seats assigned over 60 days ago",
                    expiry.map(fmt_short).unwrap_or_default(),
                    fmt_money_currency(saving, &currency)
                )
            };
            let mut s = item(
                id.to_string(),
                "LICENSES",
                format!("Trim {name} before it renews"),
                why,
                "Review seats",
                format!("/licenses?open={id}"),
                expiry,
            );
            s.item.savings = Some(saving);
            s.item.savings_currency = Some(crate::money::normalize_currency(Some(&currency)));
            s.item.savings_basis = Some(basis.to_string());
            licenses.push(s);
        }
    }

    // WARRANTY — prototype: active assets with 0 <= daysUntil <= 14.
    let warranty_rows: Vec<WarrantyRow> =
        sqlx::query_as(
            "SELECT a.id, a.name, a.asset_tag, a.status, u.name AS owner_name, \
                    a.warranty_expiry, \
                    (a.warranty_expiry - CURRENT_DATE)::int AS days_until \
             FROM assets a LEFT JOIN users u ON u.id = a.assigned_to_user_id \
             WHERE a.status <> 'RETIRED' AND a.warranty_expiry IS NOT NULL \
               AND a.warranty_expiry >= CURRENT_DATE \
               AND a.warranty_expiry <= CURRENT_DATE + 14 \
             ORDER BY a.warranty_expiry ASC, a.asset_tag ASC",
        )
        .fetch_all(pool)
        .await?;
    let warranty: Vec<Scored> = warranty_rows
        .into_iter()
        .map(|(id, name, tag, _status, owner, expiry, days_until)| {
            let why = match owner {
                Some(owner) => format!("{tag}, used by {owner}"),
                None => tag.clone(),
            };
            item(
                id.to_string(),
                "WARRANTY",
                format!("{name} loses cover {}", relative_days(days_until)),
                why,
                "Extend or replace",
                format!("/assets?search={}", encode_query_value(&tag)),
                Some(expiry),
            )
        })
        .collect();

    // APPS — prototype: status New && risk High.
    let app_rows: Vec<(Uuid, String, i32, String)> = sqlx::query_as(
        "SELECT id, name, users_count, risk_note FROM discovered_apps \
         WHERE status = 'NEW' AND risk = 'HIGH' \
         ORDER BY created_at ASC, name ASC",
    )
    .fetch_all(pool)
    .await?;
    let apps: Vec<Scored> = app_rows
        .into_iter()
        .map(|(id, name, users, note)| {
            let users_phrase = plural(users as i64, "person", "people");
            let why = if note.trim().is_empty() {
                format!("{users_phrase} using it")
            } else {
                format!("{users_phrase} using it, {}", lower_first(note.trim()))
            };
            item(
                id.to_string(),
                "APPS",
                format!("Decide on {name}"),
                why,
                "Review app",
                // The Opus apps page (F6) owns /apps; the open= deep link
                // mirrors /tickets?open= for that slice to consume.
                format!("/apps?open={id}"),
                None,
            )
        })
        .collect();

    // Deterministic topic order: PEOPLE, TICKETS, LICENSES, WARRANTY, APPS,
    // then by due date ascending within each topic.
    let mut items = Vec::new();
    items.extend(sort_scored(people));
    items.extend(sort_scored(tickets));
    items.extend(sort_scored(licenses));
    items.extend(sort_scored(warranty));
    items.extend(sort_scored(apps));

    let upcoming = upcoming(pool).await?;

    let savings_basis = if trim_any && trim_all_unused {
        "unused".to_string()
    } else {
        "assigned".to_string()
    };
    Ok(Json(TodayResponse {
        items,
        upcoming,
        savings_basis,
    }))
}

/// Next 14 days (inclusive), sorted by date: onboarding starts, license
/// renewals, warranty expiries.
async fn upcoming(pool: &PgPool) -> Result<Vec<UpcomingItem>, AppError> {
    let mut out: Vec<UpcomingItem> = Vec::new();

    let ob_rows: Vec<(Uuid, String, String, NaiveDate)> = sqlx::query_as(
        "SELECT id, event_type, person_name, start_date FROM onboarding_events \
         WHERE status = 'OPEN' AND start_date IS NOT NULL \
           AND start_date >= CURRENT_DATE AND start_date <= CURRENT_DATE + 14 \
         ORDER BY start_date ASC",
    )
    .fetch_all(pool)
    .await?;
    for (id, event_type, name, date) in ob_rows {
        let text = if event_type == "OFFBOARDING" {
            format!("Last day for {name}")
        } else {
            format!("{name} starts")
        };
        out.push(UpcomingItem {
            date,
            kind: "ONBOARDING".to_string(),
            text,
            link: format!("/onboarding?tab={event_type}&open={id}"),
        });
    }

    let lic_rows: Vec<(Uuid, String, NaiveDate)> = sqlx::query_as(
        "SELECT id, name, expiry_date FROM licenses \
         WHERE active = TRUE AND expiry_date IS NOT NULL \
           AND expiry_date >= CURRENT_DATE AND expiry_date <= CURRENT_DATE + 14 \
         ORDER BY expiry_date ASC",
    )
    .fetch_all(pool)
    .await?;
    for (id, name, date) in lic_rows {
        out.push(UpcomingItem {
            date,
            kind: "RENEWAL".to_string(),
            text: format!("{name} renews"),
            link: format!("/licenses?open={id}"),
        });
    }

    let war_rows: Vec<(Uuid, String, String, NaiveDate)> = sqlx::query_as(
        "SELECT id, name, asset_tag, warranty_expiry FROM assets \
         WHERE status <> 'RETIRED' AND warranty_expiry IS NOT NULL \
           AND warranty_expiry >= CURRENT_DATE \
           AND warranty_expiry <= CURRENT_DATE + 14 \
         ORDER BY warranty_expiry ASC",
    )
    .fetch_all(pool)
    .await?;
    for (id, name, tag, date) in war_rows {
        let _ = id;
        out.push(UpcomingItem {
            date,
            kind: "WARRANTY".to_string(),
            text: format!("{name} warranty ends"),
            link: format!("/assets?search={}", encode_query_value(&tag)),
        });
    }

    out.sort_by(|a, b| a.date.cmp(&b.date).then(a.kind.cmp(&b.kind)).then(a.text.cmp(&b.text)));
    Ok(out)
}

// ── GET /overview ───────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct OverviewParams {
    pub days: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct TicketsDaily {
    pub date: NaiveDate,
    pub opened: i64,
    pub solved: i64,
}

#[derive(Debug, Serialize)]
pub struct WarrantyCover {
    pub covered: i64,
    pub ending_soon: i64,
    pub expired: i64,
}

#[derive(Debug, Serialize)]
pub struct TicketTypeBucket {
    pub key: String,
    pub count: i64,
}

#[derive(Debug, Serialize)]
pub struct OpenByAgent {
    pub agent_id: Uuid,
    pub name: String,
    pub count: i64,
}

#[derive(Debug, Serialize)]
pub struct SoftwareByDepartment {
    pub department: String,
    /// Currency of `yearly_cost` (rows are per department × currency —
    /// never summed across currencies).
    pub currency: String,
    pub yearly_cost: f64,
}

#[derive(Debug, Serialize)]
pub struct Commitment {
    pub month: String,
    pub devices: f64,
    pub software: f64,
    pub total: f64,
    /// Documented assumption, not a conversion: `devices` sums asset
    /// `unit_cost`, which has no currency column — migration 0004 records
    /// it as INR — and `software` sums licence renewal/`cost_per_seat`
    /// amounts as stored (licences default to INR). A non-INR licence
    /// renewal would be summed unconverted; there is no FX conversion.
    pub currency: String,
}

#[derive(Debug, Serialize)]
pub struct OverviewResponse {
    pub tickets_daily: Vec<TicketsDaily>,
    pub warranty_cover: WarrantyCover,
    pub tickets_by_type: Vec<TicketTypeBucket>,
    pub open_by_agent: Vec<OpenByAgent>,
    pub software_by_department: Vec<SoftwareByDepartment>,
    pub commitments: Vec<Commitment>,
    pub generated_at: DateTime<Utc>,
}

/// Resolved-window derivation shared by tickets_daily and
/// tickets_by_type: the last `days` calendar days including today
/// (dashboard velocity 7d = CURRENT_DATE-6 .. CURRENT_DATE).
fn parse_days(raw: Option<&str>) -> Result<i32, AppError> {
    match raw {
        None => Ok(28),
        Some("7") => Ok(7),
        Some("28") => Ok(28),
        Some(_) => Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "days must be one of: 7, 28",
        )),
    }
}

/// GET /api/v1/insights/overview?days=7|28 — staff tier (route_layer).
///
/// `solved` reuses the dashboard velocity derivation verbatim
/// (dashboard.rs:200-205): an audit-log TICKET_STATUS row to RESOLVED, or
/// to CLOSED directly from a non-RESOLVED status — a RESOLVED→CLOSED
/// lifecycle counts once, at resolution. Staff-only here, so no agent
/// visibility scope applies (velocity scopes only non-staff callers).
/// Null warranty_expiry is excluded from every warranty_cover bucket.
///
/// Window definition (shared with the Reports suite, reports.rs
/// SOLVED_CTE): the last `days` CALENDAR days including today, weekends
/// included. `tickets_daily` therefore carries one row per calendar day
/// and its opened/solved sums equal the Reports totals for the same
/// window — a weekday-only series silently dropped weekend tickets
/// from every total derived from it while tickets_by_type (and
/// Reports) still counted them.
async fn overview(
    State(state): State<AppState>,
    Query(params): Query<OverviewParams>,
) -> Result<Json<OverviewResponse>, AppError> {
    let days = parse_days(params.days.as_deref())?;
    let pool = &state.pool;

    // Every calendar day in the window (weekends included — see the
    // shared-window note above).
    let daily_rows: Vec<(NaiveDate, i64, i64)> = sqlx::query_as(
        "SELECT d::date AS date, COALESCE(o.cnt, 0)::int8 AS opened, \
                COALESCE(s.cnt, 0)::int8 AS solved \
         FROM generate_series(CURRENT_DATE - ($1 - 1), CURRENT_DATE, INTERVAL '1 day') AS d \
         LEFT JOIN ( \
             SELECT t.created_at::date AS day, COUNT(*) AS cnt FROM tickets t \
             WHERE t.created_at::date >= CURRENT_DATE - ($1 - 1) \
             GROUP BY 1 \
         ) o ON o.day = d::date \
         LEFT JOIN ( \
             SELECT a.created_at::date AS day, COUNT(*) AS cnt FROM audit_logs a \
             WHERE a.action = 'TICKET_STATUS' AND a.target_type = 'ticket' \
               AND (a.diff->>'to' = 'RESOLVED' \
                    OR (a.diff->>'to' = 'CLOSED' AND a.diff->>'from' IS DISTINCT FROM 'RESOLVED')) \
               AND a.created_at::date >= CURRENT_DATE - ($1 - 1) \
             GROUP BY 1 \
         ) s ON s.day = d::date \
         ORDER BY d ASC",
    )
    .bind(days)
    .fetch_all(pool)
    .await?;
    let tickets_daily: Vec<TicketsDaily> = daily_rows
        .into_iter()
        .map(|(date, opened, solved)| TicketsDaily { date, opened, solved })
        .collect();

    // Non-RETIRED only; NULL expiry excluded from all three buckets.
    let cover: (i64, i64, i64) = sqlx::query_as(
        "SELECT COUNT(*) FILTER (WHERE a.warranty_expiry > CURRENT_DATE + 90)::int8, \
                COUNT(*) FILTER (WHERE a.warranty_expiry >= CURRENT_DATE \
                                   AND a.warranty_expiry <= CURRENT_DATE + 90)::int8, \
                COUNT(*) FILTER (WHERE a.warranty_expiry < CURRENT_DATE)::int8 \
         FROM assets a WHERE a.status <> 'RETIRED'",
    )
    .fetch_one(pool)
    .await?;
    let warranty_cover = WarrantyCover {
        covered: cover.0,
        ending_soon: cover.1,
        expired: cover.2,
    };

    let tickets_by_type: Vec<TicketTypeBucket> = sqlx::query_as::<_, (String, i64)>(
        "SELECT t.ticket_type AS key, COUNT(*)::int8 AS count FROM tickets t \
         WHERE t.created_at::date >= CURRENT_DATE - ($1 - 1) \
         GROUP BY t.ticket_type ORDER BY COUNT(*) DESC, t.ticket_type ASC",
    )
    .bind(days)
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(|(key, count)| TicketTypeBucket { key, count })
    .collect();

    let open_by_agent: Vec<OpenByAgent> = sqlx::query_as::<_, (Uuid, String, i64)>(
        "SELECT t.assignee_id AS agent_id, u.name AS name, COUNT(*)::int8 AS count \
         FROM tickets t JOIN users u ON u.id = t.assignee_id \
         WHERE t.status NOT IN ('RESOLVED', 'CLOSED') AND t.assignee_id IS NOT NULL \
         GROUP BY t.assignee_id, u.name \
         ORDER BY COUNT(*) DESC, u.name ASC",
    )
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(|(agent_id, name, count)| OpenByAgent { agent_id, name, count })
    .collect();

    // Active allocations only (revoked_at IS NULL) on active licenses,
    // at cost_per_seat. Grouped per department × currency so amounts in
    // different currencies are never summed together; empty currency
    // (pre-default rows) normalises to INR, matching the column default.
    let software_by_department: Vec<SoftwareByDepartment> =
        sqlx::query_as::<_, (String, String, f64)>(
            "SELECT u.department AS department, \
                    UPPER(COALESCE(NULLIF(TRIM(l.currency), ''), 'INR')) AS currency, \
                    COALESCE(SUM(COALESCE(l.cost_per_seat, 0)), 0)::double precision AS yearly_cost \
             FROM license_allocations a \
             JOIN licenses l ON l.id = a.license_id \
             JOIN users u ON u.id = a.user_id \
             WHERE a.revoked_at IS NULL AND l.active = TRUE \
             GROUP BY u.department, currency \
             ORDER BY yearly_cost DESC, u.department ASC, currency ASC",
        )
        .fetch_all(pool)
        .await?
        .into_iter()
        .map(|(department, currency, yearly_cost)| SoftwareByDepartment {
            department,
            currency: crate::money::normalize_currency(Some(&currency)),
            yearly_cost,
        })
        .collect();

    // Next 12 calendar months from the current month. Devices: non-RETIRED
    // assets whose expected_eol falls in the month at unit_cost (null = 0).
    // Software: active licenses expiring in the month at renewal_cost, or
    // seats_total × cost_per_seat when no renewal_cost is stored.
    let commitments: Vec<Commitment> = sqlx::query_as::<_, (String, f64, f64)>(
        "SELECT to_char(m, 'YYYY-MM') AS month, \
                COALESCE((SELECT SUM(COALESCE(a.unit_cost, 0)) FROM assets a \
                           WHERE a.status <> 'RETIRED' \
                             AND a.expected_eol >= m \
                             AND a.expected_eol < m + INTERVAL '1 month'), 0)::double precision AS devices, \
                COALESCE((SELECT SUM(COALESCE(l.renewal_cost, \
                                    COALESCE(l.cost_per_seat, 0) * l.seats_total)) \
                           FROM licenses l \
                           WHERE l.active = TRUE \
                             AND l.expiry_date >= m \
                             AND l.expiry_date < m + INTERVAL '1 month'), 0)::double precision AS software \
         FROM generate_series(date_trunc('month', CURRENT_DATE), \
                              date_trunc('month', CURRENT_DATE) + INTERVAL '11 months', \
                              INTERVAL '1 month') AS m \
         ORDER BY m ASC",
    )
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(|(month, devices, software)| Commitment {
        total: devices + software,
        month,
        devices,
        software,
        // Documented INR assumption (see struct field) — not a conversion.
        currency: "INR".to_string(),
    })
    .collect();

    Ok(Json(OverviewResponse {
        tickets_daily,
        warranty_cover,
        tickets_by_type,
        open_by_agent,
        software_by_department,
        commitments,
        generated_at: Utc::now(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Timelike;

    const DEFAULT_TEST_DB_URL: &str = "postgres://itms_test:testpw_r4@127.0.0.1:55434/itms_test";

    fn lazy_state() -> AppState {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .connect_lazy("postgres://localhost/itms_unit_test")
            .expect("lazy pool URL must parse");
        AppState {
            pool,
            login_attempts: Default::default(),
            opencode_api_key: None,
        }
    }

    async fn test_pool() -> Option<PgPool> {
        let url =
            std::env::var("TEST_DATABASE_URL").unwrap_or_else(|_| DEFAULT_TEST_DB_URL.to_string());
        match sqlx::postgres::PgPoolOptions::new()
            .max_connections(5)
            .connect(&url)
            .await
        {
            Ok(pool) => {
                sqlx::migrate!("./migrations")
                    .run(&pool)
                    .await
                    .expect("test DB migrations must apply");
                Some(pool)
            }
            Err(e) => {
                eprintln!("insights tests: skipping — no test DB ({e})");
                None
            }
        }
    }

    fn test_state(pool: PgPool) -> AppState {
        AppState {
            pool,
            login_attempts: Default::default(),
            opencode_api_key: None,
        }
    }

    #[test]
    fn plural_and_relative_match_prototype() {
        assert_eq!(plural(1, "seat", "seats"), "1 seat");
        assert_eq!(plural(2, "seat", "seats"), "2 seats");
        assert_eq!(plural(1, "person", "people"), "1 person");
        assert_eq!(plural(3, "person", "people"), "3 people");
        assert_eq!(plural(1, "step", "steps"), "1 step");
        assert_eq!(relative_days(0), "today");
        assert_eq!(relative_days(1), "in 1 day");
        assert_eq!(relative_days(4), "in 4 days");
        assert_eq!(relative_days(-1), "1 day ago");
        assert_eq!(relative_days(-12), "12 days ago");
        // >60 days collapses to months (prototype domain.ts:33).
        assert_eq!(relative_days(61), "in 2 months");
        assert_eq!(crate::money::format_amount(12000.0, true), "12,000");
        assert_eq!(crate::money::format_amount(999.0, true), "999");
        // en-IN grouping (was en-US): 1,23,456 not 123,456.
        assert_eq!(crate::money::format_amount(123456.0, true), "1,23,456");
        assert_eq!(crate::money::format_amount(1234567.0, false), "1,234,567");
        // why-text rendering per licence currency.
        assert_eq!(fmt_money_currency(1200.0, "INR"), "₹1,200");
        assert_eq!(fmt_money_currency(1200.0, ""), "₹1,200");
        assert_eq!(fmt_money_currency(1234567.0, "INR"), "₹12,34,567");
        assert_eq!(fmt_money_currency(1234567.0, "USD"), "$1,234,567");
        assert_eq!(fmt_money_currency(1234567.0, "EUR"), "EUR 12,34,567");
        assert_eq!(fmt_money_currency(96.0, "EUR"), "EUR 96");
        assert_eq!(
            fmt_short(NaiveDate::from_ymd_opt(2026, 12, 24).unwrap()),
            "24 Dec"
        );
        // Day-first, no leading zero (R21/D24): "9 Jan", never "Jan 9".
        assert_eq!(
            fmt_short(NaiveDate::from_ymd_opt(2027, 1, 9).unwrap()),
            "9 Jan"
        );
        assert_eq!(encode_query_value("AST 1/+"), "AST%201%2F%2B");
        assert_eq!(lower_first("Uses SSO"), "uses SSO");
        assert_eq!(lower_first(""), "");
    }

    #[tokio::test]
    async fn overview_invalid_days_is_422() {
        for bad in ["3", "0", "31", "abc", ""] {
            let err = overview(
                State(lazy_state()),
                Query(OverviewParams {
                    days: Some(bad.to_string()),
                }),
            )
            .await
            .unwrap_err();
            assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY, "days={bad:?}");
            assert_eq!(err.message, "days must be one of: 7, 28");
        }
    }

    #[tokio::test]
    async fn overview_window_parse_defaults_to_28() {
        assert_eq!(parse_days(None).unwrap(), 28);
        assert_eq!(parse_days(Some("7")).unwrap(), 7);
        assert_eq!(parse_days(Some("28")).unwrap(), 28);
    }

    /// Shared-window proof (Opus audit #2): a ticket created and solved on
    /// the most recent Saturday lands in BOTH surfaces with the same
    /// totals — overview tickets_daily sums (Dashboard KPI) and Reports
    /// problem-types. Before the fix the daily series was weekday-only,
    /// so the Dashboard read 0/0 while Reports read 1 solved.
    #[tokio::test]
    async fn weekend_ticket_counts_the_same_on_dashboard_and_reports() {
        let Some(pool) = test_pool().await else { return };
        let marker = Uuid::new_v4().simple().to_string();
        let state = test_state(pool.clone());

        // A past Saturday inside the 28d window (at least 2 days back, so
        // other suites' "today" seeds can never land on this row).
        let mut sat = Utc::now().date_naive() - chrono::Duration::days(2);
        while sat.weekday() != chrono::Weekday::Sat {
            sat -= chrono::Duration::days(1);
        }
        let days_ago = (Utc::now().date_naive() - sat).num_days();
        // tickets_ticket_type_check (0026) is a fixed enum, so the
        // Reports side uses a baseline delta on CHANGE (the same
        // convention as insights_today_and_overview_rules / b3).
        let uniq_type = "CHANGE";

        let day_counts = |ov: &OverviewResponse| -> (i64, i64) {
            ov.tickets_daily
                .iter()
                .find(|d| d.date == sat)
                .map(|d| (d.opened, d.solved))
                .unwrap_or((0, 0))
        };
        let type_counts = |rows: &[Vec<serde_json::Value>]| -> (i64, i64) {
            rows.iter()
                .find(|r| r[0].as_str() == Some(uniq_type))
                .map(|r| (r[1].as_i64().unwrap_or(0), r[2].as_i64().unwrap_or(0)))
                .unwrap_or((0, 0))
        };

        let base_ov = overview(
            State(state.clone()),
            Query(OverviewParams { days: Some("28".into()) }),
        )
        .await
        .unwrap()
        .0;
        let base_day = day_counts(&base_ov);
        let base_rep = super::super::reports::report_by_id(
            State(state.clone()),
            axum::extract::Path("problem-types".to_string()),
            Query(super::super::reports::ReportParams { days: Some("28".into()) }),
        )
        .await
        .unwrap()
        .0;
        let base_type = type_counts(&base_rep.rows);

        let agent = mk_user(&pool, &marker, "wkagent", "WK Agent", "AGENT", "IT").await;
        let requester = mk_user(&pool, &marker, "wkreq", "WK Requester", "EMPLOYEE", "IT").await;
        let tid: Uuid = sqlx::query_scalar(
            "INSERT INTO tickets (ticket_number, title, description, requester_id, assignee_id, ticket_type, status, created_at) \
             VALUES ($1, 'wk weekend', 'd', $2, $3, $5, 'RESOLVED', \
                     (CURRENT_DATE - ($4 * INTERVAL '1 day') + INTERVAL '10 hours')) RETURNING id",
        )
        .bind(format!("INC-WK{marker}"))
        .bind(requester)
        .bind(agent)
        .bind(days_ago)
        .bind(uniq_type)
        .fetch_one(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff, created_at) \
             VALUES ($1, 'TICKET_STATUS', 'ticket', $2, $3, \
                     (CURRENT_DATE - ($4 * INTERVAL '1 day') + INTERVAL '11 hours'))",
        )
        .bind(agent)
        .bind(tid)
        .bind(serde_json::json!({"from": "OPEN", "to": "RESOLVED"}))
        .bind(days_ago)
        .execute(&pool)
        .await
        .unwrap();

        let after_ov = overview(
            State(state.clone()),
            Query(OverviewParams { days: Some("28".into()) }),
        )
        .await
        .unwrap()
        .0;
        assert_eq!(after_ov.tickets_daily.len(), 28, "one row per calendar day");
        let after_day = day_counts(&after_ov);
        assert_eq!(
            (after_day.0 - base_day.0, after_day.1 - base_day.1),
            (1, 1),
            "Saturday row: +1 opened, +1 solved (Dashboard derivation)"
        );

        let after_rep = super::super::reports::report_by_id(
            State(state.clone()),
            axum::extract::Path("problem-types".to_string()),
            Query(super::super::reports::ReportParams { days: Some("28".into()) }),
        )
        .await
        .unwrap()
        .0;
        let after_type = type_counts(&after_rep.rows);
        assert_eq!(
            (after_type.0 - base_type.0, after_type.1 - base_type.1),
            (1, 1),
            "Reports bucket: +1 opened, +1 solved — same numbers as the Dashboard"
        );

        sqlx::query("DELETE FROM audit_logs WHERE target_id = $1").bind(tid).execute(&pool).await.unwrap();
        sqlx::query("DELETE FROM tickets WHERE id = $1").bind(tid).execute(&pool).await.unwrap();
    }

    #[test]
    fn sort_scored_puts_none_last() {
        let d = |day: u32| NaiveDate::from_ymd_opt(2026, 12, day);
        let sorted = sort_scored(vec![
            item("none1", "APPS", "none1".to_string(), "w".to_string(), "a", "/x".to_string(), None),
            item("late", "APPS", "late".to_string(), "w".to_string(), "a", "/x".to_string(), d(20)),
            item("early", "APPS", "early".to_string(), "w".to_string(), "a", "/x".to_string(), d(10)),
            item("none2", "APPS", "none2".to_string(), "w".to_string(), "a", "/x".to_string(), None),
            item("mid", "APPS", "mid".to_string(), "w".to_string(), "a", "/x".to_string(), d(15)),
        ]);
        let keys: Vec<&str> = sorted.iter().map(|i| i.key.as_str()).collect();
        assert_eq!(keys, vec!["early", "mid", "late", "none1", "none2"]);
    }

    /// Most recent weekday (Mon–Fri) on or before today — always inside a
    /// 7-day window, so tickets_daily assertions are weekday-safe.
    fn last_weekday() -> NaiveDate {
        let mut d = Utc::now().date_naive();
        while d.weekday().num_days_from_monday() >= 5 {
            d -= chrono::Duration::days(1);
        }
        d
    }

    async fn mk_user(
        pool: &PgPool,
        marker: &str,
        label: &str,
        name: &str,
        role: &str,
        dept: &str,
    ) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ($1, $2, $3, $4, 'test-hash', TRUE) RETURNING id",
        )
        .bind(name)
        .bind(format!("ins-{label}-{marker}@example.com"))
        .bind(role)
        .bind(dept)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    /// One combined DB-backed pass (serial inside the test, like the
    /// dashboard delta tests): baseline overview → seed marker rows for
    /// every today rule + decoys → today assertions → overview assertions
    /// (unique-key exact counts, warranty/commitment deltas vs baseline).
    #[tokio::test]
    async fn insights_today_and_overview_rules() {
        let Some(pool) = test_pool().await else { return };
        let marker = Uuid::new_v4().simple().to_string();
        let state = test_state(pool.clone());
        let weekday = last_weekday();
        let hour = Utc::now().hour();

        // ── baseline overview (warranty/commitment deltas measured from here)
        let baseline = overview(
            State(state.clone()),
            Query(OverviewParams { days: Some("28".into()) }),
        )
        .await
        .unwrap()
        .0;
        let baseline7 = overview(
            State(state.clone()),
            Query(OverviewParams { days: Some("7".into()) }),
        )
        .await
        .unwrap()
        .0;

        // ── users
        let req_name = format!("Ins Req {marker}");
        let requester = mk_user(&pool, &marker, "req", &req_name, "EMPLOYEE", "Ops").await;
        let agent_name = format!("Ins Agent {marker}");
        let agent_dept = format!("INSDEPT{marker}");
        let agent = mk_user(&pool, &marker, "agent", &agent_name, "AGENT", &agent_dept).await;
        let user2 = mk_user(&pool, &marker, "u2", "Ins U2", "EMPLOYEE", "Ops").await;
        let user3 = mk_user(&pool, &marker, "u3", "Ins U3", "EMPLOYEE", "Ops").await;

        // ── tickets: overdue fires (any priority), HIGH due-today fires,
        // unique-type pair created on `weekday` assigned to the agent.
        let overdue_title = format!("Overdue ticket {marker}");
        sqlx::query(
            "INSERT INTO tickets (ticket_number, title, description, requester_id, status, priority, sla_due_at) \
             VALUES ($1, $2, 'd', $3, 'OPEN', 'MEDIUM', NOW() - INTERVAL '1 hour')",
        )
        .bind(format!("INCINS{marker}O"))
        .bind(&overdue_title)
        .bind(requester)
        .execute(&pool)
        .await
        .unwrap();
        let due_today_title = format!("Due today ticket {marker}");
        if hour < 22 {
            sqlx::query(
                "INSERT INTO tickets (ticket_number, title, description, requester_id, status, priority, sla_due_at) \
                 VALUES ($1, $2, 'd', $3, 'OPEN', 'HIGH', (date_trunc('day', NOW()) + INTERVAL '23 hours'))",
            )
            .bind(format!("INCINS{marker}D"))
            .bind(&due_today_title)
            .bind(requester)
            .execute(&pool)
            .await
            .unwrap();
        }
        // Decoys: resolved-but-overdue, HIGH due tomorrow, MEDIUM due in 2d.
        for (suffix, title, status, priority, sla) in [
            ("R", format!("Resolved decoy {marker}"), "RESOLVED", "HIGH", "NOW() - INTERVAL '1 hour'"),
            ("T", format!("Tomorrow decoy {marker}"), "OPEN", "HIGH", "NOW() + INTERVAL '1 day'"),
            ("F", format!("Future decoy {marker}"), "OPEN", "MEDIUM", "NOW() + INTERVAL '2 days'"),
        ] {
            sqlx::query(&format!(
                "INSERT INTO tickets (ticket_number, title, description, requester_id, status, priority, sla_due_at) \
                 VALUES ($1, $2, 'd', $3, '{status}', '{priority}', {sla})"
            ))
            .bind(format!("INCINS{marker}{suffix}"))
            .bind(&title)
            .bind(requester)
            .execute(&pool)
            .await
            .unwrap();
        }
        // tickets_ticket_type_check (0026) limits types to a fixed enum,
        // so the by-type assertion uses a baseline delta on CHANGE
        // instead of a unique-type key.
        let uniq_type = "CHANGE";
        let base_type_count = baseline
            .tickets_by_type
            .iter()
            .find(|b| b.key == uniq_type)
            .map(|b| b.count)
            .unwrap_or(0);
        let mut daily_ticket: Uuid = Uuid::nil();
        for i in 0..2 {
            let tid: Uuid = sqlx::query_scalar(
                "INSERT INTO tickets (ticket_number, title, description, requester_id, assignee_id, ticket_type, status, created_at) \
                 VALUES ($1, $2, 'd', $3, $4, $5, 'OPEN', ($6::date + INTERVAL '10 hours')) RETURNING id",
            )
            .bind(format!("INCINS{marker}U{i}"))
            .bind(format!("Uniq type ticket {marker} {i}"))
            .bind(requester)
            .bind(agent)
            .bind(uniq_type)
            .bind(weekday)
            .fetch_one(&pool)
            .await
            .unwrap();
            if i == 0 {
                daily_ticket = tid;
            }
        }
        // RESOLVED then CLOSED on the same weekday: velocity derivation
        // (and therefore insights `solved`) counts exactly one.
        for (from, to, hour) in [("OPEN", "RESOLVED", 11), ("RESOLVED", "CLOSED", 12)] {
            sqlx::query(
                "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff, created_at) \
                 VALUES ($1, 'TICKET_STATUS', 'ticket', $2, $3, ($4::date + ($5 || ' hours')::interval))",
            )
            .bind(agent)
            .bind(daily_ticket)
            .bind(serde_json::json!({"from": from, "to": to}))
            .bind(weekday)
            .bind(hour.to_string())
            .execute(&pool)
            .await
            .unwrap();
        }

        // ── onboarding: leaver ≤3d with steps fires; far leaver, done
        // leaver and joiner are PEOPLE decoys (joiner still upcoming).
        let leaver_name = format!("Leaver Fire {marker}");
        let leaver_id: Uuid = sqlx::query_scalar(
            "INSERT INTO onboarding_events (event_type, person_name, person_email, start_date) \
             VALUES ('OFFBOARDING', $1, $2, CURRENT_DATE + 2) RETURNING id",
        )
        .bind(&leaver_name)
        .bind(format!("leaver-fire-{marker}@example.com"))
        .fetch_one(&pool)
        .await
        .unwrap();
        for (title, status) in [
            ("step a", "PENDING"),
            ("step b", "PENDING"),
            ("step c", "DONE"),
        ] {
            sqlx::query(
                "INSERT INTO onboarding_tasks (event_id, title, category, status) VALUES ($1, $2, 'OTHER', $3)",
            )
            .bind(leaver_id)
            .bind(format!("{title} {marker}"))
            .bind(status)
            .execute(&pool)
            .await
            .unwrap();
        }
        let far_leaver: Uuid = sqlx::query_scalar(
            "INSERT INTO onboarding_events (event_type, person_name, person_email, start_date) \
             VALUES ('OFFBOARDING', $1, $2, CURRENT_DATE + 10) RETURNING id",
        )
        .bind(format!("Leaver Far {marker}"))
        .bind(format!("leaver-far-{marker}@example.com"))
        .fetch_one(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO onboarding_tasks (event_id, title, category, status) VALUES ($1, 'far step', 'OTHER', 'PENDING')")
            .bind(far_leaver)
            .execute(&pool)
            .await
            .unwrap();
        let done_leaver: Uuid = sqlx::query_scalar(
            "INSERT INTO onboarding_events (event_type, person_name, person_email, start_date) \
             VALUES ('OFFBOARDING', $1, $2, CURRENT_DATE + 1) RETURNING id",
        )
        .bind(format!("Leaver Done {marker}"))
        .bind(format!("leaver-done-{marker}@example.com"))
        .fetch_one(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO onboarding_tasks (event_id, title, category, status) VALUES ($1, 'done step', 'OTHER', 'DONE')")
            .bind(done_leaver)
            .execute(&pool)
            .await
            .unwrap();
        let joiner_name = format!("Joiner Soon {marker}");
        let joiner_id: Uuid = sqlx::query_scalar(
            "INSERT INTO onboarding_events (event_type, person_name, person_email, start_date) \
             VALUES ('ONBOARDING', $1, $2, CURRENT_DATE + 5) RETURNING id",
        )
        .bind(&joiner_name)
        .bind(format!("joiner-{marker}@example.com"))
        .fetch_one(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO onboarding_tasks (event_id, title, category, status) VALUES ($1, 'join step', 'OTHER', 'PENDING')")
            .bind(joiner_id)
            .execute(&pool)
            .await
            .unwrap();

        // ── licenses: over-limit, trim (assigned basis), trim (unused
        // basis), trim (mixed evidence → assigned), trim (free-only →
        // unused), far-expiry decoy, department-cost license, inactive
        // department decoy, commitment license (expiry in month+2,
        // renewal_cost set).
        let over_id: Uuid = sqlx::query_scalar(
            "INSERT INTO licenses (name, seats_total, cost_per_seat, expiry_date) \
             VALUES ($1, 1, 100, CURRENT_DATE + 200) RETURNING id",
        )
        .bind(format!("OverLic {marker}"))
        .fetch_one(&pool)
        .await
        .unwrap();
        for u in [user2, user3] {
            sqlx::query("INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)")
                .bind(over_id)
                .bind(u)
                .execute(&pool)
                .await
                .unwrap();
        }
        let trim_id: Uuid = sqlx::query_scalar(
            "INSERT INTO licenses (name, seats_total, cost_per_seat, expiry_date) \
             VALUES ($1, 3, 10, CURRENT_DATE + 10) RETURNING id",
        )
        .bind(format!("TrimLic {marker}"))
        .fetch_one(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO license_allocations (license_id, user_id, assigned_at) \
             VALUES ($1, $2, NOW() - INTERVAL '61 days')",
        )
        .bind(trim_id)
        .bind(user2)
        .execute(&pool)
        .await
        .unwrap();
        let unused_id: Uuid = sqlx::query_scalar(
            "INSERT INTO licenses (name, seats_total, cost_per_seat, expiry_date) \
             VALUES ($1, 2, 50, CURRENT_DATE + 20) RETURNING id",
        )
        .bind(format!("UnusedLic {marker}"))
        .fetch_one(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO license_allocations (license_id, user_id, assigned_at, last_used_at) \
             VALUES ($1, $2, NOW() - INTERVAL '90 days', NOW() - INTERVAL '61 days')",
        )
        .bind(unused_id)
        .bind(user3)
        .execute(&pool)
        .await
        .unwrap();
        // MixedLic: 2 inactive seats, only 1 with last_used_at evidence
        // (inactive=2, inactive_unused=1) → basis must be "assigned".
        let mixed_id: Uuid = sqlx::query_scalar(
            "INSERT INTO licenses (name, seats_total, cost_per_seat, expiry_date) \
             VALUES ($1, 4, 10, CURRENT_DATE + 12) RETURNING id",
        )
        .bind(format!("MixedLic {marker}"))
        .fetch_one(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO license_allocations (license_id, user_id, assigned_at) \
             VALUES ($1, $2, NOW() - INTERVAL '61 days')",
        )
        .bind(mixed_id)
        .bind(user2)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO license_allocations (license_id, user_id, assigned_at, last_used_at) \
             VALUES ($1, $2, NOW() - INTERVAL '90 days', NOW() - INTERVAL '61 days')",
        )
        .bind(mixed_id)
        .bind(user3)
        .execute(&pool)
        .await
        .unwrap();
        // FreeOnlyLic: no allocations at all (inactive=0,
        // inactive_unused=0) → basis "unused", saving is free seats only.
        sqlx::query_scalar::<_, Uuid>(
            "INSERT INTO licenses (name, seats_total, cost_per_seat, expiry_date) \
             VALUES ($1, 3, 20, CURRENT_DATE + 15) RETURNING id",
        )
        .bind(format!("FreeOnlyLic {marker}"))
        .fetch_one(&pool)
        .await
        .unwrap();
        // FarLic carries no cost_per_seat: outside the 30d trim window it
        // must fire nothing, and a NULL cost keeps it out of the
        // commitments delta when +40d lands in the month+2 bucket.
        sqlx::query_scalar::<_, Uuid>(
            "INSERT INTO licenses (name, seats_total, expiry_date) \
             VALUES ($1, 5, CURRENT_DATE + 40) RETURNING id",
        )
        .bind(format!("FarLic {marker}"))
        .fetch_one(&pool)
        .await
        .unwrap();
        let dept_lic: Uuid = sqlx::query_scalar(
            "INSERT INTO licenses (name, seats_total, cost_per_seat, expiry_date) \
             VALUES ($1, 5, 100, CURRENT_DATE + 200) RETURNING id",
        )
        .bind(format!("DeptLic {marker}"))
        .fetch_one(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)")
            .bind(dept_lic)
            .bind(agent)
            .execute(&pool)
            .await
            .unwrap();
        // Second currency on the same fresh department: a 250-cost USD
        // seat must land in its own software_by_department row — never
        // summed into the INR 100 row (would read 350 before the fix).
        let dept_usd_lic: Uuid = sqlx::query_scalar(
            "INSERT INTO licenses (name, seats_total, cost_per_seat, currency, expiry_date) \
             VALUES ($1, 5, 250, 'USD', CURRENT_DATE + 200) RETURNING id",
        )
        .bind(format!("DeptUsdLic {marker}"))
        .fetch_one(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)")
            .bind(dept_usd_lic)
            .bind(agent)
            .execute(&pool)
            .await
            .unwrap();
        // Inactive decoy for software_by_department: a 777-cost seat on
        // the same fresh department must NOT count toward yearly_cost.
        let inactive_dept_lic: Uuid = sqlx::query_scalar(
            "INSERT INTO licenses (name, seats_total, cost_per_seat, expiry_date, active) \
             VALUES ($1, 5, 777, CURRENT_DATE + 200, FALSE) RETURNING id",
        )
        .bind(format!("InactiveDeptLic {marker}"))
        .fetch_one(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)")
            .bind(inactive_dept_lic)
            .bind(agent)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query_scalar::<_, Uuid>(
            "INSERT INTO licenses (name, seats_total, cost_per_seat, expiry_date, renewal_cost) \
             VALUES ($1, 4, 10, date_trunc('month', CURRENT_DATE) + INTERVAL '2 months' + INTERVAL '14 days', 7000) RETURNING id",
        )
        .bind(format!("CommitLic {marker}"))
        .fetch_one(&pool)
        .await
        .unwrap();

        // ── assets: warranty fire (+14d), decoys (+15d, RETIRED, expired,
        // covered, null-expiry), commitment device (eol month+2, cost 5000).
        let mut asset_tags: Vec<String> = Vec::new();
        let seed_asset = |suffix: &'static str,
                          name: String,
                          status: &'static str,
                          warranty: &'static str,
                          assigned: Option<Uuid>,
                          extra_cols: &'static str,
                          extra_vals: &'static str,
                          marker: String| {
            move |pool: PgPool| async move {
                let tag = format!("ASTINS{marker}{suffix}");
                let serial = format!("SNINS{marker}{suffix}");
                let sql = format!(
                    "INSERT INTO assets (asset_tag, name, category, serial_number, status, assigned_to_user_id, warranty_expiry{extra_cols}) \
                     VALUES ($1, $2, 'LAPTOP', $3, '{status}', $4, {warranty}{extra_vals}) RETURNING id"
                );
                let id: Uuid = sqlx::query_scalar(&sql)
                    .bind(&tag)
                    .bind(&name)
                    .bind(&serial)
                    .bind(assigned)
                    .fetch_one(&pool)
                    .await
                    .unwrap();
                (tag, id)
            }
        };
        let (fire_tag, _) = seed_asset(
            "F",
            format!("WarFire {marker}"),
            "ASSIGNED",
            "CURRENT_DATE + 14",
            Some(agent),
            "",
            "",
            marker.clone(),
        )(pool.clone())
        .await;
        asset_tags.push(fire_tag.clone());
        for (suffix, name, status, warranty) in [
            ("W", format!("WarFar {marker}"), "IN_STOCK", "CURRENT_DATE + 15"),
            ("R", format!("WarRetired {marker}"), "RETIRED", "CURRENT_DATE + 3"),
            ("E", format!("WarExpired {marker}"), "IN_STOCK", "CURRENT_DATE - 5"),
            ("C", format!("WarCovered {marker}"), "IN_STOCK", "CURRENT_DATE + 100"),
            ("N", format!("WarNull {marker}"), "IN_STOCK", "NULL"),
        ] {
            let (tag, _) = seed_asset(suffix, name, status, warranty, None, "", "", marker.clone())(pool.clone()).await;
            asset_tags.push(tag);
        }
        let (commit_tag, _) = seed_asset(
            "M",
            format!("CommitDev {marker}"),
            "IN_STOCK",
            "NULL",
            None,
            ", unit_cost, expected_eol",
            ", 5000, date_trunc('month', CURRENT_DATE) + INTERVAL '2 months' + INTERVAL '14 days'",
            marker.clone(),
        )(pool.clone())
        .await;
        asset_tags.push(commit_tag);

        // ── apps: NEW+HIGH fires; NEW+MEDIUM and APPROVED+HIGH decoys.
        for (name, risk, status, users) in [
            (format!("FireApp {marker}"), "HIGH", "NEW", 7),
            (format!("MedApp {marker}"), "MEDIUM", "NEW", 3),
            (format!("OkApp {marker}"), "HIGH", "APPROVED", 9),
        ] {
            sqlx::query(
                "INSERT INTO discovered_apps (name, users_count, risk_note, risk, status) \
                 VALUES ($1, $2, 'Stores client data', $3, $4)",
            )
            .bind(&name)
            .bind(users)
            .bind(risk)
            .bind(status)
            .execute(&pool)
            .await
            .unwrap();
        }

        // ══ /today ══
        let resp = today(State(state.clone())).await.unwrap().0;
        fn find<'a>(needle: &str, resp: &'a TodayResponse) -> Option<&'a TodayItem> {
            resp.items.iter().find(|i| i.title.contains(needle))
        }
        fn pos(needle: &str, resp: &TodayResponse) -> Option<usize> {
            resp.items.iter().position(|i| i.title.contains(needle))
        }

        // PEOPLE
        let p = find(&format!("Finish offboarding {leaver_name}"), &resp)
            .expect("leaver item fires");
        assert!(p.title.contains(&leaver_name), "title: {}", p.title);
        assert_eq!(p.topic, "PEOPLE");
        assert!(p.why.contains("2 steps left"), "why: {}", p.why);
        assert_eq!(p.action, "Open checklist");
        assert!(p.link.contains("tab=OFFBOARDING"), "link: {}", p.link);
        assert_eq!(p.key, leaver_id.to_string());
        assert!(find(&format!("Leaver Far {marker}"), &resp).is_none(), "far leaver must not fire");
        assert!(find(&format!("Leaver Done {marker}"), &resp).is_none(), "all-done leaver must not fire");
        assert!(find(&format!("Joiner Soon {marker}"), &resp).is_none(), "joiner is not a PEOPLE item");

        // TICKETS
        let t = find(&overdue_title, &resp).expect("overdue ticket fires");
        assert_eq!(t.topic, "TICKETS");
        assert_eq!(t.why, format!("{req_name}, reply overdue"));
        assert_eq!(t.action, "Reply");
        assert!(t.link.starts_with("/tickets?open="), "link: {}", t.link);
        if hour < 22 {
            let dt = find(&due_today_title, &resp).expect("HIGH due-today fires");
            assert_eq!(dt.why, format!("{req_name}, due today"));
        }
        for decoy in ["Resolved decoy", "Tomorrow decoy", "Future decoy"] {
            assert!(
                find(&format!("{decoy} {marker}"), &resp).is_none(),
                "{decoy} must not fire"
            );
        }

        // LICENSES
        let over = find(&format!("OverLic {marker} is 1 seat over"), &resp)
            .expect("over-limit fires");
        assert!(over.title.starts_with("OverLic"), "title: {}", over.title);
        assert_eq!(over.why, "2 people assigned to 1 paid seats");
        assert_eq!(
            over.savings_currency, None,
            "non-trim items carry no savings_currency"
        );
        assert_eq!(over.action, "Fix seats");
        let trim = find("Trim TrimLic", &resp).expect("trim (assigned) fires");
        assert_eq!(trim.savings, Some(30.0), "free 2 + inactive 1, ×10");
        assert_eq!(trim.savings_currency.as_deref(), Some("INR"));
        assert!(
            trim.why.contains("₹30 a year"),
            "why renders ₹ en-IN: {}",
            trim.why
        );
        assert_eq!(trim.savings_basis.as_deref(), Some("assigned"));
        assert!(
            trim.why.contains("assigned over 60 days ago") && !trim.why.contains("unused"),
            "honest wording: {}",
            trim.why
        );
        let unused = find("Trim UnusedLic", &resp).expect("trim (unused) fires");
        assert_eq!(unused.savings, Some(100.0), "free 1 + inactive 1, ×50");
        assert_eq!(unused.savings_basis.as_deref(), Some("unused"));
        assert!(unused.why.contains("unused seats"), "why: {}", unused.why);
        // MixedLic: inactive=2 but only 1 seat has last_used_at evidence,
        // while the saving counts both — basis must be "assigned" and the
        // copy must not claim "unused".
        let mixed = find("Trim MixedLic", &resp).expect("trim (mixed) fires");
        assert_eq!(mixed.savings, Some(40.0), "free 2 + inactive 2, ×10");
        assert_eq!(mixed.savings_basis.as_deref(), Some("assigned"));
        assert!(
            mixed.why.contains("assigned over 60 days ago") && !mixed.why.contains("unused"),
            "honest wording for mixed license: {}",
            mixed.why
        );
        // FreeOnlyLic: no allocations (inactive=0, inactive_unused=0) —
        // basis is vacuously "unused" and the copy must not talk about
        // seats assigned over 60 days ago.
        let free_only = find("Trim FreeOnlyLic", &resp).expect("trim (free-only) fires");
        assert_eq!(free_only.savings, Some(60.0), "free 3 + inactive 0, ×20");
        assert_eq!(free_only.savings_basis.as_deref(), Some("unused"));
        assert!(
            free_only.why.contains("unused seats")
                && !free_only.why.contains("assigned over 60 days ago"),
            "honest wording for free-only license: {}",
            free_only.why
        );
        assert!(find(&format!("FarLic {marker}"), &resp).is_none(), "renewal >30d must not fire");
        // Top-level is all-or-any: TrimLic and MixedLic are "assigned",
        // so the top-level basis is "assigned" despite the unused items.
        assert_eq!(
            resp.savings_basis, "assigned",
            "any assigned trim item downgrades the top-level basis"
        );

        // ── top-level basis staging (marker licenses only) ──
        // Delete the assigned-basis marker licenses (allocations cascade
        // with the license): every remaining marker trim item is
        // "unused", so the top-level basis flips to "unused". (Assumes
        // no other assigned-basis trim rows in this test DB, as the
        // previous top-level assertion did.)
        sqlx::query("DELETE FROM licenses WHERE name IN ($1, $2)")
            .bind(format!("TrimLic {marker}"))
            .bind(format!("MixedLic {marker}"))
            .execute(&pool)
            .await
            .unwrap();
        let staged = today(State(state.clone())).await.unwrap().0;
        assert!(find("Trim UnusedLic", &staged).is_some(), "unused item survives staging");
        assert!(find("Trim FreeOnlyLic", &staged).is_some(), "free-only item survives staging");
        assert_eq!(staged.savings_basis, "unused", "all trim items unused -> unused");
        // Drop the free-only item and flip UnusedLic to assigned_at-only
        // evidence: now every marker trim item is "assigned".
        sqlx::query("DELETE FROM licenses WHERE name = $1")
            .bind(format!("FreeOnlyLic {marker}"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("UPDATE license_allocations SET last_used_at = NULL WHERE license_id = $1")
            .bind(unused_id)
            .execute(&pool)
            .await
            .unwrap();
        let staged = today(State(state.clone())).await.unwrap().0;
        let flipped = find("Trim UnusedLic", &staged).expect("flipped item still fires");
        assert_eq!(flipped.savings_basis.as_deref(), Some("assigned"));
        assert_eq!(staged.savings_basis, "assigned", "all trim items assigned -> assigned");

        // WARRANTY
        let w = find(&format!("WarFire {marker} loses cover in 14 days"), &resp)
            .expect("warranty fires");
        assert!(w.title.starts_with("WarFire"), "title: {}", w.title);
        assert!(w.why.contains(&fire_tag), "why: {}", w.why);
        assert!(w.why.contains(&agent_name), "why names owner: {}", w.why);
        assert_eq!(w.action, "Extend or replace");
        assert!(
            w.link.starts_with("/assets?search=") && w.link.contains(&fire_tag),
            "link: {}",
            w.link
        );
        for decoy in ["WarFar", "WarRetired"] {
            assert!(find(&format!("{decoy} {marker}"), &resp).is_none(), "{decoy} must not fire");
        }

        // APPS
        let a = find(&format!("Decide on FireApp {marker}"), &resp)
            .expect("HIGH NEW app fires");
        assert_eq!(a.why, "7 people using it, stores client data");
        assert_eq!(a.action, "Review app");
        assert!(find(&format!("MedApp {marker}"), &resp).is_none(), "MEDIUM must not fire");
        assert!(find(&format!("OkApp {marker}"), &resp).is_none(), "APPROVED must not fire");

        // Topic order PEOPLE < TICKETS < LICENSES < WARRANTY < APPS.
        let order = [
            pos("Finish offboarding", &resp),
            pos(&overdue_title, &resp),
            pos("is 1 seat over", &resp),
            pos("loses cover", &resp),
            pos("Decide on FireApp", &resp),
        ];
        assert!(order.iter().all(|o| o.is_some()), "all topics present: {order:?}");
        let order: Vec<usize> = order.into_iter().map(|o| o.unwrap()).collect();
        assert!(
            order.windows(2).all(|w| w[0] < w[1]),
            "deterministic topic order violated: {order:?}"
        );

        // Upcoming: joiner, renewal, warranty inside 14d; far license out.
        fn up<'a>(needle: &str, kind: &str, resp: &'a TodayResponse) -> Option<&'a UpcomingItem> {
            resp.upcoming
                .iter()
                .find(|u| u.kind == kind && u.text.contains(needle))
        }
        let j = up(&joiner_name, "ONBOARDING", &resp).expect("joiner upcoming");
        assert_eq!(j.text, format!("{joiner_name} starts"));
        assert!(j.link.contains("tab=ONBOARDING"), "link: {}", j.link);
        assert!(up("TrimLic", "RENEWAL", &resp).is_some(), "renewal upcoming");
        assert!(up("WarFire", "WARRANTY", &resp).is_some(), "warranty upcoming");
        assert!(up(&format!("FarLic {marker}"), "RENEWAL", &resp).is_none(), "far renewal not upcoming");
        assert!(
            resp.upcoming.windows(2).all(|w| w[0].date <= w[1].date),
            "upcoming sorted by date"
        );

        // ══ /overview ══
        let ov = overview(
            State(state.clone()),
            Query(OverviewParams { days: Some("28".into()) }),
        )
        .await
        .unwrap()
        .0;
        // Every calendar day in the window, weekends included — the
        // shared window definition with Reports (a weekend ticket must
        // land in tickets_daily exactly as it lands in problem-types).
        let today_d = Utc::now().date_naive();
        assert_eq!(ov.tickets_daily.len(), 28, "one row per calendar day in 28d window");
        assert!(
            ov.tickets_daily.iter().any(|d| d.date.weekday().num_days_from_monday() >= 5),
            "weekend rows present"
        );
        let day_row = ov
            .tickets_daily
            .iter()
            .find(|d| d.date == weekday)
            .expect("weekday row present");
        let base_row = baseline
            .tickets_daily
            .iter()
            .find(|d| d.date == weekday)
            .expect("baseline weekday row");
        // Tickets seeded with created_at = now (overdue, due-today, three
        // decoys) also land on `weekday` when today itself is a weekday;
        // the uniq pair sits on `weekday` unconditionally.
        let created_today_seeds = if weekday == today_d { 4 } else { 0 };
        let expected_opened_delta = 2
            + created_today_seeds
            + if weekday == today_d && hour < 22 { 1 } else { 0 };
        assert_eq!(
            day_row.opened - base_row.opened,
            expected_opened_delta,
            "uniq pair on weekday (+ today's other seeds when weekday == today)"
        );
        assert_eq!(day_row.solved - base_row.solved, 1, "RESOLVED→CLOSED counts once");

        let by_type = ov
            .tickets_by_type
            .iter()
            .find(|b| b.key == uniq_type)
            .expect("CHANGE bucket");
        assert_eq!(by_type.count - base_type_count, 2);
        let ov7 = overview(
            State(state.clone()),
            Query(OverviewParams { days: Some("7".into()) }),
        )
        .await
        .unwrap()
        .0;
        let base7_type_count = baseline7
            .tickets_by_type
            .iter()
            .find(|b| b.key == uniq_type)
            .map(|b| b.count)
            .unwrap_or(0);
        assert_eq!(
            ov7.tickets_by_type
                .iter()
                .find(|b| b.key == uniq_type)
                .map(|b| b.count)
                .unwrap_or(0)
                - base7_type_count,
            2,
            "7d window still contains last weekday"
        );
        // Default days = 28.
        let ov_default = overview(State(state.clone()), Query(OverviewParams { days: None }))
            .await
            .unwrap()
            .0;
        assert_eq!(ov_default.tickets_daily.len(), ov.tickets_daily.len());

        // open_by_agent: exactly the two seeded tickets for the fresh agent.
        let mine = ov
            .open_by_agent
            .iter()
            .find(|a| a.agent_id == agent)
            .expect("agent bucket");
        assert_eq!(mine.count, 2);
        assert_eq!(mine.name, agent_name);

        // software_by_department: fresh department, one active 100-cost
        // INR seat and one active 250-cost USD seat — per-currency rows,
        // never a cross-currency 350 sum. The inactive 777-cost license
        // on the same department must be excluded (l.active filter).
        let dept_rows: Vec<&SoftwareByDepartment> = ov
            .software_by_department
            .iter()
            .filter(|d| d.department == agent_dept)
            .collect();
        assert_eq!(dept_rows.len(), 2, "one row per currency: {dept_rows:?}");
        let dept_inr = dept_rows
            .iter()
            .find(|d| d.currency == "INR")
            .expect("INR department bucket");
        assert_eq!(dept_inr.yearly_cost, 100.0);
        let dept_usd = dept_rows
            .iter()
            .find(|d| d.currency == "USD")
            .expect("USD department bucket");
        assert_eq!(dept_usd.yearly_cost, 250.0);
        assert!(
            dept_rows.iter().all(|d| d.yearly_cost != 350.0),
            "no cross-currency sum: {dept_rows:?}"
        );
        assert!(
            ov.commitments.iter().all(|c| c.currency == "INR"),
            "commitments carry the documented INR assumption"
        );

        // warranty_cover deltas: +1 covered (+100d), +2 ending soon
        // (+14d fire, +15d decoy), +1 expired (-5d); RETIRED and NULL
        // seeds move nothing (null excluded from every bucket).
        assert_eq!(ov.warranty_cover.covered - baseline.warranty_cover.covered, 1);
        assert_eq!(
            ov.warranty_cover.ending_soon - baseline.warranty_cover.ending_soon,
            2
        );
        assert_eq!(ov.warranty_cover.expired - baseline.warranty_cover.expired, 1);

        // commitments: 12 months from current month; month+2 gains the
        // 5000 device and the 7000 renewal_cost license.
        assert_eq!(ov.commitments.len(), 12);
        let first = today_d.format("%Y-%m").to_string();
        assert_eq!(ov.commitments[0].month, first);
        // Derive the expected month from the same SQL expression the
        // seeds use (month+2 + 14d can spill into month+3).
        let target_month: String = sqlx::query_scalar(
            "SELECT to_char(date_trunc('month', CURRENT_DATE) + INTERVAL '2 months' + INTERVAL '14 days', 'YYYY-MM')",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let entry = ov
            .commitments
            .iter()
            .find(|c| c.month == target_month)
            .expect("commitment month present");
        let base_entry = baseline
            .commitments
            .iter()
            .find(|c| c.month == target_month)
            .unwrap();
        assert_eq!(entry.devices - base_entry.devices, 5000.0, "device at unit_cost");
        assert_eq!(entry.software - base_entry.software, 7000.0, "renewal_cost wins");
        assert!(
            ov.commitments.iter().all(|c| (c.total - (c.devices + c.software)).abs() < 0.001),
            "total = devices + software"
        );

        // ── cleanup (marker-scoped)
        sqlx::query("DELETE FROM audit_logs WHERE target_id IN (SELECT id FROM tickets WHERE ticket_number LIKE $1)")
            .bind(format!("%{marker}%"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM tickets WHERE ticket_number LIKE $1")
            .bind(format!("%{marker}%"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM onboarding_events WHERE person_email LIKE $1")
            .bind(format!("%{marker}%"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM licenses WHERE name LIKE $1")
            .bind(format!("%{marker}%"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM assets WHERE asset_tag = ANY($1)")
            .bind(&asset_tags)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM discovered_apps WHERE name LIKE $1")
            .bind(format!("%{marker}%"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("%ins-%-{marker}@example.com"))
            .execute(&pool)
            .await
            .unwrap();
    }

    /// Router gates through the real api_router: unauth 401 on both
    /// endpoints, employee 403 on both, staff (AGENT) 200 on both.
    #[tokio::test]
    async fn router_gates_401_403_200() {
        let Some(pool) = test_pool().await else { return };
        let marker = Uuid::new_v4().simple().to_string();
        let state = test_state(pool.clone());
        let mk_session_user = |label: &str, role: &str| {
            let label = label.to_string();
            let role = role.to_string();
            let pool = pool.clone();
            let marker = marker.clone();
            async move {
                let uid: Uuid = sqlx::query_scalar(
                    "INSERT INTO users (name, email, role, department, password_hash, active) \
                     VALUES ($1, $2, $3, 'IT', 'test-hash', TRUE) RETURNING id",
                )
                .bind(format!("insgate-{label}-{marker}"))
                .bind(format!("insgate-{label}-{marker}@example.com"))
                .bind(role)
                .fetch_one(&pool)
                .await
                .unwrap();
                let token = format!("insgate-{label}-{marker}-{}", Uuid::new_v4().simple());
                sqlx::query(
                    "INSERT INTO sessions (user_id, token_hash, expires_at) \
                     VALUES ($1, $2, NOW() + INTERVAL '1 hour')",
                )
                .bind(uid)
                .bind(crate::auth::hash_token(&token))
                .execute(&pool)
                .await
                .unwrap();
                token
            }
        };
        let emp_token = mk_session_user("emp", "EMPLOYEE").await;
        let agent_token = mk_session_user("agent", "AGENT").await;

        let app = crate::routes::api_router(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            axum::serve(listener, app.with_state(state).into_make_service())
                .await
                .unwrap();
        });
        let client = reqwest::Client::new();
        for path in ["/insights/today", "/insights/overview"] {
            let res = client.get(format!("{base}{path}")).send().await.unwrap();
            assert_eq!(res.status(), reqwest::StatusCode::UNAUTHORIZED, "unauth {path}");
            let res = client
                .get(format!("{base}{path}"))
                .bearer_auth(&emp_token)
                .send()
                .await
                .unwrap();
            assert_eq!(res.status(), reqwest::StatusCode::FORBIDDEN, "employee {path}");
            let res = client
                .get(format!("{base}{path}"))
                .bearer_auth(&agent_token)
                .send()
                .await
                .unwrap();
            assert_eq!(res.status(), reqwest::StatusCode::OK, "staff {path}");
        }
        server.abort();
        sqlx::query("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)")
            .bind(format!("%{marker}@example.com"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("%{marker}@example.com"))
            .execute(&pool)
            .await
            .unwrap();
    }
}
