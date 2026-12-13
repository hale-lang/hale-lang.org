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
  narrowing always names its policy or fallback.
---

Most systems code passes bare integers across functions, structs, and wire boundaries: milliseconds next to microseconds, cents next to basis points, order IDs next to array lengths, Kelvin next to Celsius. Wrapper structs catch unit mismatches at the cost of manual conversion boilerplate, and they rarely protect against silent truncation when dividing or applying a percentage.

Hale builds units, affine points, distinct identities, and integer ranges into the type checker around one rule: **widening is automatic and exact; narrowing requires an explicit policy.**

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

Units connected by equations share one component. Units written against a number (`bp = 1 / 10000`, `dozen = 12`) belong to the dimensionless component. The standard library's `std::time` catalogue declares `ns`, `us`, `ms`, `s`, `min`, `h`, and `day` with the same mechanism (`type Duration = quantity Int in ns; type Time = point Duration;`). The lexer knows nothing about time units; `500ms` is an ordinary quantity literal, and a program can attach new units to the time component with an equation (`unit frame_tick = 16 ms;`).

In expressions, a literal and its unit suffix are one token with no space (`4KiB`, `500ms`, `-2_000ms`). In declarations (`unit` equations, `in` denominations, and `origin:` clauses), whitespace is optional (`1024 B` or `1024B`).

Every cycle of unit equations must multiply to 1. The compiler closes the graph using arbitrary-precision rationals and rejects inconsistent cycles with the implied ratio and the conflicting equations:

```hale
unit a = 1/31 c;
unit b = 6 a;
unit c = 5 b;
```

```text
type error: unit `c`: `unit c = 5 b` makes one `c` 5 `b`, and the other equations make
it 31/6 `b`: every cycle of equations multiplies to one, so one equation on this cycle
is wrong; correct it (to `unit c = 31/6 b;` if it is this one)
    note: `unit a = 1/31 c`: one `c` is 31 `a`
    note: `unit b = 6 a`: one `a` is 1/6 `b`
```

## Quantities, exact ratios, and narrowing

Each component has at most one primary `quantity` type without a rounding policy (such as `Money` for `{cent, USD}` or `Duration` for time). Other types in that component are denominated refinements (`type Seconds = Duration in s;`) or boundary types carrying a `round:` policy (`type Ledger = quantity Int in cent { round: half_even; }`).

Arithmetic follows exact rational scale factors:

- Adding or comparing two quantities in the same component widens both to their **meet** (the coarsest denomination into which every operand converts by an integer factor: `gcd` of numerators over `lcm` of denominators). Adding a `Seconds` (`Duration in s`) and a `Millis` (`Duration in ms`) produces a synthesized `Duration in ms` with zero loss (whereas bare literals such as `3s` and `500ms` are already whole counts of `Duration`'s base unit `ns`).
- Multiplying a quantity by a dimensionless ratio (`1_234_567USD * 3bp`) does not round at the multiplication step. The compiler synthesizes an exact compound denomination, `Money in 1/10000 cent`, and carries the full precision forward until the value crosses into a coarser type.
- Dividing two quantities in the same component yields a plain integer count (`(3s + 500ms) / 1ms` is `3500`). Dividing a quantity by a positive integer literal greater than 1 is a narrowing and requires a policy (`spread / 2 or floor`); dividing by a runtime integer performs integer division directly.

Narrowing can be discharged at the site (with a rounding policy, a fallback value, `or handler(err)`, `or raise`, or `or fail <payload>` with `InexactError`) or on a boundary type carrying `round:`; `.split(u)` avoids narrowing by returning both the whole quotient and the exact remainder:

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

Supported rounding policies are `floor`, `ceil`, `trunc`, `half_up`, and `half_even`. Writing `let bad: Money = odd;` without a policy on `Money` or an `.in(cent) or ...` at the site is a compile error.

## Affine points and shifted origins

A `point` represents a position on a quantity axis (a timestamp, a price tick, a temperature scale), while a `quantity` represents a displacement between two positions:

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

Converting between two points with different origins applies both the denomination factor and the origin shift. `Time` is `point Duration` with origin zero, and `type WireStamp = Time in us { round: floor; }` shares its frame while narrowing on assignment.

## Identities, ranges, and integer bases

The same declaration layer covers identities and bounded ranges:

- **`distinct` identities** forbid arithmetic completely and convert explicitly to and from base-integer values through type constructors (`OrderId(n)`, `Int(id)`, `U64(nonce)`).
- **`range:` constraints** (`low..high` half-open, or `low..=high` inclusive) check narrowing conversions using `or clamp`, `or wrap`, `or <fallback>`, `or handler(err)`, or `or raise` (with `RangeError`).

Every quantity, point, identity, or range counts a machine integer **base**: `Int` (signed 64-bit), `U64` (unsigned 64-bit), or any fixed-width integer (`I32`, `U32`, `I16`, `U16`, `I8`, `U8`):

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

At runtime, every scalar is represented as its base integer (`i64`, `u64`, `u32`, `u8`, and so on) with zero wrapper allocation. On bus topics, however, the topic's shape string tags quantities and points with their denomination, base, and origin (`q(cent)`, `q(mK point 273150 mK)`, `q(u64 wei)`, `q(u32 tick)`). Two binaries whose payloads count in different denominations or integer bases disagree in their wire shape hash even when both transmit same-width 64-bit integers. (`Duration` and `Time` retain their `u` and `t` tags, and identities and ranges keep their base integer tag.)

`hale check --units` (or `--units --json`) prints a deterministic audit report listing every scalar declaration, every narrowing site, where its policy came from, the smallest hardware width a range fits in, and each denomination's overflow headroom (excerpt):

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

## Scope and boundaries

The current unit system stops short of the following:

- Cross-dimension derived rates: dividing two quantities of different components (such as `ByteCount / Duration`) is not a rate type; dividing within the same component always returns a plain base-integer count (`d / 1ms`).
- `Float` quantities: every quantity counts an exact integer base; floating-point units are rejected because irrational and binary-floating scale edges are lossy by definition.
- Calendar arithmetic: `day` is exactly 24 hours; months, years, and time zones are projections rather than multiplicative units.
- Automatic sub-base packing: every scalar occupies its declared base integer's width (use a `U8` or `U16` base for 1- or 2-byte storage; `Int { range: 0..256; }` stays 8 bytes).
- Quantity `range:` enforcement: a `range:` clause on a quantity is reported by `--units` but not yet enforced on literals or conversions.
