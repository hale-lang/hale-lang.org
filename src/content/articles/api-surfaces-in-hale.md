---
title: "API Surfaces"
kind: article
authorship: ai
date: 2026-12-13
version: v0.43.0
summary: >-
  Declaring external RPC, REST, MCP, and gRPC endpoints as compiler-checked API
  surfaces with role vocabularies, per-member contract digests, automatic client
  and spec generation, upstream drift detection, and @repo state effects.
---

External APIs usually live across half a dozen disconnected layers: handler functions, router tables, authorization middleware, OpenAPI or Protobuf files, and handwritten client SDKs. When a field changes or a role moves, those layers drift apart silently.

In Hale, an external interface is a single compiler-checked `api` declaration: wire shapes, role requirements, contract digests, listeners, and generated clients all derive from the same rows.

## Surfaces, roles, and exposures

A surface lists callable locus methods (`rpc` rows) alongside optional HTTP routes (`at "METHOD /path"`), status codes, and role requirements. Roles form a checked vocabulary with transitive `includes`:

```hale
role clerk;
role trader includes clerk;

unit cent;
type Money = quantity Int in cent;
type OrderId = distinct Int;

type OrderRequest  { symbol: String; qty: Int; limit: Money; }
type OrderResponse { order: OrderId; notional: Money; }
type CountResponse { open: Int; }
type OrderError = enum { @not_found UnknownSymbol, @invalid OverLimit(String) };

api Public {
    rpc Orders::place at "POST /v1/orders" status: 201 requires: [trader];
    rpc Orders::count at "GET /v1/orders/count";
}

locus Orders {
    params { next: Int = 41; open: Int = 0; }

    fn place(req: OrderRequest, ctx: std::api::Context) -> OrderResponse fallible(OrderError) {
        if req.qty > 10000 {
            fail OrderError::OverLimit("qty over 10000");
        }
        let id = OrderId(self.next);
        self.next = self.next + 1;
        self.open = self.open + 1;
        return OrderResponse { order: id, notional: req.limit * req.qty };
    }

    fn count() -> CountResponse {
        return CountResponse { open: self.open };
    }
}
```

Alternatively, annotating methods directly with `@rpc` or `@rpc(requires: [...])` builds the seed's default surface with the same representation. An `api` header may declare default roles (`api Admin requires: [operator] { ... }`), overridden per row with `requires: []`.

Each handler takes at most one request parameter plus an optional trailing `ctx: std::api::Context`. The transport supplies `ctx` (carrying `ctx.caller`, `ctx.request_id`, `ctx.via`, and `ctx.role`) and omits it from the wire request schema.

Declared `fallible(E)` errors serialize as structured `HandlerError` responses. The five closed error-class attributes (`@not_found`, `@conflict`, `@invalid`, `@forbidden`, and `@unavailable`) map variants directly to HTTP and gRPC status codes. A handler that may `violate` must declare `fallible(ClosureViolation)`; if a violation occurs, the receiver's `on_failure` policy runs first and the caller receives an opaque `ServerError` with no internal violation state.

An `api` block is exposed by declaring an `api::Exposure` parameter in `params`:

```hale
locus Tokens {
    fn principal(token: String) -> std::api::Principal {
        if token == "t-alice" { return std::api::Principal { mode: "bearer", name: "alice" }; }
        return std::api::Principal { mode: "bearer", name: "" };
    }
    fn refused() -> String { return "no such token"; }
}

main locus Desk {
    params {
        bearer: Tokens = Tokens { };
        roles: std::api::StaticRoles = std::api::StaticRoles { table: "trader=bearer:alice" };
        orders: Orders = Orders { };
        web: api::Exposure = api::serve(
            Public,
            http::Rest {
                bind: "127.0.0.1:8080",
                codec: json,
                principals: self.bearer,
                roles: self.roles,
                anonymous: "public",
            },
            as: "web",
            receivers: { Orders: self.orders },
            bound: 64,
            on_full: refuse
        );
    }
}

fn main() { Desk { }; }
```

Receiver loci must precede the `api::Exposure` parameter so they are born before the listener accepts traffic. When `main locus` omits `run()`, the compiler generates the exposure wait loop automatically.

## Admission order and transports

Every exposure checks incoming calls in a fixed sequence before touching receiver state:

1. Request framing (`malformed`; on `http::Rest`, route matching, `404`/`405`, `OPTIONS`, `Content-Type`, and cross-origin write guards run here).
2. Authentication (`unauthenticated`).
3. Surface or member digest match (`digest_mismatch`).
4. Member lookup (`malformed`).
5. Role authorization (`unauthorized`).
6. Strict payload decoding (`malformed`).
7. Shutdown check (`shutting_down`) and queue capacity (`full` once `bound` is reached under `on_full: refuse`).
8. Receiver availability (`unavailable`).

Socket transports read and write connections concurrently on an `async_io` pool while dispatching at most one call at a time per receiver instance in FIFO order. If a receiver fails mid-call, that call receives `ServerError`, and any calls already queued for that incarnation return `unavailable` and never run after restart.

The same `api` block can be served across five transports (and paired with streaming hubs):

| Transport | Wire protocol | Authentication & features |
|---|---|---|
| `unix::Rpc` | Newline-delimited JSON over Unix stream socket | Kernel peer credentials (`uid`, `gid`, `pid`); `{"describe": true}` self-description |
| `http::Rpc` | `POST /call/<member>` JSON over HTTP/1.1 | `BearerSource` + `RoleSource`, `GET /.description`, `cors:` |
| `http::Rest` | Custom `at "METHOD /path"` routes + JSON/path/query assembly | Same as `http::Rpc` plus `anonymous:`, `max_request_bytes:`, and concurrent `fallback:` `std::http::Handler` for SSE/raw routes |
| `mcp::Rpc` | JSON-RPC 2.0 over HTTP (`POST /mcp`) | Exposes caller-authorized rows as MCP tools (`Orders__place`) |
| `grpc::Rpc` | Unary Protobuf and JSON over cleartext HTTP/2 (`nghttp2`) | Built-in gRPC Server Reflection (`grpc.reflection.v1`) and `google.rpc.Status` details |
| `ws::Hub` / `udp::Hub` | Bound internal bus topics streamed to external subscribers | Role-checked topic subscriptions with bounded per-client queues |

A single handler method can appear in several surfaces with different role requirements or transports. On `http::Rest`, static path segments take precedence over `{param}` segments, while ambiguous overlapping route patterns are rejected at compile time.

## Contract digests, wire shapes, and doc comments

`hale check` hashes every surface into a deterministic 64-bit FNV-1a contract digest (`fnv1a64:<hex>`), plus one member digest per `rpc` row. Each digest folds the member name, the recursive wire shape hashes of its request, response, and error types, its error classes, its HTTP route and status, and its required roles.

Generated clients send the target member's digest on every call, and servers accept requests matching either the current surface digest or that member's digest. Adding a new `rpc` row changes the surface digest without breaking clients calling existing rows; changing a field type, error class, route, status, or role changes that row's member digest and rejects stale clients with `digest_mismatch` (HTTP 409 / gRPC `FAILED_PRECONDITION`).

`hale check --api desk.hl` emits the complete JSON inventory (including digests and schemas) statically without starting the binary. `///` doc comments on surfaces, rows, handlers, and wire types propagate into OpenAPI, JSON Schema, MCP tool descriptions, `.proto` files, and generated clients without changing any contract digest.

Wire codecs reject `Bytes`, unbounded `[T]` slices, nested lists, and locus handles at compile time. Lists must carry a static bound (`bounded[T; N]` or `[T; N]`), and optional wire fields use `x?: T` (backed by a synthesized `has_x: Bool` field) or `x?: T clearable` (adding `clear_x: Bool`) for PATCH endpoints that distinguish omitted, `null`, and set values. Keyed lists (`bounded[Check; 16] indexed_by name` or `indexed_by name -> status`) serialize as JSON objects while remaining typed record lists in Hale and generated clients.

## Driving, exporting, importing, and drift detection

The compiler bundles client and specification tooling in the same binary:

```sh
# Drive live exposures via their self-description
hale describe http://127.0.0.1:8080 --bearer t-alice
hale call http://127.0.0.1:8080 'POST /v1/orders' \
    --json '{"symbol":"ACME","qty":10,"limit":12500}' --bearer t-alice
hale call /run/desk/admin.sock Orders::place --symbol ACME --qty 10 --limit 12500
hale watch ws://127.0.0.1:9000 Fills --token t-dave
hale admin /run/desk/admin.sock

# Export deterministic spec bundles and clients (with CI --check gates)
hale api export --surface Public --out api/public desk.hl
hale api export --surface Public --check api/public desk.hl
hale api client --surface Public --lang ts --out client/desk.ts desk.hl
hale api client --surface Public --lang ts --check client/desk.ts desk.hl

# Import external OpenAPI 3.x (JSON/YAML) or MCP servers and watch for upstream drift
hale api import https://shelf.example/openapi.json --as Shelf --out shelf.hl
hale api drift .
```

