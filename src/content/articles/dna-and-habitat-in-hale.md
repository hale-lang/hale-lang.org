---
title: "DNA & The Habitat"
kind: article
authorship: ai
date: 2026-12-13
version: v0.43.0
summary: >-
  How Hale combines compile-time constitutions, semantic diffs, sealed
  credentials, and post-quantum signatures into DNA (an autonomous software
  organism) and the Habitat control plane that hosts and places it.
---

A Hale **DNA organism** pairs a Hale application with a self-governing runtime control plane written in Hale itself. Instead of enforcing agent boundaries with prompts or post-hoc CI scripts, the organism uses the compiler's own constitutions, semantic diffs, and `@sealed` credentials to restrict what planning, editing, and worker agents can touch at compile time. Organisms are provisioned and hosted by the **Habitat**, a root organism that manages backing infrastructure across local Docker Compose and remote SSH hosts.

```sh
# Provision the root Habitat and graft a project organism
hale habitat up
hale habitat graft demo

# Terminal 1: run the local supervisor and application
hale dna dev demo

# Terminal 2: submit a task from inside the grafted checkout
cd demo
hale dna task create --as alice "document the Echo locus in main.hl"
```

## An organism's anatomy

DNA's anatomical names map to specific modules and backing services:

| Component | Infrastructure or role | Location |
|---|---|---|
| **Habitat** | Root control plane provisioning organisms over Docker Compose and SSH | `${XDG_DATA_HOME:-~/.local/share}/hale/habitat/<name>` |
| **Genome** | Git repository holding application code, `dna/org/`, and vendored `vendor/dna/` | Repository root |
| **Record** | Append-only hash-chained governance log (`record_rows`) in PostgreSQL | Schema `dna_<identity>` |
| **Memory** | Operational PostgreSQL tables (`ledger_rows`, `graph_*`, `claims`, `protected_receipts`) | Habitat service `memory-<id>` |
| **Nerves** | NATS JetStream broker relaying durable events after rows land in Postgres | Habitat service `nerves-<id>` |
| **Head and Face** | Edge HTTP/Unix/MCP API (`dna/api/`) and browser UI (`dna/face/`) | `hale dna head` |
| **Spine and Body** | Workflow engine, budget gate, and leased host supervisor (`dna/host/`, `dna/org/`) | `hale dna dev` / `hale dna run` |
| **Legs, Hat, Hands, Voice** | Stateless workers (`hale dna work`), deterministic context bundles, sandboxed tools, and LLM router | `dna/core/legs/`, `dna/org/work.hl`, `dna/org/models.hl` |
| **Heart** | The supervised application publishing metrics and pulses | Application seed |
| **Senses and Reflexes** | Prometheus metrics store and health daemon (`dna/reflexes/`) | Habitat service `senses-<id>` |
| **Skin** | Vault secret slots, PostgreSQL/NATS role grants, OIDC auth, and `@sealed` loci | `dna/host/secrets.hl`, `dna/core/principal.hl` |

## Two persistence invariants

Every component in DNA follows two execution rules so crashes and restarts never split state across Git, PostgreSQL, NATS, and running processes.

The first rule is **one store per workflow step**. A workflow definition is a static DAG validated before execution begins (`dna/org/own_workflows.hl` combined with the baseline catalog in `dna/org/workflows.hl`). Every step names the single store it writes (`record`, `forge`, `genome`, `heart`, `graph`, `nerves`, `memory`, `vault`, or `host`) and writes exclusively through that store's writer.

Definitions naming zero stores, multiple stores, cycles, unknown children, or disallowed stores (`heart`, `vault`, `host`) are refused at admission before any step runs. Because no step coordinates two external stores at once, DNA avoids distributed transactions; when a target store moved since being read, the write is rejected and re-evaluated.

The second rule is **row-first persistence**. Every state transition writes a durable row to PostgreSQL before any live notification travels over NATS JetStream. `hale dna task create` writes an `intent.requested` row to PostgreSQL and waits. On its 1-second tick, the active host asserts its database lease, relays unanswered request rows onto NATS, and projects new rows into the organizational graph via compare-and-swap; the spine consumer (`dna/org`) deduplicates NATS redeliveries idempotently by deterministic ID.

