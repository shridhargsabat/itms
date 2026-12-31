"""Port of backend/src/routes/sla.rs:32-50 (policy) — escalate follows.

Two mounts mirroring Rust routes/mod.rs: policy sits in the protected
router, escalate in the public (token-gated) router. SLA helpers live in
itms/shared/sla_rules.py (F13).
"""

from fastapi import APIRouter

from itms.app import Mount
from itms.wire import JsonOut

router = APIRouter()
escalate_router = APIRouter()
MOUNTS = [Mount("/sla", router), Mount("/sla", escalate_router, protected=False)]


@router.get("/policy")
def policy():
    return JsonOut({
        "URGENT": {"hours": 4, "label": "4 hours"},
        "HIGH": {"hours": 8, "label": "8 hours"},
        "MEDIUM": {"hours": 24, "label": "24 hours"},
        "LOW": {"hours": 72, "label": "72 hours"},
    })
