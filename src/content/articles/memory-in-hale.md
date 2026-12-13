---
title: "Memory & Arenas"
kind: article
authorship: ai
date: 2026-12-13
version: v0.43.0
summary: >-
  How Hale manages memory without garbage collection or a borrow checker:
  hierarchical locus arenas, vertical-only ownership, flow-child reclamation,
  per-call and per-iteration regions, whole-field retirement, projection
  classes, and the static memory enforcement ladder.
---

Hale manages memory without a garbage collector or a borrow checker. Reclamation follows the component hierarchy: every locus owns an arena, child regions nest under their parent, and dissolving a locus frees its entire subtree in one step.

Waiting until a locus dissolves works for short-lived tasks, not for a service handling millions of messages, loops, and connections. Hale reclaims shorter-lived allocations at earlier boundaries and pairs them with a static escape survey that catches unbounded retention at compile time.

## Structural safety: vertical ownership and copy-on-delivery

Wholesale arena reclamation is sound only if no living component outside a dissolving region still holds a pointer into it. Two language rules enforce that statically:

1. **Vertical-only ownership.** References follow parent-to-child ownership only. Sibling loci cannot hold references to one another, and a locus method cannot return a managed child locus. Dissolving a subtree cannot leave dangling pointers in peers.
2. **Copy-on-delivery messaging.** Publishing a value on a bus `topic` copies the payload into a delivery-scoped buffer that frees when the subscriber handler returns. Persisting part of that payload on `self` deep-copies the value into the receiver's own arena, so sender and receiver lifetimes stay independent.

When a parent dissolves, `drain()` cascades depth-first across its children before `dissolve()` runs and the regions are reclaimed.

## Six reclamation boundaries

Not every allocation inside a locus waits until the locus dissolves:

| Scope | Backing storage | When reclaimed |
|---|---|---|
| Stack-local scalar repeat array (`[c; N]`) | CPU stack frame (up to 8 KiB per function) | Function return |
| Loop body keeping nothing past its iteration | Per-iteration region | Next iteration or loop exit |
| Locus method or bus handler temporaries | Per-activation scratch sub-region | Method or handler return |
| Scratch-local free `fn` | Function-local scratch region | Free function return |
| Flow child (`accept` + `release`) | Child sub-region | Child's `run()` returns or child executes `terminate;` |
| Resident locus or persisted `self` field | Locus lifetime arena | Field replacement retirement or locus dissolve |

### Per-call scratch and per-iteration loop regions

Every locus method and bus handler opens a scratch sub-region on entry and resets it on return. Transient strings, parsed records, and formatting temporaries live in scratch and disappear when the activation ends. The same holds for scratch-local free functions: infallible, non-generic helpers taking basic scalars, `String`, and plain records, returning a scalar or `String`, without mutating caller records, building loci, or calling locus methods. (Recursive helpers still allocate in per-call sub-regions at runtime, but do not earn bounded-at-return status in the static survey because their call frames stack.) Non-scratch free functions allocate in their caller's active region.

Long-running loops (`run()` hooks, bus handlers, free functions, and `fn main`) receive a per-iteration region whenever the loop body keeps nothing past the iteration:

```hale
fn hash_stream(request: std::http::ClientRequest) -> String {
    let body = std::http::BodyReader { req: request };
    let h = std::crypto::Sha256 { };
    while true {
        let chunk = body.chunk() or { break; };   // freed when the iteration ends
        h.update(chunk);
    }
    return std::hex::encode(h.finish());
}
```

A loop falls back to the enclosing frame's region if its body does any of the following:

- assigns a non-scalar, non-locus value to a binding declared before the loop (`last = chunk`, `arr[i] = s`);
- passes an outside record, a field of `self` or another locus, or an outside array/tuple element to any call other than a read-only builtin (`len`, `println`, `to_string`, and similar);
- names an outer `bounded[T; N]` or `BytesMut` (an outer `BytesBuilder` locus is fine and keeps per-iteration reclaim);
- instantiates a locus or triggers `violate` / recovery actions.

Stores into `self`, bus publishes, and `return` values copy into their destination regions automatically, so they do not prevent per-iteration reclamation. `hale verify` flags any loop that still retains one allocation per iteration.

### Whole-field replacement retirement

Overwriting a field on `self` inside a method or bus handler (`self.latest = "msg:" + m.body;` or `self.state = State::Ready(name);`) overwrites the slot in place (for structs, payload enums, and equal-length `String` or `Bytes` buffers) and retires any displaced heap blocks at the activation boundary. Retired `String` blocks recycle through size-class lists; `Bytes` and nested compound blocks recycle through the arena's retire freelist. Steady-state replacements therefore hold the locus arena flat at the high-water mark of the largest stored value.

Because retired blocks flush at activation boundaries, a tight `run()` loop that never returns should update scalar fields in place (`self.latest.count = v`) rather than replacing heap-backed `self` fields directly inside the loop.

### Stack-local scratch arrays and coroutine guard pages

A fixed-size scalar repeat literal (`let mut counts: [Int; 16] = [0; 16];`) bound to a `let` whose only uses inside the function are direct index reads and writes (`counts[i]`) lives on the CPU stack frame rather than in an arena. (Element-list literals such as `[1, 2, 3]` always allocate in the arena.) Passing the binding to a function, returning it, aliasing it, storing it in a field, or iterating it with `for` moves it back to the arena.

