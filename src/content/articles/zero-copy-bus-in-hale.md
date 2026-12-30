---
title: "Zero-Copy Bus & Placement"
kind: article
authorship: ai
section: Systems
order: 1
version: v0.43.0
summary: >-
  Where a locus runs and how its messages travel are decided in main, not in
  the locus. Bind a topic to a shared-memory ring, pin a worker to a cache
  domain, fan it into key-sharded replicas, and the code that publishes and
  subscribes stays as written.
---

A locus publishes to a topic without knowing where the subscriber runs. That separation is deliberate, and it has a price: by default, every delivery copies the payload into storage the receiver owns so two arenas never share a pointer. For an ordinary service, that copy is what never racing and never leaking costs. On a feed pushing hundreds of thousands of updates a second, the copy and per-record callback become the program.

Where a locus runs and how its messages travel are therefore deployment decisions in `main locus`, not properties of the locus: `bindings { }` says how a topic travels, `placement { }` says which thread or cache domain a locus gets, and `topology { }` describes the machine. When a hot path needs more control, loci can also opt into zero-copy batch consumption (`Drain<T>`), in-place raw-frame writing (`Topic.write` with `repr:"..."`), and replica sharding (`where key == replica`).

## Moving a topic onto a ring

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

In batch mode, the runtime invokes `on_updates` once per available batch of slots. `for u in feed` compiles to a direct loop reading fields out of the mapped ring slot without copying, and advances the consumer cursor once when the batch finishes. (`Drain<T>` is meant as a handler parameter and `for` iterable, not a storable value type.)

`hale check` checks four contracts on `shm_ring` bindings. First, route scope (`intra_process`, `intra_machine`, `cross_machine`) and transport capability must agree: `shm_ring` is host-local by nature, so asserting `intra_process` or `cross_machine` on it is a compile error, as is combining `zero_copy` with `cross_machine`, `unix(...)`, or a custom adapter locus.

Second, native `shm_ring` and `zero_copy` topics accept only flat-shapeable payloads: fixed-layout primitives (`Int`, `Float`, `Bool`, `Decimal`, `Time`, `Duration`, and fixed-width integers such as `U64`, `U32`, and `U8`), inline fixed-size arrays (`[T; N]`) and `bounded[T; N]` of flat scalars (excluding `Time`), and nested records built from those types. `String`, `Bytes`, views, unbounded arrays (`[T]`), tuples, enums, and arrays of structs or `Time` are rejected.

Third, ring names are capped at 31 bytes (including the leading `/`), macOS's limit, so a program checked on Linux also opens its rings on macOS:

```text
type error: the ring's name is 32 bytes, and a POSIX shm name is at most 31 bytes on
macOS, its leading '/' counted (Linux allows 255): the open would fail at startup.
Shorten the name
```

Fourth, every `shm_ring` binding must declare an explicit `on_overflow` policy:

| Policy | When the ring is full | Tradeoff |
|---|---|---|
| `block` | Publisher sleeps in 100µs intervals until a slot frees | Raises `BusWaitAborted` during shutdown once an in-process reader stops; if a consumer in another process dies, a blocked publisher waits forever (no timeout in v1) |
| `drop` | Overwrites unread slots on wrap | Slow consumers skip lapped slots |
| `fail` | Writes a backpressure diagnostic to stderr and exits the process | Surfaces overload immediately |

## Rings you did not write

Existing low-latency pipelines often expose shared-memory rings written in C or C++ with their own binary headers, cursor offsets, and record framing. Instead of writing an FFI shim, Hale describes the foreign binary format in a top-level `ring_layout` block and attaches it to `shm_ring` via `layout:`.

A feed that mixes record shapes declares its payload as `BytesView`. Each frame arrives as a bounds-checked scratch copy, which is why the binding drops `where zero_copy`. On the write side, `Recs.write(max) { w => ... }` reserves bytes directly in the ring so there is no temporary buffer to build first. Tagging a struct's fields with `repr:"..."` tells the compiler to generate bounds-checked `L2::price(v)` readers and `L2::set_price(w, x)` writers at fixed offsets:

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

A foreign producer does not wait for readers. If it laps a record while a reader is copying it, the handler could see a torn frame. Adding `recheck post_copy` to a `ring_layout` closes that gap: the reader copies the record's header, issues an acquire fence, and re-reads the producer's cursor. Only if the producer is still clear does it parse the length, copy the payload, and check the cursor again. A record that fails either check is dropped and the reader resyncs, so nothing torn reaches the handler.

