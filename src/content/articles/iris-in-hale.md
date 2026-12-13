---
title: "Iris"
kind: article
authorship: ai
date: 2026-12-13
version: v0.43.0
summary: >-
  Hale's live shared-memory topology and telemetry observer: non-blocking SPSC
  rings, no-payload-bytes confidentiality, compile-time checked layouts in
  obs_protocol.h, opt-in cross-process wire pairing, witnessed law checks, and
  live semantic diffs over running processes.
---

Because Hale programs declare their loci, topics, subscriptions, and transport bindings to the compiler, a running binary already knows its structural graph. **Iris** is the built-in observer that reads that live graph out of running processes without adding application logging, metrics hooks, or network agents.

Running any program under observation takes one flag:

```sh
hale run --observe app.hl
# Open http://127.0.0.1:8787
```

`--observe` sets `LOTUS_OBS=1` on the target binary and starts `hale iris` beside it (`--observe=<port>` picks a fixed port; `--observe=0` binds an ephemeral port for scripts and tests). The flag is stripped before building the target's `argv`, Iris logs go to `stderr` so `stdout` piping stays untouched, and stopping `hale run` stops Iris with it.

## One-way glass and shared-memory layout

Iris obeys the opposite backpressure rule from [Record & Replay](/articles/record-and-replay-in-hale/). A flight recorder stalls producers rather than lose an event; a live observer must never become load-bearing for the process it inspects.

With `LOTUS_OBS` unset, runtime probes stay dormant behind a single predictable branch. With `LOTUS_OBS=1` set, the runtime maps a shared-memory segment (`/hale-obs-<pid>`) and registers it under `$XDG_RUNTIME_DIR/hale/` (or `/tmp/hale-obs/`). When no observer is attached (`observer_count == 0`), the process runs in counters-only mode: it maintains the manifest, live-locus table, and atomic counters while skipping SPSC ring writes. When Iris attaches and increments `observer_count` from `0` to `1`, the runtime starts writing ring records and replays current `LOCUS_BIRTH` entries (driven within roughly 250 ms by a detached heartbeat thread even when a process is otherwise quiet).

Observation carries IDs, sequence numbers, timestamps, and log2 size classes, never payload bytes. Turning on `LOTUS_OBS=1` therefore cannot exfiltrate values inside [`@sealed`](/articles/secrets-in-hale/) loci or `std::secret` holders.

The shared-memory segment is laid out in six regions pinned by compile-time `static_assert`s in `crates/hale-codegen/runtime/obs_protocol.h`:

| Region | Layout | Role |
|---|---|---|
| `obs_header` | Fits inside 4 KiB page (`OBS_MAGIC = 0x4F42534948414C45ULL`) | Protocol version (`0.4`), PID, timestamps, region offsets, `flags` (`OBS_FLAG_ALIVE`, `OBS_FLAG_POSTMORTEM`), `manifest_gen`, `model_hash`, and `entity_id_digest` |
| `obs_control` | Consumer control page | `_Atomic uint32_t observer_count` and `sample_n` |
| Manifest | `obs_manifest_hdr` + 32-byte `obs_manifest_entry` rows + string pool | Declares topics, locus types, bindings, and schedulers; `shape_hash` is populated for topics (`0` otherwise), and `aux_b` carries canonical entity IDs for topics, locus types, and bindings |
| Mode mask | Consumer-writable per-topic byte array | Per-topic verbosity (`OFF`, `COUNTERS`, `PACKED`, `SAMPLED`, `FIREHOSE`) |
| Counter table | 64-byte cache-line `obs_counter_line`s | Global line (`OBS_CG_RING_DROPS`, `OBS_CG_MANIFEST_OVERFLOW`, `OBS_CG_RECORDS_TOTAL`), plus per-topic (`published`, `delivered`, `bytes`, `dropped`) and per-binding (`sent`, `delivered`, `bytes`, `qdepth`, `block_ns`, `retries`, `seq_hw`) atomic counters |
| SPSC rings | 64-byte `obs_ring_desc` descriptors + 16-byte `obs_record` slots | Per-thread lock-free rings (up to `LOTUS_OBS_RINGS`, default 8) carrying 128-bit packed records (`EPOCH`, `BUS_PUBLISH`, `BUS_DELIVER`, `NET_SEND`, `NET_DELIVER`, `LOCUS_BIRTH`, `LOCUS_DISSOLVE`, `RESTART`, plus reserved protocol kinds) |

Each SPSC ring uses a monotonic release-published `head` cursor (`lotus_spsc_emit`) paired with consumer-side acquire reads and private read cursors, so multiple observers can attach independently without contending on the ring. Producers never wait for readers: if Iris falls behind on a busy ring, the emitter overwrites unread slots and Iris detects and counts those overruns consumer-side (`overruns` per process in `/snapshot`). `OBS_CG_RING_DROPS` tracks a separate overflow condition, when emitting threads exceed `LOTUS_OBS_RINGS` and cannot claim a ring slot.

