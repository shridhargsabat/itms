//! Currency-aware money formatting shared by backend money strings.
//!
//! Mirrors the frontend `money()` helper's conventions: ITMS's default
//! currency is INR (licenses default `INR` in migration 0008 and on
//! create in routes/licenses.rs), so an absent/empty currency renders
//! `₹` with en-IN grouping — never USD. An explicit USD keeps `$` with
//! en-US grouping; any other code renders as `<CODE> <en-IN number>`.
//! Amounts use 0 decimals when whole, otherwise up to 2 (paise/cents,
//! trailing zero trimmed).

/// Normalise a currency code: trimmed/uppercased, empty or `None` → `INR`
/// (the licenses-table default — see module note).
pub fn normalize_currency(currency: Option<&str>) -> String {
    match currency {
        Some(c) => {
            let code = c.trim().to_uppercase();
            if code.is_empty() {
                "INR".to_string()
            } else {
                code
            }
        }
        None => "INR".to_string(),
    }
}

/// en-IN grouping: last 3 digits, then groups of 2 (12,34,567).
fn group_en_in(digits: &str) -> String {
    let len = digits.len();
    if len <= 3 {
        return digits.to_string();
    }
    let head = &digits[..len - 3];
    let tail = &digits[len - 3..];
    let mut groups: Vec<String> = Vec::new();
    let mut end = head.len();
    while end > 0 {
        let start = end.saturating_sub(2);
        groups.push(head[start..end].to_string());
        end = start;
    }
    groups.reverse();
    format!("{},{}", groups.join(","), tail)
}

/// en-US grouping: groups of 3 (1,234,567).
fn group_en_us(digits: &str) -> String {
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// Bare grouped amount (no symbol/code): signed, 0 decimals when whole,
/// otherwise up to 2. `indian` selects en-IN grouping, else en-US.
pub fn format_amount(n: f64, indian: bool) -> String {
    let cents = (n * 100.0).round() as i64;
    let sign = if cents < 0 { "-" } else { "" };
    let abs = cents.unsigned_abs();
    let grouped = if indian {
        group_en_in(&(abs / 100).to_string())
    } else {
        group_en_us(&(abs / 100).to_string())
    };
    let frac = abs % 100;
    if frac == 0 {
        format!("{sign}{grouped}")
    } else {
        let frac_str = format!("{frac:02}").trim_end_matches('0').to_string();
        format!("{sign}{grouped}.{frac_str}")
    }
}

/// Full money string for `n` in `currency` (see module note for the
/// INR/USD/other rendering rules).
pub fn format_money(n: f64, currency: Option<&str>) -> String {
    let code = normalize_currency(currency);
    let cents = (n * 100.0).round() as i64;
    let sign = if cents < 0 { "-" } else { "" };
    let amount = format_amount(n.abs(), code != "USD")
        .trim_start_matches('-')
        .to_string();
    match code.as_str() {
        "INR" => format!("{sign}₹{amount}"),
        "USD" => format!("{sign}${amount}"),
        other => format!("{sign}{other} {amount}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inr_default_en_in_grouping() {
        assert_eq!(format_money(1200.0, None), "₹1,200");
        assert_eq!(format_money(1200.0, Some("")), "₹1,200");
        assert_eq!(format_money(1200.0, Some("INR")), "₹1,200");
        assert_eq!(format_money(1200.0, Some(" inr ")), "₹1,200");
        assert_eq!(format_money(1234567.0, Some("INR")), "₹12,34,567");
        assert_eq!(format_money(100000.0, None), "₹1,00,000");
        assert_eq!(format_money(999.0, None), "₹999");
        assert_eq!(format_money(0.0, None), "₹0");
    }

    #[test]
    fn usd_symbol_en_us_grouping() {
        assert_eq!(format_money(1200.0, Some("USD")), "$1,200");
        assert_eq!(format_money(1234567.0, Some("usd")), "$1,234,567");
    }

    #[test]
    fn other_code_en_in_grouping() {
        assert_eq!(format_money(1200.0, Some("EUR")), "EUR 1,200");
        assert_eq!(format_money(1234567.0, Some("EUR")), "EUR 12,34,567");
    }

    #[test]
    fn fractional_up_to_two_decimals() {
        assert_eq!(format_money(1200.5, None), "₹1,200.5");
        assert_eq!(format_money(1200.55, None), "₹1,200.55");
        assert_eq!(format_money(1200.10, Some("USD")), "$1,200.1");
        assert_eq!(format_amount(1234567.0, true), "12,34,567");
        assert_eq!(format_amount(1234567.0, false), "1,234,567");
        assert_eq!(format_amount(-1200.0, true), "-1,200");
    }

    #[test]
    fn normalize_defaults_to_inr() {
        assert_eq!(normalize_currency(None), "INR");
        assert_eq!(normalize_currency(Some("  ")), "INR");
        assert_eq!(normalize_currency(Some(" eur ")), "EUR");
    }
}
