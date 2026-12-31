"""Tests for trace_diff.cli."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
SAMPLES_DIR = ROOT_DIR / "samples"


def _run_cli(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "trace_diff", *args],
        cwd=str(ROOT_DIR),
        capture_output=True,
        text=True,
        check=False,
    )


def test_cli_analyze_json_output() -> None:
    res = _run_cli("analyze", str(SAMPLES_DIR / "rag_pipeline_baseline.json"), "--json")
    assert res.returncode == 0
    payload = json.loads(res.stdout)
    assert payload["format"] == "flat"
    assert payload["wall_ms"] == 1840.0
    assert payload["span_count"] == 11


def test_cli_diff_exits_1_on_regression_threshold() -> None:
    res = _run_cli(
        "diff",
        str(SAMPLES_DIR / "ci_build_baseline.json"),
        str(SAMPLES_DIR / "ci_build_candidate.json"),
        "--markdown",
        "--fail-on-regression-pct",
        "15",
    )
    assert res.returncode == 1
    assert "Regression gate failed" in res.stdout
    assert "### Critical Path Shift" in res.stdout


def test_cli_diff_exits_0_on_improvement() -> None:
    res = _run_cli(
        "diff",
        str(SAMPLES_DIR / "checkout_n1_baseline.json"),
        str(SAMPLES_DIR / "checkout_n1_candidate.json"),
        "--markdown",
        "--fail-on-regression-pct",
        "15",
    )
    assert res.returncode == 0
    assert "Regression gate passed" in res.stdout


def test_cli_missing_file_exits_2() -> None:
    res = _run_cli("analyze", str(SAMPLES_DIR / "does_not_exist.json"))
    assert res.returncode == 2
    assert "error:" in res.stderr
