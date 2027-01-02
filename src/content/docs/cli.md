---
title: "CLI, Testing & Stability"
description: "Complete reference for the hale command-line toolchain, built-in unit/property testing and benchmarking, LSP/MCP editor integration, and pre-1.0 stability tiers."
section: "Stdlib, Systems & Toolchain"
tier: "stable"
sourcePath: "spec/projects.md"
---

The `hale` binary provides compilation, static verification, Lean 4 proof emission, testing, benchmarking, formatting, dependency vendoring, flight replay, and editor services without external build wrappers.

## 1. Command Reference (`hale`)

| Subcommand | Usage & Purpose |
|---|---|
| `hale check [path]` | Parse, typecheck, infer transitive effects/budgets, and verify architectural `claims` (`--api` emits served API inventory JSON). |
| `hale verify [path]` | Strict discipline gate: runs `check` + word/state/protocol proof solvers and fails on advisories (`--lean <dir>`, `--lean-check <dir>`, `--check-lean <dir>`, `--lean-derive`, `--lean-artifact <file>`). |
| `hale ingest-lean` | Import a Lean package or declaration dump into a Hale seed for `forbid reaches` trust auditing (`--package <dir> [--artifact <file>] -o <dir>`, `<dump.jsonl \| --module NAME> THEOREM -o <dir>`, `--fold-imports`). |
| `hale fleet check <file>` | Compose multiple component binaries in a `fleet locus` and verify cross-process bindings, payload schemas, and fleet claims. |
| `hale build [path]` | Compile and link via LLVM 18 (`-o <out>`, `--dev`, `--target <triple>`, `--build-record`, `--verified-command <N>` for gated Lean + dual-kernel verified builds). |
| `hale run [path] [-- args]` | Build into cache and execute immediately, forwarding arguments after `--`. |
| `hale test [path]` | Discover and execute `@test` functions across the workspace (`--filter <pat>`). |
| `hale bench [path]` | Run `@bench` microbenchmarks with warmup, iteration auto-scaling, and allocation accounting. |
| `hale fmt [path]` | Canonical zero-configuration source formatter (`--check` exits nonzero on unformatted files in CI). |
| `hale doc [path]` | Extract declaration & `ApplicationModel` documentation for a seed or workspace. |
| `hale describe <addr>` | Query a live `api::serve` exposure's caller-filtered schema description (`unix` socket or `http://`). |
| `hale call <addr> <M>` | Validate flags against the live schema and invoke an RPC or REST endpoint (`hale watch` tails `ws::Hub` streams; `hale admin` serves a local web inspector). |
| `hale api export` | Deterministically emit OpenAPI 3.1, JSON Schema, Protobuf v3 (`.proto`), MCP tool specs, and `DIGEST` (`--check` guards against drift in CI). |
| `hale api client` | Generate zero-dependency typed clients in `hale`, `ts` (TypeScript), or `js` (`hale api import` imports external OpenAPI/MCP specs). |
| `hale fetch` | Clone/update `[deps]` git repositories into `vendor/` and write `hale.lock` (`--locked` verifies lockfile integrity in CI). |
| `hale replay <rec> <src>` | Deterministically replay a `.halerec` flight recording (`--diff`, `--allow-live-effects`). |
| `hale lsp` | Start the Language Server Protocol server over stdio (diagnostics, hover types/effects, go-to-definition). |
| `hale mcp` | Start the Model Context Protocol server exposing compiler diagnostics and `ApplicationModel` queries to coding agents. |

## 2. Testing & Benchmarking (`@test`, `@bench`)

Tests live directly beside implementation files in the same seed—no separate test harness binary or framework import is required:

```hale
fn clamp(x: Int, lo: Int, hi: Int) -> Int {
    if x < lo { return lo; }
    if x > hi { return hi; }
    return x;
}

@test
fn clamp_respects_bounds() {
    std::test::assert_eq(clamp(-5, 0, 10), 0);
    std::test::assert_eq(clamp(42, 0, 10), 10);
    std::test::assert_eq(clamp(7, 0, 10), 7);
}

@bench
fn bench_clamp(b: std::test::Bencher) {
    let mut acc = 0;
    for i in 0..b.iterations() {
        acc += clamp(i, 10, 1000);
    }
    b.keep(acc);
}
```

Each `@test` runs in an isolated arena with leak/corruption checks enabled. Because structural `interface`s require no trait-hierarchy boilerplate, swapping a live database or HTTP client locus for an in-memory fake in a test is an ordinary `params` override: `Service { store: FakeStore { } }`.

## 3. Editor Setup (`hale lsp` & Tree-sitter)

- **LSP**: Point Neovim (`nvim-lspconfig`), Helix (`languages.toml`), Zed, or VS Code at `hale lsp` for real-time type, effect-budget, and architectural `claims` witness diagnostics on save.
- **Syntax grammar**: Use [`hale-lang/tree-sitter-hale`](https://github.com/hale-lang/tree-sitter-hale) for Tree-sitter highlighting and structural navigation.

<span id="stability"></span>

## 4. Pre-1.0 Stability Tiers

Hale is currently pre-1.0 (`v0.x`). Prior to `1.0.0`, breaking language or standard-library refinements may ship in minor `0.x` releases without a deprecation window (documented with migration notes in [`CHANGELOG.md`](https://github.com/hale-lang/hale/blob/main/CHANGELOG.md)).

Every language surface and `std::*` namespace is classified in [`spec/stability.toml`](https://github.com/hale-lang/hale/blob/main/spec/stability.toml) into two tiers:

| Tier | Scope | Guarantee |
|---|---|---|
| **`stable`** | Core grammar & types, `fallible`/`or`, `unit`/`quantity`/`point`, `@form` containers, `locus` arenas & lifecycle, `topic` bus & `placement`, `@effects`/`@budget`/`claims`, Lean 4 proof emission, `std::str`/`bytes`/`io`/`http`/`json`/`crypto`/`time`/`cli`. | Production-tested by the compiler, self-hosted services, and CI verification suites; changed only with explicit changelog migration notes. |
| **`experimental`** | `hale fetch` vendoring UX refinements, `iris` GPU compute backends, optional DNA / Habitat orchestration. | Actively evolving; pin exact compiler versions in production CI. |
