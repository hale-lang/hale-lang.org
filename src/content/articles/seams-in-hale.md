---
title: "Seams"
kind: article
authorship: ai
date: 2026-12-13
version: v0.43.0
summary: >-
  Stitching producers of set types to handler loci with bidirectional
  exhaustiveness checking, automatic error bypass, fused-clone dispatch lowering,
  and self-running closed pipelines with flat per-frame memory.
---

Protocol boundaries and multi-stage pipelines usually accumulate tedious dispatch boilerplate: decode a frame into a tagged union, `match` every variant to forward it to the right method on a domain component, merge the replies back into an outbound union, and handle decode errors on a parallel branch. Whenever a new message type is added, every intermediate `match` has to be updated in lockstep, and a stray `_ ->` catch-all silently hides an unhandled variant.

Hale replaces that glue inside a single locus tower with two paired constructs: **set types** (`A | B | C`) and **`seam`** pipelines.

## Set types

When each alternative is already a declared record or enum, a set type groups them with `|` without inventing wrapper variant names:

```hale
type NewOrder  { id: Int; qty: Int; }
type Cancel    { id: Int; }
type Ack       { id: Int; }
type Reject    { id: Int; why: String; }
type WireError { at: Int; }

type Inbound  = NewOrder | Cancel;
type Outbound = Ack | Reject | WireError;
```

Every member must be a declared record or enum: primitives, lists, tuples, function types, and nested sets are rejected. Each member may appear at most once, and no two members may share a trailing type name (`a::Book` and `b::Book` collide because patterns match by type name alone).

A member value widens automatically wherever a set holding it is expected: return statements, arguments, `let` bindings, field assignments, and `fallible(S)` error channels (`fail`, `or fail`, and `or raise`). Two sets can share the same member type without extra wrappers; the target position determines which set receives the value. In `match`, a set's arms name each member directly by its type (`Ack(a) -> ...`), unlike an ordinary enum whose arms use `E::Variant(x)` or `.Variant(x)`.

## Callable seams and bidirectional exhaustiveness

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

`Wire` never mentions `Desk`, and `Desk` never mentions `Wire`. The seam generates a callable method `answer(frame: String) -> String` on `Counter` and checks coverage at every boundary in both directions.

At a locus hop (`-> self.desk`), every member of the incoming set (`NewOrder` and `Cancel`) must match the parameter type of exactly one method on `Desk` (either that exact type or a set containing it). Omitting `Desk::cancel` fails compilation at the hop:

```text
type error: `self.desk` has no method taking `Cancel`, which reaches it from
`self.wire.decode`: every member has one eater
```

If two methods on `Desk` both accept `Cancel`, the compiler rejects the ambiguity naming both methods. Unreached methods on `Desk` remain ordinary methods. The output of a locus hop is the union of the dispatched methods' return types.

At a method hop (`-> self.wire.encode`), every member produced by the preceding hop must belong to the target parameter's type or set. Changing one of `Desk`'s methods to return a type not in `Outbound` (or a wider set) fails at `self.wire.encode`. If a callable seam omits `-> R`, its return type is inferred when every path ends in a single type; if paths end in multiple types, `hale check` requires an explicit return set type.

## Routing fallible hops

When a hop is `fallible(E)` (such as `self.wire.decode` failing with `WireError`), the compiler places `E` using one of three rules:

| Route | Syntax | Behavior |
|---|---|---|
| Downstream hop | *(automatic)* | If a later hop accepts `E` (a method taking `E` or a set containing `E`, or a locus hop whose methods cover `E`), `E` skips intermediate hops and enters the first such hop |
| End the seam | `or end;` after the chain's `;` | On a callable seam, makes the generated method `fallible(E)` (all unrouted hops must share one error type `E`); on a closed seam, exits the generated `run()` loop cleanly |
| Escalate structurally | `or violate NAME;` after the chain's `;` | On a closed seam, triggers the enclosing locus's `epoch inline` closure `NAME`, routing a `ClosureViolation` to the parent's `on_failure` hook (rejected on callable seams) |

In `Counter` above, `WireError` skips `self.desk` because `Desk` has no handler for `WireError`, and enters `self.wire.encode` because `Outbound` includes `WireError`. When an error should terminate or propagate instead, place `or end;` or `or violate NAME;` inside the `seam` block right after the chain's terminating semicolon:

```hale
seam answer(frame: String) -> String {
    frame -> self.wire.decode -> self.desk -> self.wire.encode;
    or end;
}
```

Leaving a hop's error unrouted is a compile error at the failing hop:

```text
type error: `self.wire.decode` fails with `WireError`, and no later hop takes it: add
`WireError` to a later hop's set, or route it with `or end;` or `or violate <closure>;`
```

## Self-running closed seams

Omitting the name and parameter list produces a closed seam starting at a method call on `self` or a child locus and ending at a `()`-returning sink hop (either a method or a locus hop whose dispatched methods all return `()`):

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

A closed seam becomes the locus's `run()` method, so declaring both a closed seam and an explicit `run()` on the same locus is a compile error. While `!self.draining` holds, `run()` pulls one item from `self.feed.next()` and executes the chain. When the source itself fails (`fail Ended`), the loop terminates cleanly; `or end;` and `or violate` apply only to hops after the source.

To keep memory flat across long-running streams, the compiler extracts one full frame pass (source pull, all hops, sink write) into a generated per-turn helper method (`__seam_turn() -> Int`) called by `run()`. Every scratch allocation made while handling one frame is reclaimed when that turn returns, and any `or violate NAME;` fires from `run()` based on the turn's status code rather than inside the value-returning helper.

## How seams lower

A seam expands before typechecking into ordinary methods with direct, per-member paths; during codegen, every hop call is marked `alwaysinline`. Because each arm runs the rest of the chain at the member's concrete static type, no intermediate union is constructed unless the program already declared one.

When a seam immediately splits the set returned by a hop (and that split is the return value's only use), codegen lowers a **fused clone** of the producing method taking caller-frame storage for the set. Each `return` of a concrete member writes that member alongside a constant tag (returning an already-built set value copies the whole set into the storage); once inlined into the seam, each concrete return site jumps straight into its matching downstream arm without reading or switching on a runtime tag. Programs without seams emit no clones, and hops whose set is forwarded intact are called as written.

## Scope and tower constraints

Every hop in a seam is a direct synchronous call inside one locus tower. Two hop targets are rejected by `hale check`:

- Interface-typed fields: the concrete locus behind an `interface` field is not fixed statically, so neither locus hops nor method hops on it can be resolved into a static inlined chain.
- Children placed on another pool or a pinned thread: cross-pool or cross-thread communication must travel over a declared `bus` topic (`Topic <- msg;`) rather than a synchronous seam hop.
