"""Auto-detecting parsers for OpenTelemetry OTLP JSON, Chrome Trace Event JSON, and Flat Span JSON."""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional

from .models import Span, Trace


def _decode_otlp_value(value: Any) -> Any:
    if not isinstance(value, dict):
        return value
    if "stringValue" in value:
        return value["stringValue"]
    if "intValue" in value:
        try:
            return int(value["intValue"])
        except (TypeError, ValueError):
            return value["intValue"]
    if "doubleValue" in value:
        try:
            return float(value["doubleValue"])
        except (TypeError, ValueError):
            return value["doubleValue"]
    if "boolValue" in value:
        return bool(value["boolValue"])
    if "arrayValue" in value:
        items = value["arrayValue"].get("values", [])
        return [_decode_otlp_value(item) for item in items]
    if "kvlistValue" in value:
        return _decode_otlp_attributes(value["kvlistValue"].get("values", []))
    return value


def _decode_otlp_attributes(attrs: Any) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if not isinstance(attrs, list):
        return out
    for entry in attrs:
        if isinstance(entry, dict) and "key" in entry:
            out[str(entry["key"])] = _decode_otlp_value(entry.get("value"))
    return out


def _normalize_status(raw: Any) -> str:
    if raw is None:
        return "unset"
    if isinstance(raw, dict):
        code = raw.get("code")
        if code in (2, "STATUS_CODE_ERROR", "ERROR", "error"):
            return "error"
        if code in (1, "STATUS_CODE_OK", "OK", "ok"):
            return "ok"
        return "unset"
    text = str(raw).strip().lower()
    if text in ("error", "err", "failed", "fail", "2", "status_code_error"):
        return "error"
    if text in ("ok", "success", "1", "status_code_ok"):
        return "ok"
    return "unset"


def _parse_depends_on(raw: Any) -> list[str]:
    if isinstance(raw, list):
        return [str(x) for x in raw if x is not None and str(x) != ""]
    if isinstance(raw, str) and raw.strip():
        return [part.strip() for part in raw.split(",") if part.strip()]
    return []


# Every event phase in the Trace Event Format. Another field that happens to be named "ph" is not one.
_CHROME_PHASES = frozenset("BEXIiCbnestfPNODSTpFMVvRc(),")


def detect_format(data: Any) -> str:
    """Detect trace format: 'otlp', 'chrome', or 'flat'."""
    if isinstance(data, dict):
        if "resourceSpans" in data:
            return "otlp"
        if "traceEvents" in data:
            return "chrome"
        if "spans" in data and isinstance(data["spans"], list):
            return "flat"
    if isinstance(data, list):
        if len(data) == 0:
            return "flat"
        items = [item for item in data if isinstance(item, dict)]
        if not items:
            raise ValueError("Trace JSON array must contain objects.")
        # Any event will do: files often open with metadata events, which carry no timestamp.
        if any(isinstance(item.get("ph"), str) and item["ph"] in _CHROME_PHASES for item in items):
            return "chrome"
        sample = items[0]
        if any(k in sample for k in ("startMs", "start_ms", "durationMs", "duration_ms")):
            return "flat"
        if "name" in sample and ("id" in sample or "spanId" in sample):
            return "flat"
    raise ValueError(
        "Unrecognized trace format. Expected OpenTelemetry OTLP JSON ('resourceSpans'), "
        "Chrome Trace Event JSON ('traceEvents'), or a flat span JSON array."
    )


def _normalize_relative_start(spans: list[Span]) -> tuple[list[Span], Optional[float]]:
    if not spans:
        return spans, None
    min_start = min(s.start_ms for s in spans)
    if min_start != 0.0:
        for span in spans:
            span.start_ms = span.start_ms - min_start
    return spans, min_start