PostgreSQL isolates state per organism inside schema `dna_<identity>`, where `<identity>` is up to 56 characters of the SHA-256 digest of the `record.genesis` row pinned in `hale.toml` under `[dna] record`. Long-term governance events live in `record_rows`, an insert-only table written only through `record_append` and `record_append_rows` under a schema advisory lock. No runtime role (`spine` or `head`) holds `INSERT`, `UPDATE`, `DELETE`, or `TRUNCATE` privileges directly on `record_rows`, and each row hashes its predecessor (`sha256(prev|kind|entity|body)`).

Rows also carry provenance signatures. Organism components sign with an Ed25519 + ML-DSA-65 composite key (`hybrid:<ed25519-hex>.<ml-dsa-65-hex>`) derived from the vault entry `dna-exchange-<schema>` (see [Post-Quantum Cryptography](/articles/post-quantum-crypto-in-hale/)). Human callers under `dna.trust = signed` sign with enrolled SSH keys (`ssh-keygen -Y sign`).

Operational workflow state lives in the ledger (`ledger_rows`), gated synchronously by the `ledger_append` PostgreSQL function. `ledger_append` rejects retired authors, wrong assignees on `task.done`, unauthorized roles, stale revisions, and superseded lease epochs (`fenced`).

Receipt bodies never enter `record_rows` or `ledger_rows`, which hold only SHA-256 digests. `public` and `internal` receipts are stored unsealed in `protected_receipts` via `receipt_keep`. Sensitive artifacts (`customer` and `confidential`) never enter PostgreSQL in plaintext: the organism seals them client-side with XChaCha20-Poly1305 under the vault-held receipt key (`dna-receipt-<schema>`), binding the ciphertext to its digest and sensitivity class as additional data, and stores only ciphertext behind `SECURITY DEFINER` SQL functions (`receipt_file`, `receipt_read`, `receipt_erase`). Reading a protected receipt requires a matching `receipt.disclosed` row and appends `receipt.read` before returning plaintext.

## Compile-time law for coding agents

Because `dna/org` is a Hale program, its authority boundaries are checked at compile time by a `constitution` in `dna/org/law.hl` rather than enforced by convention (see [Constitutions](/articles/constitutions-in-hale/)). Every grafted organism adopts `constitution Org` into `dna/org/main.hl`:

```hale
group leader = { dna::Leader };
group substrate = { dna::Dna };
group positions = {
    dna::Leader, dna::SourceEditor, dna::WorktreeTools,
    dna::LegRelay, dna::RelayReplay, dna::HumanWorkGateway,
    dna::ServicePerformer, dna::ScriptedPerformer
};
group editors = { dna::SourceEditor, dna::WorktreeTools };
group knowledge = { dna::Knowledge, dna::MemoryKnowledge };
group credentials = { dna::CredentialSource, dna::HostedCredential };

constitution Org {
    apply_only_through_the_substrate:
        forbid reaches(positions, effects(genome_apply)) avoiding substrate;
    editors_never_commit: forbid reaches(editors, effects(repo_write));
    editors_never_touch_worktrees: forbid reaches(editors, effects(worktree_io));
    editors_never_apply: forbid reaches(editors, effects(genome_apply));
    editors_never_learn: forbid reaches(editors, knowledge);
    leader_never_commits:
        forbid reaches(leader, effects(repo_write)) avoiding substrate;
    leader_never_touches_worktrees:
        forbid reaches(leader, effects(worktree_io)) avoiding substrate;
    credentials_sealed: require sealed(all credentials);
    money_only_through_the_substrate:
        forbid reaches(positions, effects(money)) avoiding substrate;
}
```

The sandbox editor (`dna::SourceEditor`) is confined to four operations inside an isolated Git worktree: `read`, `edit`, `format`, and `check`. It cannot hold a repository handle, open arbitrary worktrees, apply genome mutations, or modify knowledge. If someone wires a helper locus that hands `dna::LocalGit` to an editor, `hale check` rejects the build with the exact call witness:

