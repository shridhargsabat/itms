// #49: repeat-incident detection (problem-lite). Groups tickets by normalized
// title + asset to surface recurring issues. NO problem records — report only.
use axum::{
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    routing::get,
    Json, Router,
};
use chrono::{NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{FromRow, PgPool, QueryBuilder};
use uuid::Uuid;

use super::AppError;
use crate::db::AppState;

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct RepeatIncident {
    title: String,
    ticket_type: String,
    count: i64,
    last_at: chrono::DateTime<Utc>,
    asset_tag: Option<String>,
    asset_id: Option<Uuid>,
    ticket_numbers: Vec<String>,
}

#[derive(Deserialize)]
pub struct RepeatParams {
    days: Option<i64>,
    min_count: Option<i64>,
    ticket_type: Option<String>,
}

/// GET /reports/repeat-incidents?days=90&min_count=2&ticket_type=
/// Groups OPEN+CLOSED tickets by lower(trim(title)) + asset; surfaces the
/// top recurring patterns (P2, problem-lite).
pub async fn repeat_incidents(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Extension(role): Extension<String>,
    Query(params): Query<RepeatParams>,
) -> Result<Json<Vec<RepeatIncident>>, AppError> {
    let days = params.days.unwrap_or(90).clamp(7, 730);
    let min_count = params.min_count.unwrap_or(2).clamp(2, 50);
    let mut qb = QueryBuilder::new(
        "SELECT lower(btrim(title)) AS title, mode() WITHIN GROUP (ORDER BY t.ticket_type) AS ticket_type, \
         COUNT(*) AS count, MAX(t.created_at) AS last_at, a.asset_tag, t.asset_id, \
         ARRAY_AGG(t.ticket_number ORDER BY t.created_at DESC) AS ticket_numbers \
         FROM tickets t LEFT JOIN assets a ON a.id = t.asset_id",
    );
    qb.push(" WHERE t.created_at >= NOW() - make_interval(days => ")
        .push_bind(days as i32)
        .push(")")
        .push(" AND btrim(title) <> ''");
    if let Some(tt) = params.ticket_type.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != "ALL") {
        // TBE-34: normalize like the ticket list (was case-sensitive exact).
        let normalized = super::tickets::normalize_ticket_type(Some(tt));
        if normalized == "SERVICE_REQUEST" {
            // Match historical 'REQUEST' rows too.
            qb.push(" AND t.ticket_type IN ('SERVICE_REQUEST', 'REQUEST')");
        } else {
            qb.push(" AND t.ticket_type = ").push_bind(normalized);
        }
    }
    // R4-BE-02 (#316): non-staff only aggregate over tickets visible to them
    // (same predicate as the ticket list, incl. mentioned — #315), so other
    // users' titles/numbers never leak through shared-title groups. Staff see
    // all rows. Aggregates are recomputed over the scoped rows by GROUP BY.
    if !super::auth::is_staff_role(&role) {
        qb.push(" AND ");
        super::tickets::push_ticket_visibility_scope(&mut qb, "t", actor_id);
    }
    qb.push(" GROUP BY lower(btrim(title)), t.asset_id, a.asset_tag \
             HAVING COUNT(*) >= ")
        .push_bind(min_count)
        .push(" ORDER BY count DESC, last_at DESC LIMIT 50");
    let rows = qb.build_query_as::<RepeatIncident>().fetch_all(&state.pool).await?;
    Ok(Json(rows))
}

// ── Opus B3 (#444): report suite ─────────────────────────────────────────────
// GET /api/v1/reports/{id}?days=7|28 — staff-tier (route_layer require_staff,
// like insights.rs). Definitions mirror the prototype
// design/opus-prototype/src/lib/reports.ts, over ITMS tables:
// - "solved" reuses the dashboard velocity derivation verbatim
//   (dashboard.rs velocity + insights.rs overview): an audit_logs
//   TICKET_STATUS row to RESOLVED, or to CLOSED directly from a
//   non-RESOLVED status — a RESOLVED→CLOSED lifecycle counts once, at
//   resolution. Resolved-at is that audit row's created_at (tickets has
//   no resolved_at column).
// - "on time" reuses the prototype onTime() over sla_due_at (the ticket
//   SLA expiry dashboard/tickets overdue definitions are built on):
//   resolved_at <= sla_due_at, denominator = solved events that carry an
//   sla_due_at (NULL due → excluded, never silently counted late).
// - "open now" = status NOT IN ('RESOLVED','CLOSED') (insights
//   open_by_agent); "overdue now" = the dashboard definition
//   (sla_due_at < NOW() AND status IN ('OPEN','IN_PROGRESS')).
// - ticket_type grouping normalizes the legacy 'REQUEST' alias to
//   'SERVICE_REQUEST' (tickets.rs normalize_ticket_type boundary rule).
// - license aging reuses insights.rs: COALESCE(last_used_at,
//   assigned_at) older than 60 days — labelled "Aging 60d+", never
//   "unused" (assigned_at-only seats have no usage evidence).

pub fn suite_router() -> Router<AppState> {
    Router::new()
        .route("/{id}", get(report_by_id))
        .route_layer(axum::middleware::from_fn(crate::routes::auth::require_staff))
}

#[derive(Debug, Serialize)]
pub struct ReportColumn {
    name: String,
    #[serde(rename = "type")]
    col_type: String,
}

#[derive(Debug, Serialize)]
pub struct ReportResponse {
    id: String,
    title: String,
    about: String,
    group: String,
    dated: bool,
    columns: Vec<ReportColumn>,
    pub(crate) rows: Vec<Vec<Value>>,
    summary: String,
    generated_for: String,
}

#[derive(Deserialize)]
pub struct ReportParams {
    pub(crate) days: Option<String>,
}

struct ReportMeta {
    id: &'static str,
    title: &'static str,
    about: &'static str,
    group: &'static str,
    dated: bool,
}

const REPORT_METAS: &[ReportMeta] = &[
    ReportMeta { id: "team-performance", title: "Team performance", about: "How many tickets each agent solved, how fast, and how many were on time.", group: "Tickets", dated: true },
    ReportMeta { id: "problem-types", title: "Problem types", about: "What people ask about most, to decide which help articles or fixes to work on.", group: "Tickets", dated: true },
    ReportMeta { id: "asset-register", title: "Asset register", about: "Every device with its owner, price and dates, for finance or an audit.", group: "Devices", dated: false },
    ReportMeta { id: "replacement-plan", title: "Replacement plan", about: "Devices to replace in the next 12 months, for next year's budget.", group: "Devices", dated: false },
    ReportMeta { id: "license-usage", title: "License use and savings", about: "Paid seats against people assigned, for renewals and software audits.", group: "Software", dated: false },
    ReportMeta { id: "leaver-check", title: "Leaver check", about: "Proof that devices came back and access was removed, for security reviews.", group: "People", dated: false },
    ReportMeta { id: "app-risk", title: "App risk register", about: "Apps found in expense claims and sign-ins, with the risk and the decision.", group: "Software", dated: false },
];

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

fn col(name: &str, col_type: &str) -> ReportColumn {
    ReportColumn { name: name.to_string(), col_type: col_type.to_string() }
}

/// Backend money string for report summaries: INR by default (`₹` +
/// en-IN grouping, 0 decimals when whole — see `crate::money`). Report
/// columns carry no currency of their own, so INR is the documented
/// default; amounts are never rendered as USD.
fn money_str(n: f64) -> String {
    crate::money::format_money(n, None)
}

fn plural(n: i64, one: &str, many: &str) -> String {
    if n == 1 {
        format!("{n} {one}")
    } else {
        format!("{n} {many}")
    }
}

fn date_cell(d: Option<NaiveDate>) -> Value {
    match d {
        Some(d) => json!(d.format("%Y-%m-%d").to_string()),
        None => Value::Null,
    }
}