def _parse_otlp(data: dict[str, Any], name: str) -> Trace:
    raw_entries: list[dict[str, Any]] = []
    warnings: list[str] = []
    resource_spans = data.get("resourceSpans")
    if not isinstance(resource_spans, list):
        raise ValueError("OTLP 'resourceSpans' must be a list.")

    for rs in resource_spans:
        if not isinstance(rs, dict):
            continue
        resource = rs.get("resource") or {}
        res_attrs = _decode_otlp_attributes(resource.get("attributes", []))
        service_name = str(res_attrs.get("service.name") or "unknown-service")
        scope_list = rs.get("scopeSpans") or rs.get("instrumentationLibrarySpans") or []
        for ss in scope_list:
            if not isinstance(ss, dict):
                continue
            scope_info = ss.get("scope") or {}
            scope_name = scope_info.get("name")
            for raw in ss.get("spans", []):
                if not isinstance(raw, dict):
                    continue
                span_id = str(raw.get("spanId") or raw.get("id") or f"span-{len(raw_entries)}")
                parent_raw = raw.get("parentSpanId") or raw.get("parentId")
                parent_id = str(parent_raw) if parent_raw not in (None, "") else None
                span_name = str(raw.get("name") or "unnamed")
                attrs = _decode_otlp_attributes(raw.get("attributes", []))
                if scope_name and "otel.scope.name" not in attrs:
                    attrs["otel.scope.name"] = scope_name
                svc = str(attrs["service.name"]) if "service.name" in attrs else service_name

                try:
                    start_ns = int(raw.get("startTimeUnixNano", 0))
                    end_ns = int(raw.get("endTimeUnixNano", start_ns))
                except (TypeError, ValueError) as exc:
                    warnings.append(f"Span '{span_name}' ({span_id}) has invalid timestamps: {exc}")
                    continue

                if end_ns < start_ns:
                    warnings.append(
                        f"Clock skew detected on span '{span_name}' ({span_id}): "
                        f"endTimeUnixNano < startTimeUnixNano; clamped duration to 0 ms."
                    )
                    end_ns = start_ns

                raw_entries.append(
                    {
                        "id": span_id,
                        "parent_id": parent_id,
                        "name": span_name,
                        "service": svc,
                        "start_ns": start_ns,
                        "end_ns": end_ns,
                        "status": _normalize_status(raw.get("status")),
                        "attributes": attrs,
                        "depends_on": _parse_depends_on(attrs.get("trace_diff.depends_on")),
                    }
                )

    # Subtract minimum epoch nanosecond in exact integer arithmetic to avoid float64 precision loss.
    origin_ns: Optional[int] = min((e["start_ns"] for e in raw_entries), default=None)
    base_ns = origin_ns if origin_ns is not None else 0
    spans = [
        Span(
            id=e["id"],
            parent_id=e["parent_id"],
            name=e["name"],
            service=e["service"],
            start_ms=(e["start_ns"] - base_ns) / 1_000_000.0,
            duration_ms=(e["end_ns"] - e["start_ns"]) / 1_000_000.0,
            status=e["status"],
            attributes=e["attributes"],
            depends_on=e["depends_on"],
        )
        for e in raw_entries
    ]

    metadata: dict[str, Any] = {}
    if origin_ns is not None:
        metadata["origin_ns"] = str(origin_ns)
        metadata["origin_ms"] = origin_ns / 1_000_000.0
    if isinstance(data.get("metadata"), dict):
        metadata.update(data["metadata"])
    return Trace(name=name, format="otlp", spans=spans, metadata=metadata, warnings=warnings)


@dataclass
class _ChromeSpan:
    """A finished Chrome span with its bounds in whole nanoseconds from the start of the trace."""

    span: Span
    order: int
    thread: tuple[Any, Any]
    start_ns: int
    end_ns: int
    from_begin: bool
    begin_parent: Optional[str]


def _infer_chrome_parents(entries: list[_ChromeSpan]) -> None:
    """Link each span without an explicit parent to the innermost span around it on the same thread.

    Begin/end pairs already know which pair they were opened in, so another pair counts only if it is
    that one; a complete ("X") event in between is closer and wins.
    """
    by_thread: dict[tuple[Any, Any], list[_ChromeSpan]] = {}
    for entry in entries:
        by_thread.setdefault(entry.thread, []).append(entry)

    for group in by_thread.values():
        group.sort(key=lambda e: (e.start_ns, -e.end_ns, e.order))
        stack: list[_ChromeSpan] = []
        for entry in group:
            while stack and stack[-1].end_ns < entry.start_ns:
                stack.pop()
            if entry.span.parent_id is None:
                entry.span.parent_id = entry.begin_parent
                for outer in reversed(stack):
                    if outer.end_ns < entry.end_ns:
                        continue
                    if entry.from_begin and outer.from_begin and outer.span.id != entry.begin_parent:
                        continue
                    entry.span.parent_id = outer.span.id
                    break
            stack.append(entry)


def _first_given(*values: Any) -> Any:
    return next((v for v in values if v is not None and v != ""), None)


