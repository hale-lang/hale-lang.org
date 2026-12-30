---
title: "API Surfaces, REST, gRPC & MCP"
description: "Declarative api surfaces, role-based access control, strict wire codecs, contract digests, multi-transport serving (HTTP REST, HTTP RPC, Unix sockets, gRPC, MCP, WebSocket hubs), OpenAPI/Protobuf export, and typed client generation."
section: "Stdlib, Systems & Toolchain"
tier: "stable"
sourcePath: "spec/api.md"
---

Idiomatic Hale services do not hand-roll HTTP routers, JSON body parsers, or status-code plumbing. Instead, you declare an **`api` surface** naming locus methods and serve it over one or more transports with **`api::serve`**.

From a single `api` declaration, the compiler:

- Generates strict request, response, and error wire codecs (rejecting malformed payloads before handler code runs).
- Enforces **`role`** grants (`requires: [...]`) and maps domain error variants (`@not_found`, `@conflict`, `@invalid`) to HTTP and gRPC status codes.
- Computes 64-bit FNV-1a **surface and member contract digests** (`fnv1a64:...`) so stale clients fail closed with `digest_mismatch`.
- Serves live self-descriptions (`/.description`) consumed by `hale describe`, `hale call`, `hale watch`, `hale admin`, and `hale mcp`.
- Exports **OpenAPI 3.1**, **JSON Schema**, **Protobuf v3 (`.proto`)**, and **MCP** bundles (`hale api export`) plus zero-dependency **Hale, TypeScript, and JavaScript clients** (`hale api client`).

## 1. Declaring an `api` Surface & Serving `http::Rest`

```hale
role trader;

unit cent;
type Money   = quantity Int in cent;
type OrderId = distinct Int;

/// Request to place a limit order.
type PlaceOrder {
    symbol: String;
    qty:    Int;
    limit:  Money;
}

type OrderPlaced {
    order:    OrderId;
    notional: Money;
}

type OrderKey {
    order: OrderId;
}

type OrderError = enum {
    @invalid   OverLimit(Int),
    @not_found UnknownOrder(OrderId),
};

/// Public trading surface.
api Trading {
    rpc Orders::get    at "GET /v1/orders/{order}";
    rpc Orders::place  at "POST /v1/orders" status: 201;
    rpc Orders::cancel at "DELETE /v1/orders/{order}"
        status: 204 requires: [trader];
}

locus Tokens {
    fn principal(tok: String) -> std::api::Principal {
        if tok == "tok-alice" {
            return std::api::Principal { mode: "bearer", name: "alice" };
        }
        return std::api::Principal { mode: "bearer", name: "" };
    }
    fn refused() -> String { return "invalid bearer token"; }
}

locus Orders {
    params { next: Int = 100; }

    fn get(k: OrderKey) -> OrderPlaced fallible(OrderError) {
        if Int(k.order) < 100 || Int(k.order) >= self.next {
            fail OrderError::UnknownOrder(k.order);
        }
        return OrderPlaced { order: k.order, notional: 0cent };
    }

    fn place(req: PlaceOrder) -> OrderPlaced fallible(OrderError) {
        if req.qty <= 0 || req.qty > 10000 {
            fail OrderError::OverLimit(req.qty);
        }
        let id = OrderId(self.next);
        self.next += 1;
        return OrderPlaced {
            order: id,
            notional: req.limit * req.qty,
        };
    }

    fn cancel(
        k: OrderKey,
        ctx: std::api::Context
    ) fallible(OrderError) {
        if Int(k.order) < 100 || Int(k.order) >= self.next {
            fail OrderError::UnknownOrder(k.order);
        }
        println(f"order {Int(k.order)} cancelled by {ctx.caller.name}");
    }
}

main locus Desk {
    params {
        auth:   Tokens = Tokens { };
        roles:  std::api::StaticRoles = std::api::StaticRoles {
            table: "trader=bearer:alice",
        };
        orders: Orders = Orders { };
        web:    api::Exposure = api::serve(
            Trading,
            http::Rest {
                bind: "127.0.0.1:8080",
                codec: json,
                principals: self.auth,
                roles: self.roles,
                anonymous: "public",
            },
            as: "web",
            bound: 64,
            on_full: refuse,
        );
    }
    placement { web: cooperative(pool = io) where async_io; }
}

fn main() { Desk { }; }
```

### Key Mechanics