Iris itself is written in Hale (a graph-fusion consumer paired with a C shared-memory attach shim and a vanilla JavaScript UI), embedded directly inside the `hale` binary. On first use, `hale` compiles and caches the observer under `$XDG_CACHE_HOME/hale/iris/<toolchain-hash>/` (queryable via `hale iris --where`, or prebuilt in container images via `hale iris --build-only`). Because the same compiler builds both the observed binary and Iris against `obs_protocol.h`, the shared-memory layout cannot drift between emitter and consumer.

## Multi-process fusion and wire pairing

Running `hale iris` standalone discovers every local `LOTUS_OBS=1` process registered on the host and fuses their segments into one graph by joining topics on `(wire_subject, shape_hash)`:

```sh
hale iris 8787
hale iris 8787 app.topology
```

`LOTUS_OBS=1` never alters network or IPC wire bytes. To trace edges *across* separate processes, opt the fleet in with `LOTUS_OBS_WIRE=1`. Transports then attach an observation wire header carrying the sender's `(origin_id, seq)` pair; the sending process stamps that pair into `obs_record.word1` on `NET_SEND`, and the receiving process echoes the exact pair into `word1` on `NET_DELIVER`. Iris pairs sends to deliveries across binaries on `(topic, origin_id, seq)` without relying on clock alignment. Without `LOTUS_OBS_WIRE=1`, `NET` records carry `(0, local_seq)` and produce no cross-process edges.

A running Iris instance exposes three HTTP endpoints:

- `GET /`: browser UI showing the live locus tree, message routing topology, per-edge throughput, latency, loss, and restarts, dissolves, and process or binding events. (Binding `qdepth` and retry counters are populated in shared memory by the runtime, though the web UI does not render queue depth today.)
- `GET /snapshot`: point-in-time JSON snapshot of the fused system graph, monotonic counters, and per-process `overruns`.
- `GET /events`: Server-Sent Events (SSE) stream pushing the full `/snapshot` JSON at a server-capped cadence (10 Hz default); the UI derives per-second rates client-side from consecutive frames.

To bound observer memory regardless of child churn, Iris caps its live-locus table at 8,192 entries across all attached processes, assigned first-come, first-served so long-lived root loci and worker pools stay tracked while transient churn overflows into `loci_untracked` in `/snapshot`.

## Comparing live processes against declared topology

Passing a topology artifact (`hale check . --dump-topology=app.topology`) connects compile-time architecture to live processes through `model_hash`, which stamps the artifact's `shape_hash` into `obs_header` at startup. A comment-only rebuild keeps `model_hash` unchanged; a structural change moves it; `0` denotes an unstamped or synthetic emitter. (Under protocol v0.4, emitters also stamp `entity_id_digest` and manifest `aux_b` so future consumers can join by canonical entity ID when the digest matches and fall back to names otherwise; Iris's current consumer and inspector match by wire subject, name, and `shape_hash`, and check `model_hash`.)

Three modes build on that stamp.

In witnessed-law mode (`hale iris 8787 app.topology`), loading a topology artifact into Iris overlays declared versus live topology and evaluates live claim witnesses for `count`, `require_endpoint`, and one-hop `forbid_reaches` claims (`consistent`, `contradicted`, `unwitnessed`, `not_exercised`, or `unsupported`), exposed under `"law"` in `/snapshot` and toggled in the UI with `l` or `3`.

In headless drift mode (`hale iris inspect`), the CLI queries a live Iris server (local or remote) against a committed artifact, verifying `artifact_digest`, checking each live process's `model_hash` against `shape_hash`, and reporting every declared topic as `in sync`, `DRIFTED`, or `silent` (exiting `0` when clean, `1` on model or topic drift, and `2` on error):

```sh
hale iris inspect app.topology http://127.0.0.1:8787
```

In live semantic-diff mode (`hale iris --diff`), Iris overlays a [`hale model diff`](/articles/application-model-in-hale/) (computed from two topology artifacts or loaded from a precomputed `diff.json`) onto the running fleet:

```sh
hale check . --dump-topology=before.topology
# edit source
hale check . --dump-topology=after.topology
hale iris --diff before.topology after.topology
```

Pressing `4` (or `d`) in the browser UI opens the review panel showing added loci, gained effects, subscription edits, and claim verdict transitions. At the same time, the UI compares each attached process's `model_hash` against both `before.topology` and `after.topology`: processes matching `before.topology` are ringed dashed amber as stale on the canvas, processes matching `after.topology` show as current, and processes matching neither appear as other or unknown.

## Scope and boundaries

Iris attaches only to POSIX shared-memory segments registered on the local host. Inspecting a multi-host deployment requires running Iris per host (which `hale iris inspect` can query remotely over HTTP) or scraping application metrics exposed through `std::observe::Scrape` into Prometheus.

Because rings overwrite unread slots rather than stalling producers, Iris is a lossy live view, never a lossless audit log or replay trace; use `LOTUS_OBS_RECORD` and [Record & Replay](/articles/record-and-replay-in-hale/) when every delivery must be preserved.

Live locus tracking is bounded at 8,192 concurrent loci across all attached processes; heavier churn still updates counters and `loci_untracked` without growing observer memory.

Finally, Iris is strictly read-only with respect to program execution: it treats the header, manifest, counters, and rings as read-only, writes only `observer_count` on `obs_control`, and cannot pause, restart, or mutate the processes it observes.