fn opt_money(v: Option<f64>) -> Value {
    match v {
        Some(v) => json!(v),
        None => Value::Null,
    }
}

/// Solved-events CTE shared by the two dated reports (window bound by $1).
const SOLVED_CTE: &str = "WITH solved AS ( \
     SELECT t.assignee_id, t.ticket_type, t.created_at AS ticket_created, \
            a.created_at AS resolved_at, t.sla_due_at \
     FROM audit_logs a JOIN tickets t ON t.id = a.target_id \
     WHERE a.action = 'TICKET_STATUS' AND a.target_type = 'ticket' \
       AND (a.diff->>'to' = 'RESOLVED' \
            OR (a.diff->>'to' = 'CLOSED' AND a.diff->>'from' IS DISTINCT FROM 'RESOLVED')) \
       AND a.created_at::date >= CURRENT_DATE - ($1 - 1) \
 ) ";

/// GET /api/v1/reports/{id}?days=7|28 — unknown id 404 (checked before the
/// days parse, so a bad id never masks as a days error and vice versa is
/// impossible: a known id with bad days is 422).
pub async fn report_by_id(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(params): Query<ReportParams>,
) -> Result<Json<ReportResponse>, AppError> {
    let meta = REPORT_METAS
        .iter()
        .find(|m| m.id == id)
        .ok_or_else(|| AppError::not_found("unknown report"))?;
    let days = parse_days(params.days.as_deref())?;
    let (columns, rows, summary) = run_report(&state.pool, meta.id, days).await?;
    let today = Utc::now().date_naive();
    let generated_for = if meta.dated {
        format!("Last {days} days, up to {}", today.format("%-d %b %Y"))
    } else {
        format!("As of {}", today.format("%-d %b %Y"))
    };
    Ok(Json(ReportResponse {
        id: meta.id.to_string(),
        title: meta.title.to_string(),
        about: meta.about.to_string(),
        group: meta.group.to_string(),
        dated: meta.dated,
        columns,
        rows,
        summary,
        generated_for,
    }))
}

async fn run_report(
    pool: &PgPool,
    id: &str,
    days: i32,
) -> Result<(Vec<ReportColumn>, Vec<Vec<Value>>, String), AppError> {
    match id {
        "team-performance" => team_performance(pool, days).await,
        "problem-types" => problem_types(pool, days).await,
        "asset-register" => asset_register(pool).await,
        "replacement-plan" => replacement_plan(pool).await,
        "license-usage" => license_usage(pool).await,
        "leaver-check" => leaver_check(pool).await,
        "app-risk" => app_risk(pool).await,
        _ => Err(AppError::not_found("unknown report")),
    }
}

type SolvedAgg = (i64, Option<f64>, i64, i64);

fn pct(on_time: i64, with_sla: i64) -> Value {
    if with_sla == 0 {
        Value::Null
    } else {
        json!((on_time as f64 / with_sla as f64 * 100.0).round() as i64)
    }
}

fn median_cell(m: Option<f64>) -> Value {
    match m {
        Some(m) => json!(m.round() as i64),
        None => Value::Null,
    }
}

/// One-sentence summary for team-performance. The on-time clause exists
/// only when the denominator does: solved tickets carrying an
/// `sla_due_at` (`with_sla`) — when none do, `pct` is Null (the column
/// renders "–") and the summary must say there is no on-time data,
/// never "0% on time" (that read as every ticket late).
fn team_summary(global: &SolvedAgg) -> String {
    let (solved, _median, with_sla, on_time) = *global;
    if solved == 0 {
        return "No tickets were solved in this period.".to_string();
    }
    let solved_phrase = plural(solved, "ticket", "tickets");
    if with_sla == 0 {
        return format!("{solved_phrase} solved, with no on-time data.");
    }
    let p = pct(on_time, with_sla).as_i64().unwrap_or(0);
    format!("{solved_phrase} solved, {p}% on time.")
}

async fn team_performance(
    pool: &PgPool,
    days: i32,
) -> Result<(Vec<ReportColumn>, Vec<Vec<Value>>, String), AppError> {
    // Staff-tier users via the roles tier module (cache + legacy fallback),
    // never a literal role string in SQL.
    let users: Vec<(Uuid, String, String)> =
        sqlx::query_as("SELECT id, name, role FROM users WHERE active ORDER BY name ASC, id ASC")
            .fetch_all(pool)
            .await?;
    let staff: Vec<(Uuid, String)> = users
        .into_iter()
        .filter(|(_, _, role)| {
            crate::roles::tier_allows_staff(crate::roles::tier_of(role).as_deref())
        })
        .map(|(id, name, _)| (id, name))
        .collect();

    let agg_rows: Vec<(Uuid, i64, Option<f64>, i64, i64)> = sqlx::query_as(&format!(
        "{SOLVED_CTE} \
         SELECT assignee_id, COUNT(*)::int8 AS solved, \
                percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (resolved_at - ticket_created)) / 3600.0) AS median_hours, \
                (COUNT(*) FILTER (WHERE sla_due_at IS NOT NULL))::int8 AS with_sla, \
                (COUNT(*) FILTER (WHERE sla_due_at IS NOT NULL AND resolved_at <= sla_due_at))::int8 AS on_time \
         FROM solved WHERE assignee_id IS NOT NULL GROUP BY assignee_id"
    ))
    .bind(days)
    .fetch_all(pool)
    .await?;

    let open_rows: Vec<(Uuid, i64)> = sqlx::query_as(
        "SELECT assignee_id, COUNT(*)::int8 FROM tickets \
         WHERE status NOT IN ('RESOLVED', 'CLOSED') AND assignee_id IS NOT NULL \
         GROUP BY assignee_id",
    )
    .fetch_all(pool)
    .await?;

    let global: SolvedAgg = sqlx::query_as(&format!(
        "{SOLVED_CTE} \
         SELECT COUNT(*)::int8, \
                percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (resolved_at - ticket_created)) / 3600.0), \
                (COUNT(*) FILTER (WHERE sla_due_at IS NOT NULL))::int8, \
                (COUNT(*) FILTER (WHERE sla_due_at IS NOT NULL AND resolved_at <= sla_due_at))::int8 \
         FROM solved"
    ))
    .bind(days)
    .fetch_one(pool)
    .await?;

    let rows: Vec<Vec<Value>> = staff
        .iter()
        .map(|(id, name)| {
            let agg = agg_rows.iter().find(|(a, ..)| a == id);
            let (solved, med, with_sla, on_time) = match agg {
                Some((_, s, m, w, o)) => (*s, *m, *w, *o),
                None => (0, None, 0, 0),
            };
            let open_now = open_rows
                .iter()
                .find(|(a, _)| a == id)
                .map(|(_, c)| *c)
                .unwrap_or(0);
            vec![
                json!(name),
                json!(solved),
                median_cell(med),
                pct(on_time, with_sla),
                json!(open_now),
            ]
        })
        .collect();

    let summary = team_summary(&global);
    Ok((
        vec![
            col("Agent", "text"),
            col("Solved", "number"),
            col("Typical hours to solve (median)", "number"),
            col("Solved on time", "percent"),
            col("Open now", "number"),
        ],
        rows,
        summary,
    ))
}

type ProblemAggRow = (String, i64, i64, Option<f64>, i64, i64, i64, i64);

