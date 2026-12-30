---
title: "Forms & Vectorization"
kind: article
authorship: ai
section: Language
order: 5
version: v0.43.0
summary: >-
  Collections are loci whose capacity slots declare a @form, so storage layout,
  copy-on-write elision, and lock inference are compiler decisions. @vectorize
  checks LLVM's own remarks so a SIMD loop that stops vectorizing breaks the
  build.
---

A hot loop that stopped vectorizing still passes every test. It computes the same answer, four to sixteen times slower. A generic container that quietly inserts a copy or a lock on a hot path fails the same way.

Both are compiler-checked in Hale: `@form(...)` makes container layout, copies, and synchronization explicit on locus storage, and `@vectorize` turns silent SIMD regressions into build errors.

## Specialized storage with `@form(...)`

Hale has no `Vec<T>`. A collection is a locus (the unit that owns state) whose `capacity` slot carries at most one `@form(...)` annotation; the compiler lowers the slot into a layout tailored to the element `type` and synthesizes typed methods onto the locus:

```hale
type Hits { word: String; n: Int; }

@form(hashmap)
locus WordCounts {
    capacity { pool entries of Hits indexed_by word; }
}

fn main() {
    let wc = WordCounts { };
    wc.bump("hale");
    wc.bump("hale");
    let h = wc.get("hale") or Hits { word: "hale", n: 0 };
    println(h.n); // 2
}
```

Six forms ship today:

| Form | Required `capacity` slot | Layout | Synthesized methods |
|---|---|---|---|
| `@form(vec)` | `heap name of T` | Doubling contiguous buffer | `push`, `get`, `set`, `pop`, `len`, `is_empty`, `sort`, `sort_by`, `sort_desc_by`, `clear`, `truncate` |
| `@form(hashmap)` | `pool name of T indexed_by key` | Open-addressing hash table | `set`, `get`, `has`, `remove`, `len`, `is_empty`, `key_at`, `entry_at`, `bump` |
| `@form(set)` | `pool name of T indexed_by key` | Open-addressing key table | `insert`, `contains`, `remove`, `len`, `is_empty` |
| `@form(ring_buffer, cap = N)` | `pool name of T` | Fixed-capacity circular buffer | `push -> Bool`, `pop`, `len`, `is_full` |
| `@form(lru_cache, cap = N)` | `pool name of T indexed_by key` | Bounded keyed table with LRU eviction | `put`, `get`, `contains`, `len`, `remove` |
| `@form(heap)` | `heap name of T ordered_by min\|max field` | Binary heap over doubling buffer | `push`, `pop`, `peek`, `len`, `is_empty`, `clear` |

Capacity slots hold value types only (never child loci): primitives, records, or enums for `vec` and `ring_buffer`, and user-declared `type` records for the keyed and ordered forms. Keyed populations of live loci are managed via `accept` and keyed bus topics instead. Because the storage decision is made where the data is declared, polymorphism across different form loci uses a structural `interface` rather than a parametric container type.

Operations that can miss or index out of bounds (`get`, `pop`, `peek`, `remove`, `key_at`, `entry_at`, and `vec.set`) are `fallible` and must be addressed with `or`. Growing inserts (`vec.push`, `hashmap.set`, `set.insert`, `heap.push`) and `lru_cache.put` (which evicts the least-recently-used entry at `cap`) are infallible; `ring_buffer.push` returns `Bool` (`false` when full).

Two forms expose hooks tuned to common patterns. On a `@form(hashmap)` whose cell contains only the `indexed_by` key and one `Int` field, `m.bump(key)` initializes a missing entry to 1 or increments the counter in place (calling `bump` on any other cell layout is a compile error). On `@form(lru_cache, cap = N)`, defining `fn on_evict(k: K, v: V)` runs that hook when `put` evicts an entry for capacity (not when it replaces a present key, and not on `remove`), and again for every entry still held when the cache dissolves, least recently used first; `hale check` refuses any `put` into the same cache reachable from `on_evict`.

Iteration uses fixed pseudo-fields regardless of what the capacity slot is called: `for x in v.items` visits `@form(vec)` cells in place, while `for e in m.entries` binds each `@form(hashmap)` entry as the reader's own isolated value (see below). Changing either collection inside the loop is unsupported because a grow reallocates or rehashes under the cursor.