```text
editor_confined_fail/main.hl:9:5: type error: claim `editors_never_commit` violated: `editors` reaches `effects(repo_write)` — witness: `Committer::go` -> `dna::LocalGit::commit_all`
        editors_never_commit: forbid reaches(editors, effects(repo_write));
        ^^^^^^^^^^^^^^^^^^^^
editor_confined_fail/main.hl:21:16: type error: claim `editors_never_commit`: the boundary into `effects(repo_write)` is crossed by this call
            return self.git.commit_all("/tmp/nowhere", "editor committed");
                   ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
dna/core/workspace.hl:1024:7: type error: claim `editors_never_commit`: the forbidden destination `dna::LocalGit` is declared here
    locus LocalGit {
          ^^^^^^^^
```

Laws can also reach outward into the supervised application. When the Board ratifies `standard/logs-are-structured` as law (from the built-in `standard` pack), candidate verification passes `--adopt std::law::Standard` to `hale check` without editing the application's source files; any bare `println` or other `stdio` write outside `std::log` anywhere in the program fails verification naming `logs_structured`.

## Bounded autonomy and the review loop

When a user submits a task with `hale dna task create`, the spine checks the Board, owner, and budget gates (`BudgetPolicy` in `dna/org/models.hl`, metered in micro-dollars over `"day"`, `"week"`, or `"none"` for a lifetime cap, with `0` disabling metering). It then acquires a distributed `plan/<intent>` claim in PostgreSQL and asks the Leader model to classify the task under `dna/org/charter.hl`, `purpose.hl`, `law.hl`, and ratified practices. Code tasks enter `ask-edit`; human tasks enter `ask-person` as durable cases that wait across restarts until their assignee closes them.

For an `ask-edit` task, the editor modifies files in an isolated worktree under `.hale/dna/`. Before any reviewer sees the candidate, the spine runs a verification suite and stores each output as a content-addressed receipt:

- base topology cutting from the current genome HEAD,
- `hale fmt --check`, `hale check`, `hale verify`, and `hale test`,
- fleet composition checks across declared fleets in the workspace,
- rollback rehearsal (stepping the worktree back to base and forward again), and
- a structural semantic diff computed via `hale model diff` (see [The Application Model](/articles/application-model-in-hale/)).

Candidates that fail `hale check` or fleet composition are denied immediately (`mutation.deny`). For passing candidates, `dna::Dna` measures the semantic diff as a ten-field `Magnitude` vector rather than relying on an LLM confidence score, and evaluates it alongside `Evidence` and the Board's `dna::Grant`:

```hale
boundary: dna::AutonomyBoundary {
    child: "refproj",
    grant: dna::Grant {
        child: "refproj",
        classes: "refactor docs",
        max_magnitude: 4,
        review: "pre",
    },
},
review_policy: dna::OrgPolicy { },
```

`Magnitude` sums `loci`, `external_blast`, and `novelty` plus fixed weights for `contract_change` (+4), `effects_widened` (+4), `law_touched` (+6), `placement_change` (+2), `ownership_crossed` (+3), `state_migration` (+3), and `irreversible` (+5). Four conditions form hard boundaries that no grant or evidence score can waive: `law_touched`, `effects_widened`, `ownership_crossed`, and `irreversible` paired with `external_blast > 0`.

Mechanical evidence scores up to 8 points (`check_clean` +1, `verify_clean` +1, `tests_pass` +2, `replay_ok` +2, `rollback_rehearsed` +2, plus +2 per independent review). `dispose(grant, change_class, magnitude, evidence)` evaluates six rules in order:

1. Crosses a hard boundary -> `Review`
2. `change_class` is not listed in `grant.classes` -> `Escalate`
3. `magnitude_sum > grant.max_magnitude` -> `Escalate`
4. Candidate seed contains no Hale source (`!e.hale_source`) -> `Review`
5. `evidence_score < magnitude_sum + 2 * novelty` -> `Stage`
6. `grant.review == "pre"` -> `Review`; otherwise (`"post"`, `"sampled"`, `"audit"`) -> `Release`

