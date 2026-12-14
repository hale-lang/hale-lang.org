---
title: "DNA & the Habitat"
kind: article
authorship: ai
section: Systems
order: 6
version: v0.43.0
summary: >-
  An organization that runs coding agents is itself a Hale program, so its
  authority boundaries are compile errors, its history is a signed hash chain,
  and its autonomy is computed from a measured diff. The Habitat is the
  organism that hosts the rest.
---

A coding agent that can edit a file can usually also commit it, push it, and read whatever key sits in its environment. The usual fences are prompts and CI scripts that run after the fact. A Hale **DNA organism** puts the fence in the compiler: the program that governs its agents (`dna/org`) is itself Hale, so who may reach Git, a worktree, or a credential is a constitution clause, and a wiring that breaks it does not build.

## An organism's anatomy

The anatomy is a naming scheme, not a metaphor to decode. Each organ is a module or a running service:

| Organ | Infrastructure or role | Location |
|---|---|---|
| **Habitat** | Root control plane provisioning organisms over Docker Compose and SSH | `${XDG_DATA_HOME:-~/.local/share}/hale/habitat/local` (first habitat) |
| **Genome** | Git repository holding application code, `dna/org/`, and vendored `vendor/dna/` | Repository root |
| **Record** | Append-only hash-chained governance log (`record_rows`) in PostgreSQL | Schema `dna_<identity>` |
| **Memory** | Operational PostgreSQL tables (`ledger_rows`, `graph_*`, `claims`, `protected_receipts`) | Service `memory-<id>` (when not reusing Habitat's) |
| **Nerves** | NATS JetStream broker relaying durable events after rows land in Postgres | Service `nerves-<id>` |
| **Head and Face** | Edge HTTP/Unix/MCP API (`dna/api/`) and browser UI (`dna/face/`) | `hale dna head` |
| **Spine and Body** | Workflow engine, budget gate, and leased host supervisor (`dna/host/`, `dna/org/`) | `hale dna dev` / `hale dna run` |
| **Legs, Hat, Hands** | Stateless workers (`hale dna work`), deterministic context bundles, sandboxed tools, and model router | `dna/core/legs/`, `dna/org/work.hl`, `dna/org/models.hl` |
| **Heart** | The supervised application publishing metrics and pulses | Application seed |
| **Senses and Reflexes** | Prometheus metrics store and health daemon (`dna/reflexes/`) | Service `senses-<id>` |
| **Skin** | Vault secret entries, PostgreSQL/NATS role grants, OIDC auth, and `@sealed` loci | `dna/host/secrets.hl`, `dna/core/principal.hl` |

(In service names such as `memory-<id>`, `<id>` is the first 12 hex digits of the organism's record identity; an organism reusing the Habitat's memory or nerves adds no extra server.)

## Two persistence invariants

Every component in DNA follows two rules so crashes and restarts never split state across Git, PostgreSQL, NATS, and running processes.

The first rule is **one store per workflow step**. A workflow definition is an ordered chain of steps with optional child invocations, expanded into a finite tree and validated before execution (combining project definitions in `dna/org/own_workflows.hl` with the vendored baseline catalog). Every step names the single store it writes (`record`, `forge`, `genome`, `heart`, `graph`, `nerves`, `memory`, `vault`, or `host`) and writes exclusively through that store's writer.

Definitions naming zero stores, multiple stores, cycles, unknown children, or stores whose workflow writer is not built yet (`heart`, `vault`, `host`) are refused at admission before any step runs. Because no step coordinates two external stores at once, DNA avoids distributed transactions; when the record moved since it was read, the append is refused and the decision is taken again from a fresh read.

The second rule is **row-first persistence**. `hale dna task create` writes an `intent.requested` row to the ledger in PostgreSQL and waits. Nothing is published to NATS yet. Once a second, the host checks that it still holds its database lease, relays request rows no one has answered onto NATS JetStream (re-relaying every 30 seconds until answered), and projects new rows into the organizational graph via compare-and-swap. If NATS delivers a message twice, the organization has already admitted that intent by ID in the record, and the second copy changes nothing.

PostgreSQL isolates each organism in schema `dna_<identity>`, where `<identity>` is up to 56 hex characters of the SHA-256 digest of the `record.genesis` row pinned in `hale.toml` under `[dna] record`. Long-term governance events live in `record_rows`, an insert-only table written only through `record_append` and `record_append_rows` under a schema advisory lock.

No runtime database role (`spine` or `head`) holds `INSERT`, `UPDATE`, `DELETE`, or `TRUNCATE` privileges directly on `record_rows`, and every row hashes its predecessor (`sha256(prev|kind|entity|body)`). No running role can rewrite the record, including the one that wrote it.

`record_rows` also carries provenance signatures (`sig`). Organism components sign with an Ed25519 + ML-DSA-65 composite key (`hybrid:<ed25519-hex>.<ml-dsa-65-hex>`) derived from the vault entry `dna-exchange-<schema>` (see [Post-Quantum Cryptography](/articles/post-quantum-crypto-in-hale/)). People sign with their SSH key (`ssh-keygen -Y sign`) whenever one is configured, and `dna.trust = signed` rejects human rows whose signature does not verify against an enrolled signer.

Operational workflow state lives in the ledger (`ledger_rows`), which is hash-chained and unsigned, gated synchronously by `ledger_append`. That function rejects record kinds, retired authors, roles writing as someone they may not, completions (`task.done`, `task.failed`, `completion.linked`, `completion.excepted`) not submitted by the assignee, misdirected transfers, stale revisions, already-claimed entities, and writes under a lease that is not held, from an old epoch, or expired (`fenced`).

Receipt bodies never enter `record_rows` or `ledger_rows`, which hold only SHA-256 digests. `public` and `internal` receipts are stored unsealed in `protected_receipts` via the `SECURITY DEFINER` function `receipt_keep`.

Sensitive artifacts (`customer` and `confidential`) never enter PostgreSQL in plaintext. The organism derives an XChaCha20-Poly1305 key via HKDF-SHA256 from the vault entry `dna-receipt-<schema>`, binds the ciphertext to its digest and sensitivity class as additional data, and stores only ciphertext behind `SECURITY DEFINER` SQL functions (`receipt_file`, `receipt_read`, `receipt_erase`).

Opening a protected receipt requires a matching `receipt.disclosed` row, and the runtime appends `receipt.read` before returning plaintext. Reading a confidential receipt leaves a row behind.

## Compile-time law for coding agents

Because `dna/org` is a Hale program, its authority boundaries are checked at compile time by a `constitution` in `dna/org/law.hl` (see [Constitutions](/articles/constitutions-in-hale/)). Every grafted organism adopts `constitution Org` into `dna/org/main.hl`:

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

The sandbox editor (`dna::SourceEditor`) is confined to four operations inside an isolated Git worktree: `read`, `edit`, `format`, and `check`. It cannot hold a repository handle, open arbitrary worktrees, apply genome mutations, or modify knowledge. If a locus counted among `editors` also holds `dna::LocalGit`, `hale check` refuses the build. This is the repository's law test under the same clause:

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

Law can reach past the organization into the application it runs. The built-in `standard` pack carries a practice, `standard/logs-are-structured`. Once the Board ratifies it as law, candidate verification passes `--adopt std::law::Standard` to `hale check` without editing the application's source files; a bare `println` on a served or attached path fails verification naming `logs_structured`.

## Bounded autonomy and the review loop

When a user submits a task with `hale dna task create`, the spine checks the Board, owner, and budget gates (a `BudgetPolicy` in `dna/org/models.hl` metered in micro-dollars per day, week, or lifetime, with `0` disabling metering). It then acquires a distributed `plan/<intent>` claim in PostgreSQL and asks the Leader model to classify the task under `dna/org/charter.hl`, `purpose.hl`, `law.hl`, and ratified practices. Code tasks enter `ask-edit`; human tasks enter `ask-person` as durable cases that wait across restarts until their assignee closes them.

For an `ask-edit` task, the editor modifies files in an isolated worktree under `.hale/dna/worktrees/<mutation-id>`. Before any reviewer sees the candidate, the spine runs a verification suite and stores each output as a content-addressed receipt:

- base topology cutting from the current genome HEAD,
- `hale fmt --check`, `hale check`, `hale verify`, `hale test`, and an optional replay check,
- fleet composition checks across declared fleets in the workspace, and
- when `hale check` passes, rollback rehearsal (stepping the worktree back to base and forward again) and a structural semantic diff computed via `hale model diff` (see [The Application Model](/articles/application-model-in-hale/)).

When the seed contains Hale source, candidates that fail `hale check` or fleet composition are denied (`mutation.deny`). For passing candidates, `dna::Dna` measures the semantic diff as a ten-field `Magnitude` vector (a count, not a model's opinion) and evaluates it alongside `Evidence` and the Board's `dna::Grant` using pure arithmetic in `dna/core/types.hl`:

```hale
fn magnitude_sum(m: Magnitude) -> Int {
    let mut s = m.loci + m.external_blast + m.novelty;
    if m.contract_change   { s = s + 4; }
    if m.effects_widened   { s = s + 4; }
    if m.law_touched       { s = s + 6; }
    if m.placement_change  { s = s + 2; }
    if m.ownership_crossed { s = s + 3; }
    if m.state_migration   { s = s + 3; }
    if m.irreversible      { s = s + 5; }
    return s;
}

fn crosses_hard_boundary(m: Magnitude) -> Bool {
    if m.law_touched       { return true; }
    if m.effects_widened   { return true; }
    if m.ownership_crossed { return true; }
    if m.irreversible && m.external_blast > 0 { return true; }
    return false;
}

fn dispose(g: Grant, change_class: String, m: Magnitude, e: Evidence) -> Disposition {
    if crosses_hard_boundary(m)              { return Disposition::Review; }
    if !std::str::contains(g.classes, change_class) { return Disposition::Escalate; }
    let mag = magnitude_sum(m);
    if mag > g.max_magnitude                 { return Disposition::Escalate; }
    if !e.hale_source                        { return Disposition::Review; }
    let required = mag + m.novelty * 2;
    if evidence_score(e) < required          { return Disposition::Stage; }
    if g.review == "pre"                     { return Disposition::Review; }
    return Disposition::Release;
}
```

Mechanical evidence scores at most 8 points (`check_clean` +1, `verify_clean` +1, `tests_pass` +2, `replay_ok` +2, `rollback_rehearsed` +2; 6 without a replay recording). The `Evidence` type also allows +2 per independent review, which the pipeline does not yet supply.

`novelty` is 3 until any mutation in the record has been applied, then 1. While `novelty` is 3, `magnitude_sum` is at least 3 and `required` is at least 9, which exceeds the maximum mechanical score of 8. A new organism cannot auto-release anything. Trust starts at zero, and the numbers enforce it.

Under `OrgPolicy`, a change that touches law, widens effects, crosses ownership, or is classed as `organization`, `constitutional`, `process-policy`, or `topology` (which includes `hale.toml` and fleet seeds) requires the Board. Everything else requires the Leader. Either way, if the organizational graph's `reviews` edges name signers for the touched files, those position holders decide instead. Every verdict checks three conditions before settling: the candidate digest matches the pinned commit, the signer holds the required authority, and the signer is not the candidate's author.

On approval, the spine checks that the candidate worktree and genome HEAD have not moved and that the working tree is clean, fast-forwards the genome under an idempotent effect claim, and requests expression. Under `hale dna dev`, the host rebuilds and restarts the application and monitors whether the process stays up through the observation window (`--observe`, 15 seconds by default). If it stays up, the spine records `mutation.retained` and cleans up the worktree. If the process exits inside the window, the spine rolls the genome back to the base commit, and `hale dna dev` rebuilds and restarts it.

## Who holds what

DNA separates components into seven trust bands enforced by PostgreSQL roles, NATS accounts, and which vault entries each process is handed (the local vault is a directory owned by one OS user, so component isolation relies on handing each process only the entry names it needs):

| Band | Actor or service | Access granted | Access denied |
|---|---|---|---|
| **Devices** | User browser | Head session cookie | Private keys, Git, shell, NATS |
| **Identity and Forge** | OIDC provider, Forgejo or GitHub | Identity assertions, Git pushes, PR verdicts | Runtime credentials, databases |
| **Head** | `dna/api/`, `dna/face/`, CLI | `head` DB role (reads, claims, `ledger_append`, `record_append`, `receipt_file`/`receipt_read`/`receipt_keep`), subscribe-only NATS | `spine` DB role, `receipt_erase`, NATS publish |
| **Body and Spine** | `hale dna run` / `dev`, `dna/org` | `spine` DB role, `spine` NATS user, active body lease | `owner` and `head` credentials |
| **Legs** *(within body tier)* | `hale dna work` workers | Attempt lease via Head API, local vault model keys | Direct PostgreSQL access |
| **Heart** | Supervised application | Own DB/secrets, publish-only NATS on `<org>.app.<name>.>` | DNA record, DNA schema, `<org>.dna.>` |
| **Private Services** | Postgres, NATS, Vault, Prometheus, Reflexes | Loopback listeners; reflexes publish only on `<org>.app.reflexes.>` | Direct reachability from user devices |
| **External APIs** | Hosted LLM providers | Single prompt and API key per HTTP request | Unsent repository files or state |

Credentials are presented, never held: pond's NATS client (on `CONNECT`), the head's OIDC token request, and `HostedCredential` (model API headers) each wrap a vault entry in `std::secret::Credential` and reveal it only on the line that writes it to the wire (see [Secrets](/articles/secrets-in-hale/)). Missing drawn credentials cause `hale dna run` and `hale dna dev` to fail closed at startup; model keys come exclusively from the vault, never from shell environment variables. Two external boundaries are not sealed yet: PostgreSQL role passwords set in DDL during migration, and `forge-token` passed to `gh` via `GH_TOKEN`.

Only one host body may lead a record at a time (or one per owner on a shared multi-firm record). Before spawning `dna/org` or the application, the host acquires a 30-second `body` claim in PostgreSQL evaluated against the database server's clock. An independent watchdog process (the body fence) renews the lease every 10 seconds and kills its child processes if another host takes over, the host exits, or renewal cannot succeed within 5 seconds of expiry (`FENCE_MARGIN`; a child tool that calls `setsid` on its own can escape the process-group kill on some machines). Each lease takeover increments the claim's epoch token, and `ledger_append` rejects writes carrying an expired or superseded epoch (`fenced`).

Worker legs (`hale dna work`) are stateless processes that claim attempts through the Head API, fetch a deterministic, lease-gated context bundle (the **hat**), execute contract-granted tools (**hands**), and submit outcomes under their fencing token. Every performer in `dna/org/work.hl` must declare an explicit effect class (`effect_free`, `idempotent`, or `uncertain`). Expired `effect_free` and `idempotent` attempts retry automatically; an expired `uncertain` attempt halts as `unresolved` until an operator settles it with `hale dna effect resolve`.

## The Habitat control plane

Organisms need somewhere to live. `hale habitat up` builds one:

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

The Habitat is itself a DNA organism whose Docker Compose project runs Postgres (`memory`), NATS JetStream (`nerves`), Prometheus (`senses`), Forgejo (`forge`), and the Habitat's own `body` and `face` containers, using about 450 MiB of RAM with Grafana started on demand. By default, grafted child organisms share the Habitat's Postgres and NATS servers under isolated schemas and accounts, while `--own memory` or `--own nerves` provisions dedicated instances.

`hale habitat up` also creates a local ECDSA P-256 certificate authority (`tls/ca.pem`) and issues 1-year TLS 1.3 leaf certificates for Postgres, NATS, and the head/face/OIDC services (preferring `X25519MLKEM768`) as well as HTTPS for Forgejo (`X25519`/`P-256`). Leaves within 30 days of expiration are reissued whenever allocations are rewritten (`up`, `apply`, upgrade, or migration).

Reusable configurations travel in two forms. A **pack** is a parameterized governance batch applied inside an existing organism with `hale dna pack apply`. A **sapling** is a complete organism seed published in a nursery and pinned by repository URL (or embedded in the toolchain, as the `hale` sapling is), Git revision, and the SHA-256 digest of `git ls-tree -r --full-tree <revision>`:

```sh
hale habitat nursery add https://github.com/hale-lang/voice
hale habitat graft voice --host rack-a.lan --plan
hale habitat graft voice --host rack-a.lan
```

For remote machines, `hale habitat host add` registers an SSH host and `hale habitat host probe` re-checks it; both pin post-quantum key exchange (`mlkem768x25519-sha256` or `sntrup761x25519-sha512@openssh.com`) and refuse servers whose `sshd` offers neither. `hale habitat place <key>/<role> <host>` records an allocation move and `hale habitat apply` carries it out. For host-level installers outside Docker (such as native GPU model nodes), `hale habitat organism place` runs the declared installer over SSH while delivering `[dna.secrets]` entries transiently over SSH stdin.

Work on grafted organisms lands and is reviewed on the Habitat's internal Forgejo instance, with personas generated from the organizational chart. When code should mirror to GitHub, `hale habitat forge publish <organism>` pushes an explicit batch pull request (`sync/<YYYY-MM-DD>`) that neutralizes internal `#` and `@` references with zero-width joiners and never force-pushes.

The Habitat's head also serves its command surface over MCP (`hale mcp --app mcp://127.0.0.1:<port>`) under a person's OIDC bearer token and role checks (see [API Surfaces](/articles/api-surfaces-in-hale/)). Every act an agent takes through MCP lands as a row authored in that person's name, and `hale habitat brief` supplies the live organizational state without touching the vault.

Across separate organizations, private records never merge schemas or read each other's databases. Cross-record collaboration happens through Board-ratified `hale dna connect` links and deliberate `hale dna handoff` envelopes carrying origin, lineage, and purpose over NATS JetStream.

## What an organism does not do

Under the default `OrgPolicy`, DNA never applies unreviewed code (even opt-in `PostReviewRefactors` with `review: "post"` opens a mandatory post-review that rolls back on rejection), and every review shows the source diff alongside the semantic diff because structural diffs do not capture expression-level handler logic.

Several runtime boundaries and unbuilt pieces sit outside what ships today:

- Workflow steps targeting `heart`, `vault`, or `host` (including the cataloged `change-deliver`, `deploy-observe`, `secret-rotate`, and `body-provision` definitions) are refused at admission because their workflow writers are not built yet.
- Application restarts under `hale dna dev` terminate the old process and start a rebuilt binary from its constructors without migrating in-memory state; under `hale dna run` without a deployment gateway, restart requests are only logged.
- The `dna/reflexes` daemon handles only `instance.down`, publishing `reflex.fired` so the node restarts the instance (with the spine escalating a second firing for the same target within the 10-minute `HALE_DNA_REFLEX_WINDOW_SECS` window to a concern), not automated rollbacks or custom backoff policies.
- The compiler already tracks `runs_under(locus, principal)`, but backend ACLs generated from it and short-lived attachment tokens are unbuilt. So are cross-record structural operations (`extract`, `absorb`, `re-parent`) and full accounting books beyond a capture-only first slice.

## What an organism is

DNA applies Hale's own verification machinery to the control plane that evolves Hale code. Constitutional claims keep agents out of Git and credentials at compile time, PostgreSQL keeps governance history append-only across crashes, and `dispose()` replaces ad-hoc confidence scores with measured diff arithmetic.

> **The organism's law is compiled, its history is append-only, and its autonomy is a number it has to earn.**
