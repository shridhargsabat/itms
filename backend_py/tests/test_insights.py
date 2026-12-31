import datetime as dt

from itms.routes.insights import (
    encode_query_value,
    fmt_money_currency,
    fmt_short,
    item,
    lower_first,
    plural,
    relative_days,
    sort_scored,
)
from itms.util import format_amount


def test_plural_and_relative_match_prototype():
    assert plural(1, "seat", "seats") == "1 seat"
    assert plural(2, "seat", "seats") == "2 seats"
    assert plural(1, "person", "people") == "1 person"
    assert plural(3, "person", "people") == "3 people"
    assert plural(1, "step", "steps") == "1 step"
    assert relative_days(0) == "today"
    assert relative_days(1) == "in 1 day"
    assert relative_days(4) == "in 4 days"
    assert relative_days(-1) == "1 day ago"
    assert relative_days(-12) == "12 days ago"
    # >60 days collapses to months (prototype domain.ts:33).
    assert relative_days(61) == "in 2 months"
    assert format_amount(12000.0, True) == "12,000"
    assert format_amount(999.0, True) == "999"
    # en-IN grouping (was en-US): 1,23,456 not 123,456.
    assert format_amount(123456.0, True) == "1,23,456"
    assert format_amount(1234567.0, False) == "1,234,567"
    # why-text rendering per licence currency.
    assert fmt_money_currency(1200.0, "INR") == "₹1,200"
    assert fmt_money_currency(1200.0, "") == "₹1,200"
    assert fmt_money_currency(1234567.0, "INR") == "₹12,34,567"
    assert fmt_money_currency(1234567.0, "USD") == "$1,234,567"
    assert fmt_money_currency(1234567.0, "EUR") == "EUR 12,34,567"
    assert fmt_money_currency(96.0, "EUR") == "EUR 96"
    assert fmt_short(dt.date(2026, 12, 24)) == "24 Dec"
    # Day-first, no leading zero (R21/D24): "9 Jan", never "Jan 9".
    assert fmt_short(dt.date(2027, 1, 9)) == "9 Jan"
    assert encode_query_value("AST 1/+") == "AST%201%2F%2B"
    assert lower_first("Uses SSO") == "uses SSO"
    assert lower_first("") == ""


def test_sort_scored_puts_none_last():
    def d(day):
        return dt.date(2026, 12, day)

    sorted_items = sort_scored([
        item("none1", "APPS", "none1", "w", "a", "/x", None),
        item("late", "APPS", "late", "w", "a", "/x", d(20)),
        item("early", "APPS", "early", "w", "a", "/x", d(10)),
        item("none2", "APPS", "none2", "w", "a", "/x", None),
        item("mid", "APPS", "mid", "w", "a", "/x", d(15)),
    ])
    assert [i["key"] for i in sorted_items] == ["early", "mid", "late", "none1", "none2"]