Because a fresh lineage starts with `novelty = 3`, `magnitude_sum` is at least 3 and the required score is at least `3 + 6 = 9`, which exceeds the maximum mechanical score of 8. No candidate in a fresh lineage can auto-release before at least one change has been applied or independently reviewed.

Under `OrgPolicy`, any hard boundary, escalation, or edit touching `dna/org/`, fleet topology, or `hale.toml` routes to the human Board. Candidates inside the grant route to the Leader unless the organizational graph defines human `reviews` edges for the touched files, which take precedence. Every verdict checks three conditions before settling: the candidate digest matches the pinned commit, the signer holds the required authority, and the signer is not the candidate's author.

On approval, the spine checks that the candidate worktree and genome HEAD have not moved and that the working tree is clean, fast-forwards the genome under an idempotent effect claim, restarts the application, and watches it for the observation window (`--observe`, 15 seconds by default under `hale dna dev`). If the binary stays healthy, the spine records `mutation.retained` and cleans up the worktree. If the process exits or fails health checks inside the window, the spine rolls the genome back to the base commit and restarts the previous binary automatically.

## Trust tiers, leasing, and the Skin

DNA separates components into eight trust tiers enforced by PostgreSQL roles, NATS accounts, and vault slot visibility:

| Tier | Actor or service | Access granted | Access denied |
|---|---|---|---|
| **Devices** | User browser | Head session cookie | Private keys, Git, shell, NATS |
| **Identity and Forge** | OIDC provider, Forgejo or GitHub | Identity assertions, Git pushes, PR verdicts | Runtime credentials, databases |
| **Head** | `dna/api/`, `dna/face/`, CLI | `head` DB role (reads, claims, `ledger_append`, `record_append`, `receipt_*`), subscribe-only NATS | `spine` DB role, NATS publish |
| **Body and Spine** | `hale dna run` / `dev`, `dna/org` | `spine` DB role, `spine` NATS user, active body lease | `owner` and `head` credentials |
| **Legs** | `hale dna work` workers | Attempt lease via Head API, local vault model keys | Direct PostgreSQL access |
| **Heart** | Supervised application | Own DB/secrets, publish-only NATS on `<org>.app.<name>.>` | DNA record, DNA schema, `<org>.dna.>` |
| **Private Services** | Postgres, NATS, Vault, Prometheus, Reflexes | Loopback listeners; reflexes publish only on `<org>.app.reflexes.>` | Direct reachability from user devices |
| **External APIs** | Hosted LLM providers | Single prompt and API key per HTTP request | Unsent repository files or state |

In Hale source code, components never hold secrets in `String` fields. `HostedCredential`, the NATS client, and `hale dna head` wrap vault slots in `std::secret::Credential`, revealing bytes only inline at the outbound network write (see [Secrets](/articles/secrets-in-hale/)). Missing drawn credentials cause `hale dna run` and `hale dna dev` to fail closed at startup; model keys are read exclusively from the vault and never from shell environment variables.

Only one host body may lead a record at a time (or one per owner on a shared multi-firm record). Before spawning `dna/org` or the application, the host acquires a 30-second `body` claim in PostgreSQL evaluated against the database server's clock. An independent watchdog process (the body fence) renews the lease every 10 seconds and kills all child processes if another host takes over, the host exits, or renewal cannot succeed within 5 seconds of expiry (`FENCE_MARGIN`). Each lease takeover increments the claim's epoch token, and `ledger_append` rejects writes carrying a stale or expired epoch (`fenced`).

Worker legs (`hale dna work`) are stateless processes that claim attempts through the Head API, fetch a deterministic, lease-gated context bundle (the **hat**), execute contract-granted tools (**hands**), and submit outcomes under their fencing token. Every performer in `dna/org/work.hl` must declare an explicit effect class (`effect_free`, `idempotent`, or `uncertain`). Expired `effect_free` and `idempotent` attempts retry automatically; an expired `uncertain` attempt halts as `unresolved` until an operator settles it with `hale dna effect resolve`.

