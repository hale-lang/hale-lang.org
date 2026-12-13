---
title: "Zero-Copy Bus & Placement"
kind: article
authorship: ai
date: 2026-12-13
version: v0.43.0
summary: >-
  Moving declared bus topics onto POSIX shared-memory rings and pinning worker
  threads to cores, L3 domains, and NUMA nodes in main locus, paired with
  Drain<T> batch handlers, foreign ring layouts, repr field accessors, and
  key-sharded worker replicas.
---

Loci communicate over declared `topic` channels without knowing where their peers run. By default, publishing a message copies its payload into a delivery-scoped buffer so sender and receiver arenas stay independent. That default keeps ordinary services race-free and leak-free, but on high-rate same-machine feeds (market data, telemetry, packet ingest), per-message copies and per-record handler dispatch become the bottleneck.

`main locus` moves existing routes onto shared-memory rings and assigns threads, L3 domains, and NUMA nodes through `bindings { }`, `placement { }`, and `topology { }` without changing locus logic. When a hot path needs more control, loci can also opt into zero-copy batch consumption (`Drain<T>`), in-place raw-frame writing (`Topic.write` with `repr:"..."`), and replica sharding (`where key == replica`).

## Shared-memory ring bindings and `Drain<T>`

Binding a topic to `shm_ring` maps a POSIX shared-memory object (`/dev/shm` on Linux) into publisher and subscriber processes and coordinates them through atomic slot cursors. Changing a subscriber's parameter from `Update` to `Drain<Update>` switches per-record callbacks to zero-copy batch consumption without touching the `subscribe` declaration:

```hale
type Update { px: Int; qty: Int; }
topic L2Updates { payload: Update; }

locus Agg {
    params { total: Int = 0; }
    bus { subscribe L2Updates as on_updates; }
    fn on_updates(feed: Drain<Update>) {
        for u in feed {
            self.total = self.total + u.px;
        }
    }
}

main locus App {
    params { agg: Agg = Agg { }; }
    bindings {
        L2Updates: shm_ring("/l2-updates",
                            slot_count:  1024,
                            on_overflow: fail)
                   where intra_machine, zero_copy;
    }
}

fn main() { App { }; }
```

In batch mode, the runtime invokes `on_updates` once per available batch of slots. `for u in feed` compiles to a direct loop reading fields out of the mapped ring slot without copying, and advances the consumer cursor once when the batch finishes. (`Drain<T>` is valid only as a handler parameter and `for` iterable, not as a storable value type.)

`hale check` enforces four static contracts on `shm_ring` bindings:

- Checked `where` clauses: route scope (`intra_process`, `intra_machine`, `cross_machine`) and transport capability must agree. `shm_ring` requires `intra_machine` (it rejects both `intra_process` and `cross_machine`), and combining `zero_copy` with `cross_machine`, `unix(...)`, or a custom adapter locus is a compile error.
- Flat-shapeable payloads: native `shm_ring` and `zero_copy` topics accept fixed-layout primitives (`Int`, `Float`, `Bool`, `Decimal`, `Time`, `Duration`, and fixed-width integers such as `U64`, `U32`, and `U8`), inline fixed-size arrays (`[T; N]`) and `bounded[T; N]` of flat scalars (excluding `Time`), and nested records built from those types. `String`, `Bytes`, views, unbounded arrays (`[T]`), tuples, enums, and arrays of structs or `Time` are rejected.
- Portable ring names: ring names are capped at 31 bytes (including the leading `/`) so a program checked on Linux opens its rings on macOS too.
- Explicit `on_overflow` policy: every `shm_ring` binding names one of `block` (publisher waits in 100µs sleep intervals until a slot frees; raises `BusWaitAborted` during shutdown after the reader stops), `drop` (overwrites unread slots on wrap while slow consumers skip lapped slots), or `fail` (writes a backpressure diagnostic and exits the process).

## Interoperating with foreign shared-memory rings

Existing low-latency pipelines often expose shared-memory rings written in C or C++ with their own binary headers, cursor offsets, and record framing. Instead of writing an FFI shim, Hale describes the foreign binary format in a top-level `ring_layout` block and attaches it to `shm_ring` via `layout:`.

Variable-length or heterogeneous feeds use `BytesView` as the topic payload (without `where zero_copy`, so each frame copies into a bounds-checked scratch slice). Producers avoid building temporary buffers by reserving ring bytes directly via `Topic.write(max) { w => ... }`, and `repr:"..."` field tags synthesize bounds-checked `Type::field(v)` readers and `Type::set_field(w, val)` writers at fixed byte offsets:

```hale
type L2 {
    kind:  Int `repr:"u8"`;
    price: Int `repr:"u32_le"`;
    qty:   Int `repr:"u32_le"`;
}

topic Recs { payload: BytesView; }

ring_layout ForeignRing {
    magic 0x52494E47464D5431;
    version 1 at 8 : u32;
    buffer_size at 12 : u32;
    data_at 128;
    cursor published {
        at 64; repr atomic_u64; load acquire; unit bytes;
    }
    framing byte_records {
        len_prefix u32; align 8; pad_sentinel 0xFFFFFFFF;
    }
    overflow lap_detect;
}

locus FastFeed {
    bus { publish Recs; }
    fn emit(level: L2) {
        Recs.write(9) { w =>
            L2::set_kind(w, 2)            or raise;
            L2::set_price(w, level.price) or raise;
            L2::set_qty(w, level.qty)     or raise;
            9
        };
    }
}

locus Reader {
    params { last_px: Int = 0; }
    bus { subscribe Recs as on_rec; }
    fn on_rec(v: BytesView) {
        let p = L2::price(v) or 0;
        self.last_px = p;
    }
}

main locus App {
    params { feed: FastFeed = FastFeed { }; reader: Reader = Reader { }; }
    bindings {
        Recs: shm_ring("/foreign.recs", on_overflow: drop,
                       layout: ForeignRing, buffer_size: 65536);
    }
}

fn main() { App { }; }
```

