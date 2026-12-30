---
title: "Language Tour"
description: "A fast, dense syntax reference covering bindings, types, pattern matching, error handling, containers, units, loci, and topics."
section: "Getting Started"
tier: "stable"
---

This tour covers Hale's surface syntax for programmers coming from C, Rust, Zig, Go, or Erlang. Every declaration at file scope (`fn`, `type`, `enum`, `interface`, `unit`, `topic`, `locus`, `group`, `constitution`) is order-independent.

## Bindings, Mutability & Strings

Local bindings are immutable by default; add `mut` for reassignment. Type annotations are optional on locals when inferable, and required on function signatures and type fields:

```hale
fn main() {
    let limit = 64;
    let mut used = 0;
    used += 1;

    // Interpolated f-strings, raw strings, byte literals, block strings
    let msg  = f"slot {used} of {limit}";
    let pat  = r#"^\d{4}-\d{2}-\d{2}$"#;
    let lf   = b'\n';
    let body = """
        multi-line block string
        with common indentation stripped
        """;
    println(msg, " ", pat, " ", lf, " ", len(body));
}
```

## Records, Enums & Exhaustive `match`

`type` declares pure value records (data only—no methods, no hidden heap references) as well as tagged algebraic `enum` unions matched exhaustively with `match`:

```hale
type Endpoint {
    host: String = "127.0.0.1";
    port: Int    = 8080;
}

type Frame = enum {
    Ping,
    Data(Bytes),
    Close(Int),
};

fn describe(f: Frame) -> String {
    match f {
        Frame::Ping => { return "ping"; }
        Frame::Data(payload) => {
            return f"data ({len(payload)} B)";
        }
        Frame::Close(code) => {
            return f"close ({code})";
        }
    }
}
```

## Functions & Mandatory `or` Error Handling

Functions that can fail declare `fallible(ErrorType)` after their return type and exit on failure with `fail <expr>;`. Every call site **must** attach an `or` clause:

```hale
type PortError { reason: String; }

fn parse_port(raw: String) -> Int fallible(PortError) {
    let n = std::str::parse_int(raw)
        or fail PortError { reason: "not_int" };
    if n < 1 || n > 65535 {
        fail PortError { reason: "out_of_range" };
    }
    return n;
}

fn load_port(raw: String) -> Int fallible(PortError) {
    // 1. Propagate to caller (types must match or belong to union)
    let p = parse_port(raw) or raise;
    return p;
}

fn main() {
    // 2. Inline default value
    let p1 = parse_port("bad") or 8080;

    // 3. Handler block with implicit `err` (diverges or yields Int)
    let p2 = load_port("99999") or {
        println("invalid port: ", err.reason);
        return;
    };
    println(p1, " ", p2);
}
```

## Control Flow & `defer`

Hale provides `if` / `else`, `for x in lo..hi` (`lo..=hi` inclusive), `for item in collection`, `while`, `break`, `continue`, and scope-exit `defer` (executed LIFO on function return or `raise`):

```hale
fn sum_squares(n: Int) -> Int {
    let mut acc = 0;
    for i in 0..=n {
        acc += i * i;
    }
    return acc;
}
```

## Inline Bounded Lists & `@form` Containers

Small fixed-capacity sequences live inline inside records via `bounded[T; N]`. Dynamic growable collections are specialized `@form` loci backed by arena storage:

```hale
type Batch {
    ids: bounded[Int; 8];
}

type ScoreRow { user: String; pts: Int; }

@form(hashmap)
locus Scores {
    capacity { pool entries of ScoreRow indexed_by user; }
}

fn main() {
    let mut b = Batch { };
    b.ids.push(42) or discard;
    println("first=", b.ids.at(0) or -1, " n=", b.ids.count());

    let s = Scores { };
    s.set(ScoreRow { user: "alice", pts: 95 });
    let row = s.get("alice") or ScoreRow { user: "alice", pts: 0 };
    println("alice=", row.pts);
}
```

## Units & Quantities

Physical and financial dimensions are checked at compile time using exact rational unit equations:

```hale
unit ms;
unit s = 1000 ms;

type Timeout = quantity Int in ms;

fn deadline(base: Timeout) -> Timeout {
    return base + 2s; // 2s widens implicitly to 2000ms
}
```

## Stateful Loci & Pub/Sub Topics

`locus` encapsulates mutable state, arena memory, and methods. `main locus` wires the root topology, thread placement, and compile-time `claims`:

```hale
type Tick { step: Int; }
topic Ticks { payload: Tick; }

locus Counter {
    params { total: Int = 0; }
    bus { subscribe Ticks as on_tick; }

    fn on_tick(t: Tick) {
        self.total += t.step;
    }
}

main locus App {
    params { c: Counter = Counter { }; }
    bus { publish Ticks; }
    run() {
        Ticks <- Tick { step: 5 };
    }
}

fn main() { App { }; }
```

Continue to [Types, Records & Enums](/docs/types) for the full type system rules.
