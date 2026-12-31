"""Tests for trace_diff.diff and Markdown PR report generation."""

from __future__ import annotations

from pathlib import Path

import pytest

from trace_diff.diff import diff_traces, render_markdown_report
from trace_diff.models import Span, Trace
from trace_diff.parsers import load_trace

SAMPLES_DIR = Path(__file__).resolve().parent.parent / "samples"


def test_checkout_n1_fix_shows_speedup_and_critical_path_shift() -> None:
    base = load_trace(SAMPLES_DIR / "checkout_n1_baseline.json")
    cand = load_trace(SAMPLES_DIR / "checkout_n1_candidate.json")
    report = diff_traces(base, cand)

    assert report.wall_delta_ms < 0
    assert report.wall_delta_pct is not None and report.wall_delta_pct < -60.0
    assert "postgres::SELECT order_item_pricing" in report.removed_ops
    assert "postgres::SELECT item_pricing_batch" in report.added_ops
    assert "postgres::SELECT order_item_pricing" in report.exited_cp
    assert "postgres::SELECT item_pricing_batch" in report.entered_cp
    assert "payment-gateway::POST /v1/charges" in report.retained_cp


def test_rag_pipeline_improves_parallelism_and_latency() -> None:
    base = load_trace(SAMPLES_DIR / "rag_pipeline_baseline.json")
    cand = load_trace(SAMPLES_DIR / "rag_pipeline_candidate.json")
    report = diff_traces(base, cand)

    assert report.wall_delta_pct is not None and report.wall_delta_pct < -55.0
    assert report.candidate_analysis.parallelism_factor > report.baseline_analysis.parallelism_factor
    assert "safety-sidecar::guardrail.pii_scan" in report.added_ops
    # Parallel guardrail should not be on the critical path
    assert "safety-sidecar::guardrail.pii_scan" not in report.candidate_analysis.critical_path.op_keys


def test_ci_build_regression_exceeds_40_pct_and_adds_retry_error() -> None:
    base = load_trace(SAMPLES_DIR / "ci_build_baseline.json")
    cand = load_trace(SAMPLES_DIR / "ci_build_candidate.json")
    report = diff_traces(base, cand, regression_pct_threshold=15.0)

    assert report.wall_delta_pct is not None and report.wall_delta_pct > 40.0
    assert report.has_regression is True
    assert report.error_delta == 1
    assert "ci-runner/test-worker::playwright.e2e_retry" in report.added_ops


def test_diff_zero_baseline_handles_pct_safely() -> None:
    base = Trace(name="empty", format="flat", spans=[])
    cand = Trace(
        name="one",
        format="flat",
        spans=[Span(id="1", parent_id=None, name="op", service="svc", start_ms=0, duration_ms=10)],
    )
    report = diff_traces(base, cand, regression_pct_threshold=10.0)
    assert report.wall_delta_pct is None
    assert report.has_regression is True


def test_markdown_report_contains_required_sections() -> None:
    base = load_trace(SAMPLES_DIR / "checkout_n1_baseline.json")
    cand = load_trace(SAMPLES_DIR / "checkout_n1_candidate.json")
    report = diff_traces(base, cand, regression_pct_threshold=15.0)
    md = render_markdown_report(report)

    assert "## trace-diff:" in md
    assert "| Wall Time |" in md
    assert "### Critical Path Shift" in md
    assert "### Operation Deltas" in md
    assert "Regression gate passed" in md
    assert "SELECT item_pricing_batch" in md
