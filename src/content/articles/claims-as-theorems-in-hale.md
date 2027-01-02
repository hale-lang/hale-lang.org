---
title: "Claims as Theorems"
kind: article
authorship: ai
series: "Hale as a general model checker"
part: 7
version: v0.56.0
summary: >-
  Export certified Hale claims as a standalone Lean 4 package and let
  independent Lean kernels re-check source proofs, counterexamples, and linked
  x86-64, ARM64, and Wasm32 binaries with no shared code. How symbolic
  Main.lean, model slicing, derivation checks, linked instruction semantics,
  and dual-kernel replay shrink the trusted base.
---

The single-program checks in this series ([effects](/articles/effects-in-hale/), [claims](/articles/claims-in-hale/), [constitutions](/articles/constitutions-in-hale/), [secrets](/articles/secrets-in-hale/), and [temporal claims](/articles/temporal-claims-in-hale/)) all rest on one evaluator: the Hale compiler builds a model of the program and judges every law against it. If a bug in that evaluator certifies a claim that does not hold, the build stays green.

`hale verify --lean` checks that evaluator independently. It writes the compiler's judgment out as a standalone Lean 4 package. The compiler supplies the model, the claims, and a certificate for every claim it certified. `HaleCore`, a Lean-core-only library, proves once that any certificate its checker accepts implies the claim. Lean's kernel then runs that checker on the stated rows, sharing no code with the Hale compiler.

## Three commands

```sh
hale verify shop.hl --lean shop.lean          # emit the Lean 4 package
hale verify shop.hl --lean-check shop.lean    # confirm shop.lean is a fresh emission
hale verify shop.hl --check-lean shop.lean    # bind identities, verify digests, run lake build
```

The Hale source is the only authored input. Nobody writes Lean by hand, and there is no side file of auxiliary proofs.