async fn problem_types(
    pool: &PgPool,
    days: i32,
) -> Result<(Vec<ReportColumn>, Vec<Vec<Value>>, String), AppError> {
    const NORM: &str = "CASE WHEN ticket_type = 'REQUEST' THEN 'SERVICE_REQUEST' ELSE ticket_type END";
    let agg: Vec<ProblemAggRow> = sqlx::query_as(&format!(
        "{SOLVED_CTE} \
         , types AS (SELECT DISTINCT {NORM} AS tt FROM tickets), \
         solved_by_type AS ( \
           SELECT {NORM} AS tt, COUNT(*)::int8 AS cnt, \
                  percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (resolved_at - ticket_created)) / 3600.0) AS median_hours, \
                  (COUNT(*) FILTER (WHERE sla_due_at IS NOT NULL))::int8 AS with_sla, \
                  (COUNT(*) FILTER (WHERE sla_due_at IS NOT NULL AND resolved_at <= sla_due_at))::int8 AS on_time \
           FROM solved GROUP BY 1 \
         ) \
         SELECT types.tt, \
                (SELECT COUNT(*)::int8 FROM tickets t WHERE {norm_t} = types.tt \
                   AND t.created_at::date >= CURRENT_DATE - ($1 - 1)) AS opened, \
                COALESCE(s.cnt, 0)::int8, s.median_hours, \
                COALESCE(s.with_sla, 0)::int8, COALESCE(s.on_time, 0)::int8, \
                (SELECT COUNT(*)::int8 FROM tickets t WHERE {norm_t} = types.tt \
                   AND t.status NOT IN ('RESOLVED', 'CLOSED')) AS open_now, \
                (SELECT COUNT(*)::int8 FROM tickets t WHERE {norm_t} = types.tt \
                   AND t.sla_due_at IS NOT NULL AND t.sla_due_at < NOW() \
                   AND t.status IN ('OPEN', 'IN_PROGRESS')) AS overdue_now \
         FROM types LEFT JOIN solved_by_type s ON s.tt = types.tt \
         ORDER BY opened DESC, types.tt ASC",
        norm_t = NORM.replace("ticket_type", "t.ticket_type"),
    ))
    .bind(days)
    .fetch_all(pool)
    .await?;

    let rows: Vec<Vec<Value>> = agg
        .iter()
        .map(|(tt, opened, solved, med, _with_sla, _on_time, open_now, overdue_now)| {
            vec![
                json!(tt),
                json!(opened),
                json!(solved),
                median_cell(*med),
                json!(open_now),
                json!(overdue_now),
            ]
        })
        .collect();

    let total_opened: i64 = agg.iter().map(|r| r.1).sum();
    let summary = if total_opened == 0 {
        "No tickets were opened in this period.".to_string()
    } else {
        format!(
            "{} is the most common, with {} of {} new tickets.",
            agg[0].0, agg[0].1, total_opened
        )
    };
    Ok((
        vec![
            col("Type", "text"),
            col("Opened", "number"),
            col("Solved", "number"),
            col("Typical hours to solve (median)", "number"),
            col("Open now", "number"),
            col("Overdue now", "number"),
        ],
        rows,
        summary,
    ))
}

type AssetRegisterRow = (
    String,
    String,
    String,
    String,
    Option<String>,
    String,
    Option<NaiveDate>,
    Option<f64>,
    Option<NaiveDate>,
);

async fn asset_register(
    pool: &PgPool,
) -> Result<(Vec<ReportColumn>, Vec<Vec<Value>>, String), AppError> {
    let rows_data: Vec<AssetRegisterRow> = sqlx::query_as(
        "SELECT a.asset_tag, a.category, a.name, a.serial_number, u.name, a.status, \
                a.purchase_date, a.unit_cost::double precision, a.warranty_expiry \
         FROM assets a LEFT JOIN users u ON u.id = a.assigned_to_user_id \
         ORDER BY a.asset_tag ASC",
    )
    .fetch_all(pool)
    .await?;

    let total_cost: f64 = rows_data.iter().filter_map(|r| r.7).sum();
    let rows: Vec<Vec<Value>> = rows_data
        .iter()
        .map(|(tag, cat, name, serial, owner, status, bought, price, cover)| {
            vec![
                json!(tag),
                json!(cat),
                json!(name),
                json!(serial),
                match owner {
                    Some(o) => json!(o),
                    None => Value::Null,
                },
                json!(status),
                date_cell(*bought),
                opt_money(*price),
                date_cell(*cover),
            ]
        })
        .collect();
    let summary = format!(
        "{} bought for {}, including retired ones.",
        plural(rows.len() as i64, "device", "devices"),
        money_str(total_cost)
    );
    Ok((
        vec![
            col("Tag", "text"),
            col("Category", "text"),
            col("Name", "text"),
            col("Serial", "text"),
            col("Assigned to", "text"),
            col("Status", "text"),
            col("Bought", "date"),
            col("Price", "money"),
            col("Cover ends", "date"),
        ],
        rows,
        summary,
    ))
}

type ReplacementRow = (String, String, Option<String>, NaiveDate, Option<String>, Option<f64>);

async fn replacement_plan(
    pool: &PgPool,
) -> Result<(Vec<ReportColumn>, Vec<Vec<Value>>, String), AppError> {
    let rows_data: Vec<ReplacementRow> =
        sqlx::query_as(
            "SELECT a.asset_tag, a.name, u.name, a.expected_eol, \
                    CASE WHEN a.warranty_expiry IS NULL THEN NULL \
                         WHEN a.warranty_expiry < CURRENT_DATE THEN 'Expired' \
                         WHEN a.warranty_expiry <= CURRENT_DATE + 90 THEN 'Ending soon' \
                         ELSE 'Covered' END AS cover, \
                    a.unit_cost::double precision \
             FROM assets a LEFT JOIN users u ON u.id = a.assigned_to_user_id \
             WHERE a.status <> 'RETIRED' AND a.expected_eol IS NOT NULL \
               AND a.expected_eol <= (CURRENT_DATE + INTERVAL '12 months')::date \
             ORDER BY a.expected_eol ASC, a.asset_tag ASC",
        )
        .fetch_all(pool)
        .await?;

    let total_cost: f64 = rows_data.iter().filter_map(|r| r.5).sum();
    let rows: Vec<Vec<Value>> = rows_data
        .iter()
        .map(|(tag, name, owner, eol, cover, price)| {
            vec![
                json!(tag),
                json!(name),
                match owner {
                    Some(o) => json!(o),
                    None => Value::Null,
                },
                date_cell(Some(*eol)),
                match cover {
                    Some(c) => json!(c),
                    None => Value::Null,
                },
                opt_money(*price),
            ]
        })
        .collect();
    let summary = if rows.is_empty() {
        "No device is due for replacement.".to_string()
    } else {
        format!(
            "{} to replace. They cost {} when bought.",
            plural(rows.len() as i64, "device", "devices"),
            money_str(total_cost)
        )
    };
    Ok((
        vec![
            col("Tag", "text"),
            col("Name", "text"),
            col("Assigned to", "text"),
            col("Replace by", "date"),
            col("Cover", "text"),
            col("Price when bought", "money"),
        ],
        rows,
        summary,
    ))
}

