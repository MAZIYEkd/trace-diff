"""trace-diff: zero-dependency local-first execution trace and critical-path diff analyzer."""

from .analyze import analyze_trace
from .diff import diff_traces, render_markdown_report
from .models import (
    CriticalPathResult,
    CriticalPathSegment,
    IdleGap,
    Span,
    SpanDelta,
    SpanStat,
    Trace,
    TraceAnalysis,
    TraceDiffReport,
)
from .parsers import detect_format, load_trace, parse_trace

__all__ = [
    "CriticalPathResult",
    "CriticalPathSegment",
    "IdleGap",
    "Span",
    "SpanDelta",
    "SpanStat",
    "Trace",
    "TraceAnalysis",
    "TraceDiffReport",
    "analyze_trace",
    "detect_format",
    "diff_traces",
    "load_trace",
    "parse_trace",
    "render_markdown_report",
]

__version__ = "0.1.0"
