"""Tests for trace_diff.parsers."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from trace_diff.parsers import detect_format, load_trace, parse_trace

SAMPLES_DIR = Path(__file__).resolve().parent.parent / "samples"


def test_detect_format_otlp() -> None:
    assert detect_format({"resourceSpans": []}) == "otlp"


def test_detect_format_chrome_dict_and_list() -> None:
    assert detect_format({"traceEvents": []}) == "chrome"
    assert detect_format([{"ph": "X", "ts": 100, "dur": 50, "name": "a"}]) == "chrome"


def test_detect_format_flat_array_and_wrapper() -> None:
    assert detect_format([]) == "flat"
    assert detect_format([{"id": "1", "name": "op", "startMs": 0, "durationMs": 5}]) == "flat"
    assert detect_format({"spans": []}) == "flat"


def test_detect_format_unknown_raises() -> None:
    with pytest.raises(ValueError, match="Unrecognized trace format"):
        detect_format({"foo": "bar"})


def test_otlp_nanosecond_and_attribute_parsing() -> None:
    payload = {
        "resourceSpans": [
            {
                "resource": {
                    "attributes": [
                        {"key": "service.name", "value": {"stringValue": "api-gw"}}
                    ]
                },
                "scopeSpans": [
                    {
                        "scope": {"name": "http.server"},
                        "spans": [
                            {
                                "spanId": "root",
                                "parentSpanId": "",
                                "name": "GET /items",
                                "startTimeUnixNano": "1700000000000000000",
                                "endTimeUnixNano": "1700000000125500000",
                                "status": {"code": 1},
                                "attributes": [
                                    {"key": "http.status_code", "value": {"intValue": "200"}},
                                    {"key": "cache.hit", "value": {"boolValue": False}},
                                    {"key": "sample.rate", "value": {"doubleValue": 0.25}},
                                    {
                                        "key": "tags",
                                        "value": {
                                            "arrayValue": {
                                                "values": [{"stringValue": "prod"}, {"stringValue": "jp"}]
                                            }
                                        },
                                    },
                                ],
                            },
                            {
                                "spanId": "child",
                                "parentSpanId": "root",
                                "name": "db.select",
                                "startTimeUnixNano": "1700000000010000000",
                                "endTimeUnixNano": "1700000000090000000",
                                "status": {"code": "STATUS_CODE_ERROR"},
                                "attributes": [],
                            },
                        ],
                    }
                ],
            }
        ]
    }
    trace = parse_trace(payload, name="otlp-test")
    assert trace.format == "otlp"
    assert len(trace.spans) == 2
    root = trace.spans[0]
    child = trace.spans[1]
    assert root.service == "api-gw"
    assert root.parent_id is None
    assert root.start_ms == pytest.approx(0.0)
    assert root.duration_ms == pytest.approx(125.5)
    assert root.status == "ok"
    assert root.attributes["http.status_code"] == 200
    assert root.attributes["cache.hit"] is False
    assert root.attributes["sample.rate"] == pytest.approx(0.25)
    assert root.attributes["tags"] == ["prod", "jp"]
    assert child.start_ms == pytest.approx(10.0)
    assert child.duration_ms == pytest.approx(80.0)
    assert child.status == "error"


def test_otlp_clock_skew_clamps_and_warns() -> None:
    payload = {
        "resourceSpans": [
            {
                "resource": {"attributes": [{"key": "service.name", "value": {"stringValue": "svc"}}]},
                "scopeSpans": [
                    {
                        "spans": [
                            {
                                "spanId": "skew",
                                "name": "skewed.op",
                                "startTimeUnixNano": "1000000000",
                                "endTimeUnixNano": "900000000",
                            }
                        ]
                    }
                ],
            }
        ]
    }
    trace = parse_trace(payload)
    assert len(trace.spans) == 1
    assert trace.spans[0].duration_ms == 0.0
    assert any("Clock skew" in w for w in trace.warnings)


def test_chrome_x_and_be_pairing_with_metadata() -> None:
    payload = {
        "traceEvents": [
            {"ph": "M", "pid": 1, "tid": 10, "name": "process_name", "args": {"name": "renderer"}},
            {"ph": "M", "pid": 1, "tid": 10, "name": "thread_name", "args": {"name": "main"}},
            {"ph": "B", "pid": 1, "tid": 10, "name": "frame", "ts": 1000},
            {"ph": "X", "pid": 1, "tid": 10, "name": "layout", "ts": 1200, "dur": 400},
            {"ph": "B", "pid": 1, "tid": 10, "name": "paint", "ts": 1700},
            {"ph": "E", "pid": 1, "tid": 10, "name": "paint", "ts": 2200},
            {"ph": "E", "pid": 1, "tid": 10, "name": "frame", "ts": 2500},
        ]
    }
    trace = parse_trace(payload, name="chrome-test")
    assert trace.format == "chrome"
    by_name = {s.name: s for s in trace.spans}
    assert by_name["frame"].service == "renderer/main"
    assert by_name["frame"].start_ms == pytest.approx(0.0)
    assert by_name["frame"].duration_ms == pytest.approx(1.5)
    assert by_name["layout"].start_ms == pytest.approx(0.2)
    assert by_name["layout"].duration_ms == pytest.approx(0.4)
    assert by_name["layout"].parent_id == by_name["frame"].id
    assert by_name["paint"].parent_id == by_name["frame"].id
    assert by_name["paint"].duration_ms == pytest.approx(0.5)


def test_chrome_unmatched_e_and_unclosed_b_warnings() -> None:
    payload = {
        "traceEvents": [
            {"ph": "E", "pid": 1, "tid": 1, "name": "stray_end", "ts": 500},
            {"ph": "B", "pid": 1, "tid": 1, "name": "dangling", "ts": 1000},
            {"ph": "X", "pid": 1, "tid": 1, "name": "done", "ts": 1200, "dur": 800},
        ]
    }
    trace = parse_trace(payload)
    assert len(trace.spans) == 2
    assert any("Unmatched" in w for w in trace.warnings)
    assert any("Unclosed" in w for w in trace.warnings)


def test_flat_json_normalization_and_snake_case() -> None:
    payload = [
        {"id": "a", "parent_id": None, "name": "root", "service": "web", "start_ms": 50, "duration_ms": 100},
        {"id": "b", "parent_id": "a", "name": "work", "service": "web", "start_ms": 70, "duration_ms": -5},
    ]
    trace = parse_trace(payload, name="flat-test")
    assert trace.spans[0].start_ms == pytest.approx(0.0)
    assert trace.spans[1].start_ms == pytest.approx(20.0)
    assert trace.spans[1].duration_ms == pytest.approx(0.0)
    assert any("negative duration" in w for w in trace.warnings)


def test_all_sample_files_parse_cleanly() -> None:
    expected = {
        "checkout_n1_baseline.json": "otlp",
        "checkout_n1_candidate.json": "otlp",
        "rag_pipeline_baseline.json": "flat",
        "rag_pipeline_candidate.json": "flat",
        "ci_build_baseline.json": "chrome",
        "ci_build_candidate.json": "chrome",
    }
    for fname, fmt in expected.items():
        trace = load_trace(SAMPLES_DIR / fname)
        assert trace.format == fmt
        assert len(trace.spans) >= 8
        # ensure valid JSON structure too
        json.loads((SAMPLES_DIR / fname).read_text(encoding="utf-8"))
