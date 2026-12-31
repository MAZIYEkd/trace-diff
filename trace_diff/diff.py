"""Differential trace comparison and Markdown PR comment report generator."""

from __future__ import annotations

from typing import Optional

from .analyze import analyze_trace
from .models import SpanDelta, SpanStat, Trace, TraceAnalysis, TraceDiffReport

_EPS = 1e-6


def _pct_delta(base: float, cand: float) -> Optional[float]:
    if abs(base) <= _EPS:
        return None
    return round((cand - base) / base * 100.0, 2)


def _fmt_ms(val: float) -> str:
    if abs(val) >= 1000.0:
        return f"{val / 1000.0:.2f}s"
    return f"{val:.1f}ms"


def _fmt_signed_ms(val: float) -> str:
    sign = "+" if val > _EPS else ""
    return f"{sign}{_fmt_ms(val)}"


def _fmt_pct(val: Optional[float]) -> str:
    if val is None:
        return "n/a"
    sign = "+" if val > _EPS else ""
    return f"{sign}{val:.1f}%"


def diff_traces(
    baseline: Trace | TraceAnalysis,
    candidate: Trace | TraceAnalysis,
    regression_pct_threshold: Optional[float] = None,
) -> TraceDiffReport:
    """Compare baseline vs candidate traces and compute latency, critical path, and operation deltas."""
    base_analysis = baseline if isinstance(baseline, TraceAnalysis) else analyze_trace(baseline)
    cand_analysis = candidate if isinstance(candidate, TraceAnalysis) else analyze_trace(candidate)

    wall_delta_ms = round(cand_analysis.wall_ms - base_analysis.wall_ms, 6)
    wall_delta_pct = _pct_delta(base_analysis.wall_ms, cand_analysis.wall_ms)
    self_sum_delta_ms = round(cand_analysis.sum_self_ms - base_analysis.sum_self_ms, 6)
    parallelism_delta = round(cand_analysis.parallelism_factor - base_analysis.parallelism_factor, 4)
    span_count_delta = cand_analysis.span_count - base_analysis.span_count
    error_delta = cand_analysis.error_count - base_analysis.error_count

    base_stats: dict[str, SpanStat] = {st.key: st for st in base_analysis.stats}
    cand_stats: dict[str, SpanStat] = {st.key: st for st in cand_analysis.stats}

    base_cp_ops = set(base_analysis.critical_path.op_keys)
    cand_cp_ops = set(cand_analysis.critical_path.op_keys)

    entered_cp = sorted(cand_cp_ops - base_cp_ops)
    exited_cp = sorted(base_cp_ops - cand_cp_ops)
    retained_cp = sorted(base_cp_ops & cand_cp_ops)

    all_keys = sorted(set(base_stats.keys()) | set(cand_stats.keys()))
    added_ops: list[str] = []
    removed_ops: list[str] = []
    deltas: list[SpanDelta] = []

    for key in all_keys:
        b = base_stats.get(key)
        c = cand_stats.get(key)
        in_base_cp = key in base_cp_ops
        in_cand_cp = key in cand_cp_ops
        if in_base_cp and in_cand_cp:
            cp_shift = "retained"
        elif in_cand_cp:
            cp_shift = "entered"
        elif in_base_cp:
            cp_shift = "exited"
        else:
            cp_shift = "none"

        if b is None and c is not None:
            added_ops.append(key)
            deltas.append(
                SpanDelta(
                    key=key,
                    name=c.name,
                    service=c.service,
                    status="added",
                    base_count=0,
                    cand_count=c.count,
                    count_delta=c.count,
                    base_total_ms=0.0,
                    cand_total_ms=c.total_ms,
                    delta_total_ms=c.total_ms,
                    delta_total_pct=None,
                    base_self_ms=0.0,
                    cand_self_ms=c.self_ms,
                    delta_self_ms=c.self_ms,
                    delta_self_pct=None,
                    base_p95_ms=0.0,
                    cand_p95_ms=c.p95_ms,
                    delta_p95_ms=c.p95_ms,
                    base_errors=0,
                    cand_errors=c.error_count,
                    in_base_cp=False,
                    in_cand_cp=in_cand_cp,
                    cp_shift=cp_shift,
                )
            )
            continue

        if c is None and b is not None:
            removed_ops.append(key)
            deltas.append(
                SpanDelta(
                    key=key,
                    name=b.name,
                    service=b.service,
                    status="removed",
                    base_count=b.count,
                    cand_count=0,
                    count_delta=-b.count,
                    base_total_ms=b.total_ms,
                    cand_total_ms=0.0,
                    delta_total_ms=-b.total_ms,
                    delta_total_pct=-100.0 if b.total_ms > _EPS else None,
                    base_self_ms=b.self_ms,
                    cand_self_ms=0.0,
                    delta_self_ms=-b.self_ms,
                    delta_self_pct=-100.0 if b.self_ms > _EPS else None,
                    base_p95_ms=b.p95_ms,
                    cand_p95_ms=0.0,
                    delta_p95_ms=-b.p95_ms,
                    base_errors=b.error_count,
                    cand_errors=0,
                    in_base_cp=in_base_cp,
                    in_cand_cp=False,
                    cp_shift=cp_shift,
                )
            )
            continue

        assert b is not None and c is not None
        d_total = round(c.total_ms - b.total_ms, 6)
        d_self = round(c.self_ms - b.self_ms, 6)
        d_p95 = round(c.p95_ms - b.p95_ms, 6)
        d_total_pct = _pct_delta(b.total_ms, c.total_ms)
        d_self_pct = _pct_delta(b.self_ms, c.self_ms)

        if d_total > 0.05 or (d_total_pct is not None and d_total_pct > 1.0):
            status = "regressed"
        elif d_total < -0.05 or (d_total_pct is not None and d_total_pct < -1.0):
            status = "improved"
        else:
            status = "unchanged"

        deltas.append(
            SpanDelta(
                key=key,
                name=c.name,
                service=c.service,
                status=status,
                base_count=b.count,
                cand_count=c.count,
                count_delta=c.count - b.count,
                base_total_ms=b.total_ms,
                cand_total_ms=c.total_ms,
                delta_total_ms=d_total,
                delta_total_pct=d_total_pct,
                base_self_ms=b.self_ms,
                cand_self_ms=c.self_ms,
                delta_self_ms=d_self,
                delta_self_pct=d_self_pct,
                base_p95_ms=b.p95_ms,
                cand_p95_ms=c.p95_ms,
                delta_p95_ms=d_p95,
                base_errors=b.error_count,
                cand_errors=c.error_count,
                in_base_cp=in_base_cp,
                in_cand_cp=in_cand_cp,
                cp_shift=cp_shift,
            )
        )

    deltas.sort(key=lambda d: (-abs(d.delta_total_ms), d.key))

    has_regression = False
    if regression_pct_threshold is not None:
        if wall_delta_pct is not None and wall_delta_pct >= regression_pct_threshold:
            has_regression = True
        elif base_analysis.wall_ms <= _EPS and cand_analysis.wall_ms > _EPS:
            has_regression = True

    return TraceDiffReport(
        baseline_name=base_analysis.name,
        candidate_name=cand_analysis.name,
        baseline_analysis=base_analysis,
        candidate_analysis=cand_analysis,
        wall_delta_ms=wall_delta_ms,
        wall_delta_pct=wall_delta_pct,
        self_sum_delta_ms=self_sum_delta_ms,
        parallelism_delta=parallelism_delta,
        span_count_delta=span_count_delta,
        error_delta=error_delta,
        added_ops=added_ops,
        removed_ops=removed_ops,
        entered_cp=entered_cp,
        exited_cp=exited_cp,
        retained_cp=retained_cp,
        deltas=deltas,
        has_regression=has_regression,
        regression_pct_threshold=regression_pct_threshold,
    )


