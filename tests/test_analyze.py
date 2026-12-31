"""Tests for trace_diff.analyze."""

from __future__ import annotations

import random

import pytest

from trace_diff.analyze import analyze_trace
from trace_diff.models import Span, Trace


def test_empty_trace_analysis() -> None:
    analysis = analyze_trace(Trace(name="empty", format="flat", spans=[]))
    assert analysis.span_count == 0
    assert analysis.wall_ms == 0.0
    assert analysis.sum_self_ms == 0.0
    assert analysis.parallelism_factor == 0.0
    assert analysis.root_span_id is None
    assert analysis.critical_path.span_ids == []
    assert analysis.stats == []


def test_single_span_analysis() -> None:
    trace = Trace(
        name="single",
        format="flat",
        spans=[Span(id="s1", parent_id=None, name="only", service="svc", start_ms=0.0, duration_ms=42.5)],
    )
    analysis = analyze_trace(trace)
    assert analysis.span_count == 1
    assert analysis.wall_ms == pytest.approx(42.5)
    assert analysis.span_self_ms["s1"] == pytest.approx(42.5)
    assert analysis.parallelism_factor == pytest.approx(1.0)
    assert analysis.critical_path.span_ids == ["s1"]
    assert analysis.critical_path.total_ms == pytest.approx(42.5)
    assert analysis.critical_path.coverage_pct == pytest.approx(100.0)


def test_overlapping_children_self_time_merged_correctly() -> None:
    """Overlapping parallel children must NOT be double-subtracted from parent self time."""
    trace = Trace(
        name="overlap",
        format="flat",
        spans=[
            Span(id="root", parent_id=None, name="root", service="api", start_ms=0, duration_ms=100),
            Span(id="c1", parent_id="root", name="child1", service="db", start_ms=10, duration_ms=50),   # [10, 60]
            Span(id="c2", parent_id="root", name="child2", service="cache", start_ms=30, duration_ms=50), # [30, 80]
        ],
    )
    analysis = analyze_trace(trace)
    # Merged child union is [10, 80] = 70ms (NOT 50 + 50 = 100ms!)
    assert analysis.span_self_ms["root"] == pytest.approx(30.0)
    assert analysis.span_self_ms["c1"] == pytest.approx(50.0)
    assert analysis.span_self_ms["c2"] == pytest.approx(50.0)
    assert analysis.sum_self_ms == pytest.approx(130.0)
    assert analysis.parallelism_factor == pytest.approx(1.3)


def test_child_extending_beyond_parent_clipped_for_self_time() -> None:
    trace = Trace(
        name="async-child",
        format="flat",
        spans=[
            Span(id="p", parent_id=None, name="parent", service="api", start_ms=0, duration_ms=50),
            Span(id="c", parent_id="p", name="async_job", service="worker", start_ms=30, duration_ms=80), # [30, 110]
        ],
    )
    analysis = analyze_trace(trace)
    # Parent covers [0, 50], child overlaps [30, 50] = 20ms -> parent self = 30ms
    assert analysis.span_self_ms["p"] == pytest.approx(30.0)
    assert analysis.span_self_ms["c"] == pytest.approx(80.0)
    assert analysis.wall_ms == pytest.approx(110.0)
    # Critical path reaches full 110ms wall time without double counting
    assert analysis.critical_path.total_ms == pytest.approx(110.0)
    assert set(analysis.critical_path.span_ids) == {"p", "c"}


def test_critical_path_excludes_masked_parallel_span() -> None:
    trace = Trace(
        name="cp-mask",
        format="flat",
        spans=[
            Span(id="root", parent_id=None, name="req", service="gw", start_ms=0, duration_ms=100),
            Span(id="slow", parent_id="root", name="db.slow", service="pg", start_ms=10, duration_ms=70),
            Span(id="fast", parent_id="root", name="cache.fast", service="redis", start_ms=10, duration_ms=20),
            Span(id="ser", parent_id="root", name="serialize", service="gw", start_ms=82, duration_ms=16),
        ],
    )
    analysis = analyze_trace(trace)
    assert "slow" in analysis.critical_path.span_ids
    assert "ser" in analysis.critical_path.span_ids
    assert "fast" not in analysis.critical_path.span_ids
    assert analysis.critical_path.total_ms == pytest.approx(100.0)


def test_critical_path_follows_explicit_depends_on_dag() -> None:
    trace = Trace(
        name="dag",
        format="flat",
        spans=[
            Span(id="a", parent_id=None, name="build", service="ci", start_ms=0, duration_ms=40),
            Span(id="b", parent_id=None, name="test", service="ci", start_ms=40, duration_ms=60, depends_on=["a"]),
        ],
    )
    analysis = analyze_trace(trace)
    assert analysis.wall_ms == pytest.approx(100.0)
    assert analysis.critical_path.span_ids == ["a", "b"]
    assert analysis.critical_path.total_ms == pytest.approx(100.0)


def test_idle_gap_detection() -> None:
    trace = Trace(
        name="idle",
        format="flat",
        spans=[
            Span(id="s1", parent_id=None, name="phase1", service="svc", start_ms=0, duration_ms=20),
            Span(id="s2", parent_id=None, name="phase2", service="svc", start_ms=50, duration_ms=30),
        ],
    )
    analysis = analyze_trace(trace)
    assert len(analysis.idle_gaps) == 1
    assert analysis.idle_gaps[0].start_ms == pytest.approx(20.0)
    assert analysis.idle_gaps[0].end_ms == pytest.approx(50.0)
    assert analysis.total_idle_ms == pytest.approx(30.0)


