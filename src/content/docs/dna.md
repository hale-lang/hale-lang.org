---
title: "DNA Organizations"
description: "Optional compile-time governance for coding agents and evolving codebases: dna/org/ genome layout, three memories, persistence invariants, constitution Org confinement, bounded autonomy, and hale dna workflows."
section: "Optional: DNA & Habitat"
tier: "experimental"
sourcePath: "spec/dna.md"
---

<aside class="callout callout-note">
<p class="callout-title">OPTIONAL &amp; EXPERIMENTAL</p>
<p>Every Hale program, <code>locus</code> topology, <code>placement</code> rule, <code>api</code> surface, and Lean 4 verification workflow compiles and runs directly as a standalone native or WebAssembly binary via <code>hale build</code>—no DNA organization and no Habitat control plane are ever required.</p>
</aside>

A coding agent that can edit a file can usually also commit it, push it, and read whatever key sits in its environment. Most harnesses defend those boundaries with prompts and post-hoc CI checks.

**DNA** is an optional, experimental layer shipped with the `hale` toolchain (`vendor/dna` and `hale dna`) that turns the organization governing an application's changes into a **Hale program itself** (`dna/org/`). Because the organization is ordinary Hale source compiled by `hale check`, authority boundaries—who may touch Git, open worktrees, apply mutations, or hold credentials—are compile-time `constitution` claims, governance history is a signed hash chain in PostgreSQL, and agent autonomy is arithmetic over a measured semantic diff.

## 1. Organism Anatomy & Genome Layout

A **genome** is a Git repository containing both the supervised application (the **heart**) and its governing organization under `dna/org/`. Running `hale habitat graft <name>` (or `hale habitat graft . --attach` on an existing Hale project or multi-service repository) generates the organization beside your application without modifying application source files:

```text
my-service/
  hale.toml                 # [dna] record pin, [environments.local], [environments.org]
  hale.lock                 # pins [dna] toolchain version
  main.hl                   # application entrypoint (the heart)
  dna/org/
    main.hl                 # main locus Org: dna::Dna, dna::Leader, dna::Grant, nerves bindings
    law.hl                  # constitution Org enforced by `hale check`
    purpose.hl              # single-sentence project purpose ratified in the first Board Review
    charter.hl              # Leader's architectural brief
    models.hl               # model backend catalog and micro-dollar BudgetPolicy
    work.hl                 # leg performer catalog (`person`, `deterministic`, `model`)
    workflows.hl            # baseline workflow catalog (refreshed by `hale dna upgrade`)
    own_workflows.hl        # custom project workflows (preserved across upgrades)
  vendor/dna/               # git-ignored DNA core, pond drivers, and legs library
  .hale/dna/                # git-ignored scratch worktrees, sockets, logs, and memory.env
```

`hale.toml` configures separate verification environments so `hale check --matrix .` checks both the application and `dna/org/` against their own constitutions:

```toml
[claims]
no_base = true

[environments.local]
source_only = true
entrypoints = ["."]

[environments.org]
source_only = true
entrypoints = ["dna/org"]
```

Infrastructure roles map cleanly onto named organs:

| Organ | Role & Implementation |
|---|---|
| **Genome** | Git repository holding application source, `dna/org/`, and vendored `vendor/dna/` |
| **Record & Memory** | Isolated PostgreSQL schema `dna_<identity>` storing `record_rows`, `ledger_rows`, `graph_*`, `claims`, and `protected_receipts` |
| **Nerves** | NATS JetStream broker relaying durable events after rows commit in PostgreSQL |
| **Head & Face** | Edge HTTP / Unix / MCP API (`dna/api/`) and browser operator UI (`dna/face/`), served by `hale dna head` |
| **Spine & Body** | Stateless workflow engine, budget gate, and leased host supervisor (`hale dna dev` / `hale dna run`) |
| **Legs, Hat & Hands** | Stateless worker processes (`hale dna work`), deterministic per-attempt context bundles, sandboxed tools, and model router |
| **Heart** | The supervised application binary or compose stack publishing metrics and pulses |
| **Skin** | Vault secret entries (`HALE_VAULT_DIR`), per-role PostgreSQL/NATS grants, OIDC / delegate-key auth, and `@sealed` loci |

## 2. Three Memories & Two Persistence Invariants

