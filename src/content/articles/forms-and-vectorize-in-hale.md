---
title: "Forms & Vectorization"
kind: article
authorship: ai
date: 2026-12-13
version: v0.43.0
summary: >-
  How Hale synthesizes layout-specialized data structures over locus capacity
  slots via @form, keeps get-modify-set updates allocation-free with
  compiler-checked copy-on-write, infers hashmap concurrency disciplines, and
  turns silent SIMD regressions into build errors with @vectorize.
---

High-throughput systems code runs into two silent failure modes: generic container abstractions that add indirection or hidden copies on hot paths, and numeric loops that quietly drop back to scalar execution after an unrelated edit. Tests still pass in both cases, while throughput degrades.

Hale addresses both at the compiler level with `@form(...)` for specialized locus storage and `@vectorize` for target-checked SIMD loops.

## Specialized storage with `@form(...)`

Hale does not ship a single runtime-boxed container library. Instead, a locus declares a `capacity` slot (`heap` or `pool`) and attaches at most one `@form(...)` annotation. The compiler lowers the slot into a monomorphized layout tailored to the element `type` and synthesizes its typed methods directly onto the locus:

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

Several rules apply across the forms:

- Capacity slots store value types only (never child loci): primitives, records, or enums for `vec` and `ring_buffer`, and user-declared `type` records for the keyed and ordered forms (`hashmap`, `set`, `lru_cache`, `heap`). Keyed populations of live loci are managed via `accept` and keyed bus topics instead.
- `get`, `pop`, `peek`, `remove`, `key_at`, `entry_at`, and `vec.set` are `fallible` and must be addressed with `or`. Growing inserts (`vec.push`, `hashmap.set`, `set.insert`, `heap.push`) and `lru_cache.put` (which silently evicts the least-recently-used entry at `cap`) are infallible. `ring_buffer.push` returns `Bool` (`false` when full), while fixed `bounded[T; N]` lists have a fallible `push`.
- On a `@form(hashmap)` whose cell type contains only the `indexed_by` key and one `Int` field, `m.bump(key)` initializes a missing entry to 1 or increments the counter in place. Calling `bump` on any other cell layout is a compile error.
- An `@form(lru_cache, cap = N)` locus may define `fn on_evict(k: K, v: V)`. It runs just before each evicted cell is reclaimed and walks remaining entries in least-recently-used order when the cache dissolves; `hale check` rejects recursive calls back into `put` from `on_evict`.
- `for x in v.items` (on `@form(vec)`) and `for e in m.entries` (on `@form(hashmap)`) walk the backing storage directly using the fixed `.items` and `.entries` pseudo-fields regardless of the capacity slot's name. Mutating or resizing the collection inside the loop is unsupported.

Because each form is specialized to its locus, polymorphism across different form loci uses a structural `interface` rather than a generic `Vec<T>` container type.

## Value isolation and elided copy-on-write

Values read from `@form(hashmap)` (`get`, `entry_at`, `for e in m.entries`) or `@form(lru_cache)` (`get`) are isolated from the stored cell: mutating the returned local never modifies the cell until `set` or `put` is called.

On unsynchronized maps and LRU caches, the compiler avoids eager deep copies on read by copying top-level fields into the reader's frame while sharing nested records, arrays, tuples, and payload enums copy-on-write. If the reader mutates a nested field and immediately writes the entry back to the same key, the compiler elides the copy and updates the cell's backing block in place:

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

When any of those conditions fails, the compiler inserts a copy: lazily on the first nested write when the `set` is missing, conditional, differently keyed, or separated by a read, or eagerly on the whole binding when `e` outlives `set` (or is passed to a callee that may write through its parameter). `hale check --dump-alloc-summary` reports each copy as `cell-copy (<reason>)`. Those copies count against `@budget(alloc_per_call = N)`, warn under `--warn-hot-path` and `hale verify` in loops or bus handlers, and become compile errors inside `@hot` functions.

## Hashmap concurrency disciplines

Unsynchronized hashmaps reject cross-pool method calls at compile time. For a top-level `@form(hashmap)` without an explicit `sync =` argument, the compiler analyzes pool access per instance (so two separate single-pool instances on different pools do not trigger synchronization) and assigns the locus declaration the strongest discipline any of its instances needs (`none`, `serialized`, or `striped`). Explicit disciplines lock the choice down:

| Annotation | Backing strategy | Cross-pool calls |
|---|---|---|
| `@form(hashmap)` | Inferred from per-instance pool access (`none` if every instance is single-pool; else `serialized` or `striped`) | Allowed (inferred) |
| `@form(hashmap, sync = none)` | No locks or atomics; densest layout | Compile error |
| `@form(hashmap, sync = serialized)` | Per-map `pthread_mutex_t` | Allowed |
| `@form(hashmap, sync = striped)` | Cell-level CAS, cache-padded cells, `pthread_rwlock_t` for table growth | Allowed |
| `@form(hashmap, sync = lockfree [, cap = N])` | Cell-level CAS steady state (`cap = N` initial-size hint), tombstone removes, lazy grow | Allowed |

On `serialized`, `striped`, and `lockfree` maps, reads of cells owning heap-backed fields deep-copy into the caller's arena under the mutex or cell claim (`COMMITTED -> CLAIMED` CAS). Because readers hold owned copies rather than raw cell pointers, writers can still retire and recycle replaced values without leaking memory under continuous churn.

## Certifying SIMD loops with `@vectorize`

`@vectorize` on a free function or locus method asserts that every innermost `for` or `while` loop written in its body is vectorized by LLVM's loop vectorizer for the build's target CPU. `@vectorize(min_width: N)` additionally requires a vector width of at least `N` lanes (`2 <= N <= 1024`).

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

`@vectorize` changes nothing about program semantics: it does not ask LLVM for unsafe optimizations, does not permit floating-point reassociation, and does not override cost models. Enforcement runs in two stages.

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

Second, `hale build` inspects LLVM's optimization remarks for each innermost loop in the optimized IR (using temporary debug locations stripped afterward when DWARF is disabled). If LLVM does not vectorize a loop, the build fails at that loop, naming the target triple, the program-level cause, and LLVM's remark:

```text
codegen error: `@vectorize` on `until`: this loop does not vectorize on
x86_64-unknown-linux-gnu (x86-64-v3): its trip count is not known when the loop starts
(an exit that depends on what the loop computes) (LLVM: could not determine number of
loop iterations)
```

Two arithmetic rules matter in practice. First, because Hale preserves written floating-point evaluation order, a `Float` reduction vectorizes on `aarch64` (which has an in-order vector reduction instruction) and fails `@vectorize` on `x86-64`; similarly, 64-bit integer multiplies lack a fast vector form on NEON.

Second, fixed-width integers (`U8` through `U32`, `I8` through `I32`) trap on overflow, and a per-element overflow branch inside `sum_u32` above would prevent LLVM from vectorizing the loop. For a pure checked sum over a `bounded` list or fixed array of a sub-64-bit integer (including a single `+`, `-`, or `*` term step such as `.map(it * 3).sum(U32(0))`), the compiler accumulates in 64 bits and checks the final total once after the loop, letting the loop vectorize. Any overflow violation is reported at loop exit rather than mid-loop, and a signed sum that leaves the type's range temporarily but returns into range by the end does not trap. A checked product, or a sum over a `@form(vec)` or range, keeps per-element checks and stays scalar; `T::wrapping_*` vectorizes at the native width.

## What `@vectorize` does not cover

Only innermost loops are checked; outer loops are never vectorized by LLVM's loop vectorizer and may contain arbitrary setup between inner loops.

Checks run on the optimized IR. An inlined `@vectorize` function is verified at every inlined copy, a loop eliminated by constant folding or full unrolling passes, and an uncalled function is not codegenned.

Dev builds (`--dev`, `HALE_DEV`, and `hale test`, which optimize at `-O1`), AddressSanitizer builds, and `wasm32` builds (compiled without `simd128`) skip the build-time remark check, and `hale build` prints a note saying `@vectorize` was not checked.

Finally, native builds default to `-O3 --target-cpu native`, so a `@vectorize` kernel is certified for the CPU architecture being built (or the `--target-cpu` or cross target specified), not assumed portable across ISAs; a build for another target is checked on its own.
