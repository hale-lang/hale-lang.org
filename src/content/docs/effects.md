---
title: "Effects & Performance Budgets"
description: "Transitive effect inference across 12 built-in effect classes and custom domains, @no_block / @no_syscall / @deterministic contracts, causal bus boundaries, and quantitative @budget ceilings."
section: "Verification & Lean 4 Proofs"
tier: "stable"
sourcePath: "spec/verification.md"
---

Hale infers side effects transitively across every call site in your program. You do not need to annotate ordinary code with effect signatures—annotations are written **only at boundaries where you want the compiler to enforce a restriction or classify a privileged operation**.

## 1. The 12 Built-In Effect Classes

Every stdlib primitive, FFI boundary, and language operation carries its intrinsic effect set:

| Effect Class | Operations Classified |
|---|---|
| `syscall` | Any OS kernel system call (`fs`, `net`, sockets, `process`, `mmap`). |
| `block` | Operations that may park or block the calling thread/coroutine (`sleep`, socket/disk wait, `or wait`). |
| `alloc` | Arena bump allocations (`String` concatenation/`f"..."`, `Locus { }`, `@form` growth). |
| `time` | Reading wall or monotonic clocks (`std::time::now`). |
| `entropy` | Reading OS or PRNG randomness (`std::rand::*`, CSPRNG). |
| `env` | Reading process `argv` or environment variables (`std::env::*`). |
| `stdio` | Unstructured writes/reads on standard descriptors (`print`, `println`, `eprintln`). |
| `ffi` | Calling external `@ffi("c")` or `@ffi("js")` symbols. |
| `publish` | Publishing messages onto a bus `topic` (`Topic <- msg`). |
| `spawn` | Dynamic child locus/process spawning. |
| `recursion` | Direct or mutual call-graph cycles (`A -> ... -> A`). |
| `secret_use` | Operations explicitly tagged `@effects(is: { secret_use })` on `@sealed` secret holders. |

You can also introduce domain-specific effect tags (e.g., `@effects(is: { billing_mutation })`) and query them in `claims`.

## 2. Hot-Path & Purity Decorators

Attach shorthand contract decorators to any function or locus method to forbid transitive effects across its entire call subgraph:

```hale
@hot
@no_syscall
@no_block
@deterministic
@budget(alloc_per_call = 0)
fn score_order(px: Int, qty: Int, limit: Int) -> Bool {
    return (px * qty) <= limit;
}
```

- **`@no_syscall`**: Forbids transitive `syscall` and `ffi` (unless the FFI symbol is audited `@effects(none)`).
- **`@no_block`**: Forbids transitive `block` operations on latency-critical threads.
- **`@deterministic`**: Forbids `time`, `entropy`, `env`, `ffi`, and external nondeterministic reads—guaranteeing identical outputs for identical inputs.
- **`@no_recursion`**: Proves the call subgraph beneath this entry point is a strict DAG (bounded stack depth).

When a callee five levels deep violates a decorator, `hale check` prints the exact call chain from the decorated root down to the offending leaf expression.

## 3. Quantitative `@budget(...)` Ceilings

`@budget` enforces numerical upper bounds over static call-graph and routing metrics:

| Budget Key | Enforced Ceiling |
|---|---|
| `alloc_per_call = N` | Maximum static arena allocation sites along any single invocation path (`0` certifies a zero-allocation hot path; unbounded loops containing allocations fail unless hoisted). |
| `fanout = N` | Maximum subscriber deliveries triggered by a single bus publish event. |
| `hops = N` | Maximum transitive bus republishing depth from an ingress event. |

## 4. Closed Causal Bus Boundaries (`@effects(depends: { ... })`)

In event-driven systems, adding a seemingly harmless republisher upstream can quietly couple a downstream decision or report to untrusted or high-churn inputs.

`@effects(depends: { TopicA, TopicB })` declares the **complete transitive set of upstream bus topics** allowed to influence a locus:

```hale
@effects(depends: { VerifiedQuote, RiskLimits })
locus MarginEngine {
    bus {
        subscribe VerifiedQuote as on_quote;
        subscribe RiskLimits as on_limits;
    }

    fn on_quote(q: Quote)  { }
    fn on_limits(l: Limit) { }
}
```

If an upstream locus subscribes to `UnfilteredFeed` and republishes onto `VerifiedQuote`, `hale check` traces the transitive bus dependency graph (`UnfilteredFeed -> Relay -> VerifiedQuote -> MarginEngine`) and rejects the build with a minimal witness path unless `UnfilteredFeed` is explicitly authorized or decoupled.
