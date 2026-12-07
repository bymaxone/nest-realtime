# Lint exceptions

The security lint rules that are off for a reason of their own, why they are off, and what guards the
risk instead.

## `security/detect-non-literal-fs-filename` — off in spec files

Applies to `*.spec.ts`, `*.spec.tsx` and `*.e2e-spec.ts`. The sources that ship and everything under
`scripts/` keep the rule.

The [rule](https://github.com/eslint-community/eslint-plugin-security/blob/main/docs/rules/detect-non-literal-fs-filename.md)
reports an `fs` call whose path is not static. It has no option. Its definition of static
([`utils/is-static-expression.js`](https://github.com/eslint-community/eslint-plugin-security/blob/main/utils/is-static-expression.js),
`isStaticExpression`) covers literals, `__dirname`, `__filename`, `process.cwd()`, `import.meta`,
`require.resolve`, `url.fileURLToPath`, the `path` joins of those, and constants holding them. The
specs build paths from other things: a directory made by `mkdtemp` for a fixture, and the entries a
walk of the repository returns. Neither can be written as a static expression, so the only rewrite
that silences the report is one that hides the call from the rule.

What the rule guards against is a path that outside input can steer. A spec takes none, and no spec is
in the published package.

## `security/detect-non-literal-regexp` — off in spec files

Same file set. The
[rule](https://github.com/eslint-community/eslint-plugin-security/blob/main/docs/rules/detect-non-literal-regexp.md)
reports a `RegExp` whose source `isStaticExpression` does not accept. The specs build one from each
name they scan for, and build sources of an exact length to test the library's limit on them. The
risk it names is an expression an attacker chooses, which a spec cannot receive.

## `security/detect-object-injection` — off in the TypeScript sources and specs

The rule reports every computed access whose key is a variable. It has no option and recognizes no
form of that access as safe, and the plugin's
[README](https://github.com/eslint-community/eslint-plugin-security) says its reports need human
triage. The library's registries index maps and records throughout; the type system and review guard
them. The scripts under `scripts/` keep the rule.