Every fact in an organism belongs to exactly one of **three memories**:

| Memory | What It Holds | Storage | Writers |
|---|---|---|---|
| **Structure** | What the organism *is*: application code, `dna/org/`, positions, law, grants, model and workflow definitions | Git repository (genome) | Editor / contributors, applied only after Review |
| **Record** | How the organism *changed* and was permitted to: `record.genesis`, mutations, verification evidence, Reviews, verdicts, practices, people, connections | PostgreSQL `record_rows` in schema `dna_<identity>` (insert-only, hash-chained, signed) | Board, spine, and heads through `record_append` / `record_append_rows` |
| **Ledger** | What the organism *did today*: intents, tasks, cases, workflow steps, attempts, leases, effect claims, spend reservations, receipts, readings | PostgreSQL `ledger_rows` in schema `dna_<identity>` (hash-chained, synchronously gated) | Spine and heads directly under their own DB role through `ledger_append` |

No runtime database role (`spine` or `head`) holds direct `INSERT`, `UPDATE`, `DELETE`, or `TRUNCATE` privileges on `record_rows` or `ledger_rows`:

- **Signed Record (`record_append`)**: Every row hashes its predecessor (`sha256(prev|kind|entity|body)`). Organism components sign rows with an **Ed25519 + ML-DSA-65 composite key** (`hybrid:<ed25519-hex>.<ml-dsa-65-hex>`) derived from vault entry `dna-exchange-<schema>`. People sign with their SSH key (`ssh-keygen -Y sign`), and `dna.trust = signed` rejects human rows whose signature does not verify against an enrolled signer (`hale dna signers`).
- **Gated Ledger (`ledger_append`)**: A `SECURITY DEFINER` PostgreSQL function enforces placement, author-to-role authorization, retirement checks, assignee-only task completions, compare-and-swap revisions, unique claim keys, and body-lease fencing (`fenced` on expired or superseded epochs).
- **Sealed Receipts (`protected_receipts`)**: Row streams hold only SHA-256 digests, never raw receipt bodies. `public` and `internal` receipts live unsealed via `receipt_keep`. `customer` and `confidential` receipts are sealed by the organism with **XChaCha20-Poly1305** using a key derived via HKDF-SHA256 from vault entry `dna-receipt-<schema>` (never stored in PostgreSQL), bound to digest and class as AAD. Reading a protected receipt requires a `receipt.disclosed` row and appends `receipt.read` before returning plaintext.

All components obey **two persistence invariants** so crashes never split state across Git, PostgreSQL, and NATS:

1. **One store per workflow step**: Workflow definitions (`dna/org/workflows.hl` + `dna/org/own_workflows.hl`) expand into a finite tree validated at admission. Every step names the single store it writes (`record`, `forge`, `genome`, `heart`, `graph`, `nerves`, `memory`, `vault`, or `host`) and writes exclusively through that store's writer. Definitions with zero stores, multiple stores, cycles, unknown children, or unbuilt writers (`heart`, `vault`, `host`) are refused before any step executes.
2. **Row-first persistence**: `hale dna task create` writes an `intent.requested` row directly to PostgreSQL and waits. Nothing is published to NATS first. On its 1-second tick, the leased host relays unanswered request rows onto NATS JetStream (re-relaying every 30 seconds until answered) and projects new rows into the organizational graph via compare-and-swap. Duplicate deliveries are harmless because admission is idempotent by ID in PostgreSQL.

## 3. Compile-Time Confinement (`constitution Org`)

Every grafted organism adopts `constitution Org` from `dna/org/law.hl` inside `dna/org/main.hl` (see [Topology, Dataflow & Temporal Claims](/docs/claims)):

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

The built-in sandbox editor (`dna::SourceEditor`) is confined to four operations inside an isolated worktree: `read`, `edit`, `format`, and `check`. If any locus in `editors` acquires a `dna::LocalGit` handle and attempts to commit, `hale check` rejects the build with a call-graph witness:

```text
error: claim `editors_never_commit` violated: `editors` reaches `effects(repo_write)`
  — witness: `Committer::go` -> `dna::LocalGit::commit_all`
```

Ratified practices can also enforce compiler law on the supervised application itself without editing application files: ratifying `standard/logs-are-structured` causes candidate verification to pass `--adopt std::law::Standard` to `hale check`, rejecting bare `println` calls on served or attached paths.