def render_markdown_report(report: TraceDiffReport, max_rows: int = 20) -> str:
    """Render a concise Markdown diff report suitable for GitHub PR comments."""
    base = report.baseline_analysis
    cand = report.candidate_analysis
    direction = "slower" if report.wall_delta_ms > _EPS else ("faster" if report.wall_delta_ms < -_EPS else "unchanged")

    lines = [
        f"## trace-diff: `{report.baseline_name}` -> `{report.candidate_name}`",
        "",
        "| Metric | Baseline | Candidate | Delta |",
        "| --- | ---: | ---: | ---: |",
        f"| Wall Time | {_fmt_ms(base.wall_ms)} | {_fmt_ms(cand.wall_ms)} | {_fmt_signed_ms(report.wall_delta_ms)} ({_fmt_pct(report.wall_delta_pct)}, {direction}) |",
        f"| Sum Self Time | {_fmt_ms(base.sum_self_ms)} | {_fmt_ms(cand.sum_self_ms)} | {_fmt_signed_ms(report.self_sum_delta_ms)} |",
        f"| Parallelism | {base.parallelism_factor:.2f}x | {cand.parallelism_factor:.2f}x | {report.parallelism_delta:+.2f}x |",
        f"| Spans | {base.span_count} | {cand.span_count} | {report.span_count_delta:+d} |",
        f"| Errors | {base.error_count} | {cand.error_count} | {report.error_delta:+d} |",
        "",
        "### Critical Path Shift",
        "",
    ]

    if not report.entered_cp and not report.exited_cp:
        lines.append("No change in operations on the critical path.")
    else:
        if report.entered_cp:
            lines.append("- **Entered**: " + ", ".join(f"`{op}`" for op in report.entered_cp))
        if report.exited_cp:
            lines.append("- **Exited**: " + ", ".join(f"`{op}`" for op in report.exited_cp))
        if report.retained_cp:
            lines.append("- **Retained**: " + ", ".join(f"`{op}`" for op in report.retained_cp))

    lines.extend(["", "### Operation Deltas", ""])
    lines.append("| Operation | Service | Count | Total Delta | Self Delta | p95 Delta | CP | Status |")
    lines.append("| --- | --- | ---: | ---: | ---: | ---: | --- | --- |")

    for d in report.deltas[:max_rows]:
        cp_label = {
            "entered": "+entered",
            "exited": "-exited",
            "retained": "retained",
            "none": "-",
        }[d.cp_shift]
        lines.append(
            f"| `{d.name}` | `{d.service}` | {d.base_count}->{d.cand_count} | "
            f"{_fmt_signed_ms(d.delta_total_ms)} ({_fmt_pct(d.delta_total_pct)}) | "
            f"{_fmt_signed_ms(d.delta_self_ms)} | {_fmt_signed_ms(d.delta_p95_ms)} | "
            f"{cp_label} | {d.status} |"
        )

    if len(report.deltas) > max_rows:
        lines.append("")
        lines.append(f"_Showing top {max_rows} of {len(report.deltas)} operations sorted by |delta_total_ms|._")

    if report.regression_pct_threshold is not None:
        lines.append("")
        if report.has_regression:
            lines.append(
                f"**Regression gate failed**: wall time delta ({_fmt_pct(report.wall_delta_pct)}) "
                f"exceeded threshold ({report.regression_pct_threshold:.1f}%)."
            )
        else:
            lines.append(
                f"Regression gate passed (threshold: {report.regression_pct_threshold:.1f}%)."
            )

    return "\n".join(lines) + "\n"
