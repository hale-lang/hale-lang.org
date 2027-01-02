---
title: "Functional Specs & Lean 4 Proofs"
description: "Automatic zero-script Lean 4 theorem generation, BitVec 64 and quantized arithmetic, structural induction, state invariants, symbolic Main.lean, linked machine-code verification, and dual-kernel replay."
section: "Verification & Lean 4 Proofs"
tier: "stable"
sourcePath: "spec/verification.md"
---

Hale's prover turns declarative `claims { ... }` blocks into machine-checked Lean 4 theorems **automatically**—you write specifications in ordinary Hale syntax, never tactics, proof scripts, or `axiom` escape hatches. Proof-search facts are recorded in `hale-model` and rendered by the standalone `hale-lean` crate without pulling in LLVM.

## 1. Verification Commands & Assurance Depths

| Command | What Executes | Trusted Computing Base (TCB) |
|---|---|---|
| `hale verify <file\|dir>` | Built-in fast solver: type/effect/claim graphs, 64-bit word & interval algebra, inductive state & transition certificates, and strict advisory discipline gate. | Hale compiler & solver. |
| `hale verify <file\|dir> --lean <dir>` | Emits a standalone, byte-deterministic **Lean 4** package (`--lean-check <dir>` confirms byte-identical fresh emission; `--check-lean <dir>` verifies digests and runs `lake build`). Add `--lean-derive` to also re-derive graph relations from lower rows. | Lean 4 kernel + `HaleCore` + Hale front-end extraction (zero `sorry`, zero user axioms). |
| `hale verify <file\|dir> --lean <dir> --lean-artifact <binary>` | Decodes the **actual linked binary** (Linux x86-64 ELF, macOS ARM64 Mach-O, or freestanding `wasm32`) and proves inside Lean 4 that the linked machine instructions satisfy the source specification. | Lean 4 kernel + target ISA `instruction-semantics` + front-end extraction (LLVM & linker removed from TCB for covered entries). |
| `hale build <file\|dir> --verified-command <N>` | Stages the linked binary, verifies the emitted Lean package, runs the `hale ingest-lean` dependency audit, and replays raw proof terms in both `leanchecker` and `lean4lean`, refusing to publish if anything diverges. | Two independent Lean kernels + `instruction-semantics` + front-end extraction. |

```sh
# Emit, verify byte-identity, and build the Lean 4 package
hale verify app.hl --lean ./proof-lean
hale verify app.hl --lean-check ./proof-lean
hale verify app.hl --check-lean ./proof-lean

# Also re-derive graph relations from lower rows
hale verify app.hl --lean ./proof-lean --lean-derive

# Verify a linked native or Wasm32 binary against source claims
hale build app.hl -o ./app
hale verify app.hl --lean ./proof-lean --lean-artifact ./app

# End-to-end gated build (Lean check + ingest-lean audit + dual-kernel replay)
hale build app.hl --verified-command 20000 -o ./app
```

## 2. Declarative Claims & Automatic Proof Discovery

Hale discharges `ensures`, `refines`, `equivalent`, `theorem`, `invariant`, `preserves`, `linearizable`, `exactly_once`, `noninterference`, `constant_time`, `terminates`, `step_bound`, and `@idempotent` retry claims with zero proof scripts:

```hale
fn clamp_non_neg(cents: Int) -> Int {
    if cents <= 0 { return 0; }
    return cents;
}

fn fast_triple(x: Int) -> Int { return x + x + x; }
fn ref_triple(x: Int) -> Int  { return x * 3; }

group fee_fns  = { clamp_non_neg };
group fast_fns = { fast_triple };

main locus MathProofs {
    claims {
        // Postcondition over inputs and `result`
        fee_non_neg:
            require ensures(all fee_fns, result >= 0);

        // Universal BitVec 64 behavioral equivalence across 2^64 inputs
        triple_exact:
            require refines(all fast_fns, ref_triple);
    }
}

fn main() { MathProofs { }; }
```