## 4. Bounded Autonomy: `Magnitude`, `Evidence` & `Grant`

When a task enters via `hale dna task create`, the spine checks the Board, owner, and `BudgetPolicy` (metered in micro-dollars per day, week, or lifetime in `dna/org/models.hl`), acquires a distributed `plan/<intent>` claim in PostgreSQL, and asks the Leader to classify the work under `charter.hl`, `purpose.hl`, `law.hl`, and ratified practices.

Code changes enter `ask-edit`. The editor works in an isolated worktree under `.hale/dna/worktrees/<mutation-id>`, commits a candidate branch (`dna/candidate/<mutation>`), and the spine runs a full verification suite—storing each output as a content-addressed receipt:

- Base topology cutting from genome `HEAD`,
- `hale fmt --check`, `hale check`, `hale verify`, `hale test`, and optional replay,
- Fleet composition checks across declared fleets, and
- Rollback rehearsal (stepping back to base and forward again) plus a structural semantic diff via `hale model diff`.

Candidates failing `hale check` or fleet checks are immediately denied (`mutation.deny`). Passing candidates are measured into a ten-field **`Magnitude`** vector (a deterministic count, never an LLM confidence score) and evaluated against mechanical **`Evidence`** and the Board's **`dna::Grant`** (`dna/org/main.hl`) by pure arithmetic in `dna/core/types.hl`:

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

### Key Properties of the Boundary

- **Zero initial trust**: Mechanical evidence scores at most **8** points (`check_clean` +1, `verify_clean` +1, `tests_pass` +2, `replay_ok` +2, `rollback_rehearsed` +2; 6 without replay). `novelty` is **3** until the organism has applied its first mutation, making `required >= 9 > 8`. A brand-new organism cannot auto-release anything.
- **Four hard boundaries**: Changes that touch constitutional law, widen effects, cross ownership boundaries, or combine `irreversible` with `external_blast > 0` always force human review regardless of grant limits.
- **Authority & self-review checks**: Under `OrgPolicy`, `organization`, `constitutional`, `process-policy`, and `topology` (`hale.toml` / fleet) changes always require the Board; others route to the Leader within its grant or to position holders named by `reviews` graph edges. Every verdict verifies the pinned candidate digest, signer authority, and that the signer is not the candidate's author.
- **Observation & automatic rollback**: On `approve`, the spine verifies a clean genome at the reviewed base commit, fast-forwards under an idempotent effect claim, and requests expression. Under `hale dna dev`, the host rebuilds and restarts the application and monitors it through `--observe` (15 seconds default): healthy runs record `mutation.retained`; crashes inside the window trigger automatic rollback to the base commit and restart of the previous binary.

## 5. Worker Legs, Leases & Trust Boundaries

- **Single active body lease**: Before launching `dna/org` or the application, the host acquires a 30-second `body` claim in PostgreSQL evaluated against the database server's clock. An independent watchdog renews the lease every 10 seconds and terminates child processes if renewal cannot succeed within 5 seconds of expiry. Every takeover increments the epoch token so stale writes fail with `fenced`.
- **Stateless worker legs (`hale dna work`)**: External worker processes claim attempts over the Head API (`hale dna work next` / `run` / `loop`), fetch a deterministic, lease-gated context bundle (**hat**), run contract-granted tools (**hands**), and submit outcomes under their fencing token. Every performer in `dna/org/work.hl` must declare an explicit effect class:
  - `effect_free` and `idempotent`: expired attempts retry automatically.
  - `uncertain`: expired attempts halt as `unresolved` until an operator settles them with `hale dna effect resolve <key> --outcome ok|failed`.
- **Vault-only credentials & delegate keys**: Runtime secrets live in `HALE_VAULT_DIR` (mode `0600`, never read from shell environment variables for model keys) and are wrapped in `std::secret::Credential` so values are revealed only on the wire write. Non-browser worker harnesses authenticate with position-scoped delegate keys (`hale dna key new --role delegate --position <pos> --name <name>`) referenced by vault slot (`--key-slot`).
- **Cross-record collaboration**: Separate organizations never merge schemas or share databases; instead they exchange Board-ratified signed envelopes over NATS JetStream via `hale dna connect` and `hale dna handoff`.

