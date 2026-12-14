---
title: "API Surfaces"
kind: article
authorship: ai
section: Systems
order: 2
version: v0.43.0
summary: >-
  An external API declared once, as rows the compiler checks: who may call what,
  at which route, under which contract digest. Specs, clients, drift checks,
  and @repo state effects all derive from the same rows.
---

A role moves from middleware to a handler check; the OpenAPI file still lists the old requirement; the TypeScript SDK still sends the old field. Every layer passes its own tests, and the drift shows up only when a client hits production.

In Hale, an external interface is a single compiler-checked `api` declaration of `rpc` rows. Wire shapes, role requirements, contract digests, exported specs, and generated clients all derive from the same rows.

## One declaration, every layer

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

`@rpc` or `@rpc(requires: [...])` on a method is the short form: it builds the seed's default surface with the same representation. An `api` header may declare default roles (`api Admin requires: [operator] { ... }`), overridden by a row's own `requires:` (`requires: []` for none).

Each handler takes at most one request parameter plus an optional trailing `ctx: std::api::Context`. The transport supplies `ctx` (carrying `ctx.caller`, `ctx.request_id`, `ctx.via`, and `ctx.role`) and omits it from the wire request schema.

Declared `fallible(E)` errors serialize as structured `HandlerError` responses. The five closed error-class attributes (`@not_found`, `@conflict`, `@invalid`, `@forbidden`, and `@unavailable`) map enum variants directly to HTTP and gRPC status codes. Calling `Orders::place` with `qty: 20000` returns HTTP `422` with `Hale-Error-Class: invalid` and body `{"OverLimit":"qty over 10000"}`.

A handler that may `violate` must declare `fallible(ClosureViolation)`. If a violation occurs, the receiver's owner's `on_failure` runs first; if supervision lets execution return, the caller receives an opaque server error (`{"refusal":{"kind":"server"}}`) that reveals nothing of the internal violation (if supervision exits the process, the caller sees a transport failure).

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
        roles: std::api::StaticRoles = std::api::StaticRoles {
            table: "trader=bearer:alice",
            known: "clerk trader",
        };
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

`StaticRoles.known` lists the program's declared roles so `birth()` refuses typos in `table` at startup. Receiver loci must precede the `api::Exposure` parameter so they are born before the listener accepts traffic. When `main locus` omits `run()`, the compiler gives it `run() { self.web.wait(); }`.

## What happens before a handler runs

Every exposure checks incoming calls in a fixed sequence before touching receiver state:

1. Request framing (`malformed`; on `http::Rest`, route matching, `404`/`405`, `OPTIONS`, `Content-Type`, and cross-origin write guards run here).
2. Authentication (`unauthenticated`).
3. Surface or member digest match (`digest_mismatch`).
4. Member lookup (`malformed`).
5. Role authorization (`unauthorized`).
6. Strict payload decoding (`malformed`).
7. Shutdown check (`shutting_down`) and queue capacity (`full` once `bound` is reached under `on_full: refuse`).
8. Receiver availability (`unavailable`).

Socket transports read and write connections concurrently on an `async_io` pool while dispatching at most one call at a time per receiver instance in FIFO order. If a receiver fails mid-call, the owner's `on_failure` runs first; if supervision lets execution return, that call receives the server error, and any calls already queued for that incarnation return `unavailable` and never run after restart.

The same `api` block can be served across five socket transports, plus streaming hubs (which can carry `rpc` rows too) and the in-process `std::api::test::Rpc`:

| Transport | Wire protocol | Authentication & features |
|---|---|---|
| `unix::Rpc` | Newline-delimited JSON over Unix stream socket | Kernel peer credentials (`uid`, `gid`, `pid`); `{"describe": true}` self-description |
| `http::Rpc` | `POST /call/<member>` JSON over HTTP/1.1 | `BearerSource` + `RoleSource`, `GET /.description`, `cors:` |
| `http::Rest` | Custom `at "METHOD /path"` routes + JSON/path/query assembly | Same as `http::Rpc` plus `anonymous:`, `max_request_bytes:`, and an unqueued `fallback:` `std::http::Handler` (interleaved per connection) for SSE/raw routes |
| `mcp::Rpc` | JSON-RPC 2.0 over HTTP (`POST /mcp`) | Exposes caller-authorized rows as MCP tools (`Orders__place`) |
| `grpc::Rpc` | Unary Protobuf and JSON over cleartext HTTP/2 (`nghttp2`) | Built-in gRPC Server Reflection (`grpc.reflection.v1`) and `google.rpc.Status` details |
| `ws::Hub` / `udp::Hub` | Bound internal bus topics streamed to external subscribers | Role-checked topic subscriptions with bounded per-client queues |

A single handler method can appear in several surfaces with different role requirements or transports. On `http::Rest`, static path segments take precedence over `{param}` segments, while ambiguous overlapping route patterns are rejected at compile time.

## The digest is the contract

`hale check` hashes every surface into a deterministic 64-bit FNV-1a contract digest (`fnv1a64:<hex>`), plus one member digest per `rpc` row. Each digest folds the member name, the recursive wire shape hashes of its request, response, and error types, its error classes, its HTTP route and status, and its required roles.

Generated clients send the target member's digest on every call, and servers accept requests matching either the current surface digest or that member's digest. Adding a new `rpc` row changes the surface digest without breaking clients calling existing rows; changing a field type, error class, route, status, or role changes that row's member digest and rejects stale clients with `digest_mismatch` (HTTP 409 / gRPC `FAILED_PRECONDITION`).

`hale check --api desk.hl` emits the complete JSON inventory (including digests and schemas) statically without starting the binary. `///` doc comments on surfaces, rows, handlers, and wire types propagate into OpenAPI, JSON Schema, MCP tool descriptions, `.proto` files, and generated clients without changing any contract digest.

