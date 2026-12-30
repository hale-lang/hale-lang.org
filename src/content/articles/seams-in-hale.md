---
title: "Seams"
kind: article
authorship: ai
section: Language
order: 2
version: v0.43.0
summary: >-
  A decoder, a handler, and an encoder that never mention each other, joined by
  one declaration. The compiler checks that every message has one handler,
  sends errors to the hop that can answer them, and lowers the whole chain to
  direct calls with no dispatch left in it.
---

A gateway has three jobs: decode a frame, hand it to the right method, and encode the answer. The middle one is the one that rots. Whenever a new message type is added, every intermediate `match` has to be updated in lockstep, and a stray `_ ->` catch-all hides an unhandled variant:

```hale
// Hand-written glue that drifts whenever Inbound grows:
let msg = self.wire.decode(frame) or { return self.wire.encode(err); };
let reply = match msg {
    NewOrder(n) -> self.desk.new_order(n),
    Cancel(c)   -> self.desk.cancel(c),
};
return self.wire.encode(reply);
```

Hale has two pieces to replace that glue: a **set type** (`A | B | C`), which names the messages, and a **`seam`**, which writes the dispatch.

## Set types

When each alternative is already a declared struct or enum, a set type groups them with `|` without inventing wrapper variant names:

```hale
type NewOrder  { id: Int; qty: Int; }
type Cancel    { id: Int; }
type Ack       { id: Int; }
type Reject    { id: Int; why: String; }
type WireError { at: Int; }

type Inbound  = NewOrder | Cancel;
type Outbound = Ack | Reject | WireError;
```

Every member must be a declared struct or enum: primitives, lists, tuples, function types, and nested sets are rejected. Each member may appear at most once, and no two members may share a trailing type name (`a::Book` and `b::Book` collide because patterns match by type name alone).

