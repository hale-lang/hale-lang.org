// Literate full example — idiomatic Hale `api` surface.
// Sections' `code` fields concatenate ('\n\n'-joined) to the EXACT
// program `scripts/capture-examples.mjs` checks and breaks.
export const full = {
  slug: 'everyday-api',
  tier: 'everyday',
  file: 'orders-api.hl',
  title: 'A self-describing API surface',
  tagline:
    'One `api` block gives you strict wire codecs, role-based access control, REST/gRPC/Unix/MCP serving, OpenAPI & Protobuf specs, and typed TypeScript/Hale clients.',
  intro:
    'Idiomatic Hale services do not hand-roll HTTP routers, JSON body parsers, or status-code plumbing. You declare domain types, an `Orders` locus with ordinary typed methods, and an `api` surface naming which methods are exposed and which `role` each requires. From that one table, the compiler generates strict wire codecs, hashes a 64-bit contract digest, serves HTTP REST (or gRPC, Unix sockets, or MCP), and exports OpenAPI 3.1 specs and zero-dependency clients.',
  sections: [
    {
      id: 'types',
      code: 'role trader;\n\nunit cent;\ntype Money   = quantity Int in cent;\ntype OrderId = distinct Int;\n\n/// Request to place a limit order.\ntype PlaceOrder {\n    symbol: String;\n    qty:    Int;\n    limit:  Money;\n}\n\ntype OrderPlaced {\n    order:    OrderId;\n    notional: Money;\n}\n\ntype OrderKey {\n    order: OrderId;\n}\n\ntype OrderError = enum {\n    @invalid   OverLimit(Int),\n    @not_found UnknownOrder(OrderId),\n};',
      prose:
        'Wire types carry real domain constraints rather than bare integers: `Money` is a `cent` quantity, `OrderId` is a `distinct Int`, and `OrderError` annotates its variants with `@invalid` (HTTP `422` / gRPC `INVALID_ARGUMENT`) and `@not_found` (HTTP `404` / gRPC `NOT_FOUND`). `///` doc comments travel into generated OpenAPI, Protobuf, MCP tool schemas, and TypeScript clients.',
    },
    {
      id: 'locus',
      code: 'locus Orders {\n    params {\n        next: Int = 100;\n        open: Int = 0;\n    }\n\n    fn get(k: OrderKey) -> OrderPlaced fallible(OrderError) {\n        if Int(k.order) < 100 || Int(k.order) >= self.next {\n            fail OrderError::UnknownOrder(k.order);\n        }\n        return OrderPlaced { order: k.order, notional: 0cent };\n    }\n\n    fn place(req: PlaceOrder) -> OrderPlaced fallible(OrderError) {\n        if req.qty <= 0 || req.qty > 10000 {\n            fail OrderError::OverLimit(req.qty);\n        }\n        let id = OrderId(self.next);\n        self.next += 1;\n        self.open += 1;\n        return OrderPlaced {\n            order: id,\n            notional: req.limit * req.qty,\n        };\n    }\n\n    fn cancel(\n        k: OrderKey,\n        ctx: std::api::Context\n    ) fallible(OrderError) {\n        if Int(k.order) < 100 || Int(k.order) >= self.next {\n            fail OrderError::UnknownOrder(k.order);\n        }\n        self.open -= 1;\n        println(f"cancelled {Int(k.order)} by {ctx.caller.name}");\n    }\n}',
      prose:
        'Handlers are plain locus methods taking one typed request value and an optional trailing `std::api::Context` (populated by the transport with the authenticated caller principal and omitted from the wire schema). Malformed JSON, wrong field types, and missing required fields are rejected at the transport edge before any handler executes.',
    },
    {
      id: 'surface',
      code: '/// Public order-desk API.\napi Trading {\n    rpc Orders::get    at "GET /v1/orders/{order}";\n    rpc Orders::place  at "POST /v1/orders" status: 201;\n    rpc Orders::cancel at "DELETE /v1/orders/{order}"\n        status: 204 requires: [trader];\n}',
      prose:
        'The `api` block is the entire boundary contract. Path parameters (`{order}`), query parameters, and JSON body fields assemble into the handler request struct automatically, and the compiler hashes every member shape, route, error class, and role into an `fnv1a64` contract digest. Misspell a role or handler name and `hale check` catches it before anything runs:',
      brk: {
        find: '        status: 204 requires: [trader];',
        replace: '        status: 204 requires: [tradr];',
        note: 'Misspell a required role in the API surface.',
      },
    },
    {
      id: 'serve',
      code: 'locus Tokens {\n    fn principal(tok: String) -> std::api::Principal {\n        if tok == "tok-alice" {\n            return std::api::Principal { mode: "bearer", name: "alice" };\n        }\n        return std::api::Principal { mode: "bearer", name: "" };\n    }\n    fn refused() -> String { return "invalid token"; }\n}\n\nmain locus Desk {\n    params {\n        auth:   Tokens = Tokens { };\n        roles:  std::api::StaticRoles = std::api::StaticRoles {\n            table: "trader=bearer:alice",\n        };\n        orders: Orders = Orders { };\n        web:    api::Exposure = api::serve(\n            Trading,\n            http::Rest {\n                bind: "127.0.0.1:8080",\n                codec: json,\n                principals: self.auth,\n                roles: self.roles,\n                anonymous: "public",\n            },\n            as: "web",\n            bound: 64,\n            on_full: refuse,\n        );\n    }\n    placement { web: cooperative(pool = io) where async_io; }\n}\n\nfn main() { Desk { }; }',
      prose:
        '`api::serve` binds `Trading` to `http::Rest` on an `async_io` coroutine pool (swap `http::Rest` for `unix::Rpc`, `grpc::Rpc`, or `mcp::Rpc` to serve the exact same surface over Unix domain sockets, HTTP/2 gRPC with Server Reflection, or Model Context Protocol). Connections multiplex concurrently while calls into `self.orders` serialize one turn at a time without locks. Run `hale api export --surface Trading` for OpenAPI 3.1 and `.proto` specs, or `hale api client --surface Trading --lang ts` for a typed TypeScript client.',
    },
  ],
};
