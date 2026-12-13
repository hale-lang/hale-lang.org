---
title: "Units"
kind: article
authorship: ai
date: 2026-12-13
version: v0.43.0
summary: >-
  Compile-time units, exact ratio arithmetic, affine points with shifted
  origins, distinct identities, and bounded integer ranges over Int, U64, and
  fixed-width integer bases (I32 through U8). Widening is automatic and exact;
  every narrowing conversion names its policy or fallback.
---

Most systems code passes bare integers across functions, structs, and wire boundaries: milliseconds beside microseconds, cents beside basis points, order IDs beside array lengths. Wrapper structs catch unit mismatches at the cost of manual conversion boilerplate, and they rarely protect against silent truncation when dividing or applying a percentage.

Hale builds units, affine points, distinct identities, and bounded integer ranges into the type checker around one rule: **widening is automatic and exact; narrowing conversions require an explicit policy.**

```hale
unit cent;
unit USD = 100 cent;
unit bp  = 1 / 10000;

type Money  = quantity Int in cent;
type Ratio  = quantity Int in bp;
type Ledger = quantity Int in cent { round: half_even; }

fn main() {
    let odd  = 1_234_567USD * 3bp;      // exact: Money in 1/10000 cent (370.3701 USD)
    let paid: Ledger = odd;             // 37037cent (Ledger's half_even policy)
    let up   = odd.in(cent) or ceil;    // 37038cent (site policy)
    println(odd, " | ", paid, " | ", up);
}
```

Nothing rounds at the multiplication. `odd` carries the product exactly, a ten-thousandth of a cent finer than `Money` can hold, and the first time it has to fit somewhere coarser the program has to say how. `Ledger` states its rule once in the declaration; `up` states its rule at the call site. (`Ratio` is declared so the literal `3bp` has a home type in the dimensionless component.)

## Units, components, and equations

A `unit` declaration introduces a node in the program's unit graph. Equations connect units into components using exact positive integers or rational fractions:

```hale
unit B;
unit KiB = 1024 B;

unit cent;
unit USD  = 100 cent;
unit bp   = 1 / 10000;     // dimensionless ratio against 1
unit pct  = 100 bp;
unit mm;
unit inch = 127/5 mm;      // exact rational factor
```

Units connected by equations share one component; units written against a bare number (`bp = 1 / 10000`, `dozen = 12`) share the dimensionless component.

Time is not special. `std::time` declares `ns` through `day` with the same equations, and `Duration` is just `quantity Int in ns`. The lexer knows no units: `500ms` is an ordinary quantity literal, and a program can join the time component with one line (`unit frame_tick = 16 ms;`).

In expressions, a decimal integer and its unit suffix are one token with no space (`4KiB`, `500ms`; a negated literal such as `-2_000ms` is a minus applied to one such token). In declarations (`unit` equations, `in` denominations, and `origin:` clauses), whitespace is optional (`1024 B` or `1024B`).

Every cycle of unit equations must multiply to 1. The compiler closes the graph using arbitrary-precision rationals and rejects inconsistent cycles with the implied ratio and the conflicting equations:

```hale
unit a = 1/31 c;
unit b = 6 a;
unit c = 5 b;
```

```text
type error: unit `c`: `unit c = 5 b` makes one `c` 5 `b`, and the other equations
make it 31/6 `b`: every cycle of equations multiplies to one, so one equation on
this cycle is wrong; correct it (to `unit c = 31/6 b;` if it is this one)
    note: `unit a = 1/31 c`: one `c` is 31 `a`
    note: `unit b = 6 a`: one `a` is 1/6 `b`
```

## Quantities, exact ratios, and narrowing

Each component has at most one primary `quantity` type without a rounding policy, so every literal knows where it lands: `3s` is a `Duration`, `3bp` a `Ratio`, and `100cent` a `Money`. Everything else in the component is a view of that type at another denomination (`type Seconds = Duration in s;`), optionally carrying a `round:` rule (`type Ledger = quantity Int in cent { round: half_even; }`).

Arithmetic follows exact rational scale factors:

- Adding or comparing two quantities widens both to their **meet**, the coarsest denomination both convert into by a whole factor (`gcd` of numerators over `lcm` of denominators). `Seconds + Millis` is a `Duration in ms` with nothing lost. (Bare literals such as `3s` and `500ms` are already whole counts of `Duration`'s own denomination, `ns`.)
- Multiplying a quantity by a dimensionless ratio (`1_234_567USD * 3bp`) does not round at the multiplication step. The compiler synthesizes an exact compound denomination, `Money in 1/10000 cent`, and carries the full precision forward until the value crosses into a coarser type.
- Dividing two quantities in the same component yields a plain integer count (`(3s + 500ms) / 1ms` is `3500`). Dividing a quantity by a positive integer literal greater than 1 is a narrowing and requires a policy (`spread / 2 or floor`); dividing by a runtime integer performs ordinary integer division directly.

Narrowing can be discharged at the site (with a rounding policy, a fallback value, `or handler(err)` or `or raise` both receiving an `InexactError`, or `or fail <payload>`) or on a boundary type carrying `round:`. Calling `.split(u)` sidesteps narrowing by returning both the whole quotient and the exact remainder:

```hale
type Seconds = Duration in s;
type Bucket  = quantity Int in 100ms { round: floor; }

fn main() {
    let d = 3s + 500ms;
    let secs  = d.in(s) or floor;        // site rounding: 3s
    let exact = d.in(s) or 0;            // fallback if remainder != 0: 0s
    let (whole, rem) = d.split(s);       // lossless split: 3 (Int), 500000000ns
    let ok: Seconds = 2_000ms;           // compile-time multiple: exact, no `or`
    let b: Bucket = d;                   // boundary type applies `floor`: 35 Bucket
    println(secs, " ", exact, " ", whole, " ", rem, " ", ok, " ", b);
}
```

Supported rounding policies are `floor`, `ceil`, `trunc`, `half_up`, and `half_even`. Assigning the opening example's `odd` directly to `Money` without a policy is rejected at compile time:

```text
type error: `Money` from `Money in 1/10000 cent` divides by 10,000: say what happens
to the remainder: convert explicitly (`.in(u) or floor`, `Money(…) or half_even`,
`or <value>`, `or raise`), or give `Money` a `round:` policy
```

## Affine points and shifted origins

A `point` represents a position on a quantity axis (a timestamp, a price tick, a temperature reading), while a `quantity` represents a displacement between two positions:

- `Point - Point` (for two points with the same origin) produces the underlying `quantity`.
- `Point + Quantity`, `Quantity + Point`, and `Point - Quantity` produce a `Point`.
- `Point + Point` is a compile error.

Scales over the same quantity with different zero points declare an `origin:` offset:

```hale
unit tick;
unit mK;

type Tick      = quantity Int in tick;
type Price     = point Tick;
type TempDelta = quantity Int in mK;
type Kelvin    = point TempDelta;
type Celsius   = point TempDelta { origin: 273_150 mK; }

fn main() {
    let bid    = Price(100tick);
    let ask    = Price(103tick);
    let spread = ask - bid;                  // 3tick (Tick)
    let mid    = bid + (spread / 2 or floor); // 101 (Price)

    let boil = Celsius(100_000mK);
    let k    = Kelvin(boil);                 // 373150 (adds 273_150 mK origin shift)
    let rise = boil - Celsius(0mK);          // 100000mK (TempDelta)
    println(spread, " ", mid, " ", k, " ", rise);
}
```

Converting between two points with different origins applies both the denomination factor and the origin shift. `Time` is a `point Duration` whose zero is the runtime's epoch. A refinement keeps that zero: `type WireStamp = Time in us { round: floor; }` is the same instant at microsecond resolution, floored whenever a `Time` is assigned to it.

## Identities, ranges, and integer bases

Not every integer is an amount. An order ID should not add, and a port should not be 70,000:

- **`distinct` identities** forbid arithmetic completely and convert explicitly to and from base-integer values through type constructors (`OrderId(n)`, `Int(id)`, `U64(nonce)`).
- **`range:` constraints** (`low..high` half-open, or `low..=high` inclusive) check narrowing conversions using `or clamp`, `or wrap`, `or <fallback>`, `or handler(err)`, `or raise` (with `RangeError`), or `or fail <payload>`.

Every quantity, point, identity, and range is stored as one machine integer, its **base**: `Int` (signed 64-bit), `U64` (unsigned 64-bit), or any fixed-width integer (`I32`, `U32`, `I16`, `U16`, `I8`, `U8`):

```hale
unit wei;
unit gwei = 1_000_000_000 wei;
unit eth  = 1_000_000_000 gwei;
unit tick;

type Wei   = quantity U64 in wei;
type Gwei  = Wei in gwei { round: floor; }
type Nonce = distinct U64;
type Port  = U64 { range: 1..65536; }
type Ticks = quantity U32 in tick;

fn main() {
    let big: Wei = 18eth;                 // fits in U64, past Int's max
    let fee = big / 1000 or floor;
    let g: Gwei = fee;
    let n: Nonce = 18446744073709551615;
    let p = Port(U64::max()) or clamp;    // 65535
    let t: Ticks = 10tick;
    println(big, " ", g, " ", U64(n), " ", p, " ", t);
}
```

All quantities in one unit component must share one base integer. Arithmetic follows the base's rules: `Int` arithmetic wraps on overflow, while `U64` and fixed-width bases perform checked arithmetic (overflow, underflow, or division by zero triggers a runtime violation) and never mix implicitly with `Int`.

## Layout, wire shapes, and the audit report

At runtime, every scalar is stored as its base integer at that integer's width (8 bytes for `Int`/`U64`, 4 for `I32`/`U32`, 1 for `U8`) with zero wrapper allocation. On the bus, the type survives: a topic's shape string tags quantities and points with their denomination, base, and origin (`q(cent)`, `q(mK point 273150 mK)`, `q(u64 wei)`, `q(u32 tick)`), while `Duration` and `Time` keep their `u` and `t` tags and identities and ranges keep their base integer tag. Two binaries whose payloads count in different denominations or integer bases disagree in their wire shape hash even when both transmit 64-bit integers.

`hale check --units` (or `--units --json`) answers the question a reviewer actually has: where does this program round, and who decided? It prints a deterministic report of every scalar declaration, every narrowing site, its policy origin, the smallest hardware width a range fits in, and each denomination's overflow headroom (excerpt):

```text
units: 11 declarations, 5 narrowings
...
ledger.hl:10:1  type Ledger = quantity Int in cent { round: half_even; }
    kind         : quantity, a denomination of Money
    denomination : cent, fixed by its own `in`
    policy       : half_even, from its own `round:`
    headroom     : ±9223372036854775807 cent (92233720368547758 USD)
...
ledger.hl:17:1  type SeqNo = distinct Int { range: 0..65536; }
    kind         : identity
    range        : 0..65536
    fits in      : u16

narrowings:

ledger.hl:22:24  odd
    Money in 1/10000 cent -> Ledger, factor 1/10000
    policy       : half_even, the `round:` of `type Ledger = quantity Int in cent { round: half_even; }` (ledger.hl:10:1)
    headroom     : ±922337203685477 cent (9223372036854 USD), of Money in 1/10000 cent
...
```

Each fractional ratio multiplication shrinks integer headroom by its denominator (`10,000x` here, down to ±9.22 trillion USD), and the report prints that ceiling directly beside the narrowing site. All locations use seed-relative paths so the output can be committed and diffed in CI.

## What it covers, and what it leaves out

- Runtime division and `Int` overflow: dividing by a runtime `Int` (`d / n`) is ordinary integer division with no policy, and an `Int`-based widening wraps on overflow like any `Int`. Exact means the scale factor is exact, not that the count fits; that is what the headroom column reports.
- Cross-dimension derived rates: dividing two quantities of different components (such as `ByteCount / Duration`) is not a rate type yet. Dividing within the same component returns a plain base-integer count (`d / 1ms`), which preserves its meaning even when derived dimension exponents are added.
- `Float` quantities: a quantity counts an integer, and `quantity Float in g` is refused; an irrational scale factor cannot be exact.
- Calendar arithmetic: `day` is exactly 24 hours; months, years, and time zones are projections rather than multiplicative units.
- Automatic sub-base packing: every scalar occupies its declared base integer's width (use a `U8` or `U16` base for 1- or 2-byte storage; `Int { range: 0..256; }` stays 8 bytes).
- Quantity `range:` enforcement: a `range:` clause on a quantity is reported by `--units` but not yet enforced on literals or conversions.

Units in Hale are a ledger of where a program is allowed to lose information, checked by the compiler, printed by `--units`, and hashed onto the wire. Widening stays exact; every narrowing conversion has a name.
