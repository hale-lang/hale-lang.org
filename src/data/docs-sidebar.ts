export interface DocsNavItem {
  label: string;
  href: string;
}

export interface DocsNavGroup {
  label: string;
  collapsed?: boolean;
  items: DocsNavItem[];
}

export const docsSidebar: DocsNavGroup[] = [
  {
    label: 'Getting Started',
    items: [
      { label: 'Overview & Mental Model', href: '/docs' },
      { label: 'Quickstart & First Service', href: '/docs/quickstart' },
      { label: 'Language Tour', href: '/docs/tour' },
    ],
  },
  {
    label: 'Core Language',
    items: [
      { label: 'Types, Records & Enums', href: '/docs/types' },
      { label: 'Functions, Control Flow & Fallible', href: '/docs/control-and-errors' },
      { label: 'Collections & @form Containers', href: '/docs/collections' },
      { label: 'Units, Quantities & Decimal', href: '/docs/units' },
      { label: 'Seeds, Packages & hale.toml', href: '/docs/modules' },
    ],
  },
  {
    label: 'Loci, Memory & Concurrency',
    items: [
      { label: 'Loci, Ownership & Supervision', href: '/docs/loci' },
      { label: 'Hierarchical Region Memory', href: '/docs/memory' },
      { label: 'Typed Bus & Keyed Routing', href: '/docs/bus' },
      { label: 'Placement, Pools & Fleets', href: '/docs/concurrency' },
    ],
  },
  {
    label: 'Verification & Lean 4 Proofs',
    items: [
      { label: 'Effects & Performance Budgets', href: '/docs/effects' },
      { label: 'Topology, Dataflow & Temporal Claims', href: '/docs/claims' },
      { label: 'Functional Specs & Lean 4 Proofs', href: '/docs/lean-proofs' },
    ],
  },
  {
    label: 'Stdlib, Systems & Toolchain',
    items: [
      { label: 'API Surfaces, REST, gRPC & MCP', href: '/docs/api' },
      { label: 'Standard Library (std::*)', href: '/docs/stdlib' },
      { label: 'C FFI, SIMD/GPU & WebAssembly', href: '/docs/ffi-and-wasm' },
      { label: 'Operations & Deterministic Replay', href: '/docs/replay' },
      { label: 'CLI, Testing & Stability', href: '/docs/cli' },
      { label: 'Syntax, Keywords & Decorators', href: '/docs/reference' },
    ],
  },
  {
    label: 'Optional: DNA & Habitat',
    collapsed: true,
    items: [
      { label: 'DNA Organizations', href: '/docs/dna' },
      { label: 'Managed Habitats', href: '/docs/habitat' },
    ],
  },
];
