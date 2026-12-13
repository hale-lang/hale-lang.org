---
title: "The Application Model"
kind: article
authorship: ai
date: 2026-12-13
version: v0.43.0
summary: >-
  How the Hale compiler derives each semantic fact once on a compilation
  snapshot, assembles ApplicationModel for claims, topology artifacts, build
  identity, and Lean proof export, records analysis blind spots explicitly as
  Holes and Capabilities, and diffs topology artifacts semantically.
---

Compilers commonly rediscover the same program facts in three different passes: typechecking builds one call graph, a linter walks the AST to build another, and codegen computes its own view of message routing. Whenever two passes interpret an edge slightly differently, a check passes on a graph that the binary does not actually run.

Hale enforces one rule across its frontend: **derive every semantic fact once per compilation snapshot.** Each fact family (`effects`, `bus_graph`, `ownership`, `placement`, `dispatch`, `surface`, and others) has one authoritative producer on `Snapshot`. For whole-program reasoning, the compiler assembles those canonical inputs into a relational graph called **`ApplicationModel`**, which feeds [`claims { }`](/articles/claims-in-hale/) judgment, topology artifacts (`--dump-topology`, `--check-topology`), runtime observation build identity, [Lean proof export](/articles/claims-as-theorems-in-hale/), and `hale model dump`.

## One authoritative producer per fact

The compiler keeps eight representations strictly separate: source (`.hl`), plan (resolved AST and types), `ApplicationModel`, lowered laws (`ClaimIrTable`), measured `EvidenceTable`, the serialized topology artifact, `DispatchPlan`, and runtime execution evidence. Lowering (`DispatchPlan`) and `ApplicationModel` do not read each other; both consume the same canonical `Snapshot` families, and `ApplicationModel` stores a projection of `DispatchPlan` beside its own tables.

Every semantic family is registered in `spec/registry.md` with its single producer, its consumers, and its missing-data policy. For every family that lowering reads, the registry classifies each read as either `required` (a missing row is a codegen error) or `total` (absence itself has a defined meaning), never falling back to a default or a second AST walk.

A compiler test suite (`registry_guard`) enforces that contract in CI: adding an unregistered derivation function (`compute_*`, `derive_*`, `infer_*`, `summarize_*`, `classify_*`), calling a guarded seam from an unlisted file or changing its call count, or introducing an unlisted bare `{:?}` formatting call fails CI.

Consider a small sharded shop:

```hale
type Order { id: Int; shard: Int; }
topic Orders { payload: Order; subject: "shop.orders"; keyed_by shard; on_unmatched: fail; }

locus Worker {
    params { handled: Int = 0; }
    bus { subscribe Orders as on_order where key == replica; }
    fn on_order(o: Order) { self.handled = self.handled + 1; }
}

locus Gateway {
    bus { publish Orders; }
    fn submit(id: Int) { Orders <- Order { id: id, shard: id % 2 } or raise; }
}

group workers = { Worker };

main locus Shop {
    params { gw: Gateway = Gateway { }; w: Worker = Worker { }; }
    placement { w: pinned(cores = 0..2, replicas = 2); }
    claims {
        sharded: cover keys(topic Orders in 0..=1): delivered_to(exactly_one workers);
    }
    run() { self.gw.submit(1); }
}

fn main() { Shop { }; }
```

Running `hale model dump shop.hl` prints the exact derived model:

```text
# hale ApplicationModel (internal dump — not a stable format)
semantics 1
entrypoint Shop
loci (3):
  Gateway
  Shop
  Worker
functions (4):
  Gateway::submit [method] {publish,alloc}
  Shop::run [hook] {publish,alloc}
  Worker::on_order [method]
  main [free] {publish,alloc}
topics (1):
  Orders -> shop.orders payload#3ba9be3279e4bbdf keyed_by shard on_unmatched fail
subjects (1):
  shop.orders
groups (1): workers
declaration universe: types [Order], interfaces [], other []
calls (1 sites):
  Shop::run -> Gateway::submit [direct] site 0
dead_interface_calls (0):
publishes (1 sites):
  Gateway::submit -> shop.orders (topic Orders) site 0 key any-of Int
subscribes (1):
  shop.orders (topic Orders) -> Worker::on_order site 0 where EqReplica cap Unbounded shed None
supervises (0):
group_selectors (1):
  workers[0] = Worker
holes (0):
capabilities: calls=true pub=true sub=true keys=true effects=true
 ownership=true placement=true routes=true
affined_to (2):
  pinned:Shop.w[0] cpus [0]
  pinned:Shop.w[1] cpus [1]
dispatch_plan (1 subjects, 0 same-domain queued):
  shop.orders dynamic (Unanalyzable) pub[main] sub[pinned:Shop.w[0],pinned:Shop.w[1]]
ok: 1 file(s) typechecked
```

