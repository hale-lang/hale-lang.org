---
title: "Collections & @form Containers"
description: "Fixed-capacity inline bounded[T; N] lists, specialized arena-backed @form container loci, and cache-friendly @soa struct-of-arrays layouts."
section: "Core Language"
tier: "stable"
sourcePath: "spec/forms.md"
---

Because Hale does not use a garbage collector or general parametric heap ownership (`Vec<Box<T>>`), collections split cleanly into two tiers: **inline fixed-capacity values** (`bounded[T; N]`) and **specialized arena-owned container loci** (`@form(...)`).

## 1. Inline Fixed-Capacity Lists (`bounded[T; N]`)

`bounded[T; N]` stores up to `N` elements of value type `T` directly inline inside a stack frame, record, or bus message with **zero pointer indirection and zero dynamic allocation**:

```hale
type TelemetryPacket {
    sensor_id: Int;
    readings:  bounded[Int; 16];
}

fn average(pkt: TelemetryPacket) -> Int {
    let n = pkt.readings.count();
    if n == 0 { return 0; }
    let mut sum = 0;
    for i in 0..n {
        sum += pkt.readings.at(i) or 0;
    }
    return sum / n;
}

fn main() {
    let mut pkt = TelemetryPacket { sensor_id: 7 };
    pkt.readings.push(120) or discard;
    pkt.readings.push(140) or discard;
    println("avg=", average(pkt));
}
```

### `bounded[T; N]` Method Summary

| Method | Signature | Semantics |
|---|---|---|
| `.count()` | `() -> Int` | Current number of populated elements (`0..=N`). |
| `.at(i)` | `(Int) -> T fallible(OutOfBounds)` | Checked read at `0 <= i < count()`; requires `or`. |
| `.push(v)` | `(T) fallible(CapacityFull)` | Appends `v` if `count() < N`; requires `or` (`mut` receiver). |
| `.set(i, v)` | `(Int, T) fallible(OutOfBounds)` | Overwrites element at `0 <= i < count()`; requires `or`. |
| `.pop()` | `() -> T fallible(Empty)` | Removes and returns last element; requires `or`. |
| `.truncate(k)` | `(Int)` | Clamps `count()` down to `max(0, min(k, count()))`. |
| `.clear()` | `()` | Resets `count()` to `0` in $O(1)$. |

> `bounded[T; N]` values can be embedded directly in bus payloads and `require invariant(...)` / Lean 4 proofs (`pkt.readings.count() <= 16` is known statically to the prover).

## 2. Specialized Dynamic Containers (`@form`)

When a collection grows dynamically or holds thousands of entries, declare a **`@form(...)` locus** with a `capacity` block. The compiler generates unboxed, type-specialized C/LLVM data structures backed by the owning locus's region—eliminating vtable overhead, boxing, and per-node malloc calls:

```hale
@form(vec)
locus OrderLog {
    capacity { heap items of Int; }
}

type Quote {
    sym: String;
    px:  Int;
}

@form(hashmap)
locus PriceBook {
    capacity { pool quotes of Quote indexed_by sym; }
}

fn main() {
    let log = OrderLog { };
    log.push(101);
    log.push(102);
    for id in log.items {
        println("logged=", id);
    }

    let book = PriceBook { };
    book.set(Quote { sym: "ETH-USD", px: 312500 });
    let q = book.get("ETH-USD") or Quote { sym: "ETH-USD", px: 0 };
    println("ETH-USD=", q.px);
}
```

### Built-In `@form` Catalogue

| Form | Required `capacity` Slot | Synthesized Methods & Complexity |
|---|---|---|
| `@form(vec)` | `heap items of T;` | Contiguous array: `.push(v)`, `.pop()`, `.get(i)`, `.set(i, v)`, `.len()`, `.sort_into(dst)`, iterated via `for x in l.items`. |
| `@form(hashmap)` | `pool cells of Row indexed_by key;` | Open-addressed flat hash table: `.set(row)`, `.get(k)`, `.has(k) -> Bool`, `.remove(k)`, iterated via `for r in m.entries`. |
| `@form(set)` | `pool items of KeyRow indexed_by key;` | Flat hash set: `.insert(row)`, `.contains(k)`, `.remove(k)` (recognized by Lean `exactly_once` session proofs). |
| `@form(ring_buffer, cap = N)` | `pool slots of T;` | Fixed circular queue: zero-allocation $O(1)$ `.push(v) -> Bool`, `.pop()`, `.len()`. |
| `@form(lru_cache, cap = N)` | `pool entries of Row indexed_by key;` | Fixed-capacity hash index + recency list: zero allocation after `birth`, `.put(row)`, `.get(k)`. |
| `@form(heap)` | `heap items of Row ordered_by min prio;` | Binary priority queue: $O(\log n)$ `.push(row)`, `.pop()`, `.peek()`. |

## 3. Struct-of-Arrays (`@soa`) Layout

For cache-critical numerical, entity, or telemetry loops, annotating a `@form(vec)` of a multi-field record with `@soa` transposes memory layout from Array-of-Structs (`AoS`) into contiguous per-field column arrays (`SoA`), enabling LLVM SIMD autovectorization without changing iteration syntax:

```hale
type Particle {
    x:  Float;
    y:  Float;
    vx: Float;
    vy: Float;
}

@form(vec) @soa
locus Swarm {
    capacity { heap bodies of Particle; }
}
```

Loops reading only `x` and `vx` stream contiguous 64-byte cache lines without pulling `y` and `vy` into L1 cache.
