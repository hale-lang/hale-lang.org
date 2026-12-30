---
title: "Units, Quantities & Decimal"
description: "Compile-time exact rational unit equations, dimensional quantity algebra, affine point types, explicit rounding policies, and fixed-point Decimal<S>."
section: "Core Language"
tier: "stable"
sourcePath: "spec/units.md"
---

Hale embeds dimensional analysis and exact rational scale factors directly into the type system. A `quantity Int in cent` compiles down to a plain 64-bit integer register (`i64`) at runtime with zero wrapper overhead.

## 1. Declaring Units (`unit`)

Base units introduce an irreducible dimension; derived units state exact rational scale or product/quotient equations over existing units:

```hale
// Financial & dimensionless ratio units
unit cent;
unit USD = 100 cent;
unit bp  = 1 / 10000;

// Physical SI dimensions
unit mm;
unit m   = 1000 mm;
unit s;
unit mps = m / s;
```

Unit scale factors are maintained symbolically in exact reduced rational form ($\mathbb{Q}^+$) during typechecking—floating-point Drift never enters unit conversion math.

## 2. Quantities (`quantity T in U`)

`quantity` pairs a numeric representation (`Int`, `Float`, `Decimal<S>`) with a unit expression:

```hale
unit cent;
unit USD = 100 cent;
unit bp  = 1 / 10000;

type Money = quantity Int in cent;
type Rate  = quantity Int in bp;

fn compute_fee(notional: Money, rate: Rate) -> Money {
    // `notional * rate` has synthesized type:
    //   quantity Int in (1/10000 cent)
    // Narrowing back to coarse `cent` requires an explicit
    // rounding policy after `or`:
    return (notional * rate).in(cent) or half_even;
}

fn main() {
    // Suffix literals attach units directly to constants:
    let trade: Money = 12_500USD;   // stored as 1_250_000 cents
    let fee = compute_fee(trade, 3bp);
    println(f"trade={trade} fee={fee}");
}
```

### Conversion & Rounding Rules

- **Implicit lossless widening**: Converting a coarser integer quantity to an exact integer multiple finer unit (`12_500USD` into `quantity Int in cent`, or `5m` into `mm`) succeeds implicitly by integer multiplication.
- **Explicit narrowing (`.in(U) or <policy>`)**: Converting a finer unit to a coarser unit divides by an integer > 1 and **must** state one of four deterministic rounding modes:
  - `or half_even` — Banker's rounding (round ties to nearest even integer).
  - `or trunc` — Round toward zero.
  - `or floor` — Round toward $-\infty$.
  - `or ceil` — Round toward $+\infty$.
- **Dimensional mismatch**: Adding `5m + 10s` or passing `USD` where `s` is expected is a compile-time type error.

## 3. Affine `point` Types (Coordinates & Offsets)

Many quantities represent positions on an axis rather than deltas (for example, Kelvin vs. Celsius temperatures, byte offsets vs. lengths, price levels vs. ticks). `point` distinguishes positions from displacements:

```hale
unit tick;
type PriceDelta = quantity Int in tick;
type PriceLevel = point Int in tick;

fn step(px: PriceLevel, move_by: PriceDelta) -> PriceLevel {
    return px + move_by;   // Point + Quantity -> Point
}

fn spread(ask: PriceLevel, bid: PriceLevel) -> PriceDelta {
    return ask - bid;      // Point - Point    -> Quantity
}
```

Adding two `point` values (`ask + bid`) is rejected at compile time because adding two origin-anchored coordinates is dimensionally meaningless.

## 4. Fixed-Point `Decimal<S>`

When fractional decimal precision is required without IEEE 754 binary rounding artifacts (`0.1 + 0.2 != 0.3`), use `Decimal<S>`, where `S` is the compile-time base-10 fractional scale ($10^{-S}$):

```hale
type Price = Decimal<4>;   // 4 fractional decimal places (0.0001)
type Qty   = Decimal<2>;   // 2 fractional decimal places (0.01)

fn fill_value(px: Price, qty: Qty) -> Decimal<2> {
    // Product scale is Decimal<6>; narrow explicitly to 2 places:
    return (px * qty).rescale(2) or half_even;
}
```

`Decimal<S>` values are eligible as `keyed_by` bus routing keys, map keys, and `json:` wire fields without precision loss.