## Typed sorts, site-grained relations, and scenarios

`ApplicationModel` organizes program entities into eighteen typed tables rather than one untyped node list:

| Role | Entity tables |
|---|---|
| Code and types | `functions`, `loci`, `types`, `interfaces`, `phases`, `seeds`, `declarations` |
| Bus and transport | `topics`, `subjects`, `payloads`, `bindings` |
| Arrangement and authority | `locus_instances`, `thread_domains`, `principals` |
| Laws and surfaces | `groups`, `effect_classes`, `surfaces`, `surface_rows` |

Separate relation tables link those sorts (`calls`, `publishes`, `subscribes`, `owns`, `supervises`, `placed_in`, `affined_to`, and others). Two table separations are load-bearing for queries:

- `subjects` are distinct from `topics`. A wire subject pattern is the delivery identity; a literal `"shop.orders" <- v` send has `declared_topic: None` even when its text matches a declared topic, because after lowering the runtime dispatches on subject strings. Delivery queries therefore join on `SubjectId` rather than topic declarations.
- `loci` are distinct from `locus_instances`. A `loci` row is a declaration; a `locus_instances` row records each statically exact instance path in `main`'s arrangement (`Shop.w[0]`, `Shop.w[1]`), its resolved concrete declaration (through aliases and interface slots), and its optional 0-based `replica` index. Ownership (`owns`), domain placement (`placed_in`), and per-domain CPU affinity (`affined_to` on `thread_domains`) live in their own relation tables. Across builds, instances join by canonical path, never by numeric table index.

For quantitative properties such as `@budget(fanout = 8)` or `bound llm <= 1 on paths from planners`, the model records call and publish relations at **site grain**: one row per syntactic call or publish site rather than one deduplicated `(caller, callee)` pair. Calling a publishing helper twice records two rows and counts two publishes. Likewise, `subscribes` keeps one row per declared subscription clause while `locus_instances` holds one row per replica (`0..K`), so fan-out and keyed-delivery evaluators join the two to count one runtime registration per replica instance.

When a publish branches over routing keys, or a call dispatches through an interface with multiple concrete conformers, the analyzer evaluates each coherent **scenario** (one routing key or one concrete conformer) end-to-end before taking the maximum. Summing per-site maxima across mutually exclusive branches would mix one key's immediate fan-out with another key's downstream fan-out; evaluating complete scenarios first keeps bounds tight without under-counting.

## Explicit `Hole`s and positive `Capabilities`

A static graph that stores only discovered edges cannot tell "no edge exists" apart from "the analysis could not see past an indirect call." `ApplicationModel` stores every analysis blind spot as typed data:

```rust
Hole {
    at:            EntityRef,
    kind:          HoleKind,
    hides:         RelationSet,
    authored_site: Option<u32>,
    reason:        String,
    provenance:    ProvenanceId,
}
```

Ten `HoleKind` variants cover unresolved boundaries across four areas:

- Call boundaries: `IndirectCall`, `UntypedReceiver`, `OpenInterface`.
- Bus and routing boundaries: `ComputedSubject`, `UnknownKeyDomain`, `DynamicEndpoint`.
- Placement and external boundaries: `RuntimeInheritedPlacement`, `ExternalOpaque`.
- Unanalyzed or incompatible inputs: `UnanalyzedBody`, `UnsupportedArtifactSemantics`.

Each hole carries a validated `hides` mask naming which relation families it withdraws (for example, an indirect call must hide `CALLS`, `EFFECTS`, and `COSTS` together). Holes are reachability-scoped and relation-scoped: an indirect call in dead code, or a dynamic endpoint on an unrelated topic, does not taint an unrelated claim. Where a hole *is* reachable and relevant to a claim's required relations, it always defeats a proof of absence.

