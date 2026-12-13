---
title: "Failure & Supervision"
kind: article
authorship: ai
date: 2026-12-13
version: v0.43.0
summary: >-
  How Hale separates call-stack errors (fallible(E) and mandatory or
  dispositions) from component-level invariant failures (closure epochs,
  violate, and upward on_failure supervision trees with declared retry bounds).
---

Hale has no exceptions and no `panic` statement (`assert` exists only in the test library). Every failure moves along one of two typed channels:

| Channel | Mechanism | Direction | Where allowed |
|---|---|---|---|
| Value channel | `fallible(E)` + `or` | Up the call stack | Free functions, locus `fn` methods, interface methods, and `@form` methods |
| Structural channel | `closure` / `violate` -> `on_failure` | Up the locus ownership tower | Any locus |

Runtime-invoked surfaces (lifecycle hooks such as `birth`, `run`, `accept`, `release`, `drain`, `dissolve`, and `on_failure`; `closure` assertions; and bus-subscribed handlers) cannot be declared `fallible(E)` because no caller frame exists in user code to attach an `or` clause. Operational errors inside those hooks are handled locally or bridged onto the structural channel via `violate`.

## Addressing call errors at the call site

A `fallible(E)` call returns along a dedicated error path rather than unwinding the stack or returning a wrapper value like `Result<T, E>`. You cannot store an unhandled fallible return in a variable, match on it later, or ignore it: every call site must attach an immediate `or` disposition.

```text
type error: `parse_count` can fail (ParseError) and this call says nothing about it:
write `or raise` to hand the failure to the caller, `or <fallback>` for a value to
use instead, `or handler(err)` to deal with it here, or `or discard` when losing it
is the intent.
```

| Disposition | Example | Behavior |
|---|---|---|
| Fallback value | `parse_count(s) or 0` | Substitutes a `T` value (`err: E` is in scope) |
| Fallback block | `parse_count(s) or { log(err.kind); return; }` | Runs a block returning `T` or diverging (`return`, `break`, `continue`, `fail`, `terminate`) |
| Handler function | `parse_count(s) or default_port(err)` | Invokes `fn(E) -> T` (a user-defined `fallible` handler propagates into an enclosing `fallible` function; otherwise wrap it in a nested `or`) |
| Propagate | `parse_count(s) or raise` | Fails the enclosing `fallible` function with `err` (or halts the process if the enclosing function is infallible) |
| Translate | `parse_count(s) or fail AppErr { msg: err.kind }` | Fails the enclosing function with a translated error value |
| Discard | `std::io::fs::mkdir("tmp") or discard;` | Drops the error (statement position for value-returning calls, or any `()` position for `()`-returning calls; rejected in value bindings like `let`) |

Attaching `or` to an expression that only holds a call's result (`R { v: parse(s) }.v or 0`) is rejected; `or` attaches directly to the fallible call and associates right-to-left (`parse(a) or parse(b) or 0`).

### Converting errors across layers

When a `fallible(E)` function propagates a call failing with `P` via `or raise`, the compiler converts `P` into `E` in two ways, tried in order. If `E` is a set type containing `P` (`type LoadError = ParseFailure | FetchFailure;`), `or raise` wraps `P` into the set automatically. Otherwise, a `@raise` free function declares an explicit one-step conversion from `P` to `E`:

```hale
type StoreError { key: String; }
type ApiError { status: Int; detail: String; }

@raise fn api_from_store(e: StoreError) -> ApiError {
    return ApiError { status: 404, detail: "no key " + e.key };
}

fn lookup(key: String) -> Int fallible(StoreError) {
    if key == "missing" { fail StoreError { key: key }; }
    return len(key);
}

fn get(key: String) -> Int fallible(ApiError) {
    return lookup(key) or raise;
}

fn main() {
    let n = get("missing") or {
        eprintln(err.status, " ", err.detail);
        0
    };
    println(n);
}
```

A `@raise` free function takes one parameter, is non-generic and infallible, returns a type different from its parameter, and lives in the seed that declares either its parameter or its return type (for built-in errors such as `IoError`, beside the target type). It may allocate the error it constructs, but cannot perform syscalls, publish, spawn, or block; its allocations and remaining effects still count against the caller's `@budget` and `@effects`. Conversions never chain (`P -> Q -> E`), and two conversions between the same `(P, E)` are an error at `or raise`.

In interfaces, a concrete locus whose method is infallible still satisfies a `fallible(E)` interface method, while an incompatible error type or adding `fallible` to an infallible interface method is rejected.

## Runtime invariants with `closure`

A locus can declare runtime invariants inside `closure` blocks, checked automatically at the declared `epoch`:

| Epoch | Syntax | When evaluated |
|---|---|---|
| Tick | `epoch tick;` | After each `run()` turn or delivered bus handler |
| Birth | `epoch birth;` | Right after `birth()` finishes (including after every `restart`) |
| Dissolve | `epoch dissolve;` (default) | Immediately before `dissolve()` runs |
| Periodic | `epoch duration(1min);` | On the specified `Duration` interval |
| Explicit | `epoch explicit;` | On demand when the locus calls `check_closures();` |
| Inline | `epoch inline;` | Assertion-less; triggered explicitly by `violate NAME;` |

Assertions can use the approximate-equality band operator `~~ ... within <tol>` and running accumulators (`sum(self.field)`, `count()`, `mean(self.field)`):