def _parse_chrome(data: Any, name: str) -> Trace:
    events = data.get("traceEvents", []) if isinstance(data, dict) else data
    if not isinstance(events, list):
        raise ValueError("Chrome 'traceEvents' must be a list.")

    warnings: list[str] = []
    process_names: dict[Any, str] = {}
    thread_names: dict[tuple[Any, Any], str] = {}

    for ev in events:
        if not isinstance(ev, dict):
            continue
        if ev.get("ph") == "M":
            pid = ev.get("pid", 0)
            tid = ev.get("tid", 0)
            args = ev.get("args") or {}
            if ev.get("name") == "process_name" and args.get("name"):
                process_names[pid] = str(args["name"])
            elif ev.get("name") == "thread_name" and args.get("name"):
                thread_names[(pid, tid)] = str(args["name"])

    def _service_label(pid: Any, tid: Any, args: dict[str, Any]) -> str:
        if args.get("service"):
            return str(args["service"])
        pname = process_names.get(pid)
        tname = thread_names.get((pid, tid))
        if pname and tname:
            return f"{pname}/{tname}"
        if pname:
            return pname
        if tname:
            return tname
        return f"pid:{pid}/tid:{tid}"

    # Events may be written in any order, and begin/end pairs only match up in time order.
    timed: list[tuple[float, dict[str, Any]]] = []
    for ev in events:
        if not isinstance(ev, dict) or ev.get("ph") not in ("X", "B", "E") or ev.get("ts") is None:
            continue
        try:
            ts_us = float(ev["ts"])
        except (TypeError, ValueError):
            ts_us = math.nan
        if not math.isfinite(ts_us):
            warnings.append(f"Skipping Chrome event '{ev.get('name')}' with invalid timestamp.")
            continue
        timed.append((ts_us, ev))
    timed.sort(key=lambda item: item[0])

    # Subtract the origin before converting: large timestamps in float milliseconds lose the last
    # digits, and a child would then seem to end after its parent.
    origin_us = next((ts_us for ts_us, ev in timed if ev["ph"] != "E"), None)
    base_us = origin_us if origin_us is not None else 0.0

    def _to_ns(offset_us: float) -> int:
        return math.floor(offset_us * 1000.0 + 0.5)

    entries: list[_ChromeSpan] = []
    open_stacks: dict[tuple[Any, Any], list[dict[str, Any]]] = {}
    used_ids: set[str] = set()
    repeated_ids = 0
    last_ns = 0

    def _claim_id(args: dict[str, Any], ev: dict[str, Any], order: int) -> str:
        """Use the event's own id if it is still free. Chrome also uses `id` to group events."""
        nonlocal repeated_ids
        given = _first_given(args.get("id"), ev.get("id"))
        wanted = str(given) if given is not None else f"chrome-{order}"
        span_id = wanted
        if span_id in used_ids:
            repeated_ids += given is not None
            span_id = f"{wanted}#{order}"
            while span_id in used_ids:
                span_id += "'"
        used_ids.add(span_id)
        return span_id

    def _finish(begin: dict[str, Any], args: dict[str, Any], end_ns: int, from_begin: bool, begin_parent: Optional[str]) -> None:
        parent_raw = _first_given(args.get("parentId"), args.get("parent_id"))
        attrs = dict(args)
        if begin["cat"]:
            attrs.setdefault("category", str(begin["cat"]))
        attrs["pid"], attrs["tid"] = begin["thread"]
        span = Span(
            id=begin["id"],
            parent_id=str(parent_raw) if parent_raw is not None else None,
            name=begin["name"],
            service=_service_label(*begin["thread"], args),
            start_ms=begin["start_ns"] / 1_000_000.0,
            duration_ms=(end_ns - begin["start_ns"]) / 1_000_000.0,
            status=_normalize_status(args.get("status") or ("error" if args.get("error") else "ok")),
            attributes=attrs,
            depends_on=_parse_depends_on(_first_given(args.get("dependsOn"), args.get("depends_on"))),
        )
        entries.append(
            _ChromeSpan(span, begin["order"], begin["thread"], begin["start_ns"], end_ns, from_begin, begin_parent)
        )

    for order, (ts_us, ev) in enumerate(timed, start=1):
        start_us = ts_us - base_us
        start_ns = _to_ns(start_us)
        last_ns = max(last_ns, start_ns)
        thread = (ev.get("pid", 0), ev.get("tid", 0))
        args = ev["args"] if isinstance(ev.get("args"), dict) else {}

        if ev["ph"] == "E":
            stack = open_stacks.get(thread)
            if not stack:
                warnings.append(
                    f"Unmatched Chrome 'E' event '{ev.get('name')}' on pid={thread[0]}, tid={thread[1]}; ignored."
                )
                continue
            begin = stack.pop()
            _finish(begin, {**begin["args"], **args}, start_ns, True, stack[-1]["id"] if stack else None)
            continue

        begin = {
            "id": _claim_id(args, ev, order),
            "order": order,
            "name": str(ev.get("name") or "unnamed"),
            "start_ns": start_ns,
            "args": args,
            "cat": ev.get("cat"),
            "thread": thread,
        }
        if ev["ph"] == "B":
            open_stacks.setdefault(thread, []).append(begin)
            continue

        try:
            dur_us = float(ev.get("dur") or 0.0)
        except (TypeError, ValueError):
            dur_us = 0.0
        if not math.isfinite(dur_us):
            dur_us = 0.0
        if dur_us < 0.0:
            warnings.append(
                f"Clock skew detected on Chrome event '{ev.get('name')}': negative duration clamped to 0 ms."
            )
            dur_us = 0.0
        end_ns = _to_ns(start_us + dur_us)
        last_ns = max(last_ns, end_ns)
        _finish(begin, args, end_ns, False, None)

    # Close any dangling B events
    for thread, stack in open_stacks.items():
        while stack:
            begin = stack.pop()
            warnings.append(
                f"Unclosed Chrome 'B' event '{begin['name']}' on pid={thread[0]}, tid={thread[1]}; closed at trace end."
            )
            _finish(begin, begin["args"], last_ns, True, stack[-1]["id"] if stack else None)

    if repeated_ids:
        warnings.append(
            f"{repeated_ids} Chrome event(s) repeat an id used earlier in the file; each was kept under an id of its own."
        )

    _infer_chrome_parents(entries)
    metadata: dict[str, Any] = {}
    if origin_us is not None:
        metadata["origin_ms"] = origin_us / 1000.0
    if isinstance(data, dict) and isinstance(data.get("metadata"), dict):
        metadata.update(data["metadata"])
    return Trace(name=name, format="chrome", spans=[e.span for e in entries], metadata=metadata, warnings=warnings)


