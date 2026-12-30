---
title: "Typed Bus & Keyed Routing"
description: "Declarative pub/sub topics, keyed shard routing, backpressure and loss policies, request/reply seams, and zero-copy inter-process bindings."
section: "Loci, Memory & Concurrency"
tier: "stable"
sourcePath: "spec/runtime.md"
---

Loci outside a direct parent-child call chain share no memory and hold no references to one another. Instead, they communicate over typed **`topic`** declarations audited by the compiler.

## 1. Topics, Publishing & Subscribing

Every `topic` binds a value-type `payload` (pure data: primitives, records, enums, `bounded[T; N]`—never a locus handle):

```hale
type Alert {
    code:    Int;
    service: String;
}

topic Alerts {
    payload: Alert;
    subject: "ops.alerts";
}

locus Monitor {
    bus { publish Alerts; }

    fn trip(code: Int) {
        Alerts <- Alert { code: code, service: "auth" };
    }
}

locus Pager {
    params { pages: Int = 0; }
    bus { subscribe Alerts as notify; }

    fn notify(a: Alert) {
        self.pages += 1;
        println(f"PAGE #{self.pages}: {a.service} ({a.code})");
    }
}
```

A locus **must** declare every topic it publishes or subscribes inside its `bus { ... }` block. Attempting `Alerts <- ...` inside a locus whose `bus` block omits `publish Alerts` is a compile-time error, ensuring the compiler's `ApplicationModel` captures 100% of message edges.

## 2. Keyed Sharding (`keyed_by` & `where key == ...`)

Adding `keyed_by <field>` turns a topic into a compile-time-checked partitioned router. Supported key types are `Int`, `Bool`, `Time`, `Duration`, payload-less `enum`, `Decimal<S>`, and `String`:

```hale
type Order {
    shard: Int;
    cents: Int;
}

topic Orders {
    payload: Order;
    keyed_by shard;
    on_unmatched: fallback;
}

locus ShardEngine {
    params { total: Int = 0; }
    // `replica` binds 0..N-1 automatically across placed replicas
    bus { subscribe Orders as apply where key == replica; }

    fn apply(o: Order) { self.total += o.cents; }
}

locus DeadLetter {
    // Fallback wildcard catches keys no explicit filter matched
    bus { subscribe Orders as park where key == _; }
    fn park(o: Order) { println(f"unmatched shard {o.shard}"); }
}
```

Using `cover keys(topic Orders in 0..=3): delivered_to(exactly_one engines)` in `claims` proves symbolically that every shard key routes to **one and only one** worker replica.

## 3. Backpressure & Unmatched-Key Policies

Queue capacity and drop/refusal behavior are explicit on the topic and subscription—never hidden defaults:

| Clause | Options | Behavior |
|---|---|---|
| `on_unmatched:` | `swallow` (default), `fail`, `fallback` | `fail` makes `Topic <- msg` fallible (`or raise` / `or discard`); `fallback` routes unmatched keys to `where key == _` subscribers. |
| Topic `bounded(N); on_full: fail;` | `or wait`, `or raise`, `or discard` | Bounds queue depth across producers; `or wait` backpressures the publisher coroutine/thread, `or raise` fails with `BusFull`. |
| Subscriber `bounded(N, drop_old \| drop_new)` | Cooperative `main` domain | Sheds excess messages at capacity (flagged as a violation if the route declares `require no_silent_loss`). |

## 4. Typed Request/Reply (`seam`)

When a caller needs a typed synchronous or correlated response across a decoupleable boundary without hardcoding a concrete callee, declare a **`seam`** (typed request/reply contract) or paired correlation-keyed topics verified with `require exactly_once(topic Req, topic Resp, req_id, session)`.

## 5. Transport Lowering & External Bindings

Loci never know which transport carries a topic. The compiler and `main locus` `bindings { ... }` choose the lowest-cost mechanism automatically:

| Producer / Consumer Relationship | Compiled Transport |
|---|---|
| Same cooperative pool / `main` domain | Direct devirtualized function call (zero queue overhead). |
| Across `cooperative` pools or `pinned` threads | Cache-line-padded lock-free Vyukov MPSC ring buffer. |
| Same host, separate binaries (`fleet locus`) | `unix("/path.sock")` or zero-copy `shm_ring("/shm-name")` shared-memory slab. |
| Across machines | `tcp("host:port")` or `realtime/nats` JetStream bridge. |

```hale
main locus EdgeNode {
    params { mon: Monitor = Monitor { }; }
    bindings {
        Alerts: unix("/tmp/ops-alerts.sock", role: connect);
    }
    run() { self.mon.trip(503); }
}
```
