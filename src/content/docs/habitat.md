---
title: "Managed Habitats"
description: "Optional root control-plane organism shipped with Hale: multi-habitat workflows, grafting apps and digest-pinned saplings, built-in TLS 1.3 / hybrid PQ CA, SSH host placement, Forgejo personas, GPU/machine telemetry, reflexes, and host commands."
section: "Optional: DNA & Habitat"
tier: "experimental"
sourcePath: "spec/habitat.md"
---

<aside class="callout callout-note">
<p class="callout-title">OPTIONAL &amp; EXPERIMENTAL</p>
<p>A Hale program that is not a DNA organism needs no Habitat—compile and run standalone binaries directly with <code>hale build</code> and <code>hale run</code>.</p>
</aside>

A **Habitat** is the root [DNA organism](/docs/dna) shipped inside the `hale` binary. Its job is to provision, isolate, observe, and place infrastructure allocations—PostgreSQL (`memory`), NATS JetStream (`nerves`), Prometheus (`senses`), Forgejo (`forge`), TLS certificates, and vault roles—for every child organism grafted under it.

The Habitat is the only organism born without a parent (`hale habitat up`). Every project organism is born as its child via `hale habitat graft`.

## 1. Bootstrapping & Multi-Habitat Workflows

Start a local Habitat and graft a project organism in three commands:

```sh
# 1. Birth and start the local Habitat (named `local` by default, or pass --name)
hale habitat up --name homelab

# 2. Graft a new application (or `--attach` to an existing repo, or graft a sapling)
hale habitat graft demo

# 3. Inspect allocations, schema versions, hosts, face URL, and MCP endpoint
hale habitat status
```

`hale habitat up` provisions a long-lived Docker Compose project under `${XDG_DATA_HOME:-~/.local/share}/hale/habitat/<name>` containing PostgreSQL, NATS JetStream, Prometheus, Forgejo, and the Habitat's own `body` (`hale dna dev`) and browser `face` (`hale dna head`) services—using roughly **450 MiB of RAM** at rest with Grafana started on demand. Pass `--backends operator` to adopt existing external PostgreSQL (`HALE_DNA_MEMORY_DSN_OWNER`) and NATS (`HALE_DNA_NATS_URL_OWNER`) servers instead of running managed containers.

### Multiple Habitats & Remote Control Planes (`up --host`)

A single workstation can administer several independent habitats (for example, `home`, `work`, and a remote LAN server):

```sh
hale habitat up --name work                       # create beside existing habitats and make current
hale habitat up --host rack-a.lan --name rack     # boot a Habitat on a remote Docker host over SSH
hale habitat list                                 # list all habitats (* = current)
hale habitat use homelab                          # switch the active habitat
hale habitat --habitat work status                # target another habitat for one command
HALE_HABITAT=work hale dna status                 # same, for scripts
```

With `up --host <name>`, the Habitat runs on the remote machine in the toolchain image while your laptop keeps only a lightweight **pointer** (`remote.json`, `head.url`, `remote-ca.pem`, and launch token). Existing remote habitats require explicit `--attach` to point a second machine at them, and every `hale habitat` verb (`status`, `graft`, `place`, `apply`, `organism <name> dna <verb>`, `down --forget`) operates through the pointer seamlessly.

## 2. Grafting Apps, Nurseries & Saplings

By default, grafted organisms share the Habitat's PostgreSQL and NATS servers under isolated schemas (`dna_<identity>`) and NATS accounts (`ORG_<KEY>`), adding no extra infrastructure containers. Pass `--own memory[=<host>]` or `--own nerves[=<host>]` to provision dedicated servers instead, and `--plan` to preview every allocation before touching disk.

Reusable configurations travel in two forms:

- **Packs** (`hale dna pack apply`): Parameterized governance batches (positions, mandates, practices) applied inside an existing organism.
- **Saplings** (`hale habitat graft <sapling>`): Complete organism seeds published in a **nursery** and pinned by repository URL (or embedded in the toolchain, like the built-in `hale` sapling), Git revision, and the SHA-256 digest of `git ls-tree -r --full-tree <revision>`. A repository can serve as its own nursery via a root `nursery.toml` declaring `repo = "."`—which is how `hale-lang/voice` is distributed:

```sh
# Trust a Git nursery (optionally pinned to a tag/commit with #ref) or a local directory
hale habitat nursery add https://github.com/hale-lang/voice#v0.1.4
hale habitat nursery list

# Preview and graft the sapling onto a host
hale habitat graft voice --host rack-a.lan --plan
hale habitat graft voice --host rack-a.lan
```

