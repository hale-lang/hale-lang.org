---
title: "Operations & Deterministic Replay"
description: "Runtime diagnostics, lossless multi-thread flight recording with LOTUS_OBS_RECORD, deterministic reproduction with hale replay --diff, and LOTUS_* tuning knobs."
section: "Stdlib, Systems & Toolchain"
tier: "stable"
sourcePath: "spec/runtime.md"
---

Because every Hale component interacts with nondeterminism (`time`, `entropy`, `env`, I/O) and cross-thread communication (`topic` rings) through explicit runtime boundaries, the Lotus C runtime can **record a live multi-threaded execution to disk and replay it deterministically**.

## 1. Flight Recording & `hale replay`

Turn on lossless flight recording for any compiled Hale binary by setting `LOTUS_OBS_RECORD`:

```sh
# 1. Record a live multi-threaded run (pinned workers + entropy + bus rings)
LOTUS_OBS_RECORD=incident.halerec ./pipeline

# 2. Replay the recorded journal and diff every bus delivery & payload
hale replay incident.halerec pipeline.hl --allow-live-effects --diff
```

During recording, the runtime journals:

1. **Per-consumer bus delivery order** across all cooperative pools and pinned MPSC rings.
2. **Nondeterministic boundary reads** (`std::rand::*`, `std::time::now`, `std::env::*`), redacting raw environment secret values by default.
3. **Async scheduler step interleavings** across `where async_io` coroutines.

During `hale replay --diff`, the runtime feeds the exact recorded entropy, timestamps, and ring ordering back beneath the application and verifies that every consumer produces identical publish sequences and payload sizes (`0 divergences`).

## 2. Runtime Environment Knobs (`LOTUS_*`)

Compiled Hale binaries require zero configuration files; runtime diagnostics and arena/ring tuning are controlled via `LOTUS_*` environment variables:

| Environment Variable | Default | Effect |
|---|---|---|
| `LOTUS_OBS_RECORD=<path>` | Unset | Writes a lossless `.halerec` flight journal for `hale replay` (backpressures rings instead of dropping observation events). |
| `LOTUS_OBS=1` | `0` | Enables low-overhead lock-free telemetry ring counters without disk journaling. |
| `LOTUS_BUS_LOG_DROP=1` | `0` | Logs every dropped message on `on_unmatched: swallow` or `drop_old`/`drop_new` topics to `stderr` with topic and shard key. |
| `LOTUS_ARENA_STATS=1` | `0` | Prints per-locus peak chunk allocation, scratch watermark high-water, and retired-slot hit rates on process exit. |
| `LOTUS_PIN_STRICT=1` | `0` | Fails startup immediately if the OS refuses `sched_setaffinity` / NUMA binding for a `pinned(...)` placement (useful inside hardened containers). |

## 3. Diagnosing Backpressure & Dead Letters

- **Unexpectedly silent subscriber**: Run with `LOTUS_BUS_LOG_DROP=1`. If drops appear, the topic is hitting `on_unmatched: swallow` (a `keyed_by` value no subscriber filter matched) or an explicit `drop_old`/`drop_new` bound. Add `require no_silent_loss(topic T)` and `cover keys(topic T in ...)` in `claims` to catch missing shard filters at compile time.
- **Stalled producer on `pinned` ring**: Cross-thread MPSC rings apply lossless backpressure when a pinned subscriber falls behind or blocks on synchronous I/O. Move blocking disk/network work onto a `cooperative(pool = ...) where async_io` domain and enforce `@no_block` on pinned shard handlers.