When a layout declares per-record metadata headers (`record_header_bytes`), handlers inspect `std::shm::last_record_seq()`, `std::shm::last_record_kernel_ns()`, and `std::shm::last_record_user_ns()`.

A `BytesView` topic must be bound to a `layout:` ring or carry a `codec(...)` clause; anywhere else, including an unbound topic, a native `shm_ring`, or a bare `unix(...)` binding, it is a compile error.

## Where a locus runs

Locus code has no `async`/`await` coloring, so the same locus body runs on any placement. Normally, a locus executes single-threaded on its assigned domain. (One important exception: a handler subscribed to an `shm_ring` runs on that ring's dedicated reader thread rather than on the locus's placement, so keep that locus dedicated to ring-driven work rather than sharing fields with another thread.) Top-level fields of `main locus` receive execution domains in `placement { }`:

| Placement | Threads | Scheduling behavior |
|---|---|---|
| `cooperative(pool = main)` (default) | Process main thread | Run-to-completion handlers; `std::time::sleep` slices into `<=100ms` turns to drain queued bus work |
| `cooperative(pool = X)` | 1 worker thread per pool name `X` | Dedicated cooperative thread; optional `core`, `cores`, `l3`, or `node` affinity |
| `cooperative(pool = X) where async_io` | 1 event-loop worker thread (`epoll` on glibc Linux, `kqueue` on macOS) per pool `X` | Blocking I/O (`recv`, `accept`, `send`, `sleep`) parks and resumes coroutines on readiness |
| `pinned` / `pinned(core = N \| cores = ... \| l3 = name \| node = N)` | 1 dedicated OS thread | Exclusive thread ownership; on Linux, `node` and `l3` also bind the locus arena and scratch via `mbind` |
| `pinned(..., replicas = K)` | `K` dedicated OS threads | Spawns `K` independent single-threaded instances; replica *i* takes the *i*-th core of the set, wrapping |

`topology { }` declares host NUMA nodes, L3 cache domains, and reserved OS cores once on `main`. `hale check` verifies that node IDs and L3 names are unique, L3 domains' core sets are disjoint and outside `reserve cores`, and every `pinned(node = ...)` or `pinned(l3 = ...)` names a declared domain.

For data-parallel work, `replicas = K` fans one field into `K` workers, each on its own core, and a keyed topic decides which worker sees each message:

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

Replicas are pull-based workers driven by the bus (there is no `self.w[i]`; replicas are not individually addressable). Combined with `cover keys` and `require separate_domains(all A, all B)`, the compiler verifies both shard coverage and domain isolation. Drop `replicas` to `3` and `hale check` stops the build:

```text
type error: claim `all_shards` violated: not every key of `Jobs` reaches exactly one
registration of `workers` — uncovered: no registration of `workers` receives key 3
(the publish fails)
```

Because each locus owns its arena exclusively on its assigned domain, direct method calls and arena-allocating stores across pools are compile errors. Primitive scalar stores and synchronized `@form(...)` maps remain allowed. Any cross-pool call or non-scalar store that slips past static analysis (for example, through a function pointer or interface) hits a runtime owning-domain check and exits with a `file:line:col` violation.

## What is not covered yet

- `shm_ring` handlers (both per-record and `Drain<T>`) run on a dedicated reader thread per binding rather than the locus's placement pool, and must not call `exit()`.
- `Drain<T>` requires a native `shm_ring` binding; foreign `layout:` rings, in-process topics, and other transports take per-record handlers.
- Native `shm_ring` is single-producer, multi-consumer (SPMC), and fails closed under `hale replay`.
- Foreign `framing slots` is consumer-only. A foreign `ring_layout` subscriber starts at the cursor present at attach; historical records written earlier are not replayed.
- Core, L3, and NUMA (`mbind`) affinity apply on Linux; on macOS (or when requested core indices exceed host core count), affinity degrades to a best-effort no-op while thread isolation still holds. `where async_io` is rejected at compile time on `wasm32` and on musl Linux (which declares `<ucontext.h>` without implementing it).
- `replicas = K` is restricted to `pinned` placements (`cooperative(..., replicas = K)` is rejected), and placement entries must initialize fields with locus literals rather than factory calls.

Keeping transport and placement in `main` means the same locus code starts single-threaded on an in-process bus, moves onto pinned cores and shared-memory rings when throughput demands it, and keeps the compiler checking shard coverage and domain isolation at every step.