async fn license_usage(
    pool: &PgPool,
) -> Result<(Vec<ReportColumn>, Vec<Vec<Value>>, String), AppError> {
    // Active licenses only (insights.rs license derivations); aging =
    // COALESCE(last_used_at, assigned_at) < NOW() - 60 days on active
    // allocations. Could save mirrors prototype seatsOf(): 0 when over
    // the limit, else (free + aging) × cost_per_seat.
    let rows_data: Vec<(String, i32, i64, i64, Option<NaiveDate>, f64)> = sqlx::query_as(
        "SELECT l.name, l.seats_total, \
                (SELECT COUNT(*) FROM license_allocations a \
                  WHERE a.license_id = l.id AND a.revoked_at IS NULL)::int8 AS assigned, \
                (SELECT COUNT(*) FROM license_allocations a \
                  WHERE a.license_id = l.id AND a.revoked_at IS NULL \
                    AND COALESCE(a.last_used_at, a.assigned_at) < NOW() - INTERVAL '60 days')::int8 AS aging, \
                l.expiry_date, \
                (COALESCE(l.cost_per_seat, 0) * l.seats_total)::double precision AS yearly \
         FROM licenses l WHERE l.active = TRUE \
         ORDER BY l.name ASC",
    )
    .fetch_all(pool)
    .await?;

    let mut built: Vec<(Vec<Value>, f64, f64, i64)> = Vec::new(); // (row, yearly, could_save, over)
    for (name, seats_total, assigned, aging, expiry, yearly_raw) in &rows_data {
        let total = *seats_total as i64;
        let free = (total - assigned).max(0);
        let over = (assigned - total).max(0);
        let cost_per_seat = if total > 0 {
            yearly_raw / total as f64
        } else {
            0.0
        };
        let could_save = if over > 0 {
            0.0
        } else {
            (free + aging) as f64 * cost_per_seat
        };
        built.push((
            vec![
                json!(name),
                json!(seats_total),
                json!(assigned),
                json!(aging),
                json!(free),
                json!(over),
                date_cell(*expiry),
                json!(yearly_raw),
                json!(could_save),
            ],
            *yearly_raw,
            could_save,
            over,
        ));
    }
    built.sort_by(|a, b| {
        b.2.partial_cmp(&a.2)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.0[0].as_str().cmp(&b.0[0].as_str()))
    });
    let total_yearly: f64 = built.iter().map(|b| b.1).sum();
    let total_saving: f64 = built.iter().map(|b| b.2).sum();
    let over_count = built.iter().filter(|b| b.3 > 0).count() as i64;
    let over_phrase = if over_count > 0 {
        format!(
            " {} over the paid limit.",
            plural(over_count, "license is", "licenses are")
        )
    } else {
        " None are over the paid limit.".to_string()
    };
    let summary = format!(
        "{} a year, of which {} could be saved on free or aging (60+ days) seats.{over_phrase}",
        money_str(total_yearly),
        money_str(total_saving)
    );
    Ok((
        vec![
            col("License", "text"),
            col("Paid seats", "number"),
            col("Assigned", "number"),
            col("Aging 60d+", "number"),
            col("Free", "number"),
            col("Over limit", "number"),
            col("Renews", "date"),
            col("Yearly cost", "money"),
            col("Could save", "money"),
        ],
        built.into_iter().map(|(r, _, _, _)| r).collect(),
        summary,
    ))
}

async fn leaver_check(
    pool: &PgPool,
) -> Result<(Vec<ReportColumn>, Vec<Vec<Value>>, String), AppError> {
    let rows_data: Vec<(String, Option<NaiveDate>, i64, i64, i64)> = sqlx::query_as(
        "SELECT e.person_name, e.start_date, \
                (COUNT(*) FILTER (WHERE t.status <> 'DONE' AND t.category = 'ASSET'))::int8, \
                (COUNT(*) FILTER (WHERE t.status <> 'DONE' AND t.category IN ('LICENSE', 'ACCESS')))::int8, \
                (COUNT(*) FILTER (WHERE t.status <> 'DONE' \
                    AND t.category NOT IN ('ASSET', 'LICENSE', 'ACCESS')))::int8 \
         FROM onboarding_events e LEFT JOIN onboarding_tasks t ON t.event_id = e.id \
         WHERE e.event_type = 'OFFBOARDING' \
         GROUP BY e.id, e.person_name, e.start_date \
         ORDER BY e.start_date ASC NULLS LAST, e.person_name ASC, e.id ASC",
    )
    .fetch_all(pool)
    .await?;
    let today = Utc::now().date_naive();
    let mut late = 0i64;
    let rows: Vec<Vec<Value>> = rows_data
        .iter()
        .map(|(name, last_day, assets, access, other)| {
            let open = assets + access + other;
            let result = if open == 0 {
                "Complete"
            } else if last_day.map(|d| d < today).unwrap_or(false) {
                late += 1;
                "Late"
            } else {
                "In progress"
            };
            vec![
                json!(name),
                date_cell(*last_day),
                json!(assets),
                json!(access),
                json!(other),
                json!(result),
            ]
        })
        .collect();
    let summary = if late > 0 {
        format!(
            "{} left with steps still open.",
            plural(late, "person has", "people have")
        )
    } else {
        "Nobody has left with steps still open.".to_string()
    };
    Ok((
        vec![
            col("Person", "text"),
            col("Last day", "date"),
            col("Assets to collect", "number"),
            col("Access to remove", "number"),
            col("Other steps", "number"),
            col("Result", "text"),
        ],
        rows,
        summary,
    ))
}

type AppRiskRow = (
    String,
    String,
    bool,
    String,
    String,
    String,
    i32,
    f64,
    Option<String>,
);

async fn app_risk(pool: &PgPool) -> Result<(Vec<ReportColumn>, Vec<Vec<Value>>, String), AppError> {
    let rows_data: Vec<AppRiskRow> = sqlx::query_as(
        "SELECT a.name, a.purpose, a.uses_ai, a.risk, a.risk_note, a.status, a.users_count, \
                (a.monthly_cost::double precision * 12) AS yearly, u.name \
         FROM discovered_apps a LEFT JOIN users u ON u.id = a.owner_id \
         ORDER BY CASE a.risk WHEN 'HIGH' THEN 0 WHEN 'MEDIUM' THEN 1 ELSE 2 END ASC, \
                  a.name ASC, a.id ASC",
    )
    .fetch_all(pool)
    .await?;
    let waiting = rows_data
        .iter()
        .filter(|r| r.5 == "NEW" || r.5 == "IN_REVIEW")
        .count();
    let rows: Vec<Vec<Value>> = rows_data
        .iter()
        .map(|(name, purpose, uses_ai, risk, note, status, people, yearly, owner)| {
            vec![
                json!(name),
                json!(purpose),
                json!(if *uses_ai { "Yes" } else { "No" }),
                json!(risk),
                json!(note),
                json!(status),
                json!(people),
                json!(yearly),
                match owner {
                    Some(o) => json!(o),
                    None => Value::Null,
                },
            ]
        })
        .collect();
    let summary = format!(
        "{waiting} of {} apps still need a decision.",
        rows.len()
    );
    Ok((
        vec![
            col("App", "text"),
            col("Purpose", "text"),
            col("Uses AI", "text"),
            col("Risk", "text"),
            col("Concern", "text"),
            col("Decision", "text"),
            col("People", "number"),
            col("Yearly spend", "money"),
            col("Owner", "text"),
        ],
        rows,
        summary,
    ))
}