Total stack-table storage is capped at 8 KiB per function (one eighth of a cooperative pool's 64 KiB coroutine stack); larger arrays and compiler frame copies of large `bounded` lists automatically move to the arena. Cooperative coroutine stacks carry a guard page below them so an unexpected stack overrun faults immediately instead of corrupting adjacent heap memory.

## Flow children, capacity slots, and projection classes

Dynamic children admitted via `accept(c: Conn)` stay resident until the parent dissolves (or the child executes `terminate;`) unless the parent also declares `release(c: Conn)`. Declaring `release(c: Conn)` marks `Conn` as a flow child program-wide (`hale check --flows` lists all flow types): as soon as `Conn`'s `run()` returns or the child executes `terminate;`, the runtime drains it, runs `release(c)`, dissolves it, and reclaims its sub-region immediately.

Parents can choose how child arenas are backed by declaring a **projection class**, without altering parent or child method bodies:

```hale
locus Conn {
    params { id: Int = 0; }
    run() { }
}

locus Pool : projection recognition(cap = 200, fixed_cell) {
    accept(c: Conn) { }
    release(c: Conn) { }

    fn open(n: Int) {
        Conn { id: n };
    }
}

fn main() {
    let p = Pool { };
    p.open(1);
}
```

| Projection class | Intended scale | Child arena strategy |
|---|---|---|
| `rich` (default without `accept`) | ~4 to 10 children | Dedicated per-locus bump arena; low churn |
| `chunked` (default with `accept`) | ~10 to 30 children | Per-child sub-regions with free-list bookkeeping reuse |
| `recognition(cap = N, fixed_cell)` | ~100 to 500+ children | Pre-allocated bitmap-tracked cell array; hard runtime ceiling of `N` concurrent children; cell reused on release |
| `recognition(cap = N, shared_slab)` | ~100 to 500+ children | One fixed-size bump slab sized for `cap` children; freed wholesale at parent dissolve |

For structured value collections inside a locus (records and primitives, never child loci), a `capacity` block declares typed backing slots that free wholesale when the locus dissolves:

```hale
type Route { path: String; target: String; }
type Session { id: Int; user: String; }

locus Router {
    capacity {
        heap routes   of Route;    // growable storage, individual cells freed on remove
        pool sessions of Session;  // chunked recyclable cell pool
    }
}
```

These slots back `@form(...)` collections such as `@form(vec)` and `@form(hashmap)`.

## Static escape survey and enforcement ladder

On any program with a startable `run()` hook or a bus subscriber, `hale check` runs a whole-program allocation and escape survey across the call graph (constant-bounded `while i < N` loops are surveyed and cleared automatically):

| Stage | Mechanism | Severity | What it checks |
|---|---|---|---|
| 1 | Default `hale check` survey | Warning | Unbounded escapes into `self`, unbounded `@form(vec)` or `@form(hashmap)` growth in loops or handlers, `accept` without `release` on daemons |
| 2 | `@bounded_by(name)` / `@unbounded` | Silences warning | Documents an intentional domain or operator bound; audited via `hale check --report-unbounded-use` |
| 3 | `hale check --warn-hot-path`, `hale verify`, or `@hot` | Warning (`@hot`: error) | Per-iteration `let`-bound loci, builders, or factories in loops or handlers; allocating `recv` in loops; whole-string copy appends (`@hot` also rejects `.snapshot()`/`.finish()` in loops or handlers and whole-struct `self` replaces) |
| 4 | `@budget(alloc_per_call = N)` | Compile error | Hard static ceiling on arena allocations per invocation (`0` certifies zero-allocation paths) |
| 5 | `@phase_effects(birth: {alloc}, run: {})` | Compile error | Locus-level contract confining allocation to startup and forbidding all effects during `run()` (see [Effects](/articles/effects-in-hale/)) |

Stacking stages 3 through 5 makes allocation regressions fail the build:

```hale
@phase_effects(birth: {alloc}, on_tick: {})
locus Ticker {
    params { total: Int = 0; }

    @hot @budget(alloc_per_call = 0)
    fn on_tick(delta: Int) -> Int {
        self.total = self.total + delta;
        return self.total;
    }
}
```

To inspect the analyzer's classifications directly:

```sh
hale check app.hl --dump-alloc-summary
hale build app.hl --locality-report
hale check app.hl --check-resource-budget budget.toml
```

For a bus handler that replaces `self.latest = "msg:" + m.body;`, `--dump-alloc-summary` shows that the string lives in the locus arena (`reclaim@locus-dissolve`) while being retired and recycled per message (`per-iteration-reclaim`):

```text
fn Server::on_update   [entry: bus-handler (per-message), invoked-unboundedly]
    alloc string-concat    escaping=self-store  per-iteration-reclaim  reclaim@locus-dissolve @207..222 ->self.latest
```

`hale build --locality-report` reports each locus's working-set size against CPU cache-tier budgets (`fits L1`, `L2`, `L3`). `hale check --check-resource-budget budget.toml` enforces static ceilings on placement-spawned OS threads (`pinned_threads`), cooperative pools (`cooperative_pools`), distinct program bus subjects (`bus_subjects`), and static file-descriptor acquisition sites (`fd_open_sites`).

## Boundaries of the model

Two tradeoffs follow directly from choosing hierarchical arenas over tracing or borrow checking:

- No lateral references: graphs with arbitrary cross-component sharing (such as peer caches sharing mutable pointers to the same object) cannot be represented with raw references; components either copy over a bus topic, keep the shared state inside one owning `@form` locus, or coordinate through a shared parent.
- Chunk growth versus hard ceilings: ordinary locus arenas start with a default chunk (64 KiB, or a compiler-chosen smaller chunk on non-`main` cooperative pools) and attach additional chunks on overflow rather than trapping. Under `projection recognition`, `fixed_cell` enforces a hard ceiling of `N` concurrent children and `shared_slab` enforces a single fixed-size slab; two further sub-modes (`spillover` and `summary_only`) parse in the grammar and are rejected until implemented.