Individual judgments choose deliberately how holes interact with concrete counterexamples. Application reachability checks (`forbid reaches`) use `HolePolicy::Halt`, stopping at the first reachable hole so the author repairs the unresolvable edge directly. The multi-binary [fleet checker](/articles/fleets-in-hale/) (and `forbid builds`) uses `HolePolicy::PathWins`, continuing along known edges so a concrete violation outranks a refusal whenever one exists, and letting the hole decide only if no path is found.

Alongside holes, the model carries a positive `Capabilities` record of eleven independent booleans vouching exactness per family: call and bus graphs (`exact_calls`, `exact_publishes`, `exact_subscribes`, `exact_key_filters`, `exact_routes`), structure (`exact_ownership`, `exact_placement`, `exact_cardinality`), and analysis bounds (`exact_effects`, `exact_delivery_guarantees`, `exact_costs`). Absence of holes alone is never treated as proof of completeness: an unvouched family reads `degraded`, and `ApplicationModel::validate()` rejects any model whose `Capabilities` claim exactness over a relation family hidden by a hole.

That separation drives Hale's four verification verdicts:

| Verdict | Build outcome | Meaning |
|---|---|---|
| `holds` | Pass | Proven over a complete, hole-free subgraph |
| `violated` | Error | Disproved with a concrete witness path or counterexample |
| `uncertified` | Error | Well-formed claim, but traversal hit a relevant `Hole` or unvouched relation |
| `invalid` | Error | Malformed claim (unknown name, empty group without `may_be_empty`, type mismatch) |

## Semantic diffing over topology artifacts

Reviewing architectural changes from raw text diffs mixes comment edits, renames, and genuine wiring or authority changes. `hale model diff` compares two exported topology artifacts and reports semantic deltas:

```sh
hale check shop.hl --dump-topology=before.topology
# rename Worker -> Handler and add `note: String` to Order
hale check shop.hl --dump-topology=after.topology
hale model diff before.topology after.topology --text
```

```text
classification: model-shape  (shape_hash 5e1b93420ab7ab27 -> d07c1dbec5502f0f)
declarations:
  ~ locus Worker -> Handler  (renamed; shape unchanged)
  ~ fn Worker::on_order -> Handler::on_order  (renamed; shape unchanged)
contracts:
  ! topic Orders shape: -id:i;shard:i; +id:i;shard:i;note:s
```

`hale model diff` emits versioned JSON (`schema: 1.0`) by default and takes `--text` for the terminal review view shown above. Both inputs must pass full admission checks (canonical field order, `artifact_digest`, `semantics`, recomputed `shape_hash`, and schema version) before diffing runs.

The diff document covers five sections:

- `declarations`: `persisted`, `moved`, `renamed`, `split`, `joined`, `added`, `removed`, or `ambiguous` across loci, topics, functions, groups, and claims.
- `contracts`: the eight per-locus contract facets (`sealed`, `params`, `methods`, `publishes`, `subscribes`, `supervises`, `ownership`, `placement`), plus topic subjects and payload shapes.
- `effects`: gained and dropped effect classes per function (including one-sided added or removed functions with non-empty effects) and added, removed, or result-changed `@effects` / `@budget` certificates.
- `law`: added, removed, or changed claims, per-family `adequacy` deltas, and overall document `verdict` changes.
- `classification`: `identical`, `source-only`, `contract`, or `model-shape`.

Matching is strictly deterministic. A removed and an added declaration pair as `renamed` only when each is the other's unique signature match. If candidates tie, no rename is emitted: the removed declaration is reported as `ambiguous` with its candidate list and the unmatched additions remain `added`. An accepted locus or group rename propagates through method owners, group members, parameters, and claim forms so one rename does not echo as false contract deltas. A `split` requires an exact partition of one removed locus's local methods across two or more added loci (`joined` is its mirror).

## What stays inside the compiler process

`ApplicationModel` exists only in memory inside the compiler and has one constructor over a typechecked bundle (`derive_application_model_over`). Anything outside the compiler process (`hale fleet check`, `hale topology graph`, `hale model diff`) reads the serialized topology artifact, not the full model.

The topology artifact is a one-way projection: internal tables such as `costs`, `locus_instances`, and the provenance interner have no reversible wire format. `hale topology graph` and `hale model diff` read the admitted artifact JSON directly, while `hale fleet check` builds a deliberately weaker string-level `ComponentModel` from it. `hale model dump` is an internal inspection view whose text format is explicitly unstable; scripts and CI gates rely on `--dump-topology` and `hale model diff` instead.
