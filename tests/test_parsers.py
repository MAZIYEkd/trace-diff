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


def _x(name: str, ts: float, dur: float, **more: object) -> dict[str, object]:
    return {"ph": "X", "pid": 1, "tid": 1, "name": name, "ts": ts, "dur": dur, **more}


def _be(ph: str, ts: float, name: str = "") -> dict[str, object]:
    return {"ph": ph, "pid": 1, "tid": 1, "name": name, "ts": ts}


def _parents(events: list[dict[str, object]]) -> dict[str, str | None]:
    """Parent name of every span by name."""
    spans = parse_trace(events).spans
    names = {s.id: s.name for s in spans}
    return {s.name: names[s.parent_id] if s.parent_id else None for s in spans}


def test_detect_format_chrome_array_that_opens_with_metadata() -> None:
    events = [{"ph": "M", "name": "process_name", "pid": 1, "args": {"name": "app"}}, _x("work", 0, 5)]
    assert detect_format(events) == "chrome"
    assert parse_trace(events).spans[0].service == "app"


@pytest.mark.parametrize("value", [7.4, "acid", None])
def test_flat_spans_with_an_unrelated_ph_field_stay_flat(value: object) -> None:
    trace = parse_trace([{"id": "a", "name": "assay", "startMs": 0, "durationMs": 5, "ph": value}])
    assert (trace.format, len(trace.spans)) == ("flat", 1)


def test_chrome_events_that_share_an_id_are_all_kept() -> None:
    trace = parse_trace([_x("a", 0, 1000, id="0x1"), _x("b", 2000, 1000, id="0x1"), _x("c", 2100, 10, id="0x1")])
    assert [s.name for s in trace.spans] == ["a", "b", "c"]
    assert len({s.id for s in trace.spans}) == 3
    assert trace.spans[0].id == "0x1"
    assert trace.spans[2].parent_id == trace.spans[1].id
    assert any("2 Chrome event(s) repeat an id" in w for w in trace.warnings)


@pytest.mark.parametrize("origin", [0, 123_456_789_012.345, 1_735_689_600_000_000])
def test_chrome_child_that_ends_with_its_parent_is_linked_at_any_epoch(origin: float) -> None:
    events = [_x("outer", origin + 4, 1000), _x("inner", origin + 704, 300)]
    assert _parents(events) == {"outer": None, "inner": "outer"}


def test_chrome_begin_end_pair_inside_a_complete_event() -> None:
    events = [
        _be("B", 0, "outer"), _x("middle", 10, 50), _be("B", 20, "inner"), _be("E", 30), _be("B", 70, "after"), _be("E", 80), _be("E", 100),
    ]
    assert _parents(events) == {"outer": None, "middle": "outer", "inner": "middle", "after": "outer"}


def test_chrome_begin_end_pairs_that_only_touch_are_siblings() -> None:
    events = [_be("B", 0, "first"), _be("E", 10), _be("B", 10, "second"), _be("E", 10)]
    assert _parents(events) == {"first": None, "second": None}


def test_chrome_events_in_any_order() -> None:
    events = [_be("E", 100), _be("B", 20, "inner"), _be("B", 0, "outer"), _be("E", 40)]
    trace = parse_trace(events)
    assert {s.name: (s.start_ms, s.duration_ms) for s in trace.spans} == {"inner": (0.02, 0.02), "outer": (0.0, 0.1)}
    assert _parents(events) == {"outer": None, "inner": "outer"}
