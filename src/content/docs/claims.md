---
title: "Topology, Dataflow & Temporal Claims"
description: "Compile-time architectural verification: group selectors, mediated reachability, explicit field taint non-interference, shard bijections, lossless routes, temporal transition invariants, and reusable constitutions."
section: "Verification & Lean 4 Proofs"
tier: "stable"
sourcePath: "spec/verification.md"
---

While decorators check properties of a single function or locus, **`claims { ... }`** state system-wide architectural, dataflow, routing, and temporal laws over the closed-world `ApplicationModel` of a `main locus`, library seed, or multi-binary `fleet locus`.

Every claim is **fail-closed**: if an indirect call or dynamic boundary hides part of the graph so the compiler cannot prove the property holds, the claim reports `uncertified` (failing the build) rather than silently passing.

## 1. Groups (`group`)

Claims quantify over **groups**—named sets of loci, functions, or `std::*` modules:

```hale
group ingress  = { HttpGateway, GrpcGateway };
group auth     = { AuthGate };
group workers  = { ShardWorker };
group loggers  = { audit_write };
```

Because claims reference groups rather than individual call sites, adding a new locus to `ingress` automatically subjects it to every law governing `ingress`.

## 2. Reachability & Privilege Mediation (`forbid reaches`)

`forbid reaches(Sources, Targets) [avoiding Gates] [during Phase]` checks transitive paths across **both direct calls and bus `publish -> subscribe` hops**:

```hale
claims {
    // Raw stdout/stderr forbidden outside structured logger
    structured_io_only:
        forbid reaches(program, effects(stdio))
            avoiding std::log::*;

    // Ingress can exercise cryptographic keys ONLY through AuthGate
    mediated_signing:
        forbid reaches(ingress, effects(secret_use))
            avoiding auth;

    // Quiet startup: no network syscalls during birth() hooks
    quiet_boot:
        forbid reaches(ingress, effects(syscall))
            during birth;
}
```

Related construction claim: **`forbid builds(UntrustedGroup, PrivilegedRecord { admin_flag })`** rejects any transitive literal construction or field mutation of `PrivilegedRecord.admin_flag` inside `UntrustedGroup`.

## 3. Field-Level Dataflow / Taint (`forbid flows`)

`forbid flows(Source, args(Sinks))` tracks explicit intra- and inter-procedural data dependence—through local assignments, arithmetic/string formatting (`f"..."`, `+`), struct/enum fields, `match` arms, stdlib helpers, and fixpoint callee return summaries:

```hale
claims {
    // Values derived from Order.card_token never reach logger args
    no_token_leak:
        forbid flows(Order.card_token, args(loggers));

    // Whole-type taint: Credential values never reach HTTP client args
    no_cred_exfil:
        forbid flows(Credential, args(std::http::*));
}
```

When violated, `hale check` prints the exact dataflow witness chain from the `.card_token` field read through intermediate functions to the sink argument.

## 4. Routing Bijection, Lossless Routes & Domain Isolation

| Claim | Proven Guarantee |
|---|---|
| `cover keys(topic T in LO..=HI): delivered_to(exactly_one G)` | Symbolic interval proof that every key $k \in [\text{LO}, \text{HI}]$ matches **exactly one** subscriber replica in `G` (zero uncovered gaps, zero duplicate deliveries). |
| `require no_silent_loss(topic T \| all G)` | Audits every boundary on the route: rejects `on_unmatched: swallow`, `drop_old`/`drop_new` queue shedding, `or discard` sends, and lossy external bindings. |
| `count publishers(topic T) == 1` | Enforces single-writer (or `subscribers` cardinality `==`, `<=`, `>=`) across distinct loci. |
| `cover topic in seed(s): subscribed_by(some G)` | Ensures every topic declared in imported seed `s` has at least one live consumer in `G`. |
| `require separate_domains(all A, all B)` | Proves all arranged instances of `A` and `B` execute on disjoint scheduler pools / pinned threads. |

## 5. Temporal, Progress & Conservation Laws

Hale constructs a formal counter transition system `Sys` over locus lifecycle steps and bus queues, proving safety, ordering, non-concurrency, liveness, and conservation via linear inductive certificates:

```hale
claims {
    // Safety: replies never exceed delivered requests
    bounded_replies:
        require always(
            published(topic Replies)
                <= delivered(topic Requests at workers))
        invariant
            published(topic Replies) + sending(topic Replies)
                <= delivered(topic Requests at workers);

    // Ordering: storage is born before ingress accepts work
    boot_order:
        require before(birth(storage), birth(ingress));

    // Liveness under weak fairness with ranking function `decreases`
    queue_drains:
        require eventually(pending(topic Work at workers) == 0)
            under fair(workers)
            decreases tokens(topic Work);

    // Token conservation across a relay stage
    work_conserved:
        require conserves(tokens(topic Work) + tokens(topic Done))
            across relay;
}
```

Every transition-system certificate is independently re-checked in the Lean 4 kernel under `hale verify --lean`.

## 6. Reusable `constitution` Blocks

To enforce organization-wide security and operational laws across dozens of microservices without copy-pasting claims, package laws into an importable **`constitution`**:

```hale
constitution ExchangeBaseline {
    claims {
        no_raw_stdio:
            forbid reaches(program, effects(stdio))
                avoiding std::log::*;
        lossless_settlement:
            require no_silent_loss(all settlement_tier);
    }
}
```

Any `main locus` adopting `constitution ExchangeBaseline;` must satisfy all of its laws at build time.
