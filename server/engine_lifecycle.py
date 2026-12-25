"""Pure engine lifecycle contracts shared by the managed-engine supervisor.

This module owns progress/data semantics only; process and HTTP adapters live in server.py.
No fabricated percentages: only observed native stages are mapped. Quantitative progress
may be supplied by an adapter only when it has real completed/total counts.
"""
from __future__ import annotations

import math

STAGE_KEYS = ("starting", "loading_llm", "ready")
PROGRESS_KINDS = ("measured", "stages", "unknown")


def _finite_nonnegative(value):
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) and number >= 0 else None


def make_progress(kind, **fields):
    """Validate a progress DTO. Invalid/unobserved data degrades to unknown, never to 0 or 100."""
    if kind == "measured":
        completed = _finite_nonnegative(fields.get("completed"))
        total = _finite_nonnegative(fields.get("total"))
        unit = str(fields.get("unit") or "").strip()
        if completed is not None and total is not None and total > 0 and completed <= total and unit:
            return {"kind": "measured", "completed": completed, "total": total, "unit": unit, "stageKey": str(fields.get("stageKey") or "")}
    elif kind == "stages":
        completed = fields.get("completed")
        total = fields.get("total")
        stage_key = str(fields.get("stageKey") or "").strip()
        if isinstance(completed, int) and not isinstance(completed, bool) and isinstance(total, int) and not isinstance(total, bool) and total > 0 and 0 <= completed <= total and stage_key:
            return {"kind": "stages", "completed": completed, "total": total, "stageKey": stage_key}
    return {"kind": "unknown", "stageKey": str(fields.get("stageKey") or "starting")}


def progress_from_native_health(code, payload):
    """Use only what the running native /health actually tells us.

    Observed Qwen4 native contract: 503 init_stage=loading_llm while starting,
    then 200 init_stage=ready. The HTTP health endpoint answering proves the
    process-start milestone completed. No weight percentage is invented.
    """
    if not isinstance(payload, dict):
        return {"kind": "unknown", "stageKey": "starting"}
    stage = str(payload.get("init_stage") or "").strip()
    if code == 200 and payload.get("status") == "ok" and stage == "ready":
        return {"kind": "stages", "completed": 3, "total": 3, "stageKey": "ready"}
    if code == 503 and stage == "loading_llm":
        return {"kind": "stages", "completed": 1, "total": 3, "stageKey": "loading_llm"}
    if code == 503 and stage == "starting":
        return {"kind": "stages", "completed": 0, "total": 3, "stageKey": "starting"}
    return {"kind": "unknown", "stageKey": stage or "starting"}


def progress_changed(old, new):
    return old != new