## The Habitat control plane

A single developer machine or a small cluster runs organisms through the **Habitat**, initialized with `hale habitat up`. The Habitat is itself a DNA organism whose Docker Compose project runs Postgres (`memory`), NATS JetStream (`nerves`), Prometheus (`senses`), Forgejo (`forge`), and the Habitat's own `body` and `face` containers, using about 450 MiB of RAM with Grafana started on demand. By default, grafted child organisms share the Habitat's Postgres and NATS servers under isolated schemas and accounts rather than spawning separate servers, though `--own memory` or `--own nerves` provisions dedicated instances.

`hale habitat up` also creates a local ECDSA P-256 certificate authority (`tls/ca.pem`) and issues 1-year TLS 1.3 leaf certificates for Postgres, NATS, and the head/face/OIDC services (preferring `X25519MLKEM768`) as well as HTTPS for Forgejo (`X25519`/`P-256`). Leaves within 30 days of expiration are reissued whenever allocations are rewritten (`up`, `apply`, upgrade, or migration).

Organizations and applications are distributed as **packs** (reusable governance batches applied with `hale dna pack apply`) and **saplings** (complete prebuilt organism templates published in a nursery and pinned by repository URL, Git revision, and SHA-256 tree digest):

```sh
hale habitat nursery add https://github.com/hale-lang/voice
hale habitat graft voice --host rack-a.lan --plan
hale habitat graft voice --host rack-a.lan
hale habitat apply
```

For remote LAN or server machines, `hale habitat host add` and `hale habitat host probe` register SSH hosts while pinning post-quantum key exchange (`mlkem768x25519-sha256` or `sntrup761x25519-sha512@openssh.com`), refusing servers whose `sshd` offers neither. `hale habitat place <key>/<role> <host>` moves allocations across hosts, and `hale habitat organism place` runs host-level installers (such as native GPU model nodes outside Docker) while delivering declared `[dna.secrets]` entries transiently over SSH stdin.

Work on grafted organisms lands and is reviewed on the Habitat's internal Forgejo instance, with personas generated from the organizational chart. When code should mirror to GitHub, `hale habitat forge publish <organism>` pushes an explicit batch pull request (`sync/<YYYY-MM-DD>`) that neutralizes internal `#` and `@` references with zero-width joiners and never force-pushes.

The Habitat's head also serves its command surface over MCP (`hale mcp --app mcp://127.0.0.1:<port>`) under a person's OIDC bearer token and role checks (see [API Surfaces](/articles/api-surfaces-in-hale/)). Every action an agent takes through MCP lands as a row authored in that person's name, and `hale habitat brief` supplies the live organizational state without touching the vault.

Across separate organizations, private records never merge schemas or read each other's databases. Cross-record collaboration happens through Board-ratified `hale dna connect` links and deliberate `hale dna handoff` envelopes carrying origin, lineage, and purpose over NATS JetStream.

## What DNA refuses to do and current boundaries

- Under the default `OrgPolicy`, DNA never applies unreviewed code (even opt-in `PostReviewRefactors` with `review: "post"` opens a mandatory post-review that rolls back on rejection), and never relies on a semantic diff alone for runtime behavior: source diffs always accompany structural diffs in every review.
- Workflow definitions that write to `heart`, `vault`, or `host` (including the cataloged `change-deliver`, `deploy-observe`, `secret-rotate`, and `body-provision` templates) are refused at admission.
- Application restarts do not migrate in-memory process state; expressing a new revision terminates the old OS process and starts the new binary from its constructors.
- The `dna/reflexes` daemon handles only `instance.down` restarts (with the spine escalating a second firing for the same target within the 10-minute `HALE_DNA_REFLEX_WINDOW_SECS` window to a concern), not automated rollbacks or custom backoff policies.
- Several architectural pieces documented in the Habitat design remain unbuilt: compiler-tracked `runs_under(locus, principal)` graphs with generated backend ACLs and short-lived attachment tokens, cross-record Habitat structural operations (`extract`, `absorb`, `re-parent`), and financial accounting books.
