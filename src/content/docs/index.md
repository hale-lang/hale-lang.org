---
title: "Overview & Mental Model"
description: "How Hale achieves native execution without a garbage collector or borrow checker, and verifies system architecture down to linked machine code via Lean 4."
section: "Getting Started"
tier: "stable"
---

Hale is an ahead-of-time compiled systems and service programming language targeting LLVM 18 (native Linux/macOS binaries) and freestanding WebAssembly (`wasm32`).

Most compiled languages stop verifying your program at function signatures. Thread ownership, arena lifetimes, pub/sub message topologies, retry policies, and privilege boundaries live in library conventions that the typechecker cannot see. Hale brings those structural boundaries into the language grammar so the compiler can optimize across them and prove whole-program properties.

<div class="not-prose my-8 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/60 p-4 sm:p-5 font-mono">
  <div class="max-w-xs mx-auto rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100/90 dark:bg-slate-900 px-3.5 py-2 text-center">
    <div class="text-xs font-semibold text-slate-900 dark:text-slate-100">main locus App</div>
    <div class="text-[10.5px] text-slate-500 dark:text-slate-400">root supervisor · placement · claims</div>
  </div>
  <div class="my-2 text-center text-[10.5px] text-slate-400 dark:text-slate-500">↓ owns children in single-parent tree (params)</div>
  <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 text-[11px]">
    <div class="rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/80 p-3">
      <div class="font-semibold text-slate-900 dark:text-slate-100">locus Ingress</div>
      <div class="mt-1 text-slate-600 dark:text-slate-400">private 64 KiB arena</div>
      <div class="text-[10px] text-slate-500">async_io fiber pool</div>
    </div>
    <div class="rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/80 p-3">
      <div class="font-semibold text-slate-900 dark:text-slate-100">locus Worker (0)</div>
      <div class="mt-1 text-slate-600 dark:text-slate-400">private 64 KiB arena</div>
      <div class="text-[10px] text-sky-700 dark:text-sky-400">pinned(core = 0) · no locks</div>
    </div>
    <div class="rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/80 p-3">
      <div class="font-semibold text-slate-900 dark:text-slate-100">locus Worker (1)</div>
      <div class="mt-1 text-slate-600 dark:text-slate-400">private 64 KiB arena</div>
      <div class="text-[10px] text-sky-700 dark:text-sky-400">pinned(core = 1) · no locks</div>
    </div>
  </div>
  <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 py-2 text-[10.5px] text-center text-sky-700 dark:text-sky-400">
    <div>↓ publish (Events &lt;- e)</div>
    <div>↑ subscribe (key == 0)</div>
    <div>↑ subscribe (key == 1)</div>
  </div>
  <div class="rounded-lg border border-sky-500/50 bg-sky-50/90 dark:bg-sky-950/40 px-3.5 py-2.5 text-center text-[11px] text-sky-950 dark:text-sky-200">
    <span class="font-semibold">topic Events &#123; keyed_by shard &#125;</span> · direct call (same thread) · lock-free MPSC ring (across cores) · shm/TCP/NATS (fleet)
  </div>
</div>

## The Four Structural Decisions

### 1. Hierarchical Region Memory (No GC, No Borrow Checker)

Hale has no tracing garbage collector, no reference counting, and no Rust-style lifetime annotations. Instead, memory follows component structure:

- **Functions** allocate temporary values in a stack-scoped scratch frame released on return.
- **Stateful components (`locus`)** each own a private hierarchical bump arena (64 KiB chunks). Every value stored into a locus's state is promoted into that locus's arena; when the locus dissolves, its entire arena frees in $O(1)$ per chunk.
- **Loops and mutations** do not leak arena memory: non-escaping loop bodies automatically recycle a loop-local subregion on every iteration, and overwritten variable-length fields (`String`, `Bytes`) retire into size-classed slots for immediate reuse.

See [Hierarchical Region Memory](/docs/memory) for the exact allocation, promotion, and slot-retirement rules.

### 2. Single-Threaded Loci & Typed Bus

