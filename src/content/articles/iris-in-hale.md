---
title: "Iris"
kind: article
authorship: ai
section: Systems
order: 5
version: v0.43.0
summary: >-
  Watch a running Hale fleet's locus tree, message routes, and law without
  adding a line of logging. How Iris reads what the compiler already knows out
  of shared memory, and why it may lose detail but never slow the program down.
---

Dashboards show what someone remembered to measure. When a message stops arriving, the question is structural: which locus published it, who was subscribed, which process boundary it crossed. A Hale binary already knows all of that, because its loci, topics, subscriptions, and bindings were declared to the compiler. **Iris** reads that live graph out of running processes without adding logging, metrics hooks, or network agents.

Iris is itself a Hale program: a graph-fusion consumer paired with a C shared-memory attach shim and a vanilla JavaScript UI, embedded inside the `hale` binary. On first use, `hale` compiles and caches the observer under `$XDG_CACHE_HOME/hale/iris/<toolchain-hash>/` (falling back to `~/.cache/hale/iris/<toolchain-hash>/`; queryable via `hale iris --where`, or prebuilt in container images via `hale iris --build-only`).

Running any program under observation takes one flag:

```sh
hale run --observe app.hl
# Open http://127.0.0.1:8787
```

`--observe` sets `LOTUS_OBS=1` on the target binary and launches `hale iris` beside it. Pass `--observe=<port>` to choose a fixed port, or `--observe=0` to bind an ephemeral port (the port is not printed; locate it with `lsof`). The flag is stripped before building the target's `argv`, Iris writes to `stderr` so `stdout` piping stays clean, and stopping `hale run` stops Iris with it.

## An observer must never slow the program down

Iris obeys the opposite backpressure rule from [Record & Replay](/articles/record-and-replay-in-hale/). A flight recorder stalls producers rather than lose an event; a live observer must never slow down or block the process it inspects.

Observation moves through three runtime states:

- **`LOTUS_OBS` unset:** runtime probes stay dormant behind a single predictable branch (unless the program holds a `std::observe` backend such as `Scrape` or `Otlp`, which counts into a private segment Iris cannot see).
- **`LOTUS_OBS=1`, unobserved (`observer_count == 0`):** the runtime maps a mode-`0600` shared-memory segment (`/hale-obs-<pid>`) and registers it under `$XDG_RUNTIME_DIR/hale/` (or `/tmp/hale-obs/`). It maintains the manifest, live-locus table, and atomic counters while skipping SPSC ring writes.
- **`LOTUS_OBS=1`, observed (`observer_count > 0`):** when Iris attaches and increments `observer_count` from `0` to `1`, the runtime enables ring writes and replays current `LOCUS_BIRTH` entries, driven within roughly 250 ms by a detached heartbeat thread even when the process is otherwise quiet.

Observation carries IDs, sequence numbers, timestamps, byte totals, and log2 size classes, never payload bytes: sizes and names are visible, values are not. Turning on `LOTUS_OBS=1` cannot exfiltrate secret values held inside [`@sealed`](/articles/secrets-in-hale/) loci or `std::secret` holders.

## What lives in the segment

The shared-memory segment is divided into six regions whose record and descriptor layouts are pinned by `static_assert`s in `crates/hale-codegen/runtime/obs_protocol.h`:

| Region | Layout | Role |
|---|---|---|
| `obs_header` | Fits inside a 4 KiB page (`OBS_MAGIC = 0x4F42534948414C45ULL`) | Protocol version (`0.4`), PID, region offsets, liveness flags, `manifest_gen`, and `model_hash` |
| `obs_control` | Consumer control page | `_Atomic uint32_t observer_count` |
| Manifest | 32-byte entries + string pool | Declares topics, locus types, bindings, and schedulers; carries `shape_hash` on topics (`0` elsewhere) |
| Mode mask | Per-topic byte array | Protocol-defined per-topic mode byte (default `PACKED`); runtime honors `OFF` and `COUNTERS`, and Iris leaves it untouched |
| Counter table | 64-byte cache-line atomic counters | Global counts (`OBS_CG_RING_DROPS`, `OBS_CG_MANIFEST_OVERFLOW`, `OBS_CG_RECORDS_TOTAL`) plus per-topic and per-binding counters |
| SPSC rings | 64-byte descriptors + 16-byte packed slots | Per-thread lock-free rings (`LOTUS_OBS_RINGS`, default 8, max 64; 1 goes to the heartbeat thread) carrying 128-bit records (`EPOCH`, `BUS_PUBLISH`, `BUS_DELIVER`, `NET_SEND`, `NET_DELIVER`, `LOCUS_BIRTH`, `LOCUS_DISSOLVE`, `RESTART`, plus protocol kinds this runtime does not emit) |

When one toolchain builds both the observed binary and Iris, both compile against the same `obs_protocol.h` and cannot disagree about a byte. Across toolchains, the header's `proto_minor` says which fields a reader may trust.

Each SPSC ring uses a monotonic release-published `head` cursor (`lotus_spsc_emit`) paired with consumer-side acquire reads and private read cursors, so multiple observers can attach independently without contending on the ring. Producers never wait for readers: if Iris falls behind on a busy ring, the emitter overwrites unread slots and Iris detects and counts those overruns consumer-side (`overruns` per process in `/snapshot`). `OBS_CG_RING_DROPS` counts a separate event: emitting threads turned away once each when active threads exceed `LOTUS_OBS_RINGS` and cannot claim a ring slot.

