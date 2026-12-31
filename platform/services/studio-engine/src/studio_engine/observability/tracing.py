from __future__ import annotations

import contextvars
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any

_trace_id = contextvars.ContextVar("studio_trace_id", default=None)
_span_stack: contextvars.ContextVar[tuple[str, ...]] = contextvars.ContextVar("studio_span_stack", default=())


@dataclass
class SpanRecord:
    trace_id: str
    span_id: str
    name: str
    parent_span_id: str | None
    started_at: float
    attributes: dict[str, Any] = field(default_factory=dict)
    duration_ms: int | None = None
    status: str = "ok"


RECENT_SPANS: list[SpanRecord] = []
MAX_RECENT_SPANS = 500


def current_trace_id() -> str:
    value = _trace_id.get()
    if value is None:
        value = uuid.uuid4().hex
        _trace_id.set(value)
    return value


def set_trace_id(trace_id: str | None = None) -> str:
    value = trace_id or uuid.uuid4().hex
    _trace_id.set(value)
    return value


@contextmanager
def trace_span(name: str, **attributes: Any):
    stack = _span_stack.get()
    parent = stack[-1] if stack else None
    record = SpanRecord(trace_id=current_trace_id(), span_id=uuid.uuid4().hex[:16], name=name, parent_span_id=parent, started_at=time.perf_counter(), attributes=attributes)
    token = _span_stack.set((*stack, record.span_id))
    try:
        yield record
    except Exception as exc:
        record.status = "error"
        record.attributes.setdefault("error", type(exc).__name__)
        raise
    finally:
        record.duration_ms = int((time.perf_counter() - record.started_at) * 1000)
        RECENT_SPANS.append(record)
        if len(RECENT_SPANS) > MAX_RECENT_SPANS:
            del RECENT_SPANS[: len(RECENT_SPANS) - MAX_RECENT_SPANS]
        _span_stack.reset(token)


def recent_traces(limit: int = 100) -> list[dict[str, Any]]:
    return [
        {"trace_id": span.trace_id, "span_id": span.span_id, "name": span.name, "parent_span_id": span.parent_span_id, "duration_ms": span.duration_ms, "status": span.status, "attributes": span.attributes}
        for span in RECENT_SPANS[-limit:]
    ]