## Value isolation and elided copy-on-write

Values read from `@form(hashmap)` (`get`, `entry_at`, `for e in m.entries`) or `@form(lru_cache)` (`get`) are isolated from the stored cell: mutating the returned local never modifies the cell until `set` or `put` is called.

On unsynchronized maps and LRU caches, the compiler avoids eager deep copies on read by copying top-level fields into the reader's frame while sharing nested records, arrays, tuples, and payload enums copy-on-write. If the reader mutates a nested field and writes the entry back to the same key, the compiler elides the copy and updates the cell's backing block in place:

```hale
type Level { price: Int; qty: Int; }
type BookCell { id: Int; levels: [Level; 4]; }

@form(hashmap, sync = none)
locus Books {
    capacity { pool books of BookCell indexed_by id; }
}

fn update_top(books: Books, id: Int, px: Int, qty: Int) {
    let mut e = books.get(id) or BookCell { id: id, levels: [Level { price: 0, qty: 0 }; 4] };
    e.levels[0] = Level { price: px, qty: qty };
    books.set(e);
}
```

The copy is elided only when the compiler proves nobody can observe the intermediate mutation: `books.set(e)` (keyed to the same cell) executes on every control-flow path after the write, nothing that may read the map runs in between, and `e` is not used after `set`.

Every copy the compiler inserts is visible. When elision fails, it copies lazily on the first nested write (when `set` is missing, conditional, differently keyed, or separated by a read) or eagerly on the whole binding (when `e` outlives `set` or is passed to a callee that may write through its parameter). `hale check --dump-alloc-summary` names each one as `cell-copy (<reason>)`. Copies count against `@budget(alloc_per_call = N)`, warn under `--warn-hot-path` and `hale verify` in loops or bus handlers, and become compile errors inside `@hot` functions.

## Hashmap concurrency disciplines

The same visibility applies to locks: a map pays for synchronization only when the placement table shows two pools touching the same instance. Unsynchronized hashmaps reject cross-pool calls at compile time. For a top-level `@form(hashmap)` without `sync =`, the compiler analyzes pool access per instance (so two separate single-pool instances on different pools do not trigger synchronization) and assigns the declaration the strongest discipline any of its instances needs (`none`, `serialized`, or `striped`). Writing `sync =` overrides inference:

| Annotation | Backing strategy | Cross-pool calls |
|---|---|---|
| `@form(hashmap)` | Inferred from per-instance pool access (`none` if every instance is single-pool; else `serialized` or `striped`) | Allowed (inferred) |
| `@form(hashmap, sync = none)` | No locks or atomics; densest layout | Compile error |
| `@form(hashmap, sync = serialized)` | Per-map `pthread_mutex_t` | Allowed |
| `@form(hashmap, sync = striped)` | Cell-level CAS, cache-padded cells, `pthread_rwlock_t` for table growth | Allowed |
| `@form(hashmap, sync = lockfree [, cap = N])` | Cell-level CAS steady state (`cap = N` initial-size hint), tombstone removes, lazy grow | Allowed |

On `serialized`, `striped`, and `lockfree` maps, reads of cells owning heap-backed fields deep-copy into the caller's arena under the mutex or cell claim (`COMMITTED -> CLAIMED` CAS). Because readers hold owned copies rather than raw cell pointers, writers can still retire and recycle replaced values without leaking memory under continuous churn.

## Certifying SIMD loops with `@vectorize`

`@vectorize` on a free function or locus method asserts that every innermost `for` or `while` loop written in its body (including the loop an element chain such as `.map(...).sum(...)` compiles to) is vectorized by LLVM's loop vectorizer for the build's target CPU. `@vectorize(min_width: N)` additionally requires a vector width of at least `N` lanes (`2 <= N <= 1024`).

```hale
@vectorize
fn sum_u32(xs: bounded[U32; 1024]) -> U32 {
    let mut s = U32(0);
    for x in xs {
        s = s + x;
    }
    return s;
}
```

`@vectorize` asks LLVM for no transformation at all: no vectorization hint (which would let LLVM reorder `Float` reductions or override its cost model), so it changes nothing the program computes. Because `hale check` cannot run LLVM's optimizer, enforcement splits into two stages.