### Sapling Lifecycle, Upgrades & Shared Models

- **Supervised body & face**: Because a sapling lives in the Habitat's store rather than a developer checkout, the Habitat runs its `body-<key>` (`hale dna dev`) and `face-<key>` (`hale dna head`) services automatically and links its web UIs (`[dna.ui.<name>]`) on the operator face's home screen behind single sign-on.
- **Proposal-only updates**: `hale habitat nursery refresh` files newer sapling revisions for Board review without moving running organisms. Run `hale habitat nursery ratify <sapling>` and `hale habitat organism upgrade <name> [--plan]` to verify the new tree digest, carry graft pins, draw new `[dna.secrets]`, run `[dna.migrations.<role>]`, re-apply services, and re-run behind-revision host placements.
- **Published revision images & profiles**: Every apply passes `HALE_DNA_REVISION` (compose files declaring `image: ...:${HALE_DNA_REVISION}` beside `build:` pull prebuilt images instead of compiling on the host) and `COMPOSE_PROFILES` (`database`, `broker`, `database,broker`, or `none`) so `--reuse database` / `--reuse broker` cleanly replaces app-bundled services with Habitat-managed ones wired via `HALE_DNA_DATABASE_DSN` and `HALE_DNA_BROKER_URL`.
- **Shared model provider**: Grafting an organism that declares `[dna.provides.models]` (such as `voice`) automatically draws per-organism vault keys and seeds every tenant's model map (`hale habitat models --all [--plan]`).

## 3. Built-In TLS 1.3 & Hybrid Post-Quantum CA

`hale habitat up` creates a local **ECDSA P-256 certificate authority** at `<habitat>/tls/ca.pem` (inspect anytime with `hale habitat tls`) and issues 1-year TLS 1.3 leaf certificates, automatically reissuing any leaf within 30 days of expiry on `up`, `apply`, or upgrade:

- **PostgreSQL 18 (`memory`) & NATS (`nerves`)**: Enforce TLS 1.3 only (plaintext TCP refused) and offer hybrid post-quantum **`X25519MLKEM768`** first, falling back to `X25519` / `P-256` for older clients.
- **Head, Face & OIDC stub**: Serve HTTPS over TLS 1.3 only with `X25519MLKEM768` preferred (plain HTTP refused).
- **Forgejo (`forge`)**: Serves HTTPS over TLS 1.3 (`X25519` / `P-256`), with Habitat-spawned Git processes scoped to trust the CA exclusively for the forge URL.

Every emitted DSN and broker URL pins verification against the CA (`sslmode=verify-full&sslrootcert=.../tls/ca.pem`, `tls://...?ca=...`), and container/heart handovers receive `HALE_DNA_TLS_CA` and `SSL_CERT_DIR`. The Habitat never modifies your OS trust store—import `tls/ca.pem` in your browser as an authority to open the operator face and Forgejo over HTTPS.

## 4. Multi-Host Placement (`compose` & `ssh`)

A **host** is any machine that runs allocations. The `compose` provider manages `local`; the `ssh` provider manages LAN machines over SSH:

```sh
# Register a Linux LAN host over your own SSH login (creates a dedicated `hale-<id>` user)
hale habitat host add rack-a.lan
hale habitat host probe rack-a.lan

# Or join a laptop/workstation without granting the Habitat SSH access into it
hale habitat host join my-laptop.lan

# Move an allocation and materialize changes
hale habitat place <key>/services rack-a.lan
hale habitat apply
```

### SSH Hardening & Lifecycle Guarantees

- **Strict TOFU & PQ-only key exchange**: `host add` pins the host's Ed25519 host key in the Habitat record (`StrictHostKeyChecking=yes`, refusing `host_key_changed`). Every SSH connection—both provider runs and operator `organism place` runs—pins post-quantum key exchange (`mlkem768x25519-sha256` or `sntrup761x25519-sha512@openssh.com`) and refuses servers offering neither.
- **Dedicated login**: On Linux hosts, `host add` creates a Habitat-scoped account (`hale-<id>`, no sudo, in the `docker` group) using a vault-held Ed25519 keypair (`ssh-habitat-<id>`), or installs the key under `--user <u>`.
- **Restart & crash-loop reporting**: Long-running services receive `unless-stopped` (preserving explicit app policies and excluding migration one-shots; test habitats cap restarts at `on-failure:20`). `hale habitat status` and `apply` report exit codes, restart counts, and recent restarts as `degraded` so crash loops never look healthy.
- **Stateful moves**: Moving a `memory` allocation that holds rows requires explicit `hale habitat apply --fresh` (starting empty on the destination); the Habitat's own memory never moves.