- **Automatic request assembly (`http::Rest`)**: Path parameters (`{order}`), URL query parameters (`?qty=5`), and JSON request body fields merge into the handler's single request struct (`OrderKey`, `PlaceOrder`) and validate strictly before `Orders` is called.
- **Trailing `std::api::Context`**: Any handler may accept an optional second parameter `ctx: std::api::Context` (`ctx.caller.name`, `ctx.via`, `ctx.role`, `ctx.request_id`), omitted automatically from the wire schema.
- **Per-receiver serialization**: Connections read and write concurrently on the `async_io` coroutine pool, while calls into `self.orders` serialize one turn at a time in FIFO order with zero locks.
- **`@rpc` shorthand**: For quick internal services without custom REST paths, annotate locus methods directly with `@rpc` or `@rpc(requires: [trader])` to populate the seed's default surface.

## 2. Error Classes & Transport Refusals

Annotating `fallible(E)` enum variants selects exact HTTP and gRPC status codes while folding into the surface's contract digest:

| Variant Annotation | HTTP Status | gRPC Status | `Hale-Error-Class` |
|---|---|---|---|
| *(unannotated)* | `422 Unprocessable Content` | `FAILED_PRECONDITION` | *(omitted)* |
| `@not_found` | `404 Not Found` | `NOT_FOUND` | `not_found` |
| `@conflict` | `409 Conflict` | `ABORTED` | `conflict` |
| `@invalid` | `422 Unprocessable Content` | `INVALID_ARGUMENT` | `invalid` |
| `@forbidden` | `403 Forbidden` | `PERMISSION_DENIED` | `forbidden` |
| `@unavailable` | `503 Service Unavailable` | `UNAVAILABLE` | `unavailable` |

Before a handler runs, transport admission checks caller credentials (`401 unauthenticated`), contract/member digest (`409 digest_mismatch`), role grants (`403 unauthorized`), wire schema (`400 malformed`), and queue depth (`429 full` under `on_full: refuse`).

## 3. Built-In Transports & Streaming Hubs

The exact same `api` surface can be served over six transports without touching handler code:

| Transport | Protocol & Auth | Typical Use |
|---|---|---|
| `http::Rest` | HTTP/1.1 REST routes (`at "METHOD /path"`), CORS, optional `fallback:` raw handler & mounted `hubs:`. | Public web & partner APIs. |
| `http::Rpc` | HTTP/1.1 `POST /call/<Locus::fn>` + `GET /.description` with bearer tokens. | Service-to-service HTTP RPC. |
| `unix::Rpc` | Newline-delimited JSON over Unix domain sockets authenticated via kernel `uid`/`gid`/`pid`. | Local control planes, daemons, CLI sockets. |
| `grpc::Rpc` | Cleartext HTTP/2 unary gRPC (Protobuf + JSON framing) with built-in gRPC Server Reflection. | Polyglot microservice meshes. |
| `mcp::Rpc` | HTTP JSON-RPC 2.0 Model Context Protocol (`tools/list`, `tools/call`). | Exposing typed, role-gated tools directly to LLM agents. |
| `intra_process::Rpc` | In-process serialized request/reply (`on_full: wait`, static deadlock detection). | Sharing a single-owner resource (e.g. DB pool) across loci. |

To stream internal bus `topic` events out to WebSocket or UDP subscribers with live role enforcement and sequence-gap tracking, declare `ws::Hub` (mountable on `http::Rest` via `hubs: [("/ws", self.hub)]`) or `udp::Hub` and bind topics in `bindings { Fills: self.hub requires: [trader], bound: 64, on_full: drop_old; }`.

## 4. CLI Driving, OpenAPI/Proto Export & Typed Clients

Every served exposure is self-describing (`///` doc comments on surfaces, rows, records, fields, and variants travel into every output format):

```sh
# 1. Inspect static API inventory & contract digests without running
hale check --api desk.hl

# 2. Query live exposure description & invoke endpoints from the terminal
hale describe http://127.0.0.1:8080 --bearer tok-alice
hale call http://127.0.0.1:8080 Orders::place \
  --symbol ETH --qty 10 --limit 312500 --bearer tok-alice

# 3. Export OpenAPI 3.1, JSON Schema, Protobuf v3 (.proto), and MCP specs
hale api export --surface Trading --out api/trading desk.hl
hale api export --surface Trading --check api/trading desk.hl

# 4. Generate zero-dependency typed clients (Hale, TypeScript, JavaScript)
hale api client --surface Trading --lang ts   --out web/trading.ts desk.hl
hale api client --surface Trading --lang hale --out cli/trading.hl desk.hl
```
