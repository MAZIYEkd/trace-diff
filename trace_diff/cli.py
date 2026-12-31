"""Command-line interface for trace-diff."""

from __future__ import annotations

import argparse
import json
import sys
from typing import Optional, Sequence

from .analyze import analyze_trace
from .diff import diff_traces, render_markdown_report
from .parsers import load_trace


def _fmt_ms(val: float) -> str:
    return f"{val / 1000.0:.2f}s" if abs(val) >= 1000.0 else f"{val:.2f}ms"


def _cmd_analyze(args: argparse.Namespace) -> int:
    trace = load_trace(args.file)
    analysis = analyze_trace(trace)
    if args.json:
        print(json.dumps(analysis.to_dict(), indent=2))
        return 0

    print(f"Trace: {analysis.name} ({analysis.format})")
    print(
        f"Spans: {analysis.span_count} | Wall: {_fmt_ms(analysis.wall_ms)} | "
        f"Self Sum: {_fmt_ms(analysis.sum_self_ms)} | Parallelism: {analysis.parallelism_factor:.2f}x | "
        f"Errors: {analysis.error_count} ({analysis.error_rate_pct:.1f}%)"
    )
    print(
        f"Critical Path ({_fmt_ms(analysis.critical_path.total_ms)}, "
        f"{analysis.critical_path.coverage_pct:.1f}% of wall):"
    )
    print("  " + " -> ".join(analysis.critical_path.op_keys))
    print("")
    print(f"Top {args.top} Operations by Self Time:")
    print(f"{'Operation':<42} {'Count':>5} {'Total':>10} {'Self':>10} {'p95':>10} {'Err':>4}")
    for st in analysis.stats[: args.top]:
        label = st.key if len(st.key) <= 41 else st.key[:38] + "..."
        print(
            f"{label:<42} {st.count:>5} {_fmt_ms(st.total_ms):>10} "
            f"{_fmt_ms(st.self_ms):>10} {_fmt_ms(st.p95_ms):>10} {st.error_count:>4}"
        )
    if analysis.warnings:
        print("")
        print("Warnings:")
        for w in analysis.warnings:
            print(f"  - {w}")
    return 0


def _cmd_diff(args: argparse.Namespace) -> int:
    base = load_trace(args.baseline)
    cand = load_trace(args.candidate)
    report = diff_traces(base, cand, regression_pct_threshold=args.fail_on_regression_pct)

    if args.json:
        print(json.dumps(report.to_dict(), indent=2))
    elif args.markdown:
        print(render_markdown_report(report, max_rows=args.max_rows), end="")
    else:
        pct = f"{report.wall_delta_pct:+.1f}%" if report.wall_delta_pct is not None else "n/a"
        print(f"Diff: {report.baseline_name} -> {report.candidate_name}")
        print(
            f"Wall Time: {_fmt_ms(report.baseline_analysis.wall_ms)} -> "
            f"{_fmt_ms(report.candidate_analysis.wall_ms)} ({report.wall_delta_ms:+.2f}ms, {pct})"
        )
        print(
            f"Parallelism: {report.baseline_analysis.parallelism_factor:.2f}x -> "
            f"{report.candidate_analysis.parallelism_factor:.2f}x ({report.parallelism_delta:+.2f}x)"
        )
        if report.entered_cp or report.exited_cp:
            print("Critical Path Shift:")
            if report.entered_cp:
                print("  + Entered: " + ", ".join(report.entered_cp))
            if report.exited_cp:
                print("  - Exited:  " + ", ".join(report.exited_cp))
        print("")
        print(f"{'Operation':<42} {'Count':>9} {'Delta':>11} {'Self Δ':>10} {'Status':>10}")
        for d in report.deltas[: args.max_rows]:
            label = d.key if len(d.key) <= 41 else d.key[:38] + "..."
            cnt = f"{d.base_count}->{d.cand_count}"
            print(
                f"{label:<42} {cnt:>9} {d.delta_total_ms:+9.2f}ms "
                f"{d.delta_self_ms:+8.2f}ms {d.status:>10}"
            )

    if report.has_regression:
        return 1
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="trace-diff",
        description="Local-first execution trace & critical-path diff analyzer.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_analyze = sub.add_parser("analyze", help="Analyze a single trace JSON file.")
    p_analyze.add_argument("file", help="Path to OTLP, Chrome Trace, or flat span JSON file.")
    p_analyze.add_argument("--json", action="store_true", help="Output structured JSON.")
    p_analyze.add_argument("--top", type=int, default=15, help="Maximum operations to display.")
    p_analyze.set_defaults(func=_cmd_analyze)

    p_diff = sub.add_parser("diff", help="Diff baseline and candidate trace JSON files.")
    p_diff.add_argument("baseline", help="Path to baseline trace JSON file.")
    p_diff.add_argument("candidate", help="Path to candidate trace JSON file.")
    p_diff.add_argument("--markdown", action="store_true", help="Render Markdown PR comment report.")
    p_diff.add_argument("--json", action="store_true", help="Output structured JSON.")
    p_diff.add_argument("--max-rows", type=int, default=20, help="Maximum operation rows.")
    p_diff.add_argument(
        "--fail-on-regression-pct",
        type=float,
        default=None,
        help="Exit with code 1 if wall time regresses by at least this percentage.",
    )
    p_diff.set_defaults(func=_cmd_diff)
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
