---
title: "Syntax, Keywords & Decorators"
description: "Quick-reference tables for Hale's 18 hard keywords, contextual keywords, operator precedence, compiler decorators, and upstream formal specification files."
section: "Stdlib, Systems & Toolchain"
tier: "stable"
sourcePath: "spec/tokens.md"
---

This page summarizes Hale's lexical tokens, operator precedence, and compiler decorators on a single sheet.

## 1. Keyword Inventory

Hale reserves only **18 hard keywords** (plus boolean literals `true`, `false`) so domain identifiers (`topic`, `unit`, `enum`, `or`, `key`, `group`, `params`, `order`, `claim`, `bus`) remain usable as local variable and field names outside their syntax positions:

```text
break    const      continue   else     fn          for
if       import     in         interface let        locus
match    mut        return     self     type        while
```

**Selected contextual keywords** (lexed as identifiers; active only in their specific clause/declaration positions):

```text
adopt        always       and          api          as
at           avoiding     before       bindings     birth
bubble       bus          capacity     claims       closure
concurrent   conserves    constitution cooperative  count
cover        decreases    defer        delivered    discard
dissolve     distinct     drain        during       enum
eventually   fail         fair         fallible     fleet
forbid       group        half_even    heap         indexed_by
invariant    keyed_by     main         on_failure   on_full
on_unmatched or           ordered_by   params       pending
pinned       placement    point        pool         publish
published    quantity     quarantine   raise        range
reaches      replica      replicas     require      requires
restart      role         rpc          run          seam
seed         sending      shm_ring     status       subject
subscribe    target       tokens       topic        trunc
under        unit         unix         violate      wait
where        within
```

## 2. Operator Precedence (Highest to Lowest)

| Prec | Operators | Associativity & Notes |
|---|---|---|
| 1 | `x.f`, `x.m()`, `f()`, `a[i]`, `T::item` | Member access, calls, indexing, namespace path |
| 2 | `-x`, `!x`, `~x` | Unary negation, logical NOT (`Bool`), bitwise NOT |
| 3 | `*`, `/`, `%` | Multiplicative (synthesizes rational unit products/quotients on `quantity`) |
| 4 | `+`, `-` | Additive (`+` concatenates `String`; affine rules on `point`) |
| 5 | `<<`, `>>` | Bit shifts |
| 6 | `&` | Bitwise AND |
| 7 | `^` | Bitwise XOR |
| 8 | `\|` | Bitwise OR |
| 9 | `..`, `..=` | Half-open and inclusive range constructors |
| 10 | `==`, `!=`, `<`, `<=`, `>`, `>=` | Non-chaining comparisons |
| 11 | `&&` | Short-circuiting logical AND |
| 12 | `\|\|` | Short-circuiting logical OR |
| 13 | `or` | Mandatory `fallible(E)` / narrowing rounding disposition (`expr or ...`) |
| 14 | `<-` | Bus publish statement (`Topic <- payload`) |
| 15 | `=`, `+=`, `-=`, `*=`, `/=` | Assignment statements (not value-producing expressions) |

## 3. Decorator Reference

| Decorator | Target | Meaning |
|---|---|---|
| `@sealed` | `locus` | Confines `params` reads/writes strictly to the locus's own methods. |
| `@form(kind)` | `locus` | Generates specialized arena container (`vec`, `hashmap`, `set`, `ring_buffer`, `lru_cache`, `heap`). |
| `@soa` | `@form(vec) locus` | Transposes multi-field record storage into Struct-of-Arrays column layout. |
| `@effects(is: { ... })` | `fn` | Classifies function under built-in or custom effect tags (e.g., `secret_use`). |
| `@effects(depends: { ... })` | `locus` | Closes the transitive set of upstream bus topics permitted to influence the locus. |
| `@no_syscall` | `fn` | Rejects transitive OS syscalls and un-audited FFI calls. |
| `@no_block` | `fn` | Rejects transitive thread/coroutine-blocking operations. |
| `@deterministic` | `fn` | Rejects transitive clocks, entropy, environment reads, and nondeterministic FFI. |
| `@no_recursion` | `fn` | Proves call subgraph is acyclic (statically bounded call stack). |
| `@budget(alloc_per_call = N)` | `fn` | Caps arena allocation sites per invocation (`0` certifies zero-allocation hot paths; also supports `fanout`, `hops`). |
| `@hot` | `fn` | Marks latency-critical entry points for LLVM aggressive inlining & alignment. |
| `@vectorize` | `for` / `fn` | Asserts LLVM SIMD loop vectorization succeeds without scalar fallback hazards. |
| `@ffi("c" \| "js")` | `fn` | Binds external C ABI or WebAssembly host symbol. |
| `@export` | `fn`, `locus` | Exports C ABI or WebAssembly module entry points. |
| `@test` / `@bench` | `fn` | Registers test case (`hale test`) or microbenchmark (`hale bench`). |
| `@internal` | top-level item | Restricts visibility to seeds inside the current project workspace. |
| `@rpc` | locus `fn` | Contributes method to the seed's default `api` surface (`@rpc(requires: [role])`). |
| `@not_found`, `@conflict`, `@invalid`, `@forbidden`, `@unavailable` | error `enum` variant | Maps `fallible(E)` API handler errors to HTTP (`404`/`409`/`422`/`403`/`503`) and gRPC status codes. |
| `@wire_case(...)` / `@positional` | `enum` / `type` | Transforms enum wire casing (`snake`, `kebab`, `lower`) or encodes records as positional JSON arrays. |
| `@repo` / `@idempotent` | `locus` / `fn` | Marks storage repository boundaries and retry-idempotent mutation handlers. |

## 4. Formal Specification Artifacts (GitHub)

For compiler implementers and formal verification auditors, the normative EBNF grammar, JSON schemas, and Lean 4 correspondence chapters live in [`hale-lang/hale/spec`](https://github.com/hale-lang/hale/tree/main/spec):

- [`spec/grammar.ebnf`](https://github.com/hale-lang/hale/blob/main/spec/grammar.ebnf) & [`spec/keywords.txt`](https://github.com/hale-lang/hale/blob/main/spec/keywords.txt)
- [`spec/semantics.md`](https://github.com/hale-lang/hale/blob/main/spec/semantics.md), [`spec/types.md`](https://github.com/hale-lang/hale/blob/main/spec/types.md), [`spec/units.md`](https://github.com/hale-lang/hale/blob/main/spec/units.md), [`spec/memory.md`](https://github.com/hale-lang/hale/blob/main/spec/memory.md), [`spec/runtime.md`](https://github.com/hale-lang/hale/blob/main/spec/runtime.md)
- [`spec/verification.md`](https://github.com/hale-lang/hale/blob/main/spec/verification.md) & [`spec/model.md`](https://github.com/hale-lang/hale/blob/main/spec/model.md) (`ApplicationModel` & Lean 4 theorem schemas)
- [`spec/stability.toml`](https://github.com/hale-lang/hale/blob/main/spec/stability.toml)