Wire codecs reject `Bytes`, unbounded `[T]` slices, nested lists, bare top-level lists, and locus handles at compile time; lists must carry a static bound (`bounded[T; N]` or `[T; N]`). Optional wire fields use `x?: T` (backed by a synthesized `has_x: Bool` field) or `x?: T clearable` (adding `clear_x: Bool`) for PATCH endpoints that distinguish omitted, `null`, and set values. Keyed lists (`bounded[Check; 16] indexed_by name` or `indexed_by name -> status`) serialize as JSON objects while remaining typed record lists in Hale and generated clients.

## The same rows, outside the program

Everything outside the program reads the same rows:

```sh
# Drive the live Desk exposure via its self-description
hale describe http://127.0.0.1:8080 --bearer t-alice
hale call http://127.0.0.1:8080 'POST /v1/orders' \
    --json '{"symbol":"ACME","qty":10,"limit":12500}' --bearer t-alice

# Other endpoints (when a program exposes unix::Rpc or ws::Hub)
hale call /run/desk/admin.sock Orders::place --symbol ACME --qty 10 --limit 12500
hale watch ws://127.0.0.1:9000 Fills --token t-dave
hale admin /run/desk/admin.sock

# Export deterministic spec bundles and clients (with CI --check gates)
hale api export --surface Public --out api/public desk.hl
hale api export --surface Public --check api/public desk.hl
hale api client --surface Public --lang ts --out desk.ts desk.hl
hale api client --surface Public --lang ts --check desk.ts desk.hl

# Import external OpenAPI 3.x (JSON/YAML) or MCP servers and watch for upstream drift
hale api import https://shelf.example/openapi.json --as Shelf --out shelf.hl
hale api drift .
```

Running `hale describe` against the live `Desk` server above prints only the rows `alice`'s token is authorized to call, along with the contract digest and unit wire tags:

```text
Public@fnv1a64:05f9236275aee4cb/web  [http 127.0.0.1:8080]
caller: bearer alice; roles: trader
  Orders::count() -> CountResponse  requires: -
  Orders::place(symbol: String, qty: Int, limit: Int (Money, q(cent))) -> OrderResponse, error OrderError  requires: trader
```

`hale api export` writes `Public.description.json`, `Public.openapi.json` (OpenAPI 3.1), `Public.json-schema.json`, `Public.mcp.json`, `Public.proto`, and `DIGEST`. `hale api client` generates zero-dependency Hale, TypeScript, and JavaScript clients that embed per-member digests and speak `http::Rpc` (`POST /call/<member>`), `unix::Rpc` (for Hale), and `ws://` hubs. Because `http::Rest` serves routed rows only at their declared paths, a surface called by generated clients or `api::Client` is also exposed over `http::Rpc` (or called by route with `hale call`).

An imported surface (or another Hale service's surface) is called through an `api::Client` parameter (`api::client(Shelf, http::Client { base: "...", principals: self.creds })`, or `mcp::Client` for MCP surfaces). Each row becomes a method returning a `<Surface><Row>Outcome` enum (`Result`, `Refusal`, `ServerError`, `Lost`, plus `HandlerError` when the row is imported or declares a user `fallible(E)`).

To keep raw tokens out of source and locus state, `std::api::VaultPrincipals` maps roles to vault slots. Every outbound call carries the `client(Shelf)` effect class, so architectural claims can govern external clients (`forbid reaches(desks, effects(client(Shelf)))` or `effects(client(*))`).

`hale api drift` compares the committed `api` block against the upstream OpenAPI or MCP document by structural shape, exiting 0 when all rows match, 1 if any row was added, removed, or changed, and 2 if the upstream document cannot be read.

## State behind the surface

A surface says who may call what. It says nothing about which calls change state. `@repo(T)` on a program-local storage locus adds that contract: the record `T` tags one field with `db:"...,key"`, and the locus implements the four CRUD methods (`get`, `create`, `put`, `remove`) over one `fallible(E)` error type:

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

Every write-family method (`creates(T)`, `writes(T)`, `deletes(T)`, or `mutates(T)`) must carry either `@idempotent` or `@not_idempotent` (`reads(T)` methods carry neither); the compiler never infers idempotency.

Because the five repository state classes are distinct and propagate transitively through the call graph, a `claims` block can restrict specific mutations (`forbid reaches(public_read, effects(writes(Order)))`) or forbid all four write-family classes to enforce a read-only surface:

```text
type error: claim `ro_c` violated: `public_read` reaches `effects(creates(Order))` — witness: `Writer::make` -> `OrderRepo::create`
```

## What a surface is, and is not

- `Bytes`, unbounded slices, nested lists, bare top-level lists, `@positional` records, locus handles, and `Drain<T>` batch handlers cannot appear on `rpc` rows.
- Over live `mcp::Rpc` and `hale mcp --app`, any `rpc` row whose request is not a JSON object (such as a top-level enum or bare scalar) has no MCP tool projection, and `mcp::Client` refuses such a surface at compile time; static `hale check --api --surface NAME --mcp` wraps such requests under the parameter name.
- `StaticRoles` matches bearer principals by exact name (`bearer:<name>`) or `*`; authorizing on OIDC group claims requires a custom locus implementing `std::api::RoleSource`.
- `@repo(T)` governs per-method state effects and idempotency declarations. Atomicity is per operation: a `get` followed by a `put` is two operations, and nothing spanning two repositories is promised.
- One exposure dispatches to at most 100 receiver types, and a child server locus holding an `api::Exposure` cannot be instantiated twice or placed with `replicas`.

The row is the contract. Everything that crosses the boundary is generated from it or checked against it.