First, `hale check` rejects constructs that no target can vectorize, reporting the exact offending expression:

- a second exit (`break` or `return`) besides the loop's own condition;
- a call to a function with effects (syscalls, I/O, time, randomness, allocation), an allocation, a locus construction, or a bus publish;
- a call to a function containing a loop of its own (which would turn the loop into an outer loop after inlining);
- a `@vectorize` function containing no loop at all.

```text
type error: `@vectorize` on `bad`: this loop cannot vectorize on any target: it holds a
call to `noisy`, which has effects (syscall, stdio). Move it out of the loop, or drop
`@vectorize`
```

Fallible lookups (whose bounds checks may be eliminated), invariant text reads, and function-value calls that may devirtualize and inline are left to the second stage.

Second, `hale build` inspects LLVM's optimization remarks for each innermost loop in the optimized IR (using temporary debug locations stripped afterward when DWARF is disabled). A loop whose trip count depends on what the loop computes cannot vectorize:

```hale
@vectorize
fn until(xs: bounded[Int; 1024], limit: Int) -> Int {
    let mut i = 0;
    let mut s = 0;
    while i < xs.count() && s < limit {
        s = s + (xs.at(i) or 0);
        i = i + 1;
    }
    return s;
}
```

When LLVM fails to vectorize it, `hale build` fails at that loop with the target triple, the program-level cause, and LLVM's remark:

```text
codegen error: `@vectorize` on `until`: this loop does not vectorize on
x86_64-unknown-linux-gnu (x86-64-v3): its trip count is not known when the loop starts
(an exit that depends on what the loop computes) (LLVM: could not determine number of
loop iterations)
```

The same loop can pass on one target and fail on another. Because Hale preserves written floating-point evaluation order, a `Float` reduction vectorizes on `aarch64` (which has an in-order vector reduction instruction) and fails `@vectorize` on `x86-64`. Separately, the cost model has a vote: 64-bit `Int` multiplication has no fast NEON form, so `.map(it * 3).sum(0)` over `Int` fails `@vectorize` on `aarch64` and passes on `x86-64` (while plain `Int` sums vectorize on both).

Fixed-width integers (`U8` through `U32`, `I8` through `I32`) also need special care because checked arithmetic adds a per-element overflow branch, which would act as a second loop exit. For a pure checked sum over a `bounded` list or fixed array of a sub-64-bit integer (including a single `+`, `-`, or `*` term step such as `.map(it * 3).sum(U32(0))`), the compiler accumulates in 64 bits and checks the final total once after the loop, letting the loop vectorize.

That changes two observable details: any overflow violation is reported at loop exit rather than mid-loop, and a signed sum that leaves the type's range temporarily but returns into range by the end does not trap. Checked products, or sums over a `@form(vec)` or integer range, keep per-element checks and stay scalar; `T::wrapping_*` vectorizes at the element's own width (four `U32` lanes per 128-bit register).

## What `@vectorize` does not cover

- Only innermost loops are checked; outer loops are never vectorized by LLVM's loop vectorizer and may contain arbitrary setup between inner loops.
- Checks run on the optimized IR. An inlined `@vectorize` function is verified at every inlined copy, and an uncalled function is not codegenned. A loop the optimizer removes entirely (a folded trip count or a full unroll) passes the check, so a kernel exercised only with constant inputs can pass without its loop ever being judged.
- Dev builds (`--dev`, `HALE_DEV`, and `hale test`, which optimize at `-O1`), AddressSanitizer builds, and `wasm32` builds (compiled without `simd128`) skip the build-time remark check, and `hale build` prints a note saying `@vectorize` was not checked.
- Native builds default to `-O3 --target-cpu native`, so a `@vectorize` kernel is certified for the CPU the build targets (the host's own, such as `apple-m1`, unless `--target-cpu` or a cross target says otherwise), not for the ISA as a whole. A kernel that holds on an AVX2 workstation can fail under `--target-cpu portable`, so CI should build the configuration you ship.

A container that must stay lock-free or copy-free says so in its declaration, and a loop that must vectorize says so in its signature. When either stops holding, the build tells you.
