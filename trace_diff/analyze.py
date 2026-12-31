"""Exact self-time, idle-gap, percentile, and DAG critical-path analysis."""

from __future__ import annotations

from collections import defaultdict, deque
from heapq import heappop, heappush
from typing import Callable, Iterable, Optional

from .models import (
    CriticalPathResult,
    CriticalPathSegment,
    IdleGap,
    Span,
    SpanStat,
    Trace,
    TraceAnalysis,
)

# Timestamps are whole nanoseconds at best, so less than half a nanosecond is floating-point noise.
_EPS = 5e-7


def _merge_intervals(intervals: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """Merge overlapping or touching [start, end] intervals."""
    valid = [(s, e) for s, e in intervals if e > s + _EPS]
    if not valid:
        return []
    valid.sort(key=lambda iv: (iv[0], iv[1]))
    merged: list[tuple[float, float]] = [valid[0]]
    for start, end in valid[1:]:
        prev_start, prev_end = merged[-1]
        if start <= prev_end + _EPS:
            if end > prev_end:
                merged[-1] = (prev_start, end)
        else:
            merged.append((start, end))
    return merged


def _percentile(sorted_values: list[float], pct: float) -> float:
    """Compute linear-interpolation percentile matching NumPy and our TS mirror."""
    n = len(sorted_values)
    if n == 0:
        return 0.0
    if n == 1:
        return sorted_values[0]
    rank = (pct / 100.0) * (n - 1)
    low = int(rank)
    high = min(low + 1, n - 1)
    frac = rank - low
    return sorted_values[low] + frac * (sorted_values[high] - sorted_values[low])


def _compute_depths(
    spans_by_id: dict[str, Span],
    children: dict[str, list[str]],
    roots: list[str],
) -> dict[str, int]:
    depth: dict[str, int] = {}
    queue: deque[tuple[str, int]] = deque((rid, 0) for rid in roots)
    while queue:
        sid, d = queue.popleft()
        if sid in depth:
            continue
        depth[sid] = d
        for cid in children.get(sid, []):
            if cid not in depth:
                queue.append((cid, d + 1))
    # Cycle fallback: assign remaining spans depth 0
    for sid in spans_by_id:
        depth.setdefault(sid, 0)
    return depth


class _LatestFirst:
    """Hands out spans going back in time: the one that ended last before a given moment."""

    def __init__(self, spans: Iterable[Span], prefer: Callable[[Span], tuple]) -> None:
        self._spans = sorted(spans, key=lambda s: -s.end_ms)
        self._prefer = prefer
        self._next = 0
        self._running: list[tuple[tuple, int, Span]] = []

    def pick(self, lower: float, upper: float) -> Optional[Span]:
        """Return the span with the latest end inside [lower, upper]; `upper` must not grow between calls."""
        limit = upper
        while True:
            while self._next < len(self._spans) and self._spans[self._next].end_ms >= limit - _EPS:
                span = self._spans[self._next]
                heappush(self._running, (self._prefer(span), self._next, span))
                self._next += 1
            while self._running:
                span = self._running[0][2]
                if min(span.end_ms, upper) > max(span.start_ms, lower) + _EPS:
                    return span
                heappop(self._running)
            if self._next == len(self._spans) or self._spans[self._next].end_ms <= lower + _EPS:
                return None
            limit = self._spans[self._next].end_ms


class _Window:
    """A stretch of one span that the backward walk is working through."""

    __slots__ = ("span", "start", "end", "children", "after", "followed")

    def __init__(self, span: Span, start: float, end: float, children: _LatestFirst, after: Optional[Span]) -> None:
        self.span = span
        self.start = start
        self.end = end
        self.children = children
        self.after = after  # the span that begins where the rest of this window ends
        self.followed: set[str] = set()


def _compute_critical_path(
    spans_by_id: dict[str, Span],
    children: dict[str, list[str]],
    wall_ms: float,
    trace_start_ms: float,
    trace_end_ms: float,
) -> CriticalPathResult:
    """Walk back from the end of the trace, always continuing with what the next span was waiting for.

    Inside a span that is an explicit `depends_on` predecessor of the span just left, otherwise the
    child that ended last; time in between belongs to the enclosing span. Every moment in which some
    span runs is on the path, except while a `depends_on` edge outside any running parent is waiting.
    """
    segments: list[CriticalPathSegment] = []
    open_ids: set[str] = set()

    def _emit(span: Span, start: float, end: float) -> None:
        if end > start + _EPS:
            segments.append(
                CriticalPathSegment(
                    span_id=span.id,
                    name=span.name,
                    service=span.service,
                    start_ms=start,
                    end_ms=end,
                    duration_ms=end - start,
                )
            )

    def _predecessor(span: Span, lower: float, upper: float, followed: set[str]) -> Optional[Span]:
        """The `depends_on` target of `span` that finished last, if it finished inside (lower, upper]."""
        best: Optional[Span] = None
        for dep_id in span.depends_on:
            dep = spans_by_id.get(dep_id)
            if dep is None or dep_id in open_ids or dep_id in followed:
                continue
            if lower + _EPS < dep.end_ms <= upper + _EPS:
                if best is None or (dep.end_ms, dep.duration_ms) > (best.end_ms, best.duration_ms):
                    best = dep
        return best

    def _walk(span: Span, start: float, end: float, after: Optional[Span] = None) -> None:
        """Attribute [start, end] of `span` to itself and its descendants. Not recursive: traces nest deeply."""
        stack: list[_Window] = []

        def _enter(span: Span, start: float, end: float, after: Optional[Span]) -> None:
            if end <= start + _EPS:
                return
            open_ids.add(span.id)
            kids = [spans_by_id[cid] for cid in children.get(span.id, ()) if cid not in open_ids]
            stack.append(_Window(span, start, end, _LatestFirst(kids, lambda s: (-s.duration_ms,)), after))

        _enter(span, start, end, after)
        while stack:
            win = stack[-1]
            step: Optional[Span] = None
            if win.end > win.start + _EPS:
                if win.after is not None and win.after.depends_on:
                    step = _predecessor(win.after, win.start, win.end, win.followed)
                    if step is not None:
                        win.followed.add(step.id)
                if step is None:
                    step = win.children.pick(win.start, win.end)
                if step is None:
                    _emit(win.span, win.start, win.end)
            if step is None:
                open_ids.discard(win.span.id)
                stack.pop()
                continue
            step_end = min(step.end_ms, win.end)
            step_start = min(max(step.start_ms, win.start), step_end)
            _emit(win.span, step_end, win.end)
            win.end = step_start
            win.after = step
            _enter(step, step_start, step_end, None)

    def _running_owner(span: Span, moment: float) -> Optional[Span]:
        """`span` or its nearest ancestor that was already running just before `moment`."""
        seen: set[str] = set()
        current: Optional[Span] = span
        while current is not None and current.id not in seen:
            if current.start_ms < moment - _EPS and current.end_ms >= moment - _EPS:
                return current
            seen.add(current.id)
            current = spans_by_id.get(current.parent_id) if current.parent_id else None
        return None

    def _is_child(span: Span) -> bool:
        return span.parent_id is not None and span.parent_id in spans_by_id

    everything = _LatestFirst(spans_by_id.values(), lambda s: (_is_child(s), -s.duration_ms))
    followed: set[str] = set()
    moment = trace_end_ms
    left: Optional[Span] = None
    while moment > trace_start_ms + _EPS:
        # The span just left may be a child that outlived its parent: go back to whichever
        # ancestor was running, then to an explicit predecessor, then to any span at all.
        step = _running_owner(left, moment) if left is not None else None
        after = left if step is not None and step is not left else None
        if step is None and left is not None:
            step = _predecessor(left, trace_start_ms, moment, followed)
            if step is not None:
                followed.add(step.id)
        if step is None:
            step = everything.pick(trace_start_ms, moment)
        if step is None:
            break
        done = len(segments)
        _walk(step, step.start_ms, min(step.end_ms, moment), after)
        moment = min(step.start_ms, moment)
        left = spans_by_id[segments[-1].span_id] if len(segments) > done else step

    # Sort chronologically and merge adjacent segments from the same span
    segments.sort(key=lambda seg: (seg.start_ms, seg.end_ms))
    coalesced: list[CriticalPathSegment] = []
    for seg in segments:
        if (
            coalesced
            and coalesced[-1].span_id == seg.span_id
            and seg.start_ms <= coalesced[-1].end_ms + _EPS
        ):
            prev = coalesced[-1]
            new_end = max(prev.end_ms, seg.end_ms)
            coalesced[-1] = CriticalPathSegment(
                span_id=prev.span_id,
                name=prev.name,
                service=prev.service,
                start_ms=prev.start_ms,
                end_ms=new_end,
                duration_ms=new_end - prev.start_ms,
            )
        else:
            coalesced.append(seg)

    span_contrib: dict[str, float] = defaultdict(float)
    span_ids: list[str] = []
    span_names: list[str] = []
    op_keys: list[str] = []
    seen_ids: set[str] = set()
    for seg in coalesced:
        span_contrib[seg.span_id] += seg.duration_ms
        if seg.span_id not in seen_ids:
            seen_ids.add(seg.span_id)
            span_ids.append(seg.span_id)
            span_names.append(seg.name)
            op_keys.append(f"{seg.service}::{seg.name}")

    total_ms = sum(seg.duration_ms for seg in coalesced)
    coverage_pct = (total_ms / wall_ms * 100.0) if wall_ms > _EPS else (100.0 if coalesced else 0.0)
    longest_span_id = max(span_contrib.items(), key=lambda item: item[1])[0] if span_contrib else None

    return CriticalPathResult(
        span_ids=span_ids,
        span_names=span_names,
        op_keys=op_keys,
        total_ms=round(total_ms, 6),
        coverage_pct=round(min(coverage_pct, 100.0), 4),
        longest_span_id=longest_span_id,
        segments=coalesced,
    )


def analyze_trace(trace: Trace) -> TraceAnalysis:
    """Compute self-time, critical path, idle gaps, parallelism factor, and operation stats."""
    spans = trace.spans
    if not spans:
        return TraceAnalysis(
            name=trace.name,
            format=trace.format,
            span_count=0,
            root_span_id=None,
            trace_start_ms=0.0,
            trace_end_ms=0.0,
            wall_ms=0.0,
            sum_self_ms=0.0,
            sum_total_ms=0.0,
            parallelism_factor=0.0,
            error_count=0,
            error_rate_pct=0.0,
            idle_gaps=[],
            total_idle_ms=0.0,
            span_self_ms={},
            span_depth={},
            span_children={},
            critical_path=CriticalPathResult(
                span_ids=[],
                span_names=[],
                op_keys=[],
                total_ms=0.0,
                coverage_pct=0.0,
                longest_span_id=None,
                segments=[],
            ),
            stats=[],
            warnings=list(trace.warnings),
        )

    spans_by_id: dict[str, Span] = {}
    warnings = list(trace.warnings)
    for span in spans:
        if span.id in spans_by_id:
            warnings.append(f"Duplicate span id '{span.id}' encountered; keeping latest definition.")
        spans_by_id[span.id] = span

    children: dict[str, list[str]] = defaultdict(list)
    roots: list[str] = []
    for span in spans_by_id.values():
        if span.parent_id and span.parent_id in spans_by_id and span.parent_id != span.id:
            children[span.parent_id].append(span.id)
        else:
            roots.append(span.id)

    for cid_list in children.values():
        cid_list.sort(key=lambda cid: (spans_by_id[cid].start_ms, -spans_by_id[cid].duration_ms, cid))
    roots.sort(key=lambda rid: (spans_by_id[rid].start_ms, -spans_by_id[rid].duration_ms, rid))

    trace_start_ms = min(s.start_ms for s in spans_by_id.values())
    trace_end_ms = max(s.end_ms for s in spans_by_id.values())
    wall_ms = max(0.0, trace_end_ms - trace_start_ms)

    # Exact self-time using merged child intervals clipped to parent [start, end]
    span_self_ms: dict[str, float] = {}
    for span in spans_by_id.values():
        clipped: list[tuple[float, float]] = []
        for cid in children.get(span.id, []):
            child = spans_by_id[cid]
            cs = max(child.start_ms, span.start_ms)
            ce = min(child.end_ms, span.end_ms)
            if ce > cs + _EPS:
                clipped.append((cs, ce))
        merged = _merge_intervals(clipped)
        covered = sum(end - start for start, end in merged)
        span_self_ms[span.id] = round(max(0.0, span.duration_ms - covered), 6)

    # Idle gaps across entire trace timeline
    all_intervals = [(s.start_ms, s.end_ms) for s in spans_by_id.values()]
    merged_all = _merge_intervals(all_intervals)
    idle_gaps: list[IdleGap] = []
    for i in range(len(merged_all) - 1):
        gap_start = merged_all[i][1]
        gap_end = merged_all[i + 1][0]
        if gap_end > gap_start + _EPS:
            idle_gaps.append(
                IdleGap(
                    start_ms=round(gap_start, 6),
                    end_ms=round(gap_end, 6),
                    duration_ms=round(gap_end - gap_start, 6),
                )
            )
    total_idle_ms = round(sum(g.duration_ms for g in idle_gaps), 6)

    span_depth = _compute_depths(spans_by_id, children, roots)
    critical_path = _compute_critical_path(spans_by_id, children, wall_ms, trace_start_ms, trace_end_ms)
    cp_span_set = set(critical_path.span_ids)

    sum_self_ms = round(sum(span_self_ms.values()), 6)
    sum_total_ms = round(sum(s.duration_ms for s in spans_by_id.values()), 6)
    parallelism_factor = round(sum_self_ms / wall_ms, 4) if wall_ms > _EPS else 0.0
    error_count = sum(1 for s in spans_by_id.values() if s.status == "error")
    error_rate_pct = round(error_count / len(spans_by_id) * 100.0, 2)

    # Aggregate per-operation stats
    grouped: dict[str, list[Span]] = defaultdict(list)
    for span in spans_by_id.values():
        grouped[span.op_key].append(span)

    stats: list[SpanStat] = []
    for key, group in grouped.items():
        durations = sorted(s.duration_ms for s in group)
        total = sum(durations)
        self_total = sum(span_self_ms[s.id] for s in group)
        count = len(group)
        stats.append(
            SpanStat(
                key=key,
                name=group[0].name,
                service=group[0].service,
                count=count,
                total_ms=round(total, 6),
                self_ms=round(self_total, 6),
                mean_ms=round(total / count, 6),
                p50_ms=round(_percentile(durations, 50.0), 6),
                p95_ms=round(_percentile(durations, 95.0), 6),
                max_ms=round(durations[-1], 6),
                error_count=sum(1 for s in group if s.status == "error"),
                critical_path_count=sum(1 for s in group if s.id in cp_span_set),
            )
        )
    stats.sort(key=lambda st: (-st.self_ms, -st.total_ms, st.key))

    return TraceAnalysis(
        name=trace.name,
        format=trace.format,
        span_count=len(spans_by_id),
        root_span_id=roots[0] if roots else None,
        trace_start_ms=round(trace_start_ms, 6),
        trace_end_ms=round(trace_end_ms, 6),
        wall_ms=round(wall_ms, 6),
        sum_self_ms=sum_self_ms,
        sum_total_ms=sum_total_ms,
        parallelism_factor=parallelism_factor,
        error_count=error_count,
        error_rate_pct=error_rate_pct,
        idle_gaps=idle_gaps,
        total_idle_ms=total_idle_ms,
        span_self_ms=span_self_ms,
        span_depth=span_depth,
        span_children={k: list(v) for k, v in children.items()},
        critical_path=critical_path,
        stats=stats,
        warnings=warnings,
    )