## Edges across processes need an opt-in

Running `hale iris` standalone discovers every `LOTUS_OBS=1` process running as the same user (sharing the registry directory) and fuses their segments into one graph by joining topics on `(wire_subject, shape_hash)`:

```sh
hale iris 8787
```

`LOTUS_OBS=1` never alters network or IPC wire bytes. To trace edges *across* separate processes, opt the fleet in with `LOTUS_OBS_WIRE=1`. Framed transports then populate the sender's origin into the top 16 bits of their wire header (while UDP and C-fanout senders prepend a 16-byte `HALE-OBS` header); senders record `(origin_id, seq)` on `NET_SEND`, and receivers echo that pair on `NET_DELIVER`. Iris pairs sends to deliveries across binaries on `(topic, origin_id, seq)` without relying on clock alignment. Without `LOTUS_OBS_WIRE=1`, receivers see origin `0` in `NET_DELIVER`, so no delivery pairs with a send and no cross-process edge appears.

Iris exposes three HTTP endpoints (plus the UI's `/app.js`):

- `GET /`: browser UI showing the live locus tree, routes between topics, and each edge's throughput, latency, and loss, with a feed of restarts, dissolves, and process and binding events. (Binding queue depth and retry counters live in shared memory, though the web UI does not render queue depth today.)
- `GET /snapshot`: point-in-time JSON snapshot of the fused system graph, monotonic counters, and per-process `overruns`.
- `GET /events`: Server-Sent Events stream pushing the full `/snapshot` JSON at 10 Hz by default; the UI derives per-second rates client-side from consecutive frames.

## Comparing live processes against declared topology

Every observed binary stamps its model's `shape_hash` into `obs_header.model_hash` when it creates its segment, and the topology artifact (`hale check . --dump-topology=app.topology`) carries the same hash. A comment-only rebuild keeps `model_hash` unchanged; rewiring loci, subscriptions, or supervision moves it. A payload field edit leaves `model_hash` alone and moves that topic's `shape_hash` instead, which is why Iris checks both. (`0` marks an unstamped or synthetic emitter.)

### Witnessed law

Load the artifact alongside Iris and it grades declared claims against traffic it actually sees:

```sh
hale iris 8787 app.topology
```

Iris evaluates live witnesses for `count`, `require_endpoint`, and one-hop `forbid_reaches` claims (`consistent`, `contradicted`, `unwitnessed`, `not_exercised`, or `unsupported`), exposing the results under `"law"` in `/snapshot` and in the UI (`l` or `3`). Live observation is asymmetric: traffic can falsify a claim with a concrete counterexample, but finite observation never proves a universal claim holds on paths that have not run yet.

### Headless drift checks

`hale iris inspect` queries a live Iris server against a committed artifact, verifies `artifact_digest`, compares each process's `model_hash` against `shape_hash`, and reports every declared topic as `in sync`, `DRIFTED`, or `silent`:

```sh
hale iris inspect app.topology http://127.0.0.1:8787
```

It exits `0` when clean, `1` on model or topic drift, and `2` on error.

### Live semantic diffs

`hale iris --diff` overlays a [`hale model diff`](/articles/application-model-in-hale/) (computed from two topology artifacts or loaded from a precomputed `diff.json`) onto the running fleet:

```sh
hale check . --dump-topology=before.topology
# edit source
hale check . --dump-topology=after.topology
hale iris --diff before.topology after.topology
```

Pressing `4` (or `d`) in the browser UI opens the review panel showing added loci, gained effects, subscription edits, and claim verdict transitions. Meanwhile each live process is checked against both artifacts: processes matching `before.topology` get a dashed amber ring on the canvas as stale, processes matching `after.topology` show as current, and processes matching neither appear as other or unknown.

## What Iris does not do

- Iris attaches only to POSIX shared-memory segments registered by the same user on the local host. Inspecting a multi-host deployment requires running Iris on each host; because Iris listens on loopback (`127.0.0.1`) only, driving `hale iris inspect` from another machine requires forwarding the port (for example, `ssh -L 8787:127.0.0.1:8787 host`), or scraping metrics via `std::observe::Scrape` into Prometheus.
- Because rings overwrite unread slots rather than stalling producers, Iris is a lossy live view, never a lossless audit log or replay trace; use `LOTUS_OBS_RECORD` and [Record & Replay](/articles/record-and-replay-in-hale/) when every delivery must be preserved.
- Observer memory stays bounded regardless of child churn: live locus tracking caps at 8,192 first-come concurrent loci across all attached processes (overflowing into `loci_untracked` while counters keep advancing), and `/events` serves at most 8 concurrent SSE clients (returning HTTP `503` beyond that).
- Iris is read-only with respect to program execution: it maps the header, manifest, counters, and rings read-only, writes only `observer_count` on `obs_control`, and cannot pause, restart, or mutate the processes it observes.

Logs are what a program chose to say. Iris shows what it is doing, read from structure the compiler already had, and it cannot slow the program down to do it.
