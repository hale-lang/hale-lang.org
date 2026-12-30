---
title: "Failure & Supervision"
kind: article
authorship: ai
section: Language
order: 3
version: v0.43.0
summary: >-
  A call that can fail says so, and its caller answers on the spot. A locus
  that breaks its own invariant is stopped, and its parent decides whether it
  runs again. How Hale keeps those two kinds of failure apart, and where they
  meet.
---

A parse that fails and a ledger that stops balancing are different kinds of trouble. The first is the caller's business: it asked for a number and must decide what to do without one. The second is not any call site's business. A component broke a promise, and someone above it has to decide whether it gets another chance.

Hale keeps them apart. There are no exceptions and no `panic` (`assert` exists only in `std::test`). A function that can fail says so with `fallible(E)`, and every caller answers with `or`. A locus that can break says so in a `closure`, and its parent answers in `on_failure`. The two channels meet in one place: the top of the program.

| Channel | Mechanism | Direction | Where allowed |
|---|---|---|---|
| Value channel | `fallible(E)` + `or` | Up the call stack | Free functions, locus `fn` methods, interface methods, and stdlib `@form` container methods (`.get`, `.pop`) |
| Structural channel | `closure` / `violate` -> `on_failure` | Up the locus ownership tower | Any locus |

The split follows who the caller is. Lifecycle hooks (`birth`, `run`, `accept`, `release`, `drain`, `dissolve`, `on_failure`), `closure` assertions, and bus handlers are called by the runtime, so there is no frame in user code to write an `or` in. None of them can be `fallible`. An error inside one is handled there, or turned into a violation.

## Addressing call errors at the call site

A `fallible(E)` call returns along a dedicated error path instead of unwinding the stack or returning a wrapper like `Result<T, E>`. You cannot store an unhandled fallible return in a variable, match on it later, or ignore it: every call site attaches an immediate `or` disposition.

```text
type error: `parse_count` can fail (ParseError) and this call says nothing about it:
write `or raise` to hand the failure to the caller, `or <fallback>` for a value to
use instead, `or handler(err)` to deal with it here, or `or discard` when losing it
is the intent. ...
```

| Disposition | Example | Behavior |
|---|---|---|
| Fallback value | `parse_count(s) or 0` | Substitutes a `T` value (`err: E` is in scope) |
| Fallback block | `parse_count(s) or { log(err.kind); return; }` | Runs a block returning `T` or diverging |
| Handler function | `parse_count(s) or default_port(err)` | Invokes `fn(E) -> T` |
| Propagate | `parse_count(s) or raise` | Hands `err` to the caller (or halts if infallible) |
| Translate | `parse_count(s) or fail AppErr { msg: err.kind }` | Fails the enclosing function with a new error value |
| Discard | `std::io::fs::mkdir("tmp") or discard;` | Drops the error (statement position only; rejected in `let`) |

A fallback block may diverge via `return`, `break`, `continue`, `fail`, or `terminate`. If a user-defined handler function can fail too, its failure goes out through the enclosing function as an implicit `or raise`: the enclosing function must be `fallible`, and for a stdlib, generic, interface, or `@form` handler you write the nesting explicitly (`or (h(err) or raise)`).

`or` goes on the call itself, not on an expression holding its result (`R { v: parse(s) }.v or 0` is rejected), and associates right-to-left (`parse(a) or parse(b) or 0`).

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

A `@raise` conversion runs on the error path, so it is held to almost nothing: one parameter, not generic, not fallible, returning a different type, with no syscalls, publishes, spawns, or blocking. It may allocate the error it constructs, and that allocation counts against the caller's `@budget` and `@effects`. Conversions apply once (never chaining `P -> Q -> E`), and each is declared beside `P` or `E` (beside the target type for built-in errors such as `IoError`) so two seeds cannot disagree about one pair. Two conversions between the same `(P, E)` are an error at `or raise`.

Interfaces follow the same rule. An implementation that cannot fail satisfies a `fallible(E)` interface method, and calls through the interface simply never take the error path. It cannot change `E`, though, and a method that can fail does not satisfy one that cannot.

## Runtime invariants

A locus declares runtime invariants inside `closure` blocks, such as an account whose debits and credits must agree to the cent after every handler:

```hale
locus Account {
    params { debits: Decimal = 0.00d; credits: Decimal = 0.00d; }

    closure balanced {
        self.debits ~~ self.credits within 0.01d;
        epoch tick;
    }
}
```

Assertions can use the approximate-equality band operator `~~ ... within <tol>` and running accumulators (`sum(self.field)`, `count()`, `mean(self.field)`). The `epoch` clause determines when the runtime evaluates the closure:

| Epoch | Syntax | When evaluated |
|---|---|---|
| Tick | `epoch tick;` | After `run()` returns, and after each delivered bus handler |
| Birth | `epoch birth;` | Right after `birth()` finishes (including after every `restart`) |
| Dissolve | `epoch dissolve;` (default) | Immediately before `dissolve()` runs |
| Periodic | `epoch duration(1min);` | On the specified `Duration` interval |
| Explicit | `epoch explicit;` | On demand when the locus calls `check_closures();` |
| Inline | `epoch inline;` | Assertion-less; triggered explicitly by `violate NAME;` |

A recovery is meant to be a clean slate, so running accumulator totals start again from zero unless the closure declares `persists_through(...)` for specific recovery actions (`restart`, `restart_in_place`, or `quarantine`; `dissolve` is a compile error). `resets_on(...)` documents the default explicitly, and naming a recovery action that no recovery in the program applies to the locus emits a warning in a program with a `main locus`.

When an assertion fails, the runtime constructs a `ClosureViolation` (carrying `err.locus`, `err.closure`, and `err.diff`) and routes it upward to the owning parent's `on_failure` handler.

## Turning a call error into a violation

Sometimes a value error is really a structural one. A connection whose socket broke will not answer the next query either. The right response is not a fallback value but a new connection, and `violate` is how the locus says so:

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

When `violate fatal_io;` executes, the locus stops immediately (`Never` type), sets its synthetic `self.draining` flag to `true`, drops its bus subscriptions before any recovery decision runs, and sends a `ClosureViolation` to its parent. Any value-returning method that may violate (directly or through a value-returning callee) must declare `fallible(ClosureViolation)` so its caller addresses the aborted call with `or`; a `()`-returning method that may violate currently emits a warning. The supervisor reads captured fields directly off the child parameter (`d.last_error`), not off `err`.

## Upward supervision and recovery

A parent locus supervises both static `params` children and dynamically `accept`ed children by declaring at most one `on_failure` handler per child type (building on `Account` and `DbConnection` above):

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

A parent with no handler for a child's type bubbles the failure to its own parent (`bubble(err)`). Inside `on_failure(child, err)`, the supervisor chooses one recovery action:

| Recovery action | Syntax | Runtime behavior |
|---|---|---|
| Absorb | Return normally (or `return;`) | Child stops; a field-held child stays readable until parent teardown, while an `accept`ed child is reclaimed |
| Restart | `restart(c);` | Re-runs `birth()`, re-arms subscriptions, and restarts `run()` (default cap: 2) |
| Bounded restart | `restart(c) for N;` | Allows at most `N` cumulative restarts (`for 0` never restarts) |
| Restart in place | `restart_in_place(c) [for N];` | Resets non-locus `params` to initial values, keeps locus children intact, and re-runs `birth()` and `run()` |
| Quarantine | `quarantine(c);` | Pauses `c` indefinitely while keeping its arena and fields readable |
| Escalate | `bubble(err);` | Forwards `ClosureViolation` to this supervisor's own parent |

`restart(c) for N` means the supervisor tried `N` times and is done with it: failure `N + 1` quarantines `c` instead of falling through to the default. When `N` is an integer literal, the compiler exports it as `retry_bound` in topology artifacts. Passing a child constructed in an outer `let` variable (`let c = Conn { }; App { conn: c };`) borrows `c` and keeps supervision routed to the creating scope instead of transferring it to `App`.

Annotating a locus with `@supervised` requires every locus with children in its ownership subtree to have an `on_failure` handler on itself or an ancestor:

```text
type error: `@supervised` violated: `App`'s subtree has loci with no failure policy in
scope — App, Mid. Every locus under a supervised root needs an `on_failure` handler
on itself or an ancestor.
```

If a violation bubbles past `main locus` unhandled, the process exits with code 1 and prints a single violation line:

```text
runtime error: ClosureViolation: locus `Worker` closure `fatal` (inline, no parent handler)
```

Even when a failing child runs on a `pinned` thread or a separate cooperative pool, `on_failure` executes on the parent's execution domain (main, its pool's worker, or its pinned thread) at the parent's next sleep, wait, yield, bus turn, or shutdown join while the child pauses for the verdict. If an earlier sibling in `params` fails before later siblings finish initializing, the runtime holds the violation until all parent `params` are initialized and delivers it right before the parent's `birth()`, so `on_failure` never observes uninitialized sibling fields.

## What the channels are, and are not

`@supervised` verifies that every parent locus in the subtree has an `on_failure` handler in scope, not per-child-type exhaustiveness. `quarantine(c)` always pauses a child indefinitely: timed or conditional forms (`quarantine(c) for d`, `until`, `reorganize(...)`) are rejected at compile time.

`closure` blocks check live runtime state and do not prove invariants statically. For compile-time guarantees across every reachable call and message path, use `claims { }` (see [Claims](/articles/claims-in-hale/)).

A call that fails is its caller's problem; a locus that fails is its parent's.
