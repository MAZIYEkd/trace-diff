"""Exact self-time, idle-gap, percentile, and DAG critical-path analysis."""

from __future__ import annotations

from collections import defaultdict
from typing import Optional

from .models import (
    CriticalPathResult,
    CriticalPathSegment,
    IdleGap,
    Span,
    SpanStat,
    Trace,
    TraceAnalysis,
)

_EPS = 1e-9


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
    queue: list[tuple[str, int]] = [(rid, 0) for rid in roots]
    while queue:
        sid, d = queue.pop(0)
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


def _compute_critical_path(
    spans_by_id: dict[str, Span],
    children: dict[str, list[str]],
    wall_ms: float,
    trace_start_ms: float,
    trace_end_ms: float,
) -> CriticalPathResult:
    """Exact recursive critical path with merged parent-child waiting and explicit depends_on DAG edges."""
    if not spans_by_id:
        return CriticalPathResult(
            span_ids=[],
            span_names=[],
            op_keys=[],
            total_ms=0.0,
            coverage_pct=0.0,
            longest_span_id=None,
            segments=[],
        )

    # Pick terminal span ending at trace_end_ms (prefer root or longest duration on tie)
    terminal = max(
        spans_by_id.values(),
        key=lambda s: (
            round(s.end_ms, 9),
            1 if s.parent_id is None or s.parent_id not in spans_by_id else 0,
            s.duration_ms,
        ),
    )

    segments: list[CriticalPathSegment] = []
    visiting: set[str] = set()

    def _emit_segment(span: Span, start: float, end: float) -> None:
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

    def _follow_dependency(span: Span, target_start: float) -> None:
        """If span declares explicit depends_on edges, trace the latest finishing predecessor."""
        best_dep: Optional[Span] = None
        for dep_id in span.depends_on:
            dep = spans_by_id.get(dep_id)
            if dep is None or dep.id in visiting:
                continue
            if dep.end_ms <= target_start + _EPS:
                if best_dep is None or dep.end_ms > best_dep.end_ms + _EPS or (
                    abs(dep.end_ms - best_dep.end_ms) <= _EPS and dep.duration_ms > best_dep.duration_ms
                ):
                    best_dep = dep
        if best_dep is not None:
            _walk_span(best_dep, best_dep.start_ms, best_dep.end_ms)

    def _walk_span(span: Span, win_start: float, win_end: float) -> None:
        if win_end <= win_start + _EPS:
            return
        if span.id in visiting:
            _emit_segment(span, win_start, win_end)
            return

        visiting.add(span.id)
        try:
            cur_end = win_end
            # Candidate children that overlap the active window
            child_spans = [
                spans_by_id[cid]
                for cid in children.get(span.id, [])
                if cid in spans_by_id and cid not in visiting
            ]

            while cur_end > win_start + _EPS:
                best_child: Optional[Span] = None
                best_end = win_start
                for child in child_spans:
                    clipped_end = min(child.end_ms, cur_end)
                    clipped_start = max(child.start_ms, win_start)
                    if clipped_end <= clipped_start + _EPS:
                        continue
                    if clipped_end > best_end + _EPS or (
                        best_child is not None
                        and abs(clipped_end - best_end) <= _EPS
                        and child.duration_ms > best_child.duration_ms
                    ):
                        best_end = clipped_end
                        best_child = child

                if best_child is None:
                    # No more children in [win_start, cur_end]; span itself owns the remainder.
                    _emit_segment(span, win_start, cur_end)
                    break

                # Span itself owns the tail [best_end, cur_end]
                if cur_end > best_end + _EPS:
                    _emit_segment(span, best_end, cur_end)

                child_start = max(best_child.start_ms, win_start)
                _walk_span(best_child, child_start, best_end)

                # If child started after win_start and has explicit depends_on before child_start,
                # follow the dependency only when it bridges inside [win_start, child_start].
                if child_start > win_start + _EPS and best_child.depends_on:
                    best_dep: Optional[Span] = None
                    for dep_id in best_child.depends_on:
                        dep = spans_by_id.get(dep_id)
                        if dep is None or dep.id in visiting:
                            continue
                        if dep.end_ms <= child_start + _EPS and dep.end_ms > win_start + _EPS:
                            if best_dep is None or dep.end_ms > best_dep.end_ms + _EPS:
                                best_dep = dep
                    if best_dep is not None:
                        dep_end = min(best_dep.end_ms, child_start)
                        dep_start = max(best_dep.start_ms, win_start)
                        if dep_end > dep_start + _EPS:
                            _walk_span(best_dep, dep_start, dep_end)
                            cur_end = dep_start
                            continue

                cur_end = child_start
        finally:
            visiting.remove(span.id)

    _walk_span(terminal, terminal.start_ms, terminal.end_ms)

    # If terminal started after trace_start_ms (e.g., async child outliving parent or DAG chain),
    # walk backwards through explicit depends_on, parent span, or latest preceding span.
    safety = 0
    while safety < len(spans_by_id) + 5:
        safety += 1
        earliest = min((seg.start_ms for seg in segments), default=trace_end_ms)
        if earliest <= trace_start_ms + _EPS:
            break
        earliest_seg = min(segments, key=lambda seg: seg.start_ms)
        anchor = spans_by_id.get(earliest_seg.span_id)
        if anchor is None:
            break

        # 1. Explicit depends_on ending <= earliest
        prev_span: Optional[Span] = None
        for dep_id in anchor.depends_on:
            dep = spans_by_id.get(dep_id)
            if dep is not None and dep.start_ms < earliest - _EPS and dep.end_ms <= earliest + _EPS:
                if prev_span is None or dep.end_ms > prev_span.end_ms + _EPS:
                    prev_span = dep

        # 2. Enclosing parent active before earliest
        if prev_span is None and anchor.parent_id and anchor.parent_id in spans_by_id:
            parent = spans_by_id[anchor.parent_id]
            if parent.start_ms < earliest - _EPS:
                prev_span = parent

        # 3. Any span spanning across earliest
        if prev_span is None:
            covering = [
                s for s in spans_by_id.values()
                if s.start_ms < earliest - _EPS and s.end_ms >= earliest - _EPS
            ]
            if covering:
                prev_span = max(covering, key=lambda s: (s.start_ms, s.duration_ms))

        if prev_span is None:
            break

        win_end = min(prev_span.end_ms, earliest)
        if win_end <= prev_span.start_ms + _EPS:
            break
        _walk_span(prev_span, prev_span.start_ms, win_end)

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
