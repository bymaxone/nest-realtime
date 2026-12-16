import { readFileSync } from 'node:fs'
import { defineConfig } from 'tsup'

/**
 * Bundle externals shared by the server and React entries.
 *
 * The package's own subpaths lead the list. Entry points are separate bundles,
 * so a module two of them reach by a relative path is copied into each, and a
 * copied class or `Symbol` is a different injection token — registering a module
 * from one entry and injecting its services from another then fails with
 * `UnknownElementException`. Keeping the specifier external makes the shared
 * runtime a single bundle both entries import.
 *
 * `socket.io-client` is listed here deliberately: it must stay external AND must
 * never appear in the static bundle of `dist/react/index.mjs`. The React subpath
 * loads it through a dynamic `import()` only, keeping the SSE-only consumer bundle
 * minimal (see `scripts/check-size.mjs`).
 */
const externalAll = [
  /^@bymax-one\/nest-realtime\//,
  /^@nestjs\//,
  'reflect-metadata',
  'rxjs',
  'socket.io',
  '@socket.io/redis-adapter',
  'ioredis',
  'react',
  'react-dom',
  'socket.io-client',
  '@bymax-one/nest-core',
  '@prometheus-io/client',
  '@opentelemetry/api'
]

/** The manifest's version, written into the shared runtime as `__PACKAGE_VERSION__`; nothing reads it at runtime. */
const PACKAGE_VERSION = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string })
  .version

export default defineConfig([
  // Shared runtime — the single bundle the server and WebSocket entries import
  // by package specifier, so their common services keep one identity. Not
  // public API; present in `exports` only because it must resolve at runtime.
  {
    entry: { 'internal/index': 'src/internal/index.ts' },
    define: { __PACKAGE_VERSION__: JSON.stringify(PACKAGE_VERSION) },
    format: ['esm'],
    dts: true,
    tsconfig: 'tsconfig.build.json',
    outDir: 'dist',
    outExtension: () => ({ js: '.mjs' }),
    external: externalAll,
    target: 'node26',
    clean: false,
    splitting: false,
    treeshake: true,
    sourcemap: false
  },
  // Server entry (main) — the SSE module, re-exported from the shared runtime.
  {
    entry: { 'server/index': 'src/server/index.ts' },
    format: ['esm'],
    dts: true,
    tsconfig: 'tsconfig.build.json',
    outDir: 'dist',
    outExtension: () => ({ js: '.mjs' }),
    external: externalAll,
    target: 'node26',
    clean: false,
    splitting: false,
    treeshake: true,
    sourcemap: false
  },
  // WebSocket entry — the Socket.IO stack, kept out of the server entry so an
  // SSE application never loads `@nestjs/websockets` or `socket.io`. Everything
  // it shares with the root comes from the internal entry, never a relative path.
  {
    entry: { 'websocket/index': 'src/websocket/index.ts' },
    format: ['esm'],
    dts: true,
    tsconfig: 'tsconfig.build.json',
    outDir: 'dist',
    outExtension: () => ({ js: '.mjs' }),
    external: externalAll,
    // `RealtimeIoAdapter` loads the optional Redis adapter with a bare `require`, which an ES
    // module does not have: esbuild turns it into a call that throws, so the adapter can never
    // install. The bundle gets a real `require` that resolves from the package's own location.
    // A consumer's bundler may emit CommonJS from this build, where `import.meta.url` is
    // undefined: `__filename` is read only then, so a real ES module never touches it.
    banner: {
      js: 'import { createRequire } from "node:module";\nconst require = createRequire(import.meta.url || __filename);'
    },
    target: 'node26',
    clean: false,
    splitting: false,
    treeshake: true,
    sourcemap: false
  },
  // Shared entry — zero-dependency types + constants (no NestJS externals).
  {
    entry: { 'shared/index': 'src/shared/index.ts' },
    format: ['esm'],
    dts: true,
    tsconfig: 'tsconfig.build.json',
    outDir: 'dist',
    outExtension: () => ({ js: '.mjs' }),
    target: 'node26',
    clean: false,
    splitting: false,
    treeshake: true,
    sourcemap: false
  },
  // Observability entry — the metrics contributor, and the health indicator. Everything that
  // reaches `@bymax-one/nest-core` or `@prometheus-io/client` lives here and only here: the
  // root and the shared runtime stay free of both, so an application that publishes nothing installs neither.
  {
    entry: { 'observability/index': 'src/observability/index.ts' },
    format: ['esm'],
    dts: true,
    tsconfig: 'tsconfig.build.json',
    outDir: 'dist',
    outExtension: () => ({ js: '.mjs' }),
    external: externalAll,
    target: 'node26',
    clean: false,
    splitting: false,
    treeshake: true,
    sourcemap: false
  },
  // Admin entry — read-only inspection, for an application's own admin controllers. It names no
  // optional peer, and neither server entry may import it.
  {
    entry: { 'admin/index': 'src/admin/index.ts' },
    format: ['esm'],
    dts: true,
    tsconfig: 'tsconfig.build.json',
    outDir: 'dist',
    outExtension: () => ({ js: '.mjs' }),
    external: externalAll,
    target: 'node26',
    clean: false,
    splitting: false,
    treeshake: true,
    sourcemap: false
  },
  // React entry — browser hooks/provider; SSE-only base bundle.
  {
    entry: { 'react/index': 'src/react/index.ts' },
    format: ['esm'],
    dts: true,
    tsconfig: 'tsconfig.build.json',
    outDir: 'dist',
    outExtension: () => ({ js: '.mjs' }),
    external: externalAll,
    target: 'es2022',
    platform: 'neutral',
    clean: false,
    splitting: false,
    treeshake: true,
    sourcemap: false
  }
])
