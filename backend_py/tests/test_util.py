from itms.util import (
    content_disposition,
    csv_safe,
    escape_like,
    format_amount,
    format_money,
    normalize_currency,
    page_params,
    rround,
)


def test_rust_rounding():
    assert [rround(x) for x in (2.5, -2.5, 0.49999999999999994, 0.5)] == [3, -3, 0, 1]


def test_small_helpers():
    assert page_params(None, None) == (None, 0) and page_params(9999, -5) == (500, 0) and page_params(0, 3) == (1, 3)
    assert escape_like("100%_x\\y") == "100\\%\\_x\\\\y" and len(escape_like("a" * 300)) == 200
    assert csv_safe("\ufeff=1+1") == "'=1+1" and csv_safe("ok") == "ok"
    assert content_disposition('a"b.pdf') == 'attachment; filename="a_b.pdf"'
    assert content_disposition("प.pdf") == "attachment"


# Ported from backend/src/money.rs tests (same names).
def test_inr_default_en_in_grouping():
    assert format_money(1200.0, None) == "₹1,200"
    assert format_money(1200.0, "") == "₹1,200"
    assert format_money(1200.0, "INR") == "₹1,200"
    assert format_money(1200.0, " inr ") == "₹1,200"
    assert format_money(1234567.0, "INR") == "₹12,34,567"
    assert format_money(100000.0, None) == "₹1,00,000"
    assert format_money(999.0, None) == "₹999"
    assert format_money(0.0, None) == "₹0"


def test_usd_symbol_en_us_grouping():
    assert format_money(1200.0, "USD") == "$1,200"
    assert format_money(1234567.0, "usd") == "$1,234,567"


def test_other_code_en_in_grouping():
    assert format_money(1200.0, "EUR") == "EUR 1,200"
    assert format_money(1234567.0, "EUR") == "EUR 12,34,567"


def test_fractional_up_to_two_decimals():
    assert format_money(1200.5, None) == "₹1,200.5"
    assert format_money(1200.55, None) == "₹1,200.55"
    assert format_money(1200.10, "USD") == "$1,200.1"
    assert format_amount(1234567.0, True) == "12,34,567"
    assert format_amount(1234567.0, False) == "1,234,567"
    assert format_amount(-1200.0, True) == "-1,200"


def test_normalize_defaults_to_inr():
    assert normalize_currency(None) == "INR"
    assert normalize_currency("  ") == "INR"
    assert normalize_currency(" eur ") == "EUR"