def _parse_flat(data: Any, name: str) -> Trace:
    if isinstance(data, dict):
        raw_spans = data.get("spans", [])
        metadata = dict(data.get("metadata", {})) if isinstance(data.get("metadata"), dict) else {}
        trace_name = str(data.get("name") or name)
    else:
        raw_spans = data
        metadata = {}
        trace_name = name

    if not isinstance(raw_spans, list):
        raise ValueError("Flat trace spans must be a JSON array.")

    spans: list[Span] = []
    warnings: list[str] = []

    for idx, raw in enumerate(raw_spans):
        if not isinstance(raw, dict):
            warnings.append(f"Skipping non-object span at index {idx}.")
            continue
        span_id = str(raw.get("id") or raw.get("spanId") or f"span-{idx}")
        parent_raw = raw.get("parentId") if "parentId" in raw else raw.get("parent_id")
        parent_id = str(parent_raw) if parent_raw not in (None, "") else None
        span_name = str(raw.get("name") or "unnamed")
        service = str(raw.get("service") or "default")

        start_raw = raw.get("startMs") if "startMs" in raw else raw.get("start_ms", 0.0)
        dur_raw = raw.get("durationMs") if "durationMs" in raw else raw.get("duration_ms", 0.0)
        try:
            start_ms = float(start_raw)
            duration_ms = float(dur_raw)
        except (TypeError, ValueError) as exc:
            warnings.append(f"Span '{span_name}' ({span_id}) has invalid timing: {exc}")
            continue

        if duration_ms < 0.0:
            warnings.append(
                f"Clock skew detected on span '{span_name}' ({span_id}): negative duration clamped to 0 ms."
            )
            duration_ms = 0.0

        status = _normalize_status(raw.get("status", "ok"))
        attrs = raw.get("attributes") if isinstance(raw.get("attributes"), dict) else {}
        depends_on = _parse_depends_on(raw.get("dependsOn") if "dependsOn" in raw else raw.get("depends_on"))
        spans.append(
            Span(
                id=span_id,
                parent_id=parent_id,
                name=span_name,
                service=service,
                start_ms=start_ms,
                duration_ms=duration_ms,
                status=status,
                attributes=dict(attrs),
                depends_on=depends_on,
            )
        )

    spans, origin_ms = _normalize_relative_start(spans)
    if origin_ms is not None:
        metadata.setdefault("origin_ms", origin_ms)
    return Trace(name=trace_name, format="flat", spans=spans, metadata=metadata, warnings=warnings)


def parse_trace(data: Any, name: str = "trace") -> Trace:
    """Parse an already-decoded JSON object into a canonical Trace."""
    fmt = detect_format(data)
    if fmt == "otlp":
        return _parse_otlp(data, name)
    if fmt == "chrome":
        return _parse_chrome(data, name)
    return _parse_flat(data, name)


def load_trace(path: str | Path, name: Optional[str] = None) -> Trace:
    """Load and parse a trace JSON file from disk."""
    file_path = Path(path)
    raw_text = file_path.read_text(encoding="utf-8")
    data = json.loads(raw_text)
    trace_name = name or file_path.stem
    return parse_trace(data, name=trace_name)