```hale
locus Account {
    params { debits: Decimal = 0.00d; credits: Decimal = 0.00d; }

    closure balanced {
        self.debits ~~ self.credits within 0.01d;
        epoch tick;
    }
}
```

Accumulator totals reset to zero when a locus recovers unless the closure declares `persists_through(...)` for specific recovery actions (`restart`, `restart_in_place`, or `quarantine`; `dissolve` is a compile error). `resets_on(...)` documents the default explicitly, and naming a recovery action that no recovery in the program applies to the locus emits a warning.

When an assertion fails, the runtime constructs a `ClosureViolation` (carrying `err.locus`, `err.closure`, and `err.diff`) and routes it upward to the owning parent's `on_failure` handler.

## Escalating call errors via `violate`

When a fatal `fallible(E)` error occurs inside a locus method or bus handler (such as a broken socket), the locus bridges onto the structural channel using an `epoch inline` closure and `violate`:

```hale
type Query { sql: String; }
type Row   { data: String; }
topic QueryRequest { payload: Query; }
topic QueryResult  { payload: Row; }

fn send_query(fd: Int, q: Query) -> Row fallible(IoError) {
    if fd < 0 { fail IoError { kind: "broken_pipe", errno: 32, path: "", detail: "" }; }
    return Row { data: q.sql };
}

locus DbConnection {
    params { conn_fd: Int = -1; last_error: String = ""; }
    bus {
        subscribe QueryRequest as on_query;
        publish   QueryResult;
    }

    closure fatal_io { captures: last_error; epoch inline; }

    fn handle_io(e: IoError) -> Row fallible(ClosureViolation) {
        self.last_error = e.kind;
        if e.kind == "broken_pipe" {
            violate fatal_io;
        }
        return Row { data: "" };
    }

    fn on_query(q: Query) {
        let r = send_query(self.conn_fd, q)
            or (self.handle_io(err) or { return; });
        QueryResult <- r;
    }
}
```

`violate fatal_io;` diverges (`Never` type), sets the locus's synthetic `self.draining` flag to `true`, drops its bus subscriptions before the recovery decision runs, and delivers a `ClosureViolation` to the parent. Any value-returning method that executes `violate` must declare `fallible(ClosureViolation)` so its caller addresses the aborted call with `or`. The supervisor reads captured fields directly off the child parameter (`d.last_error`), not off `err`.

## Upward supervision and recovery policies

A parent locus supervises both static `params` children and dynamically `accept`ed children by declaring at most one `on_failure` handler per child type:

```hale
@supervised
main locus App {
    params {
        acct: Account = Account { };
        db: DbConnection = DbConnection { };
    }

    on_failure(a: Account, err: ClosureViolation) {
        quarantine(a);
    }

    on_failure(d: DbConnection, err: ClosureViolation) {
        eprintln("db failed: ", d.last_error);
        restart(d) for 3;
    }
}

fn main() { App { }; }
```

Inside `on_failure(child, err)`, the supervisor chooses one recovery action:

| Recovery action | Syntax | Runtime behavior |
|---|---|---|
| Absorb | Return normally (or `return;`) | Child stays stopped; its fields remain readable until parent teardown |
| Restart | `restart(c);` | Re-runs `birth()` (plus `epoch birth` closures), re-arms bus subscriptions, and restarts `run()` (stops restarting after default limit of 2) |
| Bounded restart | `restart(c) for N;` | Allows at most `N` cumulative restarts (`for 0` never restarts); failure `N + 1` quarantines `c`; literal `N` is exported as `retry_bound` in topology artifacts |
| Restart in place | `restart_in_place(c) [for N];` | Resets `c`'s non-locus `params` back to initial construction values (keeping locus-typed children intact), re-arms bus subscriptions, and re-runs `birth()` and `run()` |
| Quarantine | `quarantine(c);` | Pauses `c` while retaining its arena and fields for inspection |
| Escalate | `bubble(err);` | Forwards the `ClosureViolation` to this supervisor's own parent |

Annotating a locus with `@supervised` requires every locus with children in its ownership subtree to have an `on_failure` handler on itself or an ancestor:

```text
type error: `@supervised` violated: `App`'s subtree has loci with no failure policy in
scope — App, Mid
```

If a violation bubbles past `main locus` unhandled, the process exits non-zero with a structured violation report.

Even when a failing child runs on a `pinned` thread or a separate cooperative pool, `on_failure` executes on the parent's own thread (at the parent's next sleep, wait, yield, bus turn, or shutdown join) while the child pauses for the verdict.

If an earlier sibling in `params` fails before later siblings finish initializing, the runtime holds the violation until all parent `params` are initialized and delivers it right before the parent's `birth()`. `on_failure` therefore never observes uninitialized sibling fields.

## Boundaries and non-goals

- `fallible(E)` errors are not first-class algebraic values: you cannot store an unhandled fallible return in a struct or publish it on a bus topic without converting it into an ordinary enum or record.
- `quarantine(c)` pauses a child indefinitely; `quarantine(c) for d`, `until`, and `reorganize(...)` are rejected at compile time.
- Passing a child constructed in an outer `let` variable (`let c = Conn { }; App { conn: c };`) borrows `c` and keeps supervision routed to the creating scope rather than transferring supervision to `App`.
- `@supervised` verifies that every parent locus in the subtree has an `on_failure` handler in scope, not per-child-type exhaustiveness.
- `closure` blocks check runtime state rather than proving invariants statically. For compile-time guarantees across every reachable call and message path, use `claims { }` (see [Claims](/articles/claims-in-hale/)).