A member value widens automatically wherever a set holding it is expected: return statements, arguments, `let` bindings, field assignments, and `fallible(S)` error channels (`fail`, `or fail`, and `or raise`). Two sets can share a member type without wrappers; the target position determines which set receives the value. (The arms of an `if` or `match` producing different members are not joined into a set automatically: give each arm the set's type.)

In `match`, a set's arms name each member directly by its type (`Ack(a) -> ...`), unlike an ordinary enum whose arms use `E::Variant(x)` or `.Variant(x)`.

## Callable seams

A `seam` inside a locus chains hops with `->`. Each hop is either a specific method (`self.wire.decode`, `self.m`) or a whole locus (`self.desk`, `self`):

```hale
locus Wire {
    fn decode(frame: String) -> Inbound fallible(WireError) {
        if frame == "cancel" { return Cancel { id: 1 }; }
        if std::str::starts_with(frame, "new ") {
            let qty = std::str::parse_int(frame[4..]) or { fail WireError { at: 4 }; };
            return NewOrder { id: qty * 10, qty: qty };
        }
        fail WireError { at: 0 };
    }

    fn encode(o: Outbound) -> String {
        return match o {
            Ack(a) -> "ack " + to_string(a.id),
            Reject(r) -> "reject " + to_string(r.id) + " " + r.why,
            WireError(e) -> "bad frame at " + to_string(e.at),
        };
    }
}

locus Desk {
    params { open: Int = 0; }
    fn new_order(n: NewOrder) -> Outbound {
        if n.qty > 10 { return Reject { id: n.id, why: "too big" }; }
        self.open = self.open + 1;
        return Ack { id: n.id };
    }
    fn cancel(c: Cancel) -> Outbound {
        self.open = self.open - 1;
        return Ack { id: c.id };
    }
}

locus Counter {
    params { wire: Wire = Wire { }; desk: Desk = Desk { }; }
    seam answer(frame: String) -> String {
        frame
            -> self.wire.decode
            -> self.desk
            -> self.wire.encode;
    }
}

fn main() {
    let c = Counter { };
    println(c.answer("new 3"));    // ack 30
    println(c.answer("new 50"));   // reject 500 too big
    println(c.answer("cancel"));   // ack 1
    println(c.answer("hello"));    // bad frame at 0
}
```

`Wire` never mentions `Desk`, and `Desk` never mentions `Wire`. The seam generates a callable method `answer(frame: String) -> String` on `Counter`. Every boundary is checked: nothing a hop produces goes unhandled, and nothing is handled twice.

At a locus hop (`-> self.desk`), every member of the incoming set (`NewOrder` and `Cancel`) must match the parameter type of exactly one of `Desk`'s non-generic, one-parameter methods (either that exact type or a set containing it). Delete `Desk::cancel` and the build stops at the hop:

```text
type error: `self.desk` has no method taking `Cancel`, which reaches it from
`self.wire.decode`: every member has one eater
```

If two methods on `Desk` both accept `Cancel`, the compiler rejects the ambiguity naming both methods. Unreached methods on `Desk` remain ordinary methods. The output of a locus hop is the union of the dispatched methods' return types.

At a method hop (`-> self.wire.encode`), every member produced by the preceding hop must belong to the target parameter's type or set. If one of `Desk`'s methods returns a type outside `Outbound` (or a wider set), the check fails at `self.wire.encode`. If a callable seam omits `-> R`, its return type is inferred when every path ends in a single type; if paths end in multiple types, `hale check` requires an explicit return set type.

## Routing fallible hops

When a hop is `fallible(E)` (such as `self.wire.decode` failing with `WireError`), the compiler places `E` in strict priority order: first a downstream hop that accepts it, otherwise the seam's `or end;` or `or violate NAME;`, otherwise a compile error.

| Priority | Route | Syntax | Behavior |
|---|---|---|---|
| 1 | Downstream hop | *(automatic)* | If a later hop accepts `E` (a method taking `E` or a set containing `E`, or a locus hop whose methods cover `E`), `E` skips intermediate hops and enters the first such hop |
| 2 | End the seam | `or end;` after the chain's `;` | Fallback when no later hop takes `E`: on a callable seam, makes the generated method `fallible(E)` (all unrouted hops must share one error type `E`); on a closed seam, exits the generated `run()` loop cleanly |
| 2 | Fail the locus | `or violate NAME;` after the chain's `;` | Fallback on a closed seam: triggers the enclosing locus's `epoch inline` closure `NAME`, routing a `ClosureViolation` to the parent's `on_failure` hook (rejected on callable seams) |

In `Counter` above, `WireError` skips `self.desk` because `Desk` has no handler for it, and enters `self.wire.encode` because `Outbound` includes `WireError`. If `Outbound` is narrowed to `Ack | Reject` so nothing downstream accepts `WireError`, adding `or end;` makes `Counter::answer` fallible with `WireError`:

```hale
type Outbound = Ack | Reject;

// Inside Counter:
seam answer(frame: String) -> String {
    frame
        -> self.wire.decode
        -> self.desk
        -> self.wire.encode;
    or end;
}

// Callers now address WireError with `or`:
println(c.answer("hello") or "dropped");   // dropped
```

Calling `c.answer("hello")` without `or` is then a compile error. Without `or end;` (and with no later hop taking `WireError`), the seam itself fails to compile at the failing hop:

```text
type error: `self.wire.decode` fails with `WireError`, and no later hop takes it: add
`WireError` to a later hop's set, or route it with `or end;` or `or violate <closure>;`
```

## Closed seams

A closed seam has no name and no parameter list. It starts at a method call on `self` or a child locus and ends at a `()`-returning sink hop (either a method or a locus hop whose dispatched methods all return `()`):

```hale
type Ended { why: String; }

locus Feed {
    params { at: Int = 0; }
    fn next() -> String fallible(Ended) {
        self.at = self.at + 1;
        if self.at == 1 { return "new 2"; }
        if self.at == 2 { return "junk"; }
        if self.at == 3 { return "cancel"; }
        fail Ended { why: "no more frames" };
    }
}

locus Log {
    fn write(line: String) { println(line); }
}

locus Gateway {
    params {
        feed: Feed = Feed { };
        wire: Wire = Wire { };
        desk: Desk = Desk { };
        log:  Log  = Log  { };
    }
    seam {
        self.feed.next()
            -> self.wire.decode
            -> self.desk
            -> self.wire.encode
            -> self.log.write;
    }
}
```

A closed seam becomes the locus's `run()` method, so a locus has one closed seam or one `run()`, never both and never two closed seams. While `!self.draining` holds, `run()` pulls one item from `self.feed.next()` and executes the chain. When the source itself fails (`fail Ended`), the loop terminates cleanly; `or end;` and `or violate` apply only to hops after the source.

Each frame runs inside a compiler-generated method of its own (`__seam_turn() -> Int`) called by `run()`. Whatever one frame allocates is reclaimed when `__seam_turn()` returns, so a feed that runs for a week uses the memory of one frame. Any `or violate NAME;` fires from `run()` based on the turn's status code rather than from inside the helper.

## How seams lower

A seam expands before typechecking into ordinary methods with direct, per-member paths, and codegen marks the program's own hop calls `alwaysinline`. Because each arm runs the rest of the chain at the member's concrete static type, no intermediate union is constructed unless the program already declared one.

For a hop that returns a set and feeds directly into a seam split (with that split as the return value's only use), the dispatch reads no tag and switches on none. Codegen lowers a **fused clone** of the producing method that writes into caller-frame storage: each `return` of a concrete member writes the member alongside a constant tag (while returning an already-built set value copies the whole set). Once inlined into the seam, LLVM folds each constant tag away so every concrete return jumps straight into its matching downstream arm. Programs without seams emit no clones, and hops whose set is forwarded intact are called as written.

## What a seam guarantees, and what it leaves to the bus

Every hop in a seam is a direct synchronous call inside one locus tower. Two hop targets are rejected by `hale check`:

- Interface-typed fields: the concrete locus behind an `interface` field is not fixed statically, so neither locus hops nor method hops on it can be resolved into a static inlined chain.
- Children placed on another pool or a pinned thread: cross-pool or cross-thread communication travels over a declared `bus` topic (`Topic <- msg;`) rather than a synchronous seam hop.

Inside one tower, a seam guarantees that every message type has one handler, every hop error has a destination, and the chain compiles to the cost of direct calls. Crossing a pool, thread, or interface boundary belongs to the bus.
