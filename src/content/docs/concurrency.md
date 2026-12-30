---
title: "Placement, Pools & Fleets"
description: "Mapping single-threaded loci onto cooperative pools, epoll/kqueue async_io coroutines, CPU/NUMA-pinned replica threads, and multi-binary fleet topologies."
section: "Loci, Memory & Concurrency"
tier: "stable"
sourcePath: "spec/runtime.md"
---

In Hale, **what a component does** (`locus`) is orthogonal to **where it executes** (`placement` in `main locus` and `fleet locus`). You can move a locus from a single-threaded cooperative test harness onto 16 NUMA-pinned OS threads by changing one line in `main locus`—without modifying a single line inside the locus itself.

## 1. Execution Domains (`placement`)

Without a `placement` block, all loci execute cooperatively on the `main` thread domain. A `placement { ... }` block inside `main locus` assigns child subtrees to dedicated scheduler domains:

```hale
main locus TradingNode {
    params {
        http_api:  Gateway   = Gateway { };
        matcher:   OrderBook = OrderBook { };
        archiver:  DiskSink  = DiskSink { };
    }

    placement {
        // 1. Cooperative worker pool with epoll/kqueue 64 KiB coroutines
        http_api: cooperative(pool = ingress, workers = 4) where async_io;

        // 2. Dedicated CPU-pinned OS thread replicas (replica = 0..3)
        matcher:  pinned(cores = 0..4, replicas = 4);

        // 3. Separate background pool for blocking disk/FS flushes
        archiver: cooperative(pool = storage, workers = 2);
    }

    claims {
        hot_isolated_from_storage:
            require separate_domains(all matchers, all archivers);
    }

    run() { }
}
```

### Scheduler Domain Types

| Placement Directive | OS & Runtime Mechanics | Best For |
|---|---|---|
| Default (`main`) | Single-threaded event loop; zero synchronization cost. | CLI tools, deterministic tests, light coordinators. |
| `cooperative(pool = P, workers = N)` | `N` OS worker threads cooperatively draining locus message turns; each locus runs on at most one worker at a time. | General service logic, background workers. |
| `... where async_io` | Runs socket/timer I/O on lightweight 64 KiB stackful coroutines multiplexed via `epoll` (Linux) or `kqueue` (macOS). | High-concurrency HTTP, WebSocket, and TCP gateways without `async`/`await` function coloring. |
| `pinned(core = C)` / `pinned(cores = A..B, replicas = R)` | Dedicated 1:1 OS threads bound via `sched_setaffinity` (and optional `numa = node`) spinning/parking on lock-free MPSC rings. | Sub-microsecond shard engines, market/sensor pipelines, zero-jitter compute. |

### Safety Rules Enforced at Compile Time

- **No cross-domain direct method calls**: If `main locus` places child `b` onto a different domain from `a`, direct synchronous method calls across that domain boundary are rejected—cross-domain interaction **must** traverse a `topic` or `seam`.
- **No `async` / `await` viral coloring**: Under `where async_io`, standard blocking `std::io::net` and `std::http` calls transparently suspend the 64 KiB coroutine onto `epoll`/`kqueue` while keeping normal sequential signatures.

## 2. Multi-Binary Topologies (`fleet locus`)

When a system spans multiple separately deployed executables—for example, an untrusted DMZ `intake` binary and a privileged `settlement` binary communicating over a Unix socket or shared-memory ring—a **`fleet locus`** composes their `main locus` definitions and verifies architectural `claims` across the entire multi-binary graph:

```hale
import "./intake" as intake;
import "./worker" as worker;
import "./shared" as shared;

fleet locus ProductionCluster {
    params {
        edge:   intake::IntakeApp;
        engine: worker::WorkerApp;
    }

    bindings {
        shared::Orders: shm_ring("/hale-orders-ring");
    }

    claims {
        every_order_handled:
            require subscribes(some engine, topic shared::Orders);
        lossless_cluster_pipe:
            require no_silent_loss(topic shared::Orders);
    }
}
```

Run `hale fleet check fleet/main.hl` in CI:

- Each component binary compiles independently into its own native executable.
- `hale fleet check` merges every binary's `ApplicationModel` across the declared `bindings` and fails the build if a binary drops a subscription, mismatches a wire payload schema, or violates a cross-process reachability/loss law.
