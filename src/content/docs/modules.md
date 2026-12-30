---
title: "Seeds, Packages & hale.toml"
description: "Directory-level seed compilation units, visibility modifiers, deterministic git vendoring with hale fetch, and C FFI package manifests."
section: "Core Language"
tier: "stable"
sourcePath: "spec/packages.md"
---

Hale compiles **directories** rather than individual `.hl` files in isolation, and ships deterministic git-based dependency vendoring with no central registry and no constraint-solver churn.

## 1. Seeds (Compilation Units)

Every directory containing `.hl` files is a **seed** (analogous to a Go package). All `.hl` files in the same directory share one flat namespace without needing intra-directory imports:

```text
billing/
  hale.toml
  main.hl               # root seed (entry point `fn main()`)
  ledger/
    types.hl            # `ledger` seed
    post.hl             # shares namespace with `types.hl`
  vendor/
    pq/                 # vendored git package (`import "vendor/pq" as pq;`)
```

### Importing Local & Vendored Seeds

Imports always bind an explicit namespace alias—glob/wildcard imports do not exist, so every cross-seed identifier `alias::Item` traces unambiguously to one `import` line:

```hale
import "./ledger" as ledger;
import "vendor/pq" as pq;

fn main() {
    let entry = ledger::Entry { cents: 4200 };
    ledger::post(entry);
}
```

### Visibility

Declarations inside an imported seed are exported to importers by default unless restricted with `@internal` (visible only inside the current project tree, hidden from external downstream consumers). Inside a `locus`, `@sealed` confines `params` field reads/writes strictly to the locus's own methods.

## 2. Project Manifest (`hale.toml`)

A `hale.toml` at the workspace root configures package metadata, git dependencies, and optional native C link flags:

```toml
[package]
name    = "billing-engine"
version = "0.1.0"

[deps.pq]
git    = "https://github.com/hale-lang/pond"
subdir = "pq"
tag    = "v0.1.0"

[deps.tracing]
git    = "https://github.com/hale-lang/pond"
subdir = "tracing"
rev    = "8f3c1a2"

[ffi]
csrc    = ["csrc/crc32c_hw.c"]
link    = ["z"]
```

Each `[deps]` entry names a `git` URL, an optional `subdir` for monorepos like [`pond`](/packages), and at most one ref selector (`rev`, `tag`, or `branch`).

## 3. Vendoring & `hale.lock`

Run `hale fetch` to materialize dependencies into `vendor/<name>/` and record exact resolved 40-character git commit SHAs and content hashes in `hale.lock`:

```sh
hale fetch            # clone/update vendor/* and write hale.lock
hale fetch --locked   # CI mode: verify vendor/* matches hale.lock exactly
```

- **No transitive solver magic**: Only explicitly declared `[deps]` entries are fetched into `vendor/`.
- **Offline builds**: Committing `vendor/` (or restoring from CI cache via `hale fetch --locked`) guarantees hermetic, network-free builds (`hale build`, `hale check`, `hale verify`, `hale test`).
- **Automatic `[ffi]` propagation**: When an imported `vendor/<pkg>/hale.toml` declares `[ffi]` (`csrc`, `link`), `hale build`, `run`, and `test` compile and link its C sources automatically.

Browse first-party contributed packages (PostgreSQL `pq`, `sqlite`, `websocket`, `realtime/nats`, `crypto`, `subprocess`, `tui`, and more) on [`/packages`](/packages).
