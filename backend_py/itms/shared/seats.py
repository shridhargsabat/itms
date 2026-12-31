import uuid

from itms.db import Tx
from itms.errors import AppError, not_found
from itms.models.rows import LicenseAllocation
from itms.util import audit
from itms.wire import project


def allocate_seat(
    tx: Tx, license_id: uuid.UUID, user_id: uuid.UUID, actor: uuid.UUID
) -> tuple[str, dict] | tuple[str, uuid.UUID]:
    """Shared seat-allocation core (B5 #446), ported from
    `licenses::allocate_seat_in_tx`: the exact `assign_seat` rules — license
    row locked FOR UPDATE (R3-OPS-23), active license, active user,
    duplicate check, capacity check, insert + `LICENSE_ASSIGN` audit — run
    inside the caller's transaction. The duplicate check runs before
    capacity so an already-held seat reports `("held", id)` even on a full
    license. Returns `("allocated", row)` or `("held", existing_id)`.
    Never commits or rolls back: the caller owns `tx`.
    """
    lic = tx.fetch_optional(
        "SELECT name, seats_total, active FROM licenses WHERE id = $1 FOR UPDATE",
        license_id,
    )
    if lic is None:
        raise not_found("license not found")

    # GL-INV-BE-05 (#346): seats cannot be assigned to an inactive license.
    if not lic["active"]:
        raise AppError(422, "license is inactive")

    user = tx.fetch_optional(
        "SELECT name FROM users WHERE id = $1 AND active = TRUE", user_id
    )
    if user is None:
        raise not_found("user not found or inactive")

    dup = tx.fetch_optional(
        "SELECT id FROM license_allocations"
        " WHERE license_id = $1 AND user_id = $2 AND revoked_at IS NULL",
        license_id,
        user_id,
    )
    if dup is not None:
        return ("held", dup["id"])

    used = tx.scalar(
        "SELECT COUNT(*) FROM license_allocations WHERE license_id = $1 AND revoked_at IS NULL",
        license_id,
    )
    if used >= lic["seats_total"]:
        raise AppError(409, f"no seats left on {lic['name']} ({lic['seats_total']}/{lic['seats_total']} used)")

    row = tx.fetch_one(
        "INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)"
        " RETURNING id, license_id, user_id, assigned_at, revoked_at,"
        " (SELECT name FROM users WHERE id = $2) AS user_name,"
        " (SELECT email FROM users WHERE id = $2) AS user_email",
        license_id,
        user_id,
    )

    audit(tx, actor, "LICENSE_ASSIGN", "license", license_id, {"name": lic["name"], "user": user["name"]})
    return ("allocated", project(LicenseAllocation, row))
