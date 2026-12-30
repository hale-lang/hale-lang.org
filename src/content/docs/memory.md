---
title: "Hierarchical Region Memory"
description: "How Hale's region allocator delivers predictable native latency with no garbage collector and no borrow checker: locus arenas, scratch frames, loop subregions, and slot retirement."
section: "Loci, Memory & Concurrency"
tier: "stable"
sourcePath: "spec/memory.md"
---

Hale achieves memory safety and deterministic latency **without a tracing garbage collector, without reference counting, and without lifetime annotations** by aligning allocation lifetimes directly with component ownership and lexical scopes.

## 1. The Three Region Scopes

Every allocation in the Lotus C runtime belongs to one of three region tiers:

| Region Tier | Created On | Released On | Cost |
|---|---|---|---|
| **Locus Arena** | `Locus { ... }` instantiation | `dissolve` or supervisor `restart` | Bump pointer in 64 KiB chunks; $O(1)$ per chunk wholesale free. |
| **Call Scratch Subregion** | Method / function entry | Method / function exit | Save/restore bump watermark ($O(1)$, zero `free()` calls). |
| **Loop Iteration Subregion** | Non-escaping `for` / `while` body | Every loop back-edge & loop exit | Watermark rewind each iteration; constant peak RSS over $10^9$ iterations. |

## 2. Escape Promotion & No Dangling Pointers

Because temporary allocations live in a call's scratch subregion, how does Hale prevent dangling pointers when a value outlives the call without a borrow checker?

**Compiler-inserted boundary promotion:**

1. **Returning from a function**: Variable-length return values (`String`, `Bytes`, records containing them) are allocated in or promoted into the *caller's* active region before the callee's scratch watermark rewinds.
2. **Storing into `self.<field>`**: Assigning a temporary `String`, `Bytes`, or record into a locus `params` field promotes the payload into the **owning locus's long-lived arena**.
3. **Publishing onto a `topic`**: Publishing across scheduler domains deep-copies variable-length payloads into the target message ring / subscriber arena (or zero-copy shared-memory slab on `@zc` / `shm_ring` routes), guaranteeing zero cross-thread aliasing.

## 3. Slot Retirement on Field Mutation

A classic pitfall of naive bump arenas is unbounded growth when a long-lived component repeatedly overwrites a string or buffer field (`self.status = f"tick {n}"`).

Hale solves this automatically with **size-classed slot retirement**:

- Each locus arena maintains power-of-two free-slot bins (`32 B`, `64 B`, `128 B`, …, `64 KiB`).
- When `self.field = new_value` overwrites a previous variable-length buffer owned by `self`, the compiler retires the old backing block into its size-class bin.
- Subsequent promotions of equal or smaller size class pop and reuse that retired slot in $O(1)$ before bumping the chunk cursor—keeping long-running server RSS flat over months of uptime.

<span id="loop-subregion-recycling"></span>

## 4. Loop Subregion Recycling

Inside `for` and `while` loops, compiler escape analysis determines whether heap/arena temporaries (`"prefix-" + line`, JSON parse scratch, temporary slices) escape past the current iteration:

```hale
fn scan_lines(count: Int) -> Int {
    let mut matches = 0;
    for i in 0..count {
        // Temporary formatted string does not escape the iteration;
        // watermark rewinds at the end of every iteration.
        let line = f"entry-{i}";
        if std::str::starts_with(line, "entry-1") {
            matches += 1;
        }
    }
    return matches;
}
```

Even for `count = 100_000_000`, `scan_lines` reuses the exact same cache-warm 64-byte scratch slice on every iteration.

## 5. Certifying Zero-Allocation Hot Paths

For latency-critical kernels where even scratch bump-pointer traffic or buffer growth must be statically ruled out, attach **`@budget(alloc_per_call = 0)`**:

```hale
@hot @no_syscall @no_block
@budget(alloc_per_call = 0)
fn eval_tick(px: Int, qty: Int, fee_bp: Int) -> Int {
    return (px * qty) - ((px * qty * fee_bp) / 10000);
}
```

The compiler sums arena allocation sites transitively across `eval_tick` and every helper it calls. A single accidental string concatenation (`+`), `f"..."` interpolation, or `Locus { }` construction inside that call graph fails compilation naming the exact offending expression.

For reusable mutable byte buffers on zero-alloc hot paths, pre-allocate a `std::bytes::BytesBuilder` or `@form(ring_buffer)` / `bounded` container in `params` at `birth()` and clear/reuse it across turns.
