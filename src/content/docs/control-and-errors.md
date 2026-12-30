---
title: "Functions, Control Flow & Fallible"
description: "Expression semantics, loops, defer cleanup, fallible(E) declarations, and mandatory call-site error dispositions with or."
section: "Core Language"
tier: "stable"
sourcePath: "spec/semantics.md"
---

Hale enforces deterministic control flow without exceptions, hidden panics on recoverable inputs, or `null` dereferences.

## Functions & Purity Boundaries

Free functions (`fn`) operate purely on their arguments, locals, and any locus handles explicitly passed to them. Free functions have no ambient `self` and own no persistent state between invocations:

```hale
fn clamp(x: Int, lo: Int, hi: Int) -> Int {
    if x < lo { return lo; }
    if x > hi { return hi; }
    return x;
}
```

Value records (`type`), primitives, and `bounded[T; N]` arrays pass by value (compiler-optimized to read-only pointer borrows in LLVM IR when large and non-mutated). Locus handles pass by reference within the same execution domain.

## Control Flow Constructs

### Conditionals & Expressions

`if` can be used as a statement or value-producing expression (braces are always required; parentheses around conditions are omitted):

```hale
let tier = if latency < 5ms { "fast" } else { "normal" };
```

### Loops (`for` and `while`)

```hale
// Half-open range [0, n)
for i in 0..n {
    process(i);
}

// Inclusive range [0, n]
for i in 0..=n {
    process(i);
}

// Condition loop
let mut tries = 0;
while tries < 3 {
    tries += 1;
}
```

Non-escaping allocations inside `for` and `while` loop bodies automatically execute inside a per-iteration arena subregion reset at each back-edge (see [Hierarchical Region Memory](/docs/memory#loop-subregion-recycling)).

### Scope Cleanup (`defer`)

`defer { ... }` schedules cleanup statements to run in last-in, first-out (LIFO) order whenever the enclosing function exits—whether via normal `return` or `or raise`:

```hale
fn write_atomic(tmp: String, dst: String, data: String) fallible(IoError) {
    std::io::fs::write_file(tmp, data) or raise;
    defer { std::io::fs::remove(tmp) or discard; }
    std::io::fs::rename(tmp, dst) or raise;
}
```

## Recoverable Errors: `fallible(E)`, `fail` & `or`

Instead of returning heap/stack `Result<T, E>` wrappers that callers can ignore or unwrap into panics, failure is part of a function's calling convention. Inside a `fallible(E)` function, `fail <expr>;` exits along the error channel:

```hale
type AuthError = enum { Expired, BadSignature, MissingHeader };

fn verify_header(hdr: String) -> Int fallible(AuthError) {
    if len(hdr) == 0 {
        fail AuthError::MissingHeader;
    }
    let uid = std::str::parse_int(hdr)
        or fail AuthError::BadSignature;
    return uid;
}
```

### Mandatory `or` Dispositions

Calling a `fallible(E)` function without an `or` clause is **always** a compile-time error. Six `or` forms cover every recovery pattern:

| Call-Site Form | Behavior |
|---|---|
| `call() or fallback_expr` | Evaluates `fallback_expr` (must unify with return type `T`; `err` is in scope). |
| `call() or raise` | Propagates `E` out of the enclosing `fallible(E)` (or union `fallible(E \| F)`) function, running `defer` blocks. |
| `call() or fail NewErr` | Translates `err` and fails the enclosing `fallible` function with `NewErr`. |
| `call() or handler(err)` | Delegates recovery to `fn(E) -> T`. |
| `call() or { ... }` | Runs a block with `err: E` in scope; in value position, must yield `T` or diverge (`return`, `break`, `continue`, `fail`, `violate`). |
| `call() or discard` | Drops the failure at statement position (audited and rejected on routes governed by `require no_silent_loss`). |

```hale
fn handle_request(hdr: String) -> Int {
    let uid = verify_header(hdr) or {
        match err {
            AuthError::Expired       => { return 401; }
            AuthError::BadSignature  => { return 403; }
            AuthError::MissingHeader => { return 400; }
        }
    };
    return uid;
}
```

### Why No `Option<T>` or `null`?

In systems code, `Option<T>` conflates three distinct situations that Hale models directly:

1. **A lookup or parse can fail** → `fn get(k: K) -> V fallible(KeyError)` + mandatory `or` at the call site.
2. **A wire/JSON field may be omitted** → `field?: T` presence bit tested via `rec.has_field`.
3. **A state machine hasn't initialized a value yet** → an explicit `type State = enum { Unbound, Ready(Int) };` matched exhaustively.
