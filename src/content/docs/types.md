---
title: "Types, Records & Enums"
description: "Scalar types, checked fixed-width and 256-bit integers, wire-tagged records, algebraic enums, distinct identities, structural interfaces, and generics."
section: "Core Language"
tier: "stable"
sourcePath: "spec/types.md"
---

Hale is statically typed with local type inference inside function bodies and explicit signatures at declaration boundaries. Every value type is pure data—value types never carry methods, vtables, or interior aliases into another arena.

## Primitive & Scalar Types

| Type | Representation | Arithmetic Semantics |
|---|---|---|
| `Int` | Signed 64-bit (`i64`) | Two's-complement wrapping (`BitVec 64` in Lean proofs); division by zero traps. |
| `U64` | Unsigned 64-bit (`u64`) | Checked non-wrapping; use explicit `.wrapping_add(...)` or conversions when wrapping is intended. |
| `I32`, `I16`, `I8` | Signed 32 / 16 / 8-bit | Exact width storage for FFI, binary protocols, and compact `@soa` layouts. |
| `U32`, `U16`, `U8` | Unsigned 32 / 16 / 8-bit | Exact width unsigned storage (`b'x'` produces `U8` / byte context). |
| `I256`, `U256` | Signed / unsigned 256-bit | Wide cryptographic and financial integers without heap big-int allocation. |
| `Float` | IEEE 754 binary64 (`f64`) | Standard 64-bit floating-point (`NaN != NaN`). Disallowed as map/bus keys. |
| `Decimal<S>` | Fixed-point (`scale = S`) | Exact base-10 scaled integer (`Decimal<2>` stores cents exactly; see [Units & Decimal](/docs/units)). |
| `Bool` | 1-byte boolean (`true`, `false`) | Short-circuiting `&&` and `\|\|`; no implicit integer truthiness. |
| `String` | Immutable UTF-8 `{ ptr, len }` | Arena-allocated byte slice guaranteed valid UTF-8. |
| `Bytes` | Immutable raw `{ ptr, len }` | Arena-allocated arbitrary binary buffer (`std::bytes::BytesBuilder` for mutation). |
| `Time`, `Duration` | Nanosecond epoch / delta | Built-in temporal literals (`250ms`, `5s`, `2m`, `500us`, `100ns`). |

### Widening vs. Narrowing Conversions

Lossless widening conversions can be performed explicitly without failure; any narrowing conversion (`Int` to `U16`, `Float` to `Int`, coarse-unit narrowing) is fallible or requires an explicit rounding/fallback policy (`or`):

```hale
fn pack_port(p: Int) -> U16 fallible(RangeError) {
    return U16::try_from(p) or raise;
}
```

## Records (`type`) & Wire Codecs

A `type` declaration defines a product record with optional field defaults, presence flags (`?`), and compile-time codec tags:

```hale
type OrderEvent {
    id:       Int     `json:"id"`       = 0;
    symbol:   String  `json:"sym"`;
    note?:    String  `json:"note"`;
    limit_px: Int     `json:"px"`       = 0;
}
```

- **Default initialization**: Fields with `= expr` defaults may be omitted in literals (`OrderEvent { symbol: "ETH" }`).
- **Wire presence (`note?: String`)**: Synthesizes a companion boolean field `ev.has_note` tracking whether the optional wire field was populated (`ev.note = "urgent"` sets `ev.has_note = true` automatically) without introducing `null` pointers into the language.
- **Synthesized codecs**: Adding backtick `json:"..."` tags synthesizes zero-reflection `T::to_json(val) -> String` and `T::from_json(raw) -> T fallible(JsonError)` routines at compile time.

## Algebraic Enums, Union Sets & Pattern Matching

`type Name = enum { ... };` declares closed sum types, while `type Err = A | B;` forms structural union sets (commonly used to compose `fallible` error types across layers):

```hale
type RejectInfo { code: Int; reason: String; }

type Ack = enum {
    Accepted(Int),
    Rejected(RejectInfo),
    Throttled,
};

fn status_code(a: Ack) -> Int {
    match a {
        Ack::Accepted(tx_id) => {
            return if tx_id > 0 { 200 } else { 202 };
        }
        Ack::Rejected(info) => {
            println(f"reject: {info.reason}");
            return info.code;
        }
        Ack::Throttled => { return 429; }
    }
}
```

`match` is checked for exhaustiveness. Adding a variant to `Ack` fails compilation at every `match` without a wildcard `_ =>` arm.

## `distinct` Types & Bounded Ranges

To prevent accidentally mixing representationally identical scalars (such as `AccountId` vs. `OrderId`), wrap primitives in `distinct` or refinement `range` types:

```hale
type AccountId = distinct Int;
type OrderId   = distinct Int;

// Closed compile-time + runtime range invariant [0, 10_000]
type BasisPoints = Int { range: 0..=10000; };
```

`AccountId` and `OrderId` have identical register layout to `Int` at zero runtime cost, while passing an `OrderId` where `AccountId` is expected is a compile error. Constructing a `BasisPoints` from a dynamic `Int` requires an `or` fallback/propagation site (`BasisPoints(x) or raise`), after which Lean 4 proof obligations inherit `0 <= bp && bp <= 10000` automatically.

## Structural Interfaces

An `interface` specifies a set of method signatures implemented structurally by any `locus` with matching methods—no explicit `impl Interface for Locus` coupling is required:

```hale
interface Store {
    fn get(key: String) -> String fallible(NotFound);
    fn put(key: String, val: String);
}
```

Passing a concrete locus to an `interface`-typed parameter or `params` slot allows testing with in-memory fakes while preserving closed-world call-graph resolution whenever concrete bindings are statically known in `main locus`.

## Compile-Time Generics

Functions, records, enums, and loci support type parameters (`<T>`) monomorphized at compile time—no boxed heap dispatch and no runtime type erasure:

```hale
type Pair<A, B> {
    first:  A;
    second: B;
}

fn swap<A, B>(p: Pair<A, B>) -> Pair<B, A> {
    return Pair { first: p.second, second: p.first };
}
```