/// R4-BE-02 (#316) DB-backed tests: non-staff repeat-incidents are scoped to
/// visible tickets; staff see all. TEST_DATABASE_URL-with-skip pattern.
#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::Extension as AxExtension;
    use chrono::Duration;
    use sqlx::postgres::PgPoolOptions;

    const DEFAULT_TEST_DB_URL: &str = "postgres://itms_test:testpw_r4@127.0.0.1:55434/itms_test";

    async fn test_pool() -> Option<sqlx::PgPool> {
        let url = std::env::var("TEST_DATABASE_URL").unwrap_or_else(|_| DEFAULT_TEST_DB_URL.to_string());
        match PgPoolOptions::new().max_connections(5).connect(&url).await {
            Ok(pool) => {
                sqlx::migrate!("./migrations").run(&pool).await.expect("test DB migrations must apply");
                Some(pool)
            }
            Err(e) => {
                eprintln!("r4 reports tests: skipping — no test DB at {url} ({e})");
                None
            }
        }
    }

    fn test_state(pool: sqlx::PgPool) -> AppState {
        AppState { pool, login_attempts: Default::default(), opencode_api_key: None }
    }

    async fn create_user(pool: &sqlx::PgPool, role: &str) -> Uuid {
        let email = format!("r4-be02-{}@example.com", Uuid::new_v4().simple());
        sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ('R4 BE02', $1, $2, 'IT', 'test-hash', TRUE) RETURNING id",
        )
        .bind(&email).bind(role).fetch_one(pool).await.unwrap()
    }

    async fn make_ticket(pool: &sqlx::PgPool, number: &str, title: &str, requester: Uuid) {
        sqlx::query(
            "INSERT INTO tickets (ticket_number, title, description, requester_id) VALUES ($1, $2, 'd', $3)",
        )
        .bind(number).bind(title).bind(requester).execute(pool).await.unwrap();
    }

    async fn call(pool: &sqlx::PgPool, actor: Uuid, role: &str) -> Vec<RepeatIncident> {
        let out = repeat_incidents(
            State(test_state(pool.clone())),
            AxExtension(actor),
            AxExtension(role.to_string()),
            Query(RepeatParams { days: Some(90), min_count: Some(2), ticket_type: None }),
        )
        .await
        .unwrap();
        out.0
    }

    #[tokio::test]
    async fn r4_repeat_incidents_scoped_for_employee() {
        let Some(pool) = test_pool().await else { return };
        let owner_a = create_user(&pool, "EMPLOYEE").await;
        let owner_b = create_user(&pool, "EMPLOYEE").await;
        let outsider = create_user(&pool, "EMPLOYEE").await;
        let staff = create_user(&pool, "AGENT").await;
        let uniq = Uuid::new_v4().simple().to_string();
        let title_a = format!("shared-a-{uniq}");
        let title_b = format!("shared-b-{uniq}");
        for i in 0..2 {
            make_ticket(&pool, &format!("INC-R4A{uniq}{i}"), &title_a, owner_a).await;
            make_ticket(&pool, &format!("INC-R4B{uniq}{i}"), &title_b, owner_b).await;
        }

        let for_a = call(&pool, owner_a, "EMPLOYEE").await;
        assert!(for_a.iter().any(|r| r.title == title_a && r.count == 2), "owner sees own group");
        assert!(!for_a.iter().any(|r| r.title == title_b), "owner must not see other user's group");

        let for_outsider = call(&pool, outsider, "EMPLOYEE").await;
        assert!(!for_outsider.iter().any(|r| r.title == title_a || r.title == title_b),
            "unrelated employee sees neither group");

        let for_staff = call(&pool, staff, "AGENT").await;
        assert!(for_staff.iter().any(|r| r.title == title_a && r.count == 2), "staff sees group a");
        assert!(for_staff.iter().any(|r| r.title == title_b && r.count == 2), "staff sees group b");
    }

    // ── Opus B3 (#444) report suite tests ──────────────────────────────────

    #[test]
    fn team_summary_never_claims_zero_percent_without_sla_data() {
        // (solved, median, with_sla, on_time) -> summary. The audit case:
        // 1 solved ticket with no sla_due_at — column is Null ("–"), so
        // the banner must say "no on-time data", not "0% on time".
        let cases: [(SolvedAgg, &str); 5] = [
            ((0, None, 0, 0), "No tickets were solved in this period."),
            ((1, Some(2.0), 0, 0), "1 ticket solved, with no on-time data."),
            ((3, Some(2.0), 0, 0), "3 tickets solved, with no on-time data."),
            ((1, Some(2.0), 1, 1), "1 ticket solved, 100% on time."),
            ((4, Some(2.0), 4, 1), "4 tickets solved, 25% on time."),
        ];
        for (agg, expected) in cases {
            assert_eq!(team_summary(&agg), expected, "agg: {agg:?}");
        }
        // And a genuine 0% (denominator present, none on time) still reads 0%.
        assert_eq!(team_summary(&(2, None, 2, 0)), "2 tickets solved, 0% on time.");
    }

    #[test]
    fn money_str_is_inr_en_in_never_usd() {
        // INR default: ₹ + en-IN grouping, 0 decimals when whole.
        assert_eq!(money_str(1200.0), "₹1,200");
        assert_eq!(money_str(1234567.0), "₹12,34,567");
        assert_eq!(money_str(100000.0), "₹1,00,000");
        assert_eq!(money_str(0.0), "₹0");
        // Fractional: ≤2 decimals (merged pin: not rounded-to-whole).
        assert_eq!(money_str(1200.5), "₹1,200.5");
        assert_eq!(money_str(1200.55), "₹1,200.55");
        assert_eq!(money_str(1200.6), "₹1,200.6");
        // Explicit currencies via the shared formatter money_str delegates to.
        assert_eq!(
            crate::money::format_money(1234567.0, Some("USD")),
            "$1,234,567"
        );
        assert_eq!(
            crate::money::format_money(1234567.0, Some("EUR")),
            "EUR 12,34,567"
        );
    }

    fn b3_lazy_state() -> AppState {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .connect_lazy("postgres://localhost/itms_unit_test")
            .expect("lazy pool URL must parse");
        AppState { pool, login_attempts: Default::default(), opencode_api_key: None }
    }

    #[tokio::test]
    async fn b3_parse_days_and_error_ordering() {
        assert_eq!(parse_days(None).unwrap(), 28);
        assert_eq!(parse_days(Some("7")).unwrap(), 7);
        assert_eq!(parse_days(Some("28")).unwrap(), 28);
        for bad in ["3", "0", "31", "abc", ""] {
            let err = parse_days(Some(bad)).unwrap_err();
            assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY, "days={bad:?}");
            assert_eq!(err.message, "days must be one of: 7, 28");
        }
        // Unknown id → 404 before any DB access (lazy pool never queried).
        let err = report_by_id(
            State(b3_lazy_state()),
            Path("nope".to_string()),
            Query(ReportParams { days: Some("99".into()) }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::NOT_FOUND);
        assert_eq!(err.message, "unknown report");
        // Known id + invalid days → 422, also before DB access.
        let err = report_by_id(
            State(b3_lazy_state()),
            Path("team-performance".to_string()),
            Query(ReportParams { days: Some("99".into()) }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
    }

    fn b3_money(n: f64) -> String {
        money_str(n)
    }

    async fn b3_call(state: &AppState, id: &str, days: Option<&str>) -> ReportResponse {
        report_by_id(
            State(state.clone()),
            Path(id.to_string()),
            Query(ReportParams { days: days.map(str::to_string) }),
        )
        .await
        .unwrap()
        .0
    }

    fn b3_find<'a>(resp: &'a ReportResponse, idx: usize, needle: &str) -> &'a Vec<Value> {
        resp.rows
            .iter()
            .find(|r| r[idx].as_str() == Some(needle))
            .unwrap_or_else(|| panic!("row with {needle:?} at col {idx} must exist"))
    }

    #[tokio::test]
    async fn b3_reports_suite_rules() {
        let Some(pool) = test_pool().await else { return };
        let marker = Uuid::new_v4().simple().to_string();
        let state = test_state(pool.clone());
        let today = Utc::now().date_naive();

        // ── baselines for global-count reports (problem-types CHANGE bucket,
        // replacement-plan, app-risk) measured before seeding.
        let base_problems = b3_call(&state, "problem-types", Some("28")).await;
        let base_change = base_problems
            .rows
            .iter()
            .find(|r| r[0].as_str() == Some("CHANGE"))
            .cloned()
            .unwrap_or_else(|| vec![json!("CHANGE"), json!(0), json!(0), Value::Null, json!(0), json!(0)]);
        let base_replace = b3_call(&state, "replacement-plan", None).await;
        let base_replace_cost: f64 = base_replace.rows.iter().filter_map(|r| r[5].as_f64()).sum();
        let base_apps = b3_call(&state, "app-risk", None).await;
        // Baseline CHANGE solved-event hours (shared scratch DB carries
        // other suites' rows): the seeded 8h/16h median assertion merges
        // these with the seed hours instead of assuming an empty bucket.
        let base_change_hours: Vec<f64> = sqlx::query_scalar(
            "SELECT (EXTRACT(EPOCH FROM (a.created_at - t.created_at)) / 3600.0)::double precision \
             FROM audit_logs a JOIN tickets t ON t.id = a.target_id \
             WHERE a.action = 'TICKET_STATUS' AND a.target_type = 'ticket' \
               AND (a.diff->>'to' = 'RESOLVED' \
                    OR (a.diff->>'to' = 'CLOSED' AND a.diff->>'from' IS DISTINCT FROM 'RESOLVED')) \
               AND a.created_at::date >= CURRENT_DATE - 27 \
               AND CASE WHEN t.ticket_type = 'REQUEST' THEN 'SERVICE_REQUEST' ELSE t.ticket_type END = 'CHANGE'",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        let base_waiting = base_apps
            .rows
            .iter()
            .filter(|r| matches!(r[5].as_str(), Some("NEW") | Some("IN_REVIEW")))
            .count();

        // ── users
        let mk_user = |name: String, email: String, role: &str| {
            let pool = pool.clone();
            let role = role.to_string();
            async move {
                sqlx::query_scalar::<_, Uuid>(
                    "INSERT INTO users (name, email, role, department, password_hash, active) \
                     VALUES ($1, $2, $3, 'IT', 'test-hash', TRUE) RETURNING id",
                )
                .bind(name)
                .bind(email)
                .bind(role)
                .fetch_one(&pool)
                .await
                .unwrap()
            }
        };
        let agent_name = format!("B3 Agent {marker}");
        let agent = mk_user(agent_name.clone(), format!("b3-agent-{marker}@example.com"), "AGENT").await;
        let emp_name = format!("B3 Emp {marker}");
        let employee = mk_user(emp_name.clone(), format!("b3-emp-{marker}@example.com"), "EMPLOYEE").await;

        // ── tickets (CHANGE): t1 on-time 8h, t2 late 16h (+RESOLVED→CLOSED
        // decoy audit), t3 open+overdue, t4 old solved decoy (40d out).
        let mut ticket_ids: Vec<Uuid> = Vec::new();
        for (suffix, status, sla_expr, created_expr) in [
            ("1", "RESOLVED", "NOW() + INTERVAL '5 hours'", "NOW() - INTERVAL '10 hours'"),
            ("2", "RESOLVED", "NOW() - INTERVAL '30 hours'", "NOW() - INTERVAL '20 hours'"),
            ("3", "OPEN", "NOW() - INTERVAL '30 minutes'", "NOW() - INTERVAL '1 hour'"),
            ("4", "RESOLVED", "NOW() - INTERVAL '38 days'", "NOW() - INTERVAL '40 days'"),
        ] {
            let tid: Uuid = sqlx::query_scalar(&format!(
                "INSERT INTO tickets (ticket_number, title, description, requester_id, assignee_id, ticket_type, status, sla_due_at, created_at) \
                 VALUES ($1, $2, 'd', $3, $4, 'CHANGE', '{status}', {sla_expr}, {created_expr}) RETURNING id"
            ))
            .bind(format!("INCB3{marker}{suffix}"))
            .bind(format!("B3 ticket {marker} {suffix}"))
            .bind(employee)
            .bind(agent)
            .fetch_one(&pool)
            .await
            .unwrap();
            ticket_ids.push(tid);
        }
        for (tid, diff, ago) in [
            (ticket_ids[0], serde_json::json!({"from": "OPEN", "to": "RESOLVED"}), "NOW() - INTERVAL '2 hours'"),
            (ticket_ids[1], serde_json::json!({"from": "OPEN", "to": "RESOLVED"}), "NOW() - INTERVAL '4 hours'"),
            (ticket_ids[1], serde_json::json!({"from": "RESOLVED", "to": "CLOSED"}), "NOW() - INTERVAL '3 hours'"),
            (ticket_ids[3], serde_json::json!({"from": "OPEN", "to": "RESOLVED"}), "NOW() - INTERVAL '39 days'"),
        ] {
            sqlx::query(&format!(
                "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff, created_at) \
                 VALUES ($1, 'TICKET_STATUS', 'ticket', $2, $3, {ago})"
            ))
            .bind(agent)
            .bind(tid)
            .bind(diff)
            .execute(&pool)
            .await
            .unwrap();
        }

        // ── assets
        let tag1 = format!("B3REG{marker}A");
        let tag2 = format!("B3REG{marker}B");
        let tag3 = format!("B3REG{marker}C");
        let asset_name = format!("B3 Reg Asset {marker}");
        sqlx::query(
            "INSERT INTO assets (asset_tag, name, category, serial_number, status, assigned_to_user_id, purchase_date, unit_cost, warranty_expiry, expected_eol) \
             VALUES ($1, $2, 'LAPTOP', $3, 'ASSIGNED', $4, '2024-01-15', 1200, CURRENT_DATE + 200, CURRENT_DATE + INTERVAL '6 months')",
        )
        .bind(&tag1)
        .bind(&asset_name)
        .bind(format!("B3SN{marker}A"))
        .bind(employee)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO assets (asset_tag, name, category, serial_number, status, expected_eol) \
             VALUES ($1, $2, 'MONITOR', $3, 'RETIRED', CURRENT_DATE + INTERVAL '1 month')",
        )
        .bind(&tag2)
        .bind(format!("B3 Ret Asset {marker}"))
        .bind(format!("B3SN{marker}B"))
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO assets (asset_tag, name, category, serial_number, status, warranty_expiry, expected_eol) \
             VALUES ($1, $2, 'LAPTOP', $3, 'IN_STOCK', CURRENT_DATE - 10, CURRENT_DATE + INTERVAL '13 months')",
        )
        .bind(&tag3)
        .bind(format!("B3 Far Asset {marker}"))
        .bind(format!("B3SN{marker}C"))
        .execute(&pool)
        .await
        .unwrap();

        // ── license: 4 seats @100, 2 assigned (1 aging), 1 revoked decoy.
        let lic_name = format!("B3Lic {marker}");
        let lic_id: Uuid = sqlx::query_scalar(
            "INSERT INTO licenses (name, seats_total, cost_per_seat, expiry_date) \
             VALUES ($1, 4, 100, CURRENT_DATE + 30) RETURNING id",
        )
        .bind(&lic_name)
        .fetch_one(&pool)
        .await
        .unwrap();
        let lic_expiry: String =
            sqlx::query_scalar("SELECT expiry_date::text FROM licenses WHERE id = $1")
                .bind(lic_id)
                .fetch_one(&pool)
                .await
                .unwrap();
        for (user, assigned_expr, revoked_expr) in [
            (employee, "NOW() - INTERVAL '70 days'", "NULL"),
            (agent, "NOW()", "NULL"),
            (agent, "NOW() - INTERVAL '70 days'", "NOW() - INTERVAL '1 day'"),
        ] {
            sqlx::query(&format!(
                "INSERT INTO license_allocations (license_id, user_id, assigned_at, revoked_at) \
                 VALUES ($1, $2, {assigned_expr}, {revoked_expr})"
            ))
            .bind(lic_id)
            .bind(user)
            .execute(&pool)
            .await
            .unwrap();
        }

        // ── onboarding: Late / Complete / In progress + ONBOARDING decoy.
        let late_name = format!("B3 Late {marker}");
        let late_id: Uuid = sqlx::query_scalar(
            "INSERT INTO onboarding_events (event_type, person_name, person_email, start_date) \
             VALUES ('OFFBOARDING', $1, $2, CURRENT_DATE - 1) RETURNING id",
        )
        .bind(&late_name)
        .bind(format!("b3-late-{marker}@example.com"))
        .fetch_one(&pool)
        .await
        .unwrap();
        for (cat, status) in [
            ("ASSET", "PENDING"),
            ("LICENSE", "PENDING"),
            ("ACCESS", "DONE"),
            ("OTHER", "PENDING"),
            ("OTHER", "PENDING"),
            ("RETURN", "DONE"),
        ] {
            sqlx::query("INSERT INTO onboarding_tasks (event_id, title, category, status) VALUES ($1, $2, $3, $4)")
                .bind(late_id)
                .bind(format!("b3 task {marker}"))
                .bind(cat)
                .bind(status)
                .execute(&pool)
                .await
                .unwrap();
        }
        let complete_name = format!("B3 Complete {marker}");
        let complete_id: Uuid = sqlx::query_scalar(
            "INSERT INTO onboarding_events (event_type, person_name, person_email, start_date) \
             VALUES ('OFFBOARDING', $1, $2, CURRENT_DATE - 5) RETURNING id",
        )
        .bind(&complete_name)
        .bind(format!("b3-complete-{marker}@example.com"))
        .fetch_one(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO onboarding_tasks (event_id, title, category, status) VALUES ($1, 'b3 done', 'ASSET', 'DONE')")
            .bind(complete_id)
            .execute(&pool)
            .await
            .unwrap();
        let prog_name = format!("B3 Progress {marker}");
        let prog_id: Uuid = sqlx::query_scalar(
            "INSERT INTO onboarding_events (event_type, person_name, person_email, start_date) \
             VALUES ('OFFBOARDING', $1, $2, CURRENT_DATE + 5) RETURNING id",
        )
        .bind(&prog_name)
        .bind(format!("b3-prog-{marker}@example.com"))
        .fetch_one(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO onboarding_tasks (event_id, title, category, status) VALUES ($1, 'b3 pend', 'OTHER', 'PENDING')")
            .bind(prog_id)
            .execute(&pool)
            .await
            .unwrap();
        let joiner_name = format!("B3 Joiner {marker}");
        sqlx::query(
            "INSERT INTO onboarding_events (event_type, person_name, person_email, start_date) \
             VALUES ('ONBOARDING', $1, $2, CURRENT_DATE - 2)",
        )
        .bind(&joiner_name)
        .bind(format!("b3-joiner-{marker}@example.com"))
        .execute(&pool)
        .await
        .unwrap();

        // ── apps: HIGH/NEW, MEDIUM/IN_REVIEW, LOW/APPROVED decoy order leg.
        let high_name = format!("B3 High {marker}");
        let med_name = format!("B3 Med {marker}");
        let low_name = format!("B3 Low {marker}");
        for (name, risk, status, ai, owner) in [
            (&high_name, "HIGH", "NEW", true, Some(employee)),
            (&med_name, "MEDIUM", "IN_REVIEW", false, None),
            (&low_name, "LOW", "APPROVED", false, None),
        ] {
            sqlx::query(
                "INSERT INTO discovered_apps (name, purpose, uses_ai, users_count, monthly_cost, risk, risk_note, status, owner_id) \
                 VALUES ($1, 'B3 purpose', $2, 7, 10, $3, 'B3 concern', $4, $5)",
            )
            .bind(name)
            .bind(ai)
            .bind(risk)
            .bind(status)
            .bind(owner)
            .execute(&pool)
            .await
            .unwrap();
        }

        // ══ team-performance ══
        let tp = b3_call(&state, "team-performance", Some("28")).await;
        assert_eq!(tp.id, "team-performance");
        assert_eq!(tp.title, "Team performance");
        assert_eq!(tp.group, "Tickets");
        assert!(tp.dated);
        // Day-first en-GB date (R21/D24): "up to 30 Dec 2026", never
        // month-first "Dec 30, 2026" (+1d covers a midnight-boundary run).
        let day_first = |offset: i64| {
            (Utc::now().date_naive() + Duration::days(offset))
                .format("%-d %b %Y")
                .to_string()
        };
        assert!(
            tp.generated_for == format!("Last 28 days, up to {}", day_first(0))
                || tp.generated_for == format!("Last 28 days, up to {}", day_first(1)),
            "{}",
            tp.generated_for
        );
        let col_names: Vec<(&str, &str)> = tp.columns.iter().map(|c| (c.name.as_str(), c.col_type.as_str())).collect();
        assert_eq!(
            col_names,
            vec![
                ("Agent", "text"),
                ("Solved", "number"),
                ("Typical hours to solve (median)", "number"),
                ("Solved on time", "percent"),
                ("Open now", "number"),
            ]
        );
        let my_row = b3_find(&tp, 0, &agent_name).clone();
        assert_eq!(my_row, vec![json!(agent_name), json!(2), json!(12), json!(50), json!(1)],
            "8h on-time + 16h late (RESOLVED→CLOSED decoy and 40d decoy excluded), 1 open");
        assert!(tp.rows.iter().all(|r| r[0].as_str() != Some(emp_name.as_str())),
            "employee-tier user must not appear");
        assert!(tp.summary.contains("% on time."), "summary: {}", tp.summary);
        // 7d window still contains the recent seeds; the 40d decoy stays out.
        let tp7 = b3_call(&state, "team-performance", Some("7")).await;
        assert_eq!(b3_find(&tp7, 0, &agent_name)[1], json!(2));
        assert!(
            tp7.generated_for == format!("Last 7 days, up to {}", day_first(0))
                || tp7.generated_for == format!("Last 7 days, up to {}", day_first(1)),
            "{}",
            tp7.generated_for
        );

        // ══ problem-types ══
        let pt = b3_call(&state, "problem-types", Some("28")).await;
        assert_eq!(pt.group, "Tickets");
        assert!(pt.dated);
        let change = b3_find(&pt, 0, "CHANGE");
        assert_eq!(change[1].as_i64().unwrap() - base_change[1].as_i64().unwrap_or(0), 3, "opened +3");
        assert_eq!(change[2].as_i64().unwrap() - base_change[2].as_i64().unwrap_or(0), 2, "solved +2");
        // Expected median = median(baseline CHANGE hours + seeded ~8h/~16h);
        // seed hours are NOW()-relative so allow ±1h slack on the rounding.
        let mut merged_hours = base_change_hours.clone();
        merged_hours.push(8.0);
        merged_hours.push(16.0);
        merged_hours.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let n = merged_hours.len();
        let expected_median = if n % 2 == 1 {
            merged_hours[n / 2]
        } else {
            (merged_hours[n / 2 - 1] + merged_hours[n / 2]) / 2.0
        };
        let got_median = change[3].as_f64().expect("median present after solves");
        assert!(
            (got_median - expected_median).abs() <= 1.0,
            "median {got_median} vs expected {expected_median} (baseline {}h + seeds 8h/16h)",
            base_change_hours.len()
        );
        assert_eq!(change[4].as_i64().unwrap() - base_change[4].as_i64().unwrap_or(0), 1, "open now +1");
        assert_eq!(change[5].as_i64().unwrap() - base_change[5].as_i64().unwrap_or(0), 1, "overdue now +1");
        assert!(pt.summary.contains("new tickets."), "summary: {}", pt.summary);
        // Dated reports sort by Opened desc (first row has max opened).
        let opened_vals: Vec<i64> = pt.rows.iter().map(|r| r[1].as_i64().unwrap()).collect();
        assert!(opened_vals.windows(2).all(|w| w[0] >= w[1]), "opened desc: {opened_vals:?}");

        // ══ asset-register ══
        let ar = b3_call(&state, "asset-register", None).await;
        assert_eq!(ar.group, "Devices");
        assert!(!ar.dated);
        assert!(
            ar.generated_for == format!("As of {}", day_first(0))
                || ar.generated_for == format!("As of {}", day_first(1)),
            "{}",
            ar.generated_for
        );
        let a1 = b3_find(&ar, 0, &tag1).clone();
        assert_eq!(a1[1], json!("LAPTOP"));
        assert_eq!(a1[2], json!(asset_name));
        assert_eq!(a1[4], json!(emp_name));
        assert_eq!(a1[5], json!("ASSIGNED"));
        assert_eq!(a1[6], json!("2024-01-15"));
        assert_eq!(a1[7], json!(1200.0));
        assert!(a1[8].as_str().map(|s| s.len() == 10).unwrap_or(false), "cover ends date: {a1:?}");
        let a2 = b3_find(&ar, 0, &tag2).clone();
        assert_eq!(a2[4], Value::Null, "unassigned stays null");
        assert_eq!(a2[6], Value::Null, "bought null stays null");
        assert_eq!(a2[7], Value::Null, "price null stays null");
        assert_eq!(a2[8], Value::Null, "cover null stays null");
        assert!(ar.summary.contains("including retired ones."), "summary: {}", ar.summary);

        // ══ replacement-plan ══
        let rp = b3_call(&state, "replacement-plan", None).await;
        assert_eq!(rp.group, "Devices");
        let r1 = b3_find(&rp, 0, &tag1).clone();
        assert_eq!(r1[2], json!(emp_name));
        assert_eq!(r1[4], json!("Covered"), "warranty +200d > 90d");
        assert_eq!(r1[5], json!(1200.0));
        assert!(rp.rows.iter().all(|r| r[0].as_str() != Some(tag2.as_str())), "RETIRED excluded");
        assert!(rp.rows.iter().all(|r| r[0].as_str() != Some(tag3.as_str())), "eol >12mo excluded");
        let expected_summary = format!(
            "{} to replace. They cost {} when bought.",
            if base_replace.rows.len() + 1 == 1 { "1 device".to_string() } else { format!("{} devices", base_replace.rows.len() + 1) },
            b3_money(base_replace_cost + 1200.0)
        );
        assert_eq!(rp.summary, expected_summary);

        // ══ license-usage ══
        let lu = b3_call(&state, "license-usage", None).await;
        assert_eq!(lu.group, "Software");
        let lrow = b3_find(&lu, 0, &lic_name).clone();
        assert_eq!(
            lrow,
            vec![json!(lic_name), json!(4), json!(2), json!(1), json!(2), json!(0),
                 json!(lic_expiry), json!(400.0), json!(300.0)],
            "assigned 2 (revoked excluded), aging 1 (assigned 70d ago), free 2, yearly 400, could save (2+1)*100"
        );
        assert!(lu.summary.contains("could be saved on free or aging (60+ days) seats."), "summary: {}", lu.summary);
        assert!(!lu.summary.contains("unused"), "honesty: summary must not claim unused: {}", lu.summary);
        assert!(lu.columns.iter().any(|c| c.name == "Aging 60d+"));
        let saves: Vec<f64> = lu.rows.iter().map(|r| r[8].as_f64().unwrap()).collect();
        assert!(saves.windows(2).all(|w| w[0] >= w[1]), "could-save desc: {saves:?}");

        // ══ leaver-check ══
        let lc = b3_call(&state, "leaver-check", None).await;
        assert_eq!(lc.group, "People");
        let late_row = b3_find(&lc, 0, &late_name).clone();
        assert_eq!(
            late_row,
            vec![json!(late_name), json!((today - Duration::days(1)).format("%Y-%m-%d").to_string()),
                 json!(1), json!(1), json!(2), json!("Late")],
            "ASSET open 1, LICENSE open 1 (ACCESS done), OTHER+RETURN open 2 (RETURN done)"
        );
        let complete_row = b3_find(&lc, 0, &complete_name).clone();
        assert_eq!(complete_row[2..], [json!(0), json!(0), json!(0), json!("Complete")]);
        let prog_row = b3_find(&lc, 0, &prog_name).clone();
        assert_eq!(prog_row[5], json!("In progress"));
        assert!(lc.rows.iter().all(|r| r[0].as_str() != Some(joiner_name.as_str())), "ONBOARDING excluded");
        assert!(lc.summary.contains("left with steps still open."), "summary: {}", lc.summary);

        // ══ app-risk ══
        let apr = b3_call(&state, "app-risk", None).await;
        assert_eq!(apr.group, "Software");
        let pos = |needle: &str| apr.rows.iter().position(|r| r[0].as_str() == Some(needle)).unwrap();
        assert!(pos(&high_name) < pos(&med_name) && pos(&med_name) < pos(&low_name), "HIGH→MEDIUM→LOW");
        let hrow = apr.rows[pos(&high_name)].clone();
        assert_eq!(
            hrow,
            vec![json!(high_name), json!("B3 purpose"), json!("Yes"), json!("HIGH"), json!("B3 concern"),
                 json!("NEW"), json!(7), json!(120.0), json!(emp_name)],
            "yearly = monthly 10 × 12, owner resolved"
        );
        let lrow2 = apr.rows[pos(&low_name)].clone();
        assert_eq!(lrow2[2], json!("No"));
        assert_eq!(lrow2[8], Value::Null, "ownerless stays null");
        assert_eq!(
            apr.summary,
            format!("{} of {} apps still need a decision.", base_waiting + 2, base_apps.rows.len() + 3)
        );

        // ── cleanup (marker-scoped)
        sqlx::query("DELETE FROM audit_logs WHERE target_id IN (SELECT id FROM tickets WHERE ticket_number LIKE $1)")
            .bind(format!("%{marker}%")).execute(&pool).await.unwrap();
        sqlx::query("DELETE FROM tickets WHERE ticket_number LIKE $1")
            .bind(format!("%{marker}%")).execute(&pool).await.unwrap();
        sqlx::query("DELETE FROM onboarding_events WHERE person_email LIKE $1")
            .bind(format!("%{marker}%")).execute(&pool).await.unwrap();
        sqlx::query("DELETE FROM licenses WHERE name LIKE $1")
            .bind(format!("%{marker}%")).execute(&pool).await.unwrap();
        sqlx::query("DELETE FROM assets WHERE asset_tag LIKE $1")
            .bind(format!("%{marker}%")).execute(&pool).await.unwrap();
        sqlx::query("DELETE FROM discovered_apps WHERE name LIKE $1")
            .bind(format!("%{marker}%")).execute(&pool).await.unwrap();
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("%{marker}%")).execute(&pool).await.unwrap();
    }

    /// Router gates through the real api_router: unauth 401, employee 403,
    /// staff 200 on a suite report; staff unknown id 404; staff bad days 422.
    #[tokio::test]
    async fn b3_router_gates_401_403_200_404_422() {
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
                .bind(format!("b3gate-{label}-{marker}"))
                .bind(format!("b3gate-{label}-{marker}@example.com"))
                .bind(role)
                .fetch_one(&pool)
                .await
                .unwrap();
                let token = format!("b3gate-{label}-{marker}-{}", Uuid::new_v4().simple());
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
        let path = "/reports/asset-register";
        let res = client.get(format!("{base}{path}")).send().await.unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::UNAUTHORIZED, "unauth {path}");
        let res = client.get(format!("{base}{path}")).bearer_auth(&emp_token).send().await.unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::FORBIDDEN, "employee {path}");
        let res = client.get(format!("{base}{path}")).bearer_auth(&agent_token).send().await.unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::OK, "staff {path}");
        let body: serde_json::Value = res.json().await.unwrap();
        assert_eq!(body["id"], json!("asset-register"));
        assert_eq!(body["group"], json!("Devices"));
        assert_eq!(body["dated"], json!(false));
        assert!(body["columns"].is_array() && body["rows"].is_array());
        // Staff unknown id → 404; staff invalid days → 422.
        let res = client.get(format!("{base}/reports/nope")).bearer_auth(&agent_token).send().await.unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::NOT_FOUND, "staff unknown id");
        let res = client
            .get(format!("{base}/reports/team-performance?days=99"))
            .bearer_auth(&agent_token)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::UNPROCESSABLE_ENTITY, "staff bad days");
        server.abort();
        sqlx::query("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)")
            .bind(format!("%{marker}@example.com")).execute(&pool).await.unwrap();
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("%{marker}@example.com")).execute(&pool).await.unwrap();
    }
}