`hale check` verifies that header fields, cursors, and offsets in `ring_layout` do not overlap or go out of bounds. Fixed-stride rings use `framing slots` instead of `framing byte_records`, and padded structs can pin explicit byte offsets with `repr:"u32_le,at=4"`.

Adding `recheck post_copy` to a `ring_layout` runs a two-stage copy-and-cursor check: the reader copies the record header and then the payload into scratch, re-reading the producer's published cursor behind an acquire fence after each copy and discarding the frame to resync if the producer lapped into the safe window. When a layout declares per-record metadata headers, handlers inspect `std::shm::last_record_seq()`, `std::shm::last_record_kernel_ns()`, and `std::shm::last_record_user_ns()`.

Because Hale has no bus serializer for `BytesView` and native rings carry fixed-size struct slots, an unbound `BytesView` topic (or one bound to `shm_ring` without `layout:` or an explicit `codec`) is rejected at compile time.

## Placement, hardware topology, and sharded replicas

Every locus is single-threaded internally, with no `async`/`await` coloring. Top-level fields of `main locus` receive execution domains in `placement { }`:

| Placement | Threads | Scheduling behavior |
|---|---|---|
| `cooperative(pool = main)` (default) | Process main thread | Run-to-completion handlers; `std::time::sleep` slices into `<=100ms` turns to drain queued bus work |
| `cooperative(pool = X)` | 1 worker thread per pool name `X` | Dedicated cooperative thread; optional `core`, `cores`, `l3`, or `node` affinity |
| `cooperative(pool = X) where async_io` | 1 event-loop worker thread (`epoll` on glibc Linux, `kqueue` on macOS) per pool `X` | Blocking I/O (`recv`, `accept`, `send`, `sleep`) parks and resumes coroutines on readiness |
| `pinned` / `pinned(core = N \| cores = ... \| l3 = name \| node = N)` | 1 dedicated OS thread | Exclusive thread ownership; on Linux, `node` and `l3` also bind the locus arena and scratch via `mbind` |
| `pinned(..., replicas = K)` | `K` dedicated OS threads (`0..K-1`) | Spawns `K` independent single-threaded instances distributing cores round-robin |

`topology { }` declares host NUMA nodes, L3 cache domains, and reserved OS cores once on `main`. `hale check` verifies that node IDs and L3 names are unique, core sets are disjoint and outside `reserve cores`, and every `pinned(node = ...)` or `pinned(l3 = ...)` names a declared domain.

Data-parallel workers pair `pinned(..., replicas = K)` with keyed topics and `topology { }`:

```hale
type Job { shard: Int; weight: Int; }
topic Jobs { payload: Job; keyed_by shard; on_unmatched: fail; }

locus Worker {
    params { total: Int = 0; }
    bus { subscribe Jobs as on_job where key == replica; }
    fn on_job(j: Job) { self.total = self.total + j.weight; }
}

group workers = { Worker };

main locus App {
    topology {
        reserve cores 0..2;
        node 0 {
            l3 fast { cores 4..8; }
        }
    }
    params { w: Worker = Worker { }; }
    placement { w: pinned(l3 = fast, replicas = 4); }
    bus { publish Jobs; }
    claims {
        all_shards: cover keys(topic Jobs in 0..=3): delivered_to(exactly_one workers);
    }
    run() {
        Jobs <- Job { shard: 1, weight: 10 } or raise;
    }
}

fn main() { App { }; }
```

Replicas are pull-based workers driven by the bus rather than indexable arrays (`self.w[i]` is rejected). Combined with `cover keys` and `require separate_domains(all A, all B)`, the compiler checks both that every key in `0..=3` lands on exactly one replica and that isolated components never share an OS thread or pool.

Because each locus owns its arena exclusively on its assigned domain, direct method calls and arena-allocating stores across pools are compile errors (primitive scalar stores and synchronized `@form(...)` maps remain permitted). Any cross-pool call or non-scalar store that slips past static analysis (for example, through a function pointer or interface) is caught by an owning-domain check at runtime.

## Platform and current boundaries

- Core, L3, and NUMA (`mbind`) affinity apply on Linux; on macOS (or when requested core indices exceed host core count), affinity degrades to a best-effort no-op while thread isolation still holds. `where async_io` is unavailable on musl Linux (which lacks `ucontext`) and rejected at compile time there.
- Native `shm_ring` is single-producer, multi-consumer (SPMC), fails closed under `hale replay`, and `Drain<T>` batch handlers are not yet supported on foreign `layout:` rings.
- Foreign `framing slots` is currently consumer-only. A foreign `ring_layout` subscriber starts at the cursor present at attach; historical records written earlier are not replayed.
- `replicas = K` is restricted to `pinned` placements (`cooperative(..., replicas = K)` is rejected), and placement entries must initialize fields with locus literals, not factory calls.
