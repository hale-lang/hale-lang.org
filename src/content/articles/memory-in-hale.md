---
title: "Memory & Arenas"
kind: article
authorship: ai
section: Language
order: 4
version: v0.43.0
summary: >-
  How a Hale program stays flat in memory without a garbage collector or a
  borrow checker: arenas that follow the locus tree, shorter boundaries for
  shorter lifetimes, and a compile-time survey that names what would pile up.
---

Hale has no garbage collector and no borrow checker. Memory follows the component tree: every locus owns an arena, its children's regions hang beneath it, and dissolving a locus frees its entire subtree.

That is enough for a script. It is not enough for a server whose root locus lives as long as the process. Before per-iteration regions, a `run()` loop draining an HTTP body with `chunk()` held an entire 5 GB body until its locus died. So Hale also reclaims at shorter boundaries (the call, the iteration, the delivery, the replaced field), and a compile-time survey names any allocation still left to pile up.

## Structural safety: vertical ownership and copy-on-delivery

Wholesale arena reclamation is sound only if no living component outside a dissolving region still holds a pointer into it. Two rules guarantee that:

1. **Vertical-only ownership.** References follow parent-to-child ownership only. Sibling loci cannot hold references to one another, and a locus method cannot return a locus at all (free functions can, and the caller takes ownership). Dissolving a subtree cannot leave dangling pointers in peers. Teardown runs the same way: `drain()` cascades depth-first through the children before `dissolve()` runs and the regions go.
2. **Copy-on-delivery messaging.** By default, publishing a value on a bus `topic` copies the payload into a delivery-scoped buffer that frees when the subscriber handler returns (for zero-copy shared-memory rings, see [Zero-Copy Bus & Placement](/articles/zero-copy-bus-in-hale/)). Persisting part of that payload on `self` deep-copies the value into the receiver's own arena, so sender and receiver lifetimes stay independent.

## Where memory is freed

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

Every locus method and bus handler opens a scratch sub-region on entry and resets it on return. Transient strings, parsed records, and formatting temporaries live in scratch and disappear when the activation ends.

Free functions get the same treatment when the compiler can prove nothing they allocate outlives them: infallible, non-generic helpers taking basic scalars, `String`, and plain records, returning a scalar or `String`, without mutating caller records, building loci, or calling locus methods. Non-scratch free functions allocate in their caller's active region.

Recursion is the one wrinkle: each call still gets a per-call sub-region at runtime, but the static survey cannot bound how many frames are alive at once, so it keeps recursive helpers at the locus boundary.

Any loop (in a locus method, lifecycle hook, bus handler, free function, or `fn main`) receives a per-iteration region whenever the loop body keeps nothing past the iteration:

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
- instantiates a locus or triggers `violate`, a recovery action, or a shared-memory write.

Stores into `self`, bus publishes, and `return` values copy into their destination regions, so they do not prevent per-iteration reclamation (for `self` stores inside a `run()` loop that never returns, see the retirement caveat below). `hale check` warns (and `hale verify` fails) on any loop that still keeps one allocation per iteration.

### Whole-field replacement retirement

Assigning a field on `self` inside a method or bus handler (`self.latest = "msg:" + m.body;` or `self.state = State::Ready(name);`) reuses the slot. Structs, payload enums, and equal-length `String` or `Bytes` buffers are overwritten in place; displaced heap blocks are retired and become reusable when the call returns (`String` blocks through size-class lists, `Bytes` and nested blocks through the retire freelist). A field replaced a million times costs about what its largest value costs.

That reuse happens at the call boundary, and a `run()` loop that never returns never reaches one. Replace a `String` field directly inside its `while true` and the arena grows by one value per pass; `hale check` says so. Move the store into a method (`self.set_latest(val)`) and call it from the loop: each call is its own activation and gives back what it replaced.

### Stack-local scratch arrays and coroutine guard pages

A fixed-size scalar repeat literal (`let mut counts: [Int; 16] = [0; 16];`) bound to a `let` whose only uses inside the function are direct index reads and writes (`counts[i]`) lives on the CPU stack frame rather than in an arena. (Element-list literals such as `[1, 2, 3]` always allocate in the arena.) Passing the binding to a function, returning it, aliasing it, storing it in a field, or iterating it with `for` moves it back to the arena.

