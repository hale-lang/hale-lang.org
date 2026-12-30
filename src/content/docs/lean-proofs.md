---
title: "Functional Specs & Lean 4 Proofs"
description: "Automatic theorem generation, BitVec 64 functional refinement, inductive state invariants, session exactly_once proofs, and linked machine-code verification in Lean 4."
section: "Verification & Lean 4 Proofs"
tier: "stable"
sourcePath: "spec/verification.md"
---

Hale's prover turns `claims { ... }` blocks into machine-checked mathematical theorems **automatically**—you write specifications in ordinary Hale syntax, never tactics, proof scripts, or external `axiom` escape hatches.

## 1. The Three Verification Depth Levels

| Command | What Executes | Trusted Computing Base (TCB) |
|---|---|---|
| `hale verify` | Built-in fast solver: type/effect/claim graphs, 64-bit word & range identities, inductive state & transition certificates, advisory discipline gate. | Hale compiler & solver. |
| `hale verify --lean --lean-derive` | Emits a self-contained **Lean 4** package (`--lean-out <dir>`) and invokes the `lean` kernel to re-derive graph facts and check all topology, dataflow, temporal, algebraic, and induction theorems. | Lean 4 kernel + Hale IR/AST extractor (zero `sorry`, zero user axioms). |
| `hale verify --lean --lean-artifact` | Decodes the **actual linked binary** (ELF / Mach-O `x86-64` & `ARM64`, or `.wasm` `wasm32`) and proves inside Lean 4 that the emitted machine instructions satisfy the source specification. | Lean 4 kernel + target ISA instruction semantics (LLVM & linker removed from TCB for covered profiles). |

## 2. Functional Specifications (`ensures`, `refines`, `equivalent`, `theorem`)

Functional claims quantify universally over **all** 64-bit two's-complement machine words (`BitVec 64`), bounded ranges, unit quantities, and algebraic data types:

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

- **Overflow honesty**: Because `Int` models real 64-bit wrapping hardware (`BitVec 64`), an unsound claim like `result + 1 > x` fails immediately with the concrete counterexample `x = 9223372036854775807` (`Int::MAX`), while guarded bounds (`0 <= b && b <= a => a - b <= a`) prove cleanly.
- **Recursive ADTs & multi-stage codecs**: With `--lean-derive`, `require refines(all impls, spec)` automatically synthesizes structural induction hypotheses and accumulator generalizations over recursive `enum` trees and multi-pass encoders.

## 3. Inductive Locus State Invariants (`invariant`, `preserves`, `linearizable`)

State claims prove that a property holds at `birth` initialization and is preserved across every method mutation—automatically inferring supporting intermediate field invariants:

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

Here `Pipeline::commit` copies `self.staged` into `self.delivered`; the compiler automatically discovers and proves the two supporting lemmas `accepted >= 0` and `staged >= 0` across `birth`, `admit`, and `stage` in order to close `delivered >= 0`.

## 4. Session Idempotency (`exactly_once`) & Security Proofs

| Proof Requirement | Meaning |
|---|---|
| `require exactly_once(topic Req, topic Reply, id, session)` | Inductively proves over arbitrary finite delivery, duplicate-retry, and lost-ack histories in Lean (`HaleHistory.Keyed`) that the first delivery for correlation key `id` emits one reply and duplicates emit none. |
| `require noninterference(all G, secret_param)` | Relational two-run proof that varying `secret_param` never alters the observable return value. |
| `require constant_time(all G, secret_param)` | Paired machine-trace proof (`--lean-artifact`) that control flow, instruction counts, and memory access addresses are independent of `secret_param`. |
| `require terminates(all G)` / `require step_bound(all G, N)` | Proves finite termination (including array bounds safety on all paths) and hard instruction step ceilings verified on the decoded binary. |