## 5. Forgejo Personas & Batch GitHub Publishing

On `own` backends, the Habitat runs a digest-pinned Forgejo (`ghcr.io/hale-lang/forgejo`) on loopback as a **gate, not a store**: Reviews live in PostgreSQL and candidates live as Git branches, while Forgejo hosts branches and pull-request discussions.

- **Chart personas**: `graft` and `hale habitat apply` automatically reconcile Forgejo accounts for every stated position on an organism's chart (`<org>-<pos>`), its Board, and each member person, complete with identicon avatars and vault-stored tokens (`forgejo-<key>-<slug>`). Retired positions lose their accounts automatically.
- **Explicit GitHub mirroring**: Keep day-to-day agent review on local Forgejo and publish curated batches to GitHub when ready:

```sh
hale habitat forge shop github --repo acme/shop --publish
hale dna secret set FORGE_TOKEN               # run inside the organism directory

hale habitat forge publish shop --dry-run     # preview push & PR body
hale habitat forge publish shop               # push sync/<YYYY-MM-DD> and open/update PR
```

`forge publish` never force-pushes, merges upstream GitHub commits cleanly when needed (stopping on conflicts), and inserts zero-width joiners after internal `#` and `@` tokens in PR descriptions so internal references never cross-link external GitHub issues or ping users.

## 6. Machine & GPU Telemetry + On-Demand Grafana

`hale habitat up`, `host add`, and `host join` install shared Prometheus exporters on every managed machine (tracked by owner files so removing one Habitat never tears down exporters used by another):