There is no shared mutable state across OS threads in Hale, and user code never touches mutexes, atomics, or raw pointers:

- Every `locus` instance executes sequentially on a single scheduler domain at a time. Calling methods on child loci owned in `params` is an ordinary direct function call inside the same domain.
- Independent or concurrent loci share nothing and communicate exclusively over declared **`topic`** routes (`Orders <- event;`).
- When publisher and subscriber share a cooperative domain, bus dispatch devirtualizes to a direct call. Across thread pools it compiles to a lock-free Vyukov MPSC ring; across processes (`fleet locus`) it binds to zero-copy shared-memory rings (`shm_ring`), Unix domain sockets, TCP, or NATS without changing locus logic.

See [Loci, Ownership & Supervision](/docs/loci) and [Typed Bus & Keyed Routing](/docs/bus).

### 3. Two-Channel Error Model

Hale separates expected operational failures from broken structural invariants:

| Channel | Mechanism | Handling Site |
|---|---|---|
| **Value failure** | `fn parse(s: String) -> Int fallible(ParseError)` | Caller **must** attach `or` at the call site: fallback value (`or 0`), propagate (`or raise`), block (`or { ... }`), or explicit `or discard`. Bare fallible calls fail compilation. |
| **Structural failure** | `closure` postcondition failure or `violate` | Routes up the locus ownership tree to the parent's `on_failure` supervisor (`restart`, `quarantine`, or `bubble`), resetting the failed child's arena cleanly. |

There is no `null`, no uncaught exception unwinding through arbitrary stack frames, and no general heap-allocated `Option<T>` wrapper. See [Functions, Control Flow & Fallible](/docs/control-and-errors).

### 4. Whole-Program `ApplicationModel` & Automatic Lean 4 Proofs

At every `main locus` (and multi-binary `fleet locus`), `hale check` extracts a closed-world **`ApplicationModel`** covering the transitive call graph, locus ownership hierarchy, bus routing table, and inter-procedural dataflow graph:

- **Effect & allocation budgets**: `@no_syscall`, `@no_block`, `@deterministic`, and `@budget(alloc_per_call = 0)` are verified transitively across all callees.
- **Architectural, taint & temporal claims**: `claims { ... }` blocks verify privilege mediation (`forbid reaches(...) avoiding ...`), explicit field-level taint non-interference (`forbid flows(Request.token, args(audit))`), symbolic shard bijections (`cover keys`), lossless route configuration (`require no_silent_loss`), and inductive bus transition-system invariants (`require always`).
- **Functional specs & binary proofs**: `require ensures`, `refines`, `invariant`, and `exactly_once` generate self-contained Lean 4 packages (`hale verify --lean`) with **zero user-written tactics**. Passing `--lean-artifact` extends proofs down to decoded x86-64, ARM64, and Wasm32 machine instructions.

> **If you never open Lean:** You do not need Lean installed to run `hale check`, `hale test`, or `hale build`. Topology rules, `@effects` budgets, field-level taint checks, and shard key coverage run natively inside `hale check` in milliseconds. `hale verify --lean` is strictly opt-in when you want mathematical proofs of stateful or arithmetic contracts, and requires zero Lean code from you.

See [Topology, Dataflow & Temporal Claims](/docs/claims) and [Functional Specs & Lean 4 Proofs](/docs/lean-proofs).

## Reading Order

1. **[Quickstart & First Service](/docs/quickstart)** — Install `hale`, compile a single-file tool, and grow it into a supervised, sharded multi-locus service.
2. **[Language Tour](/docs/tour)** — Rapid syntax survey for experienced C, Rust, Zig, Go, and Erlang programmers.
3. **[Core Language](/docs/types)** — Scalar widths, records, wire codecs, algebraic enums, `@form` containers, and exact rational units.
4. **[Loci, Memory & Concurrency](/docs/loci)** — Arena memory mechanics, keyed pub/sub routing, thread/core placement, and multi-binary fleets.
5. **[Verification & Lean 4 Proofs](/docs/effects)** — Effect domains, architectural/temporal claims, and automatic Lean 4 theorem & artifact verification.