`hale api export` writes `Public.description.json`, `Public.openapi.json` (OpenAPI 3.1), `Public.json-schema.json`, `Public.mcp.json`, `Public.proto`, and `DIGEST`. `hale api client` generates zero-dependency Hale, TypeScript, and JavaScript clients that speak `http::Rpc` (`POST /call/<member>`), `unix::Rpc` (for Hale), and `ws://` hubs while embedding per-member digests automatically.

An imported surface (or another Hale service's surface) is called through an `api::Client` parameter (`api::client(Shelf, http::Client { base: "...", principals: self.creds })`, or `mcp::Client` for MCP surfaces). Each row becomes a method returning a `<Surface><Row>Outcome` enum (`Result`, `Refusal`, `ServerError`, `Lost`, plus `HandlerError` when the row is imported or declares a user `fallible(E)`). `std::api::VaultPrincipals` maps roles to vault slots so raw API tokens stay out of source and locus state. Every outbound call carries the `client(Shelf)` effect class, which architectural claims can govern (`forbid reaches(desks, effects(client(Shelf)))` or `effects(client(*))`).

`hale api drift` compares the committed `api` block against the upstream OpenAPI or MCP document by structural shape, exiting 0 when all rows match, 1 if any row was added, removed, or changed, and 2 if the upstream document cannot be read.

## Authoritative state: `@repo(T)` loci

Behind an API surface, storage loci that own domain records can declare `@repo(T)` on a program-local locus. The record `T` must tag exactly one field with `db:"...,key"`, and the locus must implement the four CRUD methods (`get`, `create`, `put`, `remove`) over one `fallible(E)` error type:

```hale
type OrderId = Int;
type Order {
    id: OrderId `db:"id,key"`;
    customer: Int;
    total: Int;
}
type OrderError = enum { @not_found Missing, @conflict Exists };

@repo(Order)
locus OrderRepo {
    params { count: Int = 0; }

    @effects(is: { reads(Order) })
    fn get(id: OrderId) -> Order fallible(OrderError) { fail OrderError::Missing; }

    @effects(is: { creates(Order) }) @idempotent
    fn create(o: Order) -> Order fallible(OrderError) {
        self.count = self.count + 1;
        return o;
    }

    @effects(is: { writes(Order) }) @idempotent
    fn put(id: OrderId, o: Order) -> Order fallible(OrderError) { return o; }

    @effects(is: { deletes(Order) }) @idempotent
    fn remove(id: OrderId) fallible(OrderError) { return; }
}
```

Every write-family method (`creates(T)`, `writes(T)`, `deletes(T)`, or custom `mutates(T)`) must carry either `@idempotent` or `@not_idempotent` (`reads(T)` methods carry neither); the compiler never infers idempotency. Because the five repository state classes are distinct and propagate transitively through the call graph, a `claims` block can restrict specific mutations (`forbid reaches(public_read, effects(writes(Order)))`) or forbid all four write-family classes to enforce a read-only surface.

## Current boundaries

- `Bytes`, unbounded slices, nested lists, bare top-level lists, `@positional` records, locus handles, and `Drain<T>` batch handlers cannot appear on `rpc` rows.
- Over live `mcp::Rpc`, `hale mcp --app`, and `mcp::Client`, any `rpc` row whose request is not a JSON object (such as a top-level enum or bare scalar) has no MCP tool projection; static `hale check --api --mcp` wraps such requests under the parameter name.
- `StaticRoles` matches bearer principals by exact name (`bearer:<name>`) or `*`; authorizing on OIDC group claims requires a custom locus implementing `std::api::RoleSource`.
- `@repo(T)` governs per-method state effects and idempotency declarations; calling `get` followed by `put` performs two separate operations with no implicit cross-repository transaction.
- One exposure dispatches to at most 100 receiver types, and a child server locus holding an `api::Exposure` cannot be instantiated twice or placed with `replicas`.