def test_cycle_in_parent_ids_does_not_hang() -> None:
    trace = Trace(
        name="cycle",
        format="flat",
        spans=[
            Span(id="a", parent_id="b", name="opA", service="svc", start_ms=0, duration_ms=10),
            Span(id="b", parent_id="a", name="opB", service="svc", start_ms=2, duration_ms=15),
        ],
    )
    analysis = analyze_trace(trace)
    assert analysis.span_count == 2
    assert analysis.wall_ms == pytest.approx(17.0)
    assert len(analysis.critical_path.span_ids) >= 1


def test_per_operation_percentiles_and_error_counts() -> None:
    spans = [
        Span(id=f"q{i}", parent_id=None, name="query", service="db", start_ms=i * 10, duration_ms=float(d), status="error" if i == 4 else "ok")
        for i, d in enumerate([10, 20, 30, 40, 50])
    ]
    analysis = analyze_trace(Trace(name="pct", format="flat", spans=spans))
    assert len(analysis.stats) == 1
    st = analysis.stats[0]
    assert st.count == 5
    assert st.total_ms == pytest.approx(150.0)
    assert st.mean_ms == pytest.approx(30.0)
    assert st.p50_ms == pytest.approx(30.0)
    assert st.p95_ms == pytest.approx(48.0)
    assert st.max_ms == pytest.approx(50.0)
    assert st.error_count == 1
    assert analysis.error_rate_pct == pytest.approx(20.0)


def _span(sid: str, start: float, end: float, parent: str | None = None, depends_on: list[str] | None = None) -> Span:
    return Span(
        id=sid, parent_id=parent, name=sid, service="svc", start_ms=start, duration_ms=end - start,
        depends_on=depends_on or [],
    )


def _path(*spans: Span) -> list[tuple[str, float, float]]:
    analysis = analyze_trace(Trace(name="t", format="flat", spans=list(spans)))
    return [(seg.span_id, seg.start_ms, seg.end_ms) for seg in analysis.critical_path.segments]


def test_wait_after_a_depends_on_predecessor_belongs_to_the_parent() -> None:
    path = _path(_span("p", 0, 100), _span("a", 0, 40, "p"), _span("b", 60, 100, "p", ["a"]))
    assert path == [("a", 0, 40), ("p", 40, 60), ("b", 60, 100)]


def test_depends_on_chain_is_followed_to_its_start() -> None:
    path = _path(
        _span("p", 0, 100),
        _span("a", 0, 30, "p"),
        _span("other", 5, 48, "p"),
        _span("b", 50, 60, "p", ["a"]),
        _span("c", 60, 100, "p", ["b"]),
    )
    assert path == [("a", 0, 30), ("p", 30, 50), ("b", 50, 60), ("c", 60, 100)]


def test_wait_between_root_spans_joined_by_depends_on_is_not_given_to_an_unrelated_span() -> None:
    path = _path(_span("build", 0, 40), _span("other", 30, 55), _span("test", 60, 100, None, ["build"]))
    assert path == [("build", 0, 40), ("test", 60, 100)]


def test_depends_on_cycles_end() -> None:
    path = _path(_span("p", 0, 10), _span("a", 5, 5, "p", ["b"]), _span("b", 5, 5, "p", ["a"]), _span("c", 5, 10, "p", ["a"]))
    assert path == [("p", 0, 5), ("c", 5, 10)]


def test_zero_length_span_at_the_end_does_not_break_the_path() -> None:
    analysis = analyze_trace(Trace(name="t", format="flat", spans=[_span("a", 0, 1), _span("b", 5, 5)]))
    assert analysis.wall_ms == pytest.approx(5.0)
    assert [seg.span_id for seg in analysis.critical_path.segments] == ["a"]


def test_critical_path_continues_across_idle_gaps() -> None:
    assert _path(_span("a", 0, 10), _span("b", 20, 30), _span("c", 50, 60)) == [("a", 0, 10), ("b", 20, 30), ("c", 50, 60)]


def test_child_that_outlives_its_parent_leads_back_to_the_running_ancestor() -> None:
    path = _path(
        _span("root", 0, 80), _span("job", 10, 30, "root"), _span("late", 50, 100, "job"), _span("unrelated", 0, 90)
    )
    assert path == [("root", 0, 10), ("job", 10, 30), ("root", 30, 50), ("late", 50, 100)]


def test_deep_nesting_does_not_hit_the_recursion_limit() -> None:
    depth = 5000
    spans = [_span(f"s{i}", i, 2 * depth - i, f"s{i - 1}" if i else None) for i in range(depth)]
    analysis = analyze_trace(Trace(name="deep", format="flat", spans=spans))
    assert analysis.critical_path.total_ms == pytest.approx(2.0 * depth)
    assert analysis.span_depth[f"s{depth - 1}"] == depth - 1


@pytest.mark.parametrize("seed", range(200))
def test_critical_path_covers_every_moment_in_which_a_span_runs(seed: int) -> None:
    rng = random.Random(seed)
    spans = [_span("s0", 0, rng.randint(1, 60))]
    for i in range(1, rng.randint(2, 20)):
        parent = rng.choice(spans)
        start = rng.randint(max(0, int(parent.start_ms) - 8), int(parent.end_ms) + 8)
        spans.append(_span(f"s{i}", start, start + rng.randint(0, 25), rng.choice([parent.id, parent.id, None])))
    by_id = {s.id: s for s in spans}
    analysis = analyze_trace(Trace(name="t", format="flat", spans=spans))

    owner: dict[int, str] = {}
    for seg in analysis.critical_path.segments:
        for ms in range(round(seg.start_ms), round(seg.end_ms)):
            assert ms not in owner, "segments overlap"
            assert by_id[seg.span_id].start_ms <= ms < by_id[seg.span_id].end_ms, "owner is not running"
            owner[ms] = seg.span_id
    assert set(owner) == {ms for s in spans for ms in range(round(s.start_ms), round(s.end_ms))}
