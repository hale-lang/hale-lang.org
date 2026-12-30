---
title: "Loci, Ownership & Supervision"
description: "Stateful locus components, hierarchical ownership trees, lifecycle hooks, @sealed state confinement, runtime closures, and Erlang-style on_failure supervision."
section: "Loci, Memory & Concurrency"
tier: "stable"
sourcePath: "spec/semantics.md"
---

A **`locus`** is Hale's unit of mutable state, memory ownership, sequential execution, and fault recovery. Every stateful component—from an in-memory cache or HTTP route handler to a pinned shard worker or entire application root (`main locus`)—is a `locus`.

## 1. Anatomy of a `locus`

```hale
locus RateLimiter {
    params {
        capacity: Int = 100;
        tokens:   Int = 100;
    }

    birth() {
        if self.tokens > self.capacity {
            self.tokens = self.capacity;
        }
    }

    fn take(cost: Int) -> Bool {
        if cost <= 0 || self.tokens < cost {
            return false;
        }
        self.tokens -= cost;
        return true;
    }

    fn refill() {
        self.tokens = self.capacity;
    }
}
```

- **`params { ... }`**: Declares the locus's persistent fields and default initializers. Every field lives inside the locus's private arena.
- **Construction**: `let lim = RateLimiter { capacity: 50, tokens: 50 };` allocates a fresh arena, initializes overridden and default `params`, runs `birth()`, and checks any `birth`-epoch `closure` invariants.
- **Sequential `self` invariant**: Methods on a locus always have exclusive single-threaded access to `self` without locks.

## 2. Hierarchical Ownership Tree & Lifecycle

Loci compose into a strict **single-parent tree** by declaring child loci inside `params`:

```hale
locus Shard {
    params {
        limiter: RateLimiter = RateLimiter { capacity: 500 };
        dropped: Int = 0;
    }

    fn admit(cost: Int) -> Bool {
        if !self.limiter.take(cost) {
            self.dropped += 1;
            return false;
        }
        return true;
    }
}
```

Lifecycle hooks execute deterministically along the ownership tree:

| Hook | Order | Purpose |
|---|---|---|
| `birth()` | Bottom-up (children before parent) | Validate `params`, pre-allocate buffers, register routes. |
| `run()` | Root & active autonomous children | Main execution loop for active publishers, servers, or CLI drivers. |
| `drain()` | Top-down before teardown | Stop accepting new ingress and flush in-flight bus queues. |
| `dissolve()` | Top-down, then arena release bottom-up | Close OS descriptors before wholesale $O(1)$-per-chunk arena release. |

<span id="sealed"></span>

## 3. Sealed State Confinement (`@sealed`)

By default, a parent locus can read a direct child's `params` fields. Annotating a locus with **`@sealed`** makes all of its `params` strictly private to its own methods:

```hale
@sealed
locus HmacSigner {
    params { secret_key: Int = 0x5f3759df; }

    @effects(is: { secret_use })
    fn sign(payload: Int) -> Int {
        return payload ^ self.secret_key;
    }
}
```

Any external attempt to read `self.signer.secret_key` fails typechecking. Combined with `@effects(is: { secret_use })`, architectural `claims` can then prove across the entire call and bus graph which subsystems can ever exercise `sign` (see [Topology, Dataflow & Temporal Claims](/docs/claims)).

## 4. Runtime Invariants (`closure`) & Supervision (`on_failure`)

While `fallible(E)` handles expected input/IO errors locally at the call site, **`closure`** blocks assert structural invariants over a locus's state at declared epochs (`birth`, `inline`, `tick`, `dissolve`, or `duration(...)`).

When a `closure` fails (or a method executes `violate` / `or fail`), execution aborts the current turn on that locus and invokes the parent's **`on_failure`** supervisor:

```hale
locus LedgerShard {
    params { balance: Int = 0; }

    closure solvent { epoch inline; }

    fn post_debit(amount: Int) {
        self.balance -= amount;
        if self.balance < 0 { violate solvent; }
    }
}

main locus SupervisorApp {
    params { shard: LedgerShard = LedgerShard { balance: 100 }; }

    on_failure(s: LedgerShard, err: ClosureViolation) {
        println(f"invariant {err.closure} tripped; resetting shard");
        restart(s);
    }

    run() {
        self.shard.post_debit(40);
        self.shard.post_debit(90); // trips `solvent` -> `on_failure`
    }
}

fn main() { SupervisorApp { }; }
```

### Supervision Dispositions

| Directive | Arena & Routing Effect |
|---|---|
| `restart(child)` | Runs `dissolve()`, frees and resets `child`'s entire bump arena to its initial `params`, and re-runs `birth()`. Sibling loci continue undisturbed. |
| `quarantine(child)` | Detaches `child` from bus delivery while keeping sibling shards live and preserving diagnostic state. |
| `bubble` | Escalates failure up to the next ancestor's `on_failure` handler (terminating the process with a nonzero exit code if unhandled at `main locus`). |
