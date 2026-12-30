---
title: "DNA Specs & Managed Habitats"
description: "Optional declarative .dna service specifications and managed Habitat daemon orchestration layered on top of standard Hale binaries."
section: "Optional: DNA & Habitat"
tier: "experimental"
sourcePath: "spec/dna.md"
---

<aside class="callout callout-note">
<p class="callout-title">OPTIONAL LAYER</p>
<p>Every Hale program, locus topology, placement rule, and Lean 4 verification workflow compiles and runs directly as a standalone native or WebAssembly binary via <code>hale build</code>—no DNA file and no Habitat daemon are ever required.</p>
</aside>

## What DNA & Habitat Provide

On top of standalone `.hl` programs, the toolchain includes an experimental declarative service specification format (**`.dna`**) and an optional local supervisor/orchestrator (**Habitat**) designed for schema-driven CRUD/workflow services:

- **`.dna` specifications**: High-level declarative definitions for HTTP resource surfaces, storage tables/migrations, scheduled cron triggers, and external webhook connectors that lower down into standard Hale `locus`, `topic`, and `claims` code verified by the same compiler pipeline.
- **Habitat daemon**: An optional process host that manages local SQLite/PostgreSQL state provisioning, hot schema migrations, secret injection, and health monitoring for `.dna`-compiled workloads.

## When to Use Pure `.hl` vs. `.dna`

| Workload | Recommended Approach |
|---|---|
| Systems software, network servers, low-latency engines, CLI tools, libraries, embedded/Wasm modules, custom multi-binary fleets | **Standard `.hl`** (`hale build`, `main locus`, `fleet locus`) — full control over region layout, `placement`, FFI, and binary output with zero daemon dependencies. |
| Declarative data/workflow services hosted inside an existing Habitat deployment | **`.dna` + `.hl` handlers** — lowers declarative resource boilerplate into `.hl` loci while keeping custom domain logic in `.hl`. |

For the complete `.dna` grammar and Habitat wire contract, refer to [`spec/dna.md`](https://github.com/hale-lang/hale/blob/main/spec/dna.md) and [`spec/habitat.md`](https://github.com/hale-lang/hale/blob/main/spec/habitat.md) in the compiler repository.