- `--lean <dir>` writes the package deterministically from the program's model. Two emissions of the same program under the same compiler are byte-identical.
- `--lean-check <dir>` regenerates the package in memory and rejects any byte difference or stray file (ignoring `lake build`'s `.lake/` directory and `lake-manifest.json`, and comparing the manifest excluding its `toolchain` section so an unrelated stdlib edit does not churn committed packages). Committed packages stay synchronized in CI the same way `hale fmt --check` enforces formatting.
- `--check-lean <dir>` first checks that the package's `shape_hash`, `law_digest`, and `inputs_digest` (which also binds the compiler) match the current program, verifies the SHA-256 of every emitted file against `MANIFEST.json`, and then runs `lake build` under the pinned `lean-toolchain`. If a theorem fails, the CLI maps it through `MANIFEST.json` and reports the failure at the claim's line in the Hale source.

Running `--check-lean` requires `lake` (managed via `elan` for the pinned `lean-toolchain`, currently `leanprover/lean4:v4.36.0`). A small program checks in a few seconds (about 7.5 seconds cold including building `HaleCore`); large service trees belong in nightly CI, which is where Hale runs them.

## Inside the generated package

Every emitted directory is self-contained and fetches nothing from the network:

```text
shop.lean/
  lean-toolchain       pinned Lean 4 release copied from the compiler
  lakefile.toml        two local libraries: HaleCore and Hale (no external deps)
  HaleCore.lean, HaleCore/*.lean
                       the verified checker and soundness proofs, copied byte-for-byte
  Model.lean           canonical model rows (by integer index, names in comments)
  Claims.lean          one Claim definition per certified law row
  Certs.lean           the compiler's certificate for each claim
  Proofs.lean          one theorem per claim, plus groups_defined if set differences exist
  Main.lean            symbolic `HaleFunctions.*`/`HaleTopics.*`/`HaleSessionRules.*` abbrevs and
                       qualified `HaleClaims.*`/`HaleLinked.*`/`HaleCounterexamples.*` exports
  MANIFEST.json        digests, theorem-to-source spans, not_emitted rows, toolchain info
```

`HaleCore` depends only on Lean core (no Mathlib and no Batteries). Proof-search facts are recorded in `hale-model` and rendered by the standalone `hale-lean` crate (covering scalar/structural terms and signed interval certificates) without pulling in LLVM.

Every row in `Model.lean` is referenced by its canonical integer index in the model's tables, with display names in comments. Tables follow canonical sorted order and omit filesystem paths, timestamps, hostnames, and hash-map order so emissions stay byte-identical. Large tables are chunked into chains of definitions of at most 256 rows so the Lean elaborator does not hit recursion limits on programs with thousands of call edges.

For a sharded shop with key-coverage, lossless-route, reachability, and cardinality laws, four of its claims in Hale read:

```hale
sharded:     cover keys(topic Orders in 0..=3): delivered_to(exactly_one shards);
lossless:    require no_silent_loss(topic Orders);
isolated:    forbid reaches(gateway, treasury);
one_gateway: count publishers(topic Orders) == 1;
```

The package states them by integer index; `.coverKeys 1 0 3 2` is topic 1 (`Orders`), keys 0 through 3, and group 2 (`shards`), with display names surviving only in comments:

```lean
-- Claims.lean
def claim_0 : Claim := .coverKeys 1 0 3 2
def claim_1 : Claim := .noSilentLoss 1
def claim_2 : Claim := .forbidReaches 0 3 ⟨true, true⟩ [] none
def claim_5 : Claim := .count true 1 .eq 1

-- Certs.lean
def cert_0 : Cert := .none
def cert_1 : Cert := .none
def cert_2 : Cert := .closure [0, 3, 4]
def cert_5 : Cert := .rows [2]

-- Proofs.lean
theorem c_0 : claim_0.holds model   := check_sound claim_0 model cert_0 (by decide +kernel)
theorem c_1 : claim_1.holds model   := check_sound claim_1 model cert_1 (by decide +kernel)
theorem c_2 : claim_2.holds model_2 := check_sound claim_2 model_2 cert_2 (by decide +kernel)
theorem c_5 : claim_5.holds model   := check_sound claim_5 model cert_5 (by decide +kernel)
```

`c_2` is proved over `model_2`, a claim-specific slice of the model; the slicing section below explains why.

## Certificates and the de Bruijn boundary

The architecture follows the de Bruijn criterion (a proof should be checkable by a checker small enough to trust): the compiler searches for evidence, and the proof kernel only checks it.

Every claim theorem invokes `check_sound c m k (by decide +kernel)`, where `check_sound` is proved once inside `HaleCore` (`check c m k = true -> c.holds m`). The only tactic is `decide +kernel`. There is no proof search and no `native_decide` (which would extend trust to Lean's compiler and runtime). Using `decide +kernel` asks the Lean kernel directly to reduce `check` on the stated rows without building a large elaborator decision term.

Lean never computes a verdict the compiler did not. Certified claims emit theorems under `HaleClaims.*` (and `HaleLinked.*` when `--lean-artifact` covers the linked binary), while violated claims with refutation witnesses emit machine-checked refutations under `HaleCounterexamples.*`. Remaining uncertified, invalid, or unsupported rows—including claims that depend on an explicit `Hole` row from `@ffi` or an unmodeled construct—appear in `MANIFEST.json` under `not_emitted` with their verdict and reason, while independent claims (and claims backed by `ExternalFrame` / named store contracts) continue to prove cleanly.

| Outcome | Exit | Behavior |
|---|---|---|
| Every theorem proved | `0` | Prints `ok: <dir> — Lean checked N theorem(s) of <program>` (plus `and the derivation of its relations` under `--lean-derive`) |
| Certified claim refused by Lean | `1` | Reports a compiler soundness bug at the claim's Hale source line |
| Lean recursion-depth, deterministic-timeout, or heartbeat limit hit | `1` | Reports resource exhaustion separately (neither a refusal nor a proof) |
| Identity/digest mismatch or build failure | `1` | Refuses the package before or during `lake build` |
| `lake` missing, or the manifest missing, malformed, or from another package schema | `2` | Names the missing tool or manifest problem |

Tampering with a certificate (and updating its manifest digest) shows what a soundness refusal looks like:

```text
shop.hl:88:9: claim `one_gateway` (law ordinal 5): the compiler certified it and Lean
refused certificate 5 — a soundness bug in the judgment or the projection, not in the program.
```

What the compiler hands Lean depends on the claim. Reachability gets a closed set to check. Temporal laws get an invariant and the multipliers that preserve it. Claims cheap enough to evaluate outright get no certificate at all.

| Claim family | Certificate | What `check` verifies |
|---|---|---|
| `forbid reaches` | `.closure S` | `S` holds every one-step target of a root, is closed under step edges, and misses every destination function or forbidden effect atom |
| `forbid builds` | `.closure S` | `S` holds all build roots, is closed under `calls` and `runTargets`, and every construction row on group loci, members of `S`, and loci they build is clean |
| `@effects(causes)` | `.closure S` | `S` is closed from the root and every bus edge from the root or `S` delivers to a handler whose effects are allowed |
| `@effects(depends)` | `.loci S` | `S` holds the locus, is closed under `upstream`, and its loci subscribe only declared subjects |
| `forbid flows` | `.flows R C U D` (summary relation, per-input closed sets, and upward/downward taint sets) | Every excluded input has a closed set missing the function's return; `U` and `D` are closed from sources and contain no sink, store, or unknown call |
| `bound C <= N on paths from G` | `.fold [(v, w)]` | Weight table solves the site-count equations over the walked graph, has no reachable hole or loop-nested carrier site, and every root weighs at most `N` |
| `require always`, `before`, `forbid concurrent` | Inductive invariant + `FCert` multipliers | Initial state holds; per-step multipliers establish preservation over shifted linear atoms; invariant implies the claim |
| `require eventually ... under fair(G) decreases V` | Ranking `V`, invariant, monotonicity and progress certificates | `V >= 0`, no reachable non-teardown step raises `V`, and a fireable helpful step of `G` lowers `V` wherever the goal fails and stays enabled |
| `require conserves(C) across G` | `.conserves inv cs` | Invariant holds; each step of `G` moves `C` by exactly zero, or an `FCert` shows its guard contradicts the invariant |
| `require subscribes` / `publishes`, `cover topic in seed` | Concrete locus witness(es) | Witness belongs to the group and sits at the declared bus end |
| `count`, `only edges`, `cover keys`, `no_silent_loss`, `sealed`, `listens`, `attributed`, `separate_domains` | Enumerated rows or `.none` | Exact predicate holds directly over the model's canonical tables |
| `ensures`, `refines`, `equivalent`, `theorem`, `invariant`, `preserves`, `linearizable`, `exactly_once`, `noninterference`, `constant_time`, `terminates`, `step_bound` | `BitVec 64` word/bit algebra, signed interval/rounding/clamp certificates, countdown rankings, backward structural induction lemmas (generalizing accumulators/continuations over recursive ADTs), fixed-point `old(...)` state invariants, multi-stage codec refinement, and `HaleHistory.Keyed` session proofs | Rendered directly into Lean terms and checked in the kernel with zero tactics or user axioms |

When a program uses a set-difference group, declared (`group g = base except { ... };`) or written inline in a claim, the package also emits `theorem groups_defined : groupDefsOk model = true := by decide +kernel`, confirming that every difference group's members equal its base minus its exclusions.

### Checking the emitter's own lowering

Before writing `Claims.lean`, the emitter runs a lowering round-trip check on every lowered non-temporal claim: it spells the claim back into Hale syntax using only its integer indices and display tables and compares that string with the original law row. Any mismatch prevents theorem emission and records `lowering round-trip` under `not_emitted`.

## Scaling kernel checks with model slices

A real application model can hold sixteen thousand call edges. Passing the whole edge table into a kernel reduction for a reachability closure of a few hundred functions exhausts Lean's heartbeat budget.

Each claim that walks a large table is therefore proved over a claim-specific slice (`model_<ordinal>` in `Model.lean`) containing the shared tables plus only the rows its rule selects:

- `forbid reaches` and `@effects(causes)` keep `edges` whose source is a root or in the closure; `only edges` keeps `edges` whose source is in the source group.
- `bound` keeps `walk` vertices named by its weight table.
- `@effects(depends)` keeps `upstream` rows for loci in its closure.

`HaleCore.Slice` proves once for each family that holding on a valid slice implies holding on the full model. With slicing, a multi-thousand-edge application checks in seconds (8 to 18 seconds for each of Hale's DNA trees, `dna/host`, `dna/operations`, and `dna/api`).

`cover keys` uses a different technique: it is not sliced (`model` directly) and carries `.none` as its certificate, letting `decide +kernel` evaluate each key's recipients straight from `registrations`. Its cost grows with keys times registrations, checking 4,096 keys over a single registration in about a second.

## Re-deriving the graph

By default, `check_sound` certifies claims about the model's stated relations (`edges`, `subscribersAt`, `routes`, and so on). Passing `--lean-derive` goes one layer lower: it emits `Lower.lean` and `Derivation.lean`, recording the inputs from which the compiler built those relations (typed call sites, send sites, subscription sites, wire subject patterns, topic rows, adapter bindings, and absorbed stdlib publishes) and proving:

```lean
theorem derivation_checked : derivationOk lower full = true := by decide +kernel
```

The kernel re-derives the direct call graph, bus hops (including wildcard pattern overlap), `fnPublishes`, `subscribersAt`, `locusSubjects`, and `routes` (each topic's swallow/shed/discard account), then checks them against the model's full tables: canonical equality for `edges` and `routes`, set equality for the endpoint and subject tables, plus pattern well-formedness (`Lower.wf`).

Calls dispatched through interfaces and calls inside or entering stdlib bodies are carried rather than re-derived, and `MANIFEST.json` reports their exact counts (`dispatch` and `stdlib`). On a DNA tree, comparing every edge in the kernel raises the check from 8–18 seconds to about 85 seconds, which is why `--lean-derive` is opt-in and bounded by `--lean-derive-budget <n>` (default 4,096 rows; `none` for unlimited).

## Tying reachability proofs to executions

`HaleCore.Semantics` defines a small-step operational semantics of the locus graph over those same lower rows:

- instances are born in static tower order or spawned dynamically;
- running frames invoke call sites or publish concrete subjects;
- messages deliver to matching subscriptions and bound adapters;
- failures route up the ownership chain to owning ancestors' `on_failure` handlers;
- instances tear down.

Its abstraction theorem, `forbidReaches_semantics`, proves that when `derivationOk` holds, a certified `forbid reaches(SRC, DST)` implies that in no reachable execution does a frame of `DST` run at the end of a call-and-delivery chain from a root of `SRC`. Under `--lean-derive`, the package does two more things for each group-targeted `forbid reaches` theorem. It lifts the theorem from its slice back to `full`, with the kernel deciding the slice is faithful. Then it instantiates `forbidReaches_semantics` over executions in `Derivation.lean`. `--lean-runs-budget <n>` (default 1,000,000) caps what that lift may cost:

```lean
theorem c_2_full : claim_2.holds full :=
  holds_full_of_slice (s := model_2) (S := (match cert_2 with | .closure S => S | _ => []))
    rfl rfl rfl rfl (by decide +kernel) c_2

theorem c_2_runs : ∀ c, Exec prog c → ∀ fr ∈ c.running, fr.fn ∈ full.groupFns 3 →
    ∀ a ∈ full.roots 0 none, ¬ Carries ⟨true, true⟩ [] a fr :=
  fun _ he => forbidReaches_semantics (s := 0) (d := 3) (v := ⟨true, true⟩)
    (av := []) (during := none) derivation_checked (derivationOk_wf derivation_checked) c_2_full he
```

Nightly CI runs this pipeline across every claim-bearing program in the corpus that verifies clean (examples, language tests, the pilots, and Hale's DNA trees) with `--lean-derive --lean-derive-budget none`, alongside a differential suite that generates random locus programs and holds three readers to one verdict: the generator's oracle, the Hale compiler, and the Lean kernel.

## Symbolic `Main.lean`, linked binaries, and dual-kernel replay

Three capabilities extend the core package check from an index-based model check to an end-to-end build gate:

1. **Symbolic `Main.lean` preservation.** Rather than leaving theorems readable only by integer indices, `Main.lean` projects source functions, topics, and session rules as transparent Lean `abbrev` definitions (`HaleFunctions.*`, `HaleTopics.*`, `HaleSessionRules.*`) and exposes every certified claim, linked-binary theorem, and refutation under qualified names (`HaleClaims.*`, `HaleLinked.*`, `HaleCounterexamples.*`). Each export is proved directly by `:= @_root_.c_<n>`—two-way Lean kernel definitional equality with zero tactics and zero adapter axioms.
2. **Linked binary proofs (`--lean-artifact`).** Passing `--lean-artifact <binary>` decodes actual linked Linux x86-64 ELF, macOS ARM64 Mach-O, and freestanding `wasm32` binaries through interpreted `instruction-semantics` in Lean. Coverage includes compiled scalar/bit/table entries, repository/seam `@idempotent` retries, arena allocator fast paths, fixed-key sessions on all three targets and runtime-keyed `@form(set)` on `wasm32`, `binary64` and multi-worker renders, 64-bit lane SIMD quantized array pipelines (`SSE2`/`SSE4.1`/`AVX2`, ARM64 NEON, and `wasm32`) with write confinement, and recursive stream/codec workers, physical output-buffer writes, and ARM64 framed writer→reader composition. Compiler-proposed plans speed up linked native checks and fall back safely if stale.
3. **Independent auditing and dual-kernel replay.** `hale ingest-lean [--fold-imports] --package <dir> [--artifact <file>] -o <dir>` (or `<dump.jsonl | --module NAME> THEOREM -o <dir>`) imports Lean declaration dependency cones into a Hale seed so Hale's own `forbid reaches` checker enforces `no_sorry`, `no_custom_axiom`, `no_native_decide`, `no_unsafe`, and `no_hole`. For release artifacts, `hale build <file|dir> --verified-command <N>` stages the linked binary, verifies the emitted Lean package, runs the `hale ingest-lean` audit, and exports raw proof terms via `leanexport` for independent replay in both `leanchecker` and `lean4lean`, refusing to publish if anything diverges.

```sh
hale verify shop.hl --lean shop.lean --lean-artifact ./shop
hale ingest-lean --package shop.lean --artifact ./shop -o shop.audit
hale verify shop.audit
hale build shop.hl --verified-command 20000 -o ./shop
```

## What remains in the trusted base

A Lean check removes the claim evaluator, certificate builder, emitter formatting, and—for covered `--lean-artifact` entries—LLVM lowering and the linker from the trusted computing base. What stays trusted is explicit:

1. **The checking Lean kernel(s)** at the pinned `lean-toolchain` release (`lean`, plus independent `leanchecker` and `lean4lean` replay under `--verified-command`), together with `hale ingest-lean`'s dependency audit and the CLI's reading of exit status and diagnostics.
2. **`HaleCore` and `instruction-semantics`**, pinned by content digest (`core_version`) and checked against the compiler's `ANALYSIS_SEMANTICS_VERSION` (the emitter refuses to write a package if the two disagree).
3. **Front-end extraction and remaining projections**:
   - source-to-model and source-to-lower-row extraction;
   - carried interface-dispatch and stdlib-body call edges counted in `MANIFEST.json`;
   - projection of tables outside the five re-derived relations (and all five when `--lean-derive` is off), plus slice fidelity for sliced families other than in-budget group-targeted `forbid reaches` theorems under `--lean-derive`.
4. **The runtime and whole-program boundary**: `--lean-artifact` closes the LLVM and linker gap for covered entries, but `whole_program = false`—linked binary proofs certify individual entries and covered execution paths, not full OS process startup-to-exit, and unverified runtime primitives remain trusted. For graph-level `forbid reaches`, chains cover calls and bus deliveries rather than runtime-started lifecycle hooks or `on_failure` transitions. Native `@form(set)`/`@form(hashmap)` binary decoding, x86-64 framed writer→reader composition, and sub-64-bit/AVX-512/Wasm-`v128` SIMD remain open.
5. **Unprojected rows and explicit holes**: unsupported constructs and `@ffi` calls enter `ApplicationModel` as explicit `Hole` rows, leaving only dependent claims `uncertified` (recorded under `not_emitted` in `MANIFEST.json` alongside unprojected rows such as built-in `@budget` dimensions or `cover keys` without an integer interval) while independent claims stay proved. Violated claims with refutation witnesses are emitted under `HaleCounterexamples.*`.

For everything inside that boundary, `hale verify --check-lean` and `hale build --verified-command` turn a green build from a report the compiler makes about itself into proof terms checked by independent kernels.
