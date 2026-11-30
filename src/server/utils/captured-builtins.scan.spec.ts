/**
 * @fileoverview No guarded static is read by name where it runs after the load: the code calls what it took at load.
 * @layer utils
 *
 * The built-ins are compared with what they were at load when an entry point starts, and host code can run between that
 * check and a later read of a static by name. A static taken when its module loads is the one that was compared. The scan
 * covers the server and WebSocket sources, which the check guards. The React and shared entries are left out: they run in
 * the browser or hold only types and constants, and no check of the built-ins runs there.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { BUILTIN_SLOTS } from './builtin-baseline'

const SRC = join(__dirname, '..', '..')
const ROOTS = ['server', 'websocket'].map((name) => join(SRC, name))

/** The holders of a static, by the name the source reads them through. */
const HOLDERS = new Map<object, string>([
  [Object, 'Object'],
  [Array, 'Array'],
  [Number, 'Number'],
  [Math, 'Math'],
  [Reflect, 'Reflect'],
  [Date, 'Date']
])

/** What the scan allows inside a function, keyed `file:function`, with the reason. */
const EXEMPT: Record<string, string> = {
  'server/utils/builtin-baseline.ts:iteratorSlots':
    'called only by readBaseline, which runs once, while its module loads',
  'server/utils/copy-regexp.ts:accessor': 'called only by the initializers of that module, at load'
}

/** Every guarded static, as `Holder.key`. `Date.now` is left out: a host replaces it on purpose to control time. */
function guardedStatics(): Set<string> {
  const names = new Set<string>()
  for (const [holder, key] of BUILTIN_SLOTS) {
    const name = HOLDERS.get(holder)
    if (name !== undefined && typeof key === 'string') names.add(`${name}.${key}`)
  }
  names.delete('Date.now')
  return names
}

/** Every source file under `directory`, specs left out. */
function sourcesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return sourcesUnder(path)
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [path] : []
  })
}

/** The function or class member `node` runs in, by name, or `undefined` when it runs while its module loads. */
function runsIn(node: ts.Node): string | undefined {
  for (let at = node.parent; at !== undefined; at = at.parent) {
    if (ts.isFunctionLike(at) || (ts.isPropertyDeclaration(at) && !isStatic(at))) {
      const name = (at as { name?: ts.Node }).name
      return name !== undefined && ts.isIdentifier(name) ? name.text : '<anonymous>'
    }
  }
  return undefined
}

/** Whether a class member is `static`. */
function isStatic(member: ts.PropertyDeclaration): boolean {
  return (ts.getModifiers(member) ?? []).some(
    (modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword
  )
}

/** Whether `node` is inside a type, where a read is never evaluated. */
function inType(node: ts.Node): boolean {
  for (let at = node.parent; at !== undefined; at = at.parent) {
    if (ts.isTypeNode(at)) return true
  }
  return false
}

/** Each read of a guarded static inside a function, as `file:line Holder.key (function)`, and the exemptions used. */
function scan(): { reads: string[]; used: Set<string> } {
  const guarded = guardedStatics()
  const reads: string[] = []
  const used = new Set<string>()
  for (const path of ROOTS.flatMap(sourcesUnder)) {
    const file = relative(SRC, path)
    const source = ts.createSourceFile(
      path,
      readFileSync(path, 'utf8'),
      ts.ScriptTarget.Latest,
      true
    )
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
        const name = `${node.expression.text}.${node.name.text}`
        const fn = guarded.has(name) && !inType(node) ? runsIn(node) : undefined
        if (fn !== undefined && `${file}:${fn}` in EXEMPT) used.add(`${file}:${fn}`)
        else if (fn !== undefined) {
          const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1
          reads.push(`${file}:${line} ${name} (${fn})`)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return { reads, used }
}

/** The globals a copy of a built-in is taken from, by name. */
const COPIED_FROM = new Set([...HOLDERS.values(), 'JSON', 'Function'])

/** The global name an expression such as `Array.prototype.includes` or `Reflect` reads from, if any. */
function rootName(node: ts.Expression): string | undefined {
  if (ts.isIdentifier(node)) return node.text
  return ts.isPropertyAccessExpression(node) ? rootName(node.expression) : undefined
}

/**
 * Whether `declaration` copies a built-in. A name bound to a bare `X.prototype` does not: that slot can be neither written
 * nor redefined, so the name holds the object itself. Destructuring one copies its methods, and does.
 */
function copiesBuiltin(declaration: ts.VariableDeclaration): boolean {
  const init = declaration.initializer
  if (init === undefined) return false
  const from = rootName(init)
  if (from === undefined || !COPIED_FROM.has(from)) return false
  const barePrototype = ts.isPropertyAccessExpression(init) && init.name.text === 'prototype'
  return !(barePrototype && ts.isIdentifier(declaration.name))
}

/**
 * Each copy of a built-in a WebSocket file takes at its top level, as `file:line`. Those load after the shared runtime
 * records its baseline, so the WebSocket code takes its copies from `./internal`.
 */
function websocketCopies(): string[] {
  const copies: string[] = []
  for (const path of sourcesUnder(join(SRC, 'websocket'))) {
    const source = ts.createSourceFile(
      path,
      readFileSync(path, 'utf8'),
      ts.ScriptTarget.Latest,
      true
    )
    for (const statement of source.statements) {
      if (!ts.isVariableStatement(statement)) continue
      for (const declaration of statement.declarationList.declarations) {
        if (copiesBuiltin(declaration)) {
          const line = source.getLineAndCharacterOfPosition(declaration.getStart()).line + 1
          copies.push(`${relative(SRC, path)}:${line}`)
        }
      }
    }
  }
  return copies
}

/**
 * The scan reads the sources, so it runs on plain ones. Under the mutation runner the files are its instrumented copies,
 * which hold every variant of every mutant: those are not the code.
 */
const instrumented = readFileSync(join(__dirname, 'admit-rooms.ts'), 'utf8').includes('stryMutAct_')
const scanned = instrumented ? it.skip : it

describe('the guarded statics', () => {
  // Scenario: every read of a guarded static by name in the server and WebSocket sources. Expected: none runs after the load,
  // apart from the exempt functions. A read added inside a function later fails here, with its file and line.
  scanned('are never read by name in code that runs after the load', () => {
    expect(scan().reads).toStrictEqual([])
  })

  // Scenario: each exemption. Expected: a read uses it, so an exemption whose code was removed does not stay behind.
  scanned('exempts only functions that still read one', () => {
    expect([...scan().used].sort()).toStrictEqual(Object.keys(EXEMPT).sort())
  })

  // Scenario: every top-level declaration in the WebSocket sources. Expected: none copies a built-in, since that entry loads
  // after the baseline is recorded and a copy taken then is not the one the check compared.
  scanned('are not copied again by the WebSocket code', () => {
    expect(websocketCopies()).toStrictEqual([])
  })
})
