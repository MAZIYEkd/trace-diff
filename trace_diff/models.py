"""Canonical data models for trace-diff."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Optional


@dataclass
class Span:
    """Canonical representation of a single execution span."""

    id: str
    parent_id: Optional[str]
    name: str
    service: str
    start_ms: float
    duration_ms: float
    status: str = "ok"
    attributes: dict[str, Any] = field(default_factory=dict)
    depends_on: list[str] = field(default_factory=list)

    @property
    def end_ms(self) -> float:
        return self.start_ms + self.duration_ms

    @property
    def op_key(self) -> str:
        return f"{self.service}::{self.name}"


@dataclass
class Trace:
    """Normalized execution trace independent of input format."""

    name: str
    format: str
    spans: list[Span]
    metadata: dict[str, Any] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)


@dataclass
class CriticalPathSegment:
    """A contiguous wall-clock interval owned by a single span on the critical path."""

    span_id: str
    name: str
    service: str
    start_ms: float
    end_ms: float
    duration_ms: float


@dataclass
class CriticalPathResult:
    """Result of exact DAG / parent-child critical path analysis."""

    span_ids: list[str]
    span_names: list[str]
    op_keys: list[str]
    total_ms: float
    coverage_pct: float
    longest_span_id: Optional[str]
    segments: list[CriticalPathSegment]


@dataclass
class IdleGap:
    """Uncovered wall-clock gap where no span was executing."""

    start_ms: float
    end_ms: float
    duration_ms: float


@dataclass
class SpanStat:
    """Aggregated latency statistics for a unique (service, name) operation."""

    key: str
    name: str
    service: str
    count: int
    total_ms: float
    self_ms: float
    mean_ms: float
    p50_ms: float
    p95_ms: float
    max_ms: float
    error_count: int
    critical_path_count: int


@dataclass
class TraceAnalysis:
    """Complete analysis output for a single trace."""

    name: str
    format: str
    span_count: int
    root_span_id: Optional[str]
    trace_start_ms: float
    trace_end_ms: float
    wall_ms: float
    sum_self_ms: float
    sum_total_ms: float
    parallelism_factor: float
    error_count: int
    error_rate_pct: float
    idle_gaps: list[IdleGap]
    total_idle_ms: float
    span_self_ms: dict[str, float]
    span_depth: dict[str, int]
    span_children: dict[str, list[str]]
    critical_path: CriticalPathResult
    stats: list[SpanStat]
    warnings: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class SpanDelta:
    """Per-operation comparison between baseline and candidate traces."""

    key: str
    name: str
    service: str
    status: str  # "regressed" | "improved" | "unchanged" | "added" | "removed"
    base_count: int
    cand_count: int
    count_delta: int
    base_total_ms: float
    cand_total_ms: float
    delta_total_ms: float
    delta_total_pct: Optional[float]
    base_self_ms: float
    cand_self_ms: float
    delta_self_ms: float
    delta_self_pct: Optional[float]
    base_p95_ms: float
    cand_p95_ms: float
    delta_p95_ms: float
    base_errors: int
    cand_errors: int
    in_base_cp: bool
    in_cand_cp: bool
    cp_shift: str  # "entered" | "exited" | "retained" | "none"


@dataclass
class TraceDiffReport:
    """Differential report comparing baseline and candidate traces."""

    baseline_name: str
    candidate_name: str
    baseline_analysis: TraceAnalysis
    candidate_analysis: TraceAnalysis
    wall_delta_ms: float
    wall_delta_pct: Optional[float]
    self_sum_delta_ms: float
    parallelism_delta: float
    span_count_delta: int
    error_delta: int
    added_ops: list[str]
    removed_ops: list[str]
    entered_cp: list[str]
    exited_cp: list[str]
    retained_cp: list[str]
    deltas: list[SpanDelta]
    has_regression: bool
    regression_pct_threshold: Optional[float] = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)