| Exporter | Port | Platform & Purpose |
|---|---|---|
| `node_exporter` | `:9100` | Container (`hale-node-exporter`) on Linux; SHA-256-verified `launchd` binary on macOS (measures the Mac itself, not Docker's VM). |
| `cAdvisor` | `:9338` | Container (`hale-cadvisor`) tracking container CPU, memory, network, restarts, and OOM kills labelled with `hale.habitat`, `hale.organism`, `hale.role`. |
| `nvidia_gpu_exporter` | `:9835` | Container (`hale-gpu-exporter`) on Linux hosts with NVIDIA GPUs and Container Toolkit (utilization, framebuffer memory, temperature, power draw). |

An embedded **Grafana** instance runs behind the operator face at `/grafana/` with zero separate login (proxy-authenticated by the face session):

- **On-demand footprint**: Created at `up` without starting; starts automatically on the first `/grafana/` visit, stops after 15 minutes idle, and is capped at 384 MiB (`HALE_DNA_GRAFANA=on|off`, `HALE_DNA_NODE_EXPORTER=off`).
- **Built-in dashboards**: **Hosts** (one row per Linux/macOS machine with CPU, memory, disk, and NVIDIA GPU gauges) and **Services** (unified table and graphs across Docker containers and native `systemd`/`launchd` placed services).

## 7. Reflexes, Host Commands (`organism place`) & Operator MCP

### Reflexes & Alerts

Organisms declare Prometheus alerting rules directly in `hale.toml` under `[dna.reflex.<name>]`:

```toml
[dna.reflex.disk-filling]
when     = '100 * (1 - node_filesystem_avail_bytes / node_filesystem_size_bytes) > 90'
for      = "10m"
keep     = "10m"
severity = "warning"
action   = "concern"
summary  = "{host}:{mountpoint} is {value}% full"
```

`hale habitat up` renders default machine reflexes (`disk-filling`, `disk-full-within-a-day`, `memory-pressure`, `cpu-saturated`) plus genome overrides into `senses.d/reflexes.rules.yml` and surfaces active/pending alerts in the face's **alerts** screen. The `dna/reflexes` daemon handles `instance.down` restarts (escalating repeated firings within the 10-minute window to a concern).

### Host Commands (`organism place`)

For workloads that must run natively outside Docker—such as GPU inference nodes—an organism declares host commands under `[dna.host.<name>]` in `hale.toml`:

```toml
[dna.host.node]
platforms   = ["linux", "macos"]
root        = true
install     = ["hale", "run", "node", "install", "--id", "{id}", "--api", "{api_url}"]
uninstall   = ["hale", "run", "node", "uninstall", "--id", "{id}"]
inputs      = ["id", "api_url"]
api_service = "api"
service     = "voice-node-{id}"
readings    = 9464
requires    = { linux = ["docker", "gpu"], macos = ["gpu"] }
```

```sh
hale habitat organism place voice node --host gpu-1.lan --plan
hale habitat organism place voice node --host gpu-1.lan
hale habitat organism unplace voice node --host gpu-1.lan
```

`organism place` checks host capabilities (`docker`, `systemd`, `nvidia-gpu`, `apple-silicon`, `gpu`), installs the organism's pinned `hale` release after verifying its **ML-DSA-65 release signature**, streams required `[dna.secrets]` entries transiently over SSH stdin into a temporary mode-`0700` vault directory deleted when the command finishes, passes `HALE_DNA_HOST_RESERVED_BYTES` so native nodes leave headroom for Habitat containers, verifies the resulting `systemd`/`launchd` service is running, and registers its `readings` port with Prometheus automatically.

### Pairing Operator Agents over MCP & Safe Destruction

- **Operator MCP**: The Habitat head serves its full role-gated command surface over `mcp::Rpc` (`hale habitat status` prints `mcp://127.0.0.1:<port>`). Connect with `HALE_API_TOKEN=<id-token> hale mcp --app mcp://127.0.0.1:<port>`, starting from `hale habitat brief` (which renders the Board charter and live topology without touching the vault). Every act lands in the record in the caller's name.
- **Plan-then-confirm teardown**: Destructive acts (`hale habitat down --forget`, `hale habitat organism remove <name>`, and `hale habitat host remove <name>` with active allocations) compute an explicit digest-bound plan (`--plan` for dry-run), preserve user-supplied vault slots while removing Habitat-minted ones, refuse if state changed since planning (`plan_changed`), and require typing the target's exact name at an interactive terminal (no `--yes`).

## 8. Key `hale habitat` Commands

| Command | Purpose |
|---|---|
| `hale habitat up [--name <n>] [--host <h>] [--backends own\|operator] [--no-body]` | Birth or reconcile the Habitat locally or on a remote Docker host (`--attach` to link an existing remote Habitat). |
| `hale habitat list` / `hale habitat use <name>` | List all habitats on this machine or switch the active current habitat. |
| `hale habitat status` | Show Habitat face/head/MCP URLs, hosts, placed services, organisms, personas, and schema versions. |
| `hale habitat down [--forget [--plan]]` | Stop Habitat containers (preserving volumes), or plan-and-confirm full teardown (`--forget`). |
| `hale habitat graft <dir\|sapling> [--attach] [--host <h>] [--own ...] [--reuse ...] [--plan]` | Birth a child organism from a new app, existing checkout, or pinned nursery sapling. |
| `hale habitat migrate [organism]` | Bring up and idempotently migrate organism memory/nerves schemas and opt-in heart migrations. |
| `hale habitat handover [organism]` | Print the `HALE_DNA_*` environment handoff variables (naming secrets by vault slot only). |
| `hale habitat nursery add\|refresh\|list\|ratify` | Trust Git or local directory nurseries, check for updates, and ratify new sapling revisions. |
| `hale habitat organism upgrade\|remove\|place\|unplace` | Upgrade a sapling organism, plan-and-confirm removal, or place/unplace native host commands (`organism <name> dna <verb>` forwards DNA verbs). |
| `hale habitat host add\|join\|probe\|remove` | Register LAN SSH hosts or non-SSH joined machines, verify host keys and capabilities, or plan removal. |
| `hale habitat place <key>/<role> <host>` / `hale habitat apply [<host>] [--fresh]` | Record allocation placements in the Habitat record and materialize them across `compose`/`ssh` hosts. |
| `hale habitat forge <org> ...` / `hale habitat forge publish <org>` | Allocate Forgejo or GitHub for an organism, or publish a batch sync PR to GitHub (`--dry-run`). |
| `hale habitat models <org>\|--all [--plan]` | Seed tenant model maps from the Habitat's models provider (`model-map` / `model-probe` for manual entries). |
| `hale habitat tls` | Print the Habitat CA path and client trust instructions. |
| `hale habitat brief` | Print the live Board context brief (hosts, allocations, organisms, saplings, pending Reviews). |
| `hale habitat image build [checkout]` | Build the `hale-habitat:<pin>` toolchain Docker image locally from a compiler checkout. |

For the full Habitat wire contract and allocation row schemas, see [`spec/habitat.md`](https://github.com/hale-lang/hale/blob/main/spec/habitat.md) in the compiler repository.
