# trace-diff

A zero-dependency, local-first execution trace and critical-path diff analyzer. Compare any two traces in OpenTelemetry OTLP JSON, Chrome Trace Event JSON, or flat span JSON arrays — either in CI via Python CLI or directly in the browser with no data leaving your machine.

Live viewer: https://maziyekd.github.io/trace-diff/

## Why this exists

Flamegraphs show where time went in a single run, which makes it hard to answer two practical questions after a change:

1. Which operations actually regressed or sped up, once overlapping parallel work is accounted for?
2. Did the change shift the **critical path**, or did it optimize a branch that was already masked by a slower sibling?

`trace-diff` computes exact merged-interval self-time and walks the backward critical path across parent-child relationships and explicit `depends_on` edges, then reports both the structural diff and the per-operation delta table.

## Quick start (Python CLI)

Requires Python 3.10+ with zero third-party runtime dependencies.

```bash
# Analyze a single trace
python -m trace_diff analyze samples/checkout_n1_baseline.json

# Compare baseline vs candidate and render a Markdown PR comment
python -m trace_diff diff \
  samples/checkout_n1_baseline.json \
  samples/checkout_n1_candidate.json \
  --markdown

# Gate CI on wall-time regressions >= 15% (exits with code 1 on regression)
python -m trace_diff diff \
  samples/ci_build_baseline.json \
  samples/ci_build_candidate.json \
  --markdown \
  --fail-on-regression-pct 15
```

## Supported formats

Auto-detected from payload shape:

- **OpenTelemetry OTLP JSON** (`resourceSpans -> scopeSpans -> spans`). Timestamps are normalized by subtracting the minimum `startTimeUnixNano` in exact integer nanoseconds (`int` in Python, `BigInt` in TypeScript) before converting to float milliseconds, preventing IEEE 754 precision loss on 19-digit epoch timestamps.
- **Chrome Trace Event JSON** (`traceEvents`). Supports `ph: "X"` complete events, paired `ph: "B"/"E"` begin/end events (LIFO stack per `(pid, tid)`), and `process_name` / `thread_name` metadata events. Events may be in any order. When `args.parentId` is absent, the parent is the innermost span around the event on the same thread, compared in whole nanoseconds from the start of the trace. Chrome also uses `id` to group events, so when an `id` repeats, every event is kept and the later ones get an id of their own, with a warning.
- **Flat Span JSON** (array or `{ "spans": [...] }`). Accepts camelCase or snake_case fields (`id`, `parentId`, `name`, `service`, `startMs`, `durationMs`, `status`, `attributes`, `dependsOn`).

## Included sample pairs (`samples/`)

| Pair | Format | Scenario | Wall Time |
| --- | --- | --- | ---: |
| `checkout_n1_baseline` → `checkout_n1_candidate` | OTLP JSON | 12 sequential Postgres queries batched into 1 `ANY($1)` query | `624.0ms → 212.0ms (-66.0%)` |
| `rag_pipeline_baseline` → `rag_pipeline_candidate` | Flat JSON | Parallel hybrid retrieval + int8 rerank + KV prefix cache | `1.84s → 712.0ms (-61.3%)` |
| `ci_build_baseline` → `ci_build_candidate` | Chrome Trace | Uncached ESLint run + flaky Playwright retry | `14.20s → 20.16s (+42.0%)` |

## Algorithm notes & trade-offs

- **Self-time via merged child intervals**: Child spans are clipped to `[parent.start, parent.end]`, sorted, and merged before subtraction. Overlapping parallel children are never double-subtracted, so self-time stays bounded in `[0, duration]`.
- **Critical path walk**: Walks backward from the latest-ending span, attributing wall-clock intervals to the latest finishing child or explicit `depends_on` predecessor inside each active window. Shadowed parallel work is excluded from the critical path. The wait between a `depends_on` predecessor and its successor belongs to the enclosing span. A child that outlives its parent leads back to the nearest ancestor that was still running, and without one the walk continues with the span that ended last. The path therefore covers all the time in which some span runs, with one exception: a wait on a `depends_on` edge that no running parent encloses is left out, as idle gaps are. The walk uses its own stack, so nesting depth is not limited.
- **Limitations**:
  - Distributed clock skew (`end < start`) is clamped to `0ms` with a warning rather than modeled via NTP offsets. On the critical path, a child that starts before its parent may be cut at the parent's start.
  - Comparing a single baseline trace against a single candidate trace highlights structural and critical-path changes clearly, but does not replace multi-run p95/p99 load tests when variance is high.
  - Explicit cross-service async links (`depends_on` / `trace_diff.depends_on`) must be present to connect disjoint async spans accurately.

## Web app

The interactive viewer in `web/` mirrors the Python engine in TypeScript (`web/src/engine/traceEngine.ts`) and parses dropped or pasted JSON strictly in memory in the browser tab.

```bash
cd web
npm install
npm run dev
npm run build
```

Keyboard shortcuts: `/` focus search, `c` toggle critical path highlight, `r` reset zoom, `Esc` clear selection.

## Running tests

```bash
python -m pytest -v
```

## Repository layout

```text
trace_diff/    Pure-stdlib Python core library & CLI
samples/       Three before/after trace pairs (OTLP, Flat JSON, Chrome Trace)
tests/         Unit tests for parsers, analysis, diff, and CLI exit codes
web/           React + TypeScript + Vite local-first flamegraph & diff viewer
```

## Author

MA ZIYE — M.S. Student @ Kyushu University

- Home: https://maziyekd.github.io/
- Suite: [kv-lab](https://maziyekd.github.io/kv-lab/) · [trace-diff](https://maziyekd.github.io/trace-diff/) · [aegis-flow](https://maziyekd.github.io/aegis-flow/) · [prism-rag](https://maziyekd.github.io/prism-rag/) · [sentinel-eval](https://maziyekd.github.io/sentinel-eval/)