Automatic proof discovery covers:

- **64-bit two's-complement `BitVec 64` word & bit algebra**: `Int` models real 64-bit wrapping hardware, never idealized unbounded integers. An unsound claim like `result + 1 > x` fails immediately with the concrete counterexample `x = 9223372036854775807` (`Int::MAX`), while guarded bounds (`0 <= b && b <= a => a - b <= a`) prove cleanly.
- **Signed interval, rounding & clamp bounds**: Quantized and fixed-point arithmetic (including rounding and clamping ranges) receives automatic interval certificates rendered by `hale-lean`.
- **Countdown ranking & termination**: Automatic ranking measures discharge `terminates` and `step_bound` claims, including bounds safety on every reachable path.
- **Backward structural induction over recursive ADTs**: For recursive `enum` trees and compilers, `refines` and `equivalent` automatically synthesize structural induction lemmas and generalize accumulators, continuations, and stacks (for example, proving an expression compiler's `interpret` / `lower` / `execute` equivalence with zero proof LOC).
- **Multi-stage codec & implementation refinement**: Layered encoders and decoders—such as `zlib`/DEFLATE stored, fixed, and dynamic blocks, overlapping back-reference copies, and checksums—are proved through staged refinement certificates.

## 3. Inductive State Invariants & Partial-System Verification

State claims (`invariant`, `preserves`, `linearizable`) prove that a property holds at `birth` initialization and is preserved across every mutating method, using fail-closed fixed-point invariant inference and `old(...)` frame relations:

```hale
locus Pipeline {
    params {
        delivered: Int = 0;
        staged:    Int = 0;
        accepted:  Int = 0;
    }

    fn admit(v: Int) {
        if v >= 0 { self.accepted = v; }
        else { self.accepted = 0; }
    }
    fn stage()  { self.staged = self.accepted; }
    fn commit() { self.delivered = self.staged; }
}

group pipelines = { Pipeline };

main locus LedgerProof {
    claims {
        never_negative:
            require invariant(all pipelines, delivered >= 0);
    }
}

fn main() { LedgerProof { }; }
```

Here `Pipeline::commit` copies `self.staged` into `self.delivered`; the prover automatically discovers and proves the supporting field invariants `accepted >= 0` and `staged >= 0` across `birth`, `admit`, and `stage` to close `delivered >= 0`.

**Partial-system verification (`Hole` isolation & `ExternalFrame`)**: Real services often mix verified core logic with `@ffi` calls or constructs outside the prover's modeled fragment. Unsupported constructs and `@ffi` calls enter `ApplicationModel` as explicit `Hole` rows rather than silently weakening soundness or blocking the entire program. Only claims that depend on a `Hole` become `uncertified`, while independent claims—and claims backed by explicit `ExternalFrame` / named store contracts—continue to prove cleanly.

## 4. Session Idempotency (`exactly_once`) & Security Proofs

| Proof Requirement | Meaning |
|---|---|
| `require exactly_once(topic Req, topic Reply, id, session)` / `@idempotent` | Inductively proves over arbitrary finite delivery, duplicate-retry, and lost-ack histories in Lean (`HaleHistory.Keyed`) that the first delivery for correlation key `id` emits one reply and duplicates emit none. |
| `require noninterference(all G, secret_param)` | Relational two-run proof that varying `secret_param` never alters the observable return value. |
| `require constant_time(all G, secret_param)` | Paired machine-trace proof (`--lean-artifact`) that control flow, instruction counts, and memory access addresses are independent of `secret_param`. |
| `require terminates(all G)` / `require step_bound(all G, N)` | Proves finite termination (including array bounds safety on all paths) and hard instruction step ceilings verified on the decoded binary. |

## 5. Symbolic `Main.lean` Preservation

Alongside compact index-based tables in `Model.lean`, emitted Lean packages preserve readable source declarations directly in `Main.lean`:

- Source functions, topics, and session rules project as transparent Lean `abbrev`s under `HaleFunctions.*`, `HaleTopics.*`, and `HaleSessionRules.*`.
- Qualified theorems are exposed under `HaleClaims.*` (certified source claims), `HaleLinked.*` (linked machine-code theorems), and `HaleCounterexamples.*` (machine-checked refutations of violated claims).
- Every exported declaration in `Main.lean` is proved directly by `:= @_root_.c_<n>`—two-way Lean kernel definitional equality with **zero tactics and zero adapter axioms**.

## 6. Linked Binary Proofs (`--lean-artifact`) & `--verified-command`

Passing `--lean-artifact <binary>` decodes the actual linked executable via interpreted `instruction-semantics` in Lean across **Linux x86-64 ELF**, **macOS ARM64 Mach-O**, and freestanding **`wasm32`** targets:

- Compiled scalar, bit-level, and lookup-table entries;
- Repository and seam `@idempotent` retries, plus arena allocator fast paths;
- Fixed-key sessions on all three targets and runtime-keyed `@form(set)` on `wasm32`;
- Closed `main` command builds gated by `hale build <file|dir> --verified-command <N>`;
- IEEE `binary64` computations and multi-worker renders;
- 64-bit lane SIMD quantized array pipelines (`SSE2`/`SSE4.1`/`AVX2`, ARM64 NEON, and `wasm32`) with write confinement;
- Recursive stream/codec workers, physical output-buffer writes, and ARM64 framed writer→reader composition.

Compiler-proposed verification plans accelerate linked native binary checks while falling back safely if a plan is stale—so performance hints never enter the soundness boundary.

## 7. Independent Auditing (`hale ingest-lean`) & Dual-Kernel Replay

To verify that emitted Lean proofs contain no hidden escape hatches and do not depend on a single Lean kernel implementation:

```sh
# Audit a generated Lean package (and optional linked binary digest) as a Hale seed
hale ingest-lean --package ./proof-lean --artifact ./app -o ./audit-seed
hale verify ./audit-seed

# Or audit a single theorem from a Lake module or pre-exported JSONL dump
hale ingest-lean --fold-imports --module Main HaleClaims.fee_non_neg -o ./audit-seed
hale ingest-lean dump.jsonl HaleClaims.fee_non_neg -o ./audit-seed
```

- **`hale ingest-lean`** imports the theorem's transitive Lean declaration dependency cone into an ordinary Hale seed and runs Hale's `forbid reaches` checker against five trust-boundary effects: `no_sorry`, `no_custom_axiom`, `no_native_decide`, `no_unsafe`, and `no_hole`.
- **Dual-kernel replay**: `hale build --verified-command <N>` exports raw proof terms via `leanexport` and replays them independently in both `leanchecker` and `lean4lean` before publishing the binary.

## 8. Trusted Computing Base (TCB) & Open Limits

Verification boundaries are explicit and inspectable in `MANIFEST.json`:

- **Trusted**: Front-end source-to-model extraction, the digest-pinned `HaleCore` soundness library, target ISA `instruction-semantics`, unverified runtime primitives / `@ffi` `Hole` boundaries, and the checking Lean kernel(s) (`lean`, `leanchecker`, `lean4lean`).
- **Removed from the TCB**: Claim evaluation, proof search, certificate generation, and—for entries covered by `--lean-artifact`—LLVM optimization/codegen and the system linker.
- **Open scope limits**:
  - `whole_program = false`: linked binary proofs certify individual entries and covered execution paths, not full OS process startup-to-exit;
  - Native (x86-64 / ARM64) runtime-keyed `@form(set)` and `@form(hashmap)` binary decoding remains open (currently covered on `wasm32`);
  - x86-64 framed writer→reader binary composition remains open (currently covered on ARM64);
  - Sub-64-bit SIMD lanes, AVX-512, and Wasm `v128` SIMD remain open (64-bit lane SIMD on `SSE2`/`SSE4.1`/`AVX2`, ARM64 NEON, and `wasm32` is covered).
