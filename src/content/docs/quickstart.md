---
title: "Quickstart & First Service"
description: "Install the single-binary Hale toolchain, compile a standalone CLI, grow a sharded service, and discharge your first automatic Lean 4 proof."
section: "Getting Started"
tier: "stable"
---

The `hale` executable bundles the LLVM 18 compiler, Lotus C runtime, standard library, formatter, test/benchmark runners, Lean 4 proof emitter, and LSP server in one binary.

## 1. Install Prebuilt Toolchain

On Linux (`x86_64`, `aarch64`) and macOS (`aarch64`):

```sh
curl -fsSL https://hale-lang.org/install.sh | sh
export PATH="$HOME/.hale/bin:$PATH"
hale --version
```

The installer verifies the archive SHA-256 digest before unpacking into `~/.hale/bin/hale`. To install a nightly build, pass `HALE_VERSION=nightly`.

<span id="source"></span>

## 2. Building from Source

Building `hale` from source requires a stable Rust toolchain, **LLVM 18** (`llvm-config-18`), `clang`, OpenSSL headers, and `zlib`:

```sh
# Ubuntu / Debian
sudo apt-get install llvm-18-dev libclang-18-dev clang-18 \
  libssl-dev zlib1g-dev pkg-config

# macOS (Homebrew)
brew install llvm@18 openssl@3

git clone https://github.com/hale-lang/hale.git
cd hale
LLVM_SYS_180_PREFIX="$(llvm-config-18 --prefix)" \
  cargo build --release
```

## 3. Single-File CLI Program

Hale does not require a `locus` or project manifest for scripts and CLI utilities. Save `convert.hl`:

```hale
fn parse_celsius(raw: String) -> Int fallible(ParseError) {
    return std::str::parse_int(raw) or raise;
}

fn main() {
    let raw = std::env::arg_or(1, "100");
    let c = parse_celsius(raw) or {
        println(f"invalid integer: {raw}");
        return;
    };
    println(f"{c}C = {c * 9 / 5 + 32}F");
}
```

Typecheck, run, or emit a standalone native executable:

```sh
hale check convert.hl
hale run convert.hl -- 37
hale build convert.hl -o convert
```

## 4. Growing into a Sharded Service

When state outlives a single function call or work must fan out across threads, group state into **`locus`** declarations and connect them over a **`topic`**. Save `queue.hl`:

```hale
type Job {
    shard: Int;
    name:  String;
}

topic Jobs {
    payload: Job;
    keyed_by shard;
    on_unmatched: fallback;
}

locus Worker {
    params { processed: Int = 0; }
    bus { subscribe Jobs as handle where key == replica; }

    closure healthy { epoch inline; }

    fn handle(j: Job) {
        if len(j.name) == 0 { violate healthy; }
        self.processed += 1;
        println(f"[shard {j.shard}] ran {j.name} (#{self.processed})");
    }
}

locus Producer {
    bus { publish Jobs; }
    fn enqueue(shard: Int, name: String) {
        Jobs <- Job { shard: shard, name: name };
    }
}

locus DeadLetter {
    bus { subscribe Jobs as park where key == _; }
    fn park(j: Job) { println(f"unmatched shard {j.shard}"); }
}

group workers = { Worker };

main locus QueueService {
    params {
        p:   Producer   = Producer { };
        w:   Worker     = Worker { };
        dlq: DeadLetter = DeadLetter { };
    }
    bus { }
    placement { w: pinned(cores = 0..2, replicas = 2); }

    on_failure(child: Worker, err: ClosureViolation) {
        restart(child);
    }

    claims {
        all_shards_routed:
            cover keys(topic Jobs in 0..=1):
                delivered_to(exactly_one workers);
        single_producer:
            count publishers(topic Jobs) == 1;
    }

    run() {
        self.p.enqueue(0, "resize");
        self.p.enqueue(1, "transcode");
        std::time::sleep(50ms);
    }
}

fn main() { QueueService { }; }
```

Try changing `0..=1` in `all_shards_routed` to `0..=3` and run `hale check queue.hl`: **verification rejects the build** because 2 worker replicas cover shards `0..=1`, leaving shards `2..=3` uncovered by `workers`:

```text
error: claim `all_shards_routed` violated: not every key of `Jobs`
  reaches exactly one registration of `workers` — uncovered: keys 2..=3
```

With `in 0..=1`, `hale check queue.hl` passes cleanly:

- **Two pinned OS threads** (`replicas = 2` on cores `0..2`), each owning a private `Worker` arena with zero locks.
- **Compile-time shard bijection** (`cover keys` proves keys `0..=1` map 1-to-1 onto worker replicas).
- **Supervised arena recovery** (`on_failure` resets and restarts a failed `Worker` without taking down sibling shards).

## 5. Proving Code Automatically (Lean 4)

You never write proof tactics or Lean syntax to prove properties in Hale. You state requirements in `claims { ... }` using ordinary Hale expressions, and the compiler synthesizes the certificates and Lean 4 theorems automatically.

Save `proof.hl`:

```hale
fn clamp_positive(x: Int) -> Int {
    if x < 0 { return 0; }
    return x;
}

fn fast_triple(x: Int) -> Int { return x + x + x; }
fn spec_triple(x: Int) -> Int { return x * 3; }

locus Escrow {
    params {
        committed: Int = 0;
        staged:    Int = 0;
    }

    fn stage(amount: Int) {
        if amount >= 0 { self.staged = amount; }
        else { self.staged = 0; }
    }

    fn commit() {
        self.committed = self.staged;
    }
}

group clamps  = { clamp_positive };
group triples = { fast_triple };
group escrows = { Escrow };

main locus VerifiedApp {
    claims {
        // 1. Universal postcondition over all 2^64 signed 64-bit inputs
        non_negative:
            require ensures(all clamps, result >= 0);

        // 2. Bit-exact equivalence across all 64-bit two's-complement words
        triple_equiv:
            require refines(all triples, spec_triple);

        // 3. Inductive state invariant (auto-infers `staged >= 0`)
        escrow_safe:
            require invariant(all escrows, committed >= 0);
    }
}

fn main() { VerifiedApp { }; }
```

Run the verifier at whichever assurance depth your workflow needs:

```sh
# 1. Instant built-in verification (types, claims, 64-bit words, induction)
hale verify proof.hl

# 2. Emit a standalone Lean 4 package (0 `sorry`), check determinism & run `lake build`
hale verify proof.hl --lean ./proof-lean --lean-derive
hale verify proof.hl --lean-check ./proof-lean
hale verify proof.hl --check-lean ./proof-lean

# 3. Build and extend proofs down to the decoded x86-64 / ARM64 / Wasm32 binary
hale build proof.hl -o ./proof
hale verify proof.hl --lean ./proof-lean --lean-artifact ./proof
```

For release builds, `hale build proof.hl --verified-command <N> -o ./proof` stages the linked binary and runs the Lean package check, `hale ingest-lean` dependency audit, and dual-kernel proof replay before publishing the executable.

Because Hale reasons over real 64-bit two's-complement machine words (`BitVec 64`) rather than idealized mathematical integers, overflow bugs fail immediately with concrete counterexamples. If you write `fn next(x: Int) -> Int { return x + 1; }` and claim `result > x`, `hale verify` refutes it at `x = 9223372036854775807` (`Int::MAX`), where hardware wraps to `Int::MIN`. See [Functional Specs & Lean 4 Proofs](/docs/lean-proofs) for session `exactly_once`, `noninterference`, and `constant_time` binary proofs.

## 6. Multi-File Project Skeleton

For larger projects, initialize a directory workspace (`seed`):

```sh
hale init myservice
cd myservice
hale check .
hale test
```

A standard project layout uses directory-level compilation units (**seeds**):

```text
myservice/
  hale.toml          # package metadata, [deps], [ffi]
  hale.lock          # pinned commit SHAs from `hale fetch`
  main.hl            # binary entry seed (`fn main()`)
  worker/
    worker.hl        # imported via `import "./worker" as worker;`
  vendor/            # git dependencies fetched by `hale fetch`
```

Next: walk through all core syntax constructs in the [Language Tour](/docs/tour).