## 6. Key `hale dna` Commands

Every `hale dna` verb also accepts `--habitat <name>` (or `HALE_HABITAT`) and `--head <url>` (or `HALE_DNA_HEAD_URL`):

| Command | Purpose |
|---|---|
| `hale dna dev [dir]` | Run the local leased supervisor, `dna/org`, and supervised application with `--observe` rollback monitoring (default 15s) and Iris inspector (`--no-iris` to disable). |
| `hale dna run [dir]` | Run a production body node using `HALE_DNA_MEMORY_DSN_SPINE` and `HALE_DNA_NATS_URL_SPINE`. |
| `hale dna head [dir]` | Start the edge HTTP / Unix / MCP API (`dna/api/`) and browser face (`dna/face/`). |
| `hale dna status` | Inspect organism lease, journal chain, active tasks, pending Reviews, mutations, and embedded DNA digest. |
| `hale dna task create [--as <u>] [--judgment\|--to <pos>] "<text>"` | Submit an intent (`ask-edit`, `ask-person`, `ask-judge`, or `ask-position`). Also `task done`, `task reassign`, `task authorize`, `task decide`. |
| `hale dna review [id\|group] [approve\|revise\|reject\|abstain]` | List pending Reviews (`purpose`, `design`, `operating`, `using`, `holes`, mutations), inspect source + semantic diffs and evidence, or record a verdict. |
| `hale dna work next\|brief\|hand\|submit\|settle\|run\|loop` | Drive stateless worker legs against the Head API (`--as position:<name>`, `--key-slot <slot>`). |
| `hale dna history [entity]` | Walk the merged causal trail across `record_rows` and `ledger_rows` (including model call costs and prompts). |
| `hale dna report` | File and print a periodic Board summary covering mutations, verdicts, and micro-dollar spend. |
| `hale dna apply <file> [--dry-run]` | Preview and propose atomic structural batches (`open`, `fill`, `vacate`, `merge`, `split`, `expose`, `depend`, `externalize`, `internalize`). |
| `hale dna pack list\|show\|apply\|retire` | Adopt or retire parameterized governance packs (`standard`, `founder`, `task-definitions`, etc.). |
| `hale dna practice [propose ...]` | Inspect active practices or propose/amend a practice (`--supersedes <digest>`). |
| `hale dna secrets` / `hale dna secret set <NAME>` | Inspect vault slot status (never printing values) or populate human-supplied slots (`FORGE_TOKEN`, hosted model keys). |
| `hale dna receipt file\|disclose\|show\|redact` | File, authorize disclosure of, audit-read, or redact content-addressed and sealed protected receipts. |
| `hale dna key new\|list\|revoke` | Mint or revoke position-scoped delegate keys for non-browser harnesses. |
| `hale dna effect resolve <key> --outcome ok\|failed` | Manually settle an expired `uncertain` attempt or indeterminate side effect. |
| `hale dna connect` / `hale dna handoff` | Establish Board-ratified cross-record links and send signed envelopes over NATS JetStream. |
| `hale dna forge sync` | Push candidate and main branches to the allocated forge (local Forgejo or GitHub) and mirror review verdicts. |
| `hale dna upgrade` | Re-materialize `vendor/dna/` and `dna/org/workflows.hl` after updating the `hale` toolchain. |

## 7. Current Boundaries

DNA is experimental and ships with explicit boundaries:

- Workflow steps targeting `heart`, `vault`, or `host` (such as `change-deliver`, `deploy-observe`, `secret-rotate`, and `body-provision`) are refused at admission until their workflow writers are implemented.
- Under `hale dna dev`, restarts terminate the old process and launch the rebuilt binary from `birth()` without migrating in-memory state.
- Compiler `runs_under(locus, principal)` tracking is built, while generated backend ACL projections, short-lived per-attachment tokens, cross-record `extract`/`absorb`/`re-parent`, and full accounting books beyond capture-only remain unbuilt.

Next: provision and supervise organisms across local and remote machines in **[Managed Habitats](/docs/habitat)**, or read the full architecture essay [DNA & the Habitat](/articles/dna-and-habitat-in-hale/) and upstream [`spec/dna.md`](https://github.com/hale-lang/hale/blob/main/spec/dna.md).