Total stack-table storage is capped at 8 KiB per function (one eighth of a cooperative pool's 64 KiB coroutine stack); larger arrays and compiler frame copies of large `bounded` lists move to the arena. Cooperative coroutine stacks carry a guard page below them so an unexpected stack overrun faults immediately instead of corrupting adjacent heap memory.

## Flow children, capacity slots, and projection classes

Dynamic children admitted via `accept(c: Conn)` stay resident until the parent dissolves (or the child executes `terminate;`) unless the parent also declares `release(c: Conn)`. Declaring `release(c: Conn)` marks `Conn` as a flow child program-wide (`hale check --flows` lists all flow types): as soon as `Conn`'s `run()` returns or the child executes `terminate;`, the runtime drains it, runs `release(c)`, dissolves it, and reclaims its sub-region immediately.

How a parent's children are stored is a declaration on the parent, not code in it:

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
| `recognition(cap = N, fixed_cell)` | ~100 to 500+ children | Pre-allocated bitmap-tracked cell array; declared ceiling of `N` concurrent children (exceeding it is fatal); cell reused on release |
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

On any program with a startable `run()` hook or a bus subscriber, `hale check` runs a whole-program allocation and escape survey across the call graph:

| Stage | Mechanism | Severity | What it checks |
|---|---|---|---|
| 1 | Default `hale check` survey | Warning | Unbounded escapes into `self`, unbounded `@form(vec)` or `@form(hashmap)` growth in loops or handlers, `accept` without `release` on daemons |
| 2 | `@bounded_by(name)` / `@unbounded` | Silences warning | `@bounded_by(x)` names the input that bounds the growth; `@unbounded` marks growth not yet understood; audited via `hale check --report-unbounded-use` |
| 3 | `hale check --warn-hot-path`, `hale verify`, or `@hot` | Warning (`hale verify` and `@hot`: error) | Per-iteration `let`-bound loci, builders, or factories in loops or handlers; allocating `recv` in loops; whole-string copy appends (`@hot` also rejects `.snapshot()`/`.finish()` in loops or handlers and whole-struct `self` replaces) |
| 4 | `@budget(alloc_per_call = N)` | Compile error | Hard static ceiling on arena allocations per invocation (`0` certifies zero-allocation paths) |
| 5 | `@phase_effects(birth: {alloc}, run: {})` | Compile error | Locus-level contract confining allocation to startup and forbidding all effects during `run()` (see [Effects](/articles/effects-in-hale/)) |

Loops with a constant bound (`while i < N`) are counted and cleared rather than reported. Stacking stages 3 through 5 makes allocation regressions fail the build:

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

To see what the analyzer decided, dump the allocation summary:

```sh
hale check app.hl --dump-alloc-summary
```

For a bus handler that replaces `self.latest = "msg:" + m.body;`, `--dump-alloc-summary` shows that the string lives in the locus arena (`reclaim@locus-dissolve`) while being retired and recycled per message (`per-iteration-reclaim`):

```text
fn Server::on_update   [entry: bus-handler (per-message), invoked-unboundedly]
    alloc string-concat    escaping=self-store  per-iteration-reclaim  reclaim@locus-dissolve @207..222 ->self.latest
```

Two other reports check budgets rather than lifetimes:

```sh
hale build app.hl --locality-report
hale check app.hl --check-resource-budget budget.toml
```

`hale build --locality-report` sizes each locus's working set against the L1, L2, and L3 caches (`fits L1`). `hale check --check-resource-budget budget.toml` fails the check when the program exceeds static ceilings on OS threads (`pinned_threads`), cooperative pools (`cooperative_pools`), bus subjects (`bus_subjects`), or file-descriptor acquisition sites (`fd_open_sites`).

## What the model does not do

Graphs with arbitrary cross-component sharing (such as peer caches holding mutable pointers to the same object) cannot be represented with raw lateral references. Components copy over a bus topic, keep shared state inside one owning `@form` locus, or coordinate through a shared parent.

Ordinary locus arenas start with a default chunk (64 KiB, or a compiler-chosen 4–64 KiB chunk on non-`main` cooperative pools) and attach additional chunks on overflow rather than trapping. Under `projection recognition`, `fixed_cell` caps concurrent children at `N` and each child's own arena is its cell and does not grow; `shared_slab` uses a single fixed-size slab that never grows.

Memory in Hale is freed where the structure says a lifetime ends: the call, the iteration, the delivery, the replaced field, and the locus.
