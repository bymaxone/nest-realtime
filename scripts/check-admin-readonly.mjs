/**
 * @fileoverview Read-only gate of the `./admin` subpath: an allowlist of what its source may import
 * and may do with the running library and with the application's Redis client.
 * @layer scripts
 *
 * The rules, over every `.ts` file under `src/admin/` that is not a spec:
 *
 * 1. A module is imported only when it is a sibling (`./name`) or in {@link MODULES}, by named
 *    bindings. There is no `export *`, dynamic `import` or `require`, and none of {@link GLOBALS}
 *    is named.
 * 2. From the internal bundle only the names in {@link INTERNAL} are imported.
 * 3. The names in {@link PORT_NAMES} appear in {@link SITE} only, where each port is held on `this`
 *    and is used only to call one of its reads, or, for the bus, as the left of `instanceof`.
 * 4. No public method of the classes in {@link PORTS}, other than a read, is accessed or
 *    destructured. The methods are read from the class declarations, so a method added to one is
 *    refused until it is listed here. A member of an array literal is the array's and not a port's.
 * 5. There is one command site: {@link COMMAND_SITE} alone calls `callHostMethod`, on
 *    `this.options.client`, and every command it asks for is one of {@link COMMANDS}, written as a
 *    literal. Nothing else reaches `.client`.
 * 6. A member of the host's options in {@link HOST_OPTIONS} is only compared with `undefined` or
 *    passed to `hostMethod`, whose answer is only compared with `undefined` outside
 *    {@link OPTIONS_SITE}.
 *
 * The check reads the syntax tree and not the types, so it holds the names fixed.
 *
 * Usage: node scripts/check-admin-readonly.mjs [--root <dir>]
 */

import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import ts from 'typescript'

const INTERNAL_MODULE = '@bymax-one/nest-realtime/internal'
const MODULES = new Set(['@nestjs/common', 'node:crypto', 'node:net', INTERNAL_MODULE])
const SITE = 'src/admin/admin-reads.ts'
const COMMAND_SITE = 'src/admin/snapshot-store.ts'
const OPTIONS_SITE = 'src/admin/admin-options.ts'
const COMMANDS = new Set(['hset', 'hgetall', 'hdel'])
const GLOBALS = new Set(['Function', 'Reflect', 'eval', 'fetch', 'global', 'globalThis', 'process'])
const HOST_OPTIONS = new Set(['authenticator', 'offlineQueue', 'pubsub', 'redisAdapter'])

const PORTS = [
  {
    held: 'registry',
    type: 'ConnectionRegistry',
    file: 'src/server/services/connection-registry.service.ts',
    reads: ['byTenant', 'byUser', 'count', 'countByTenant', 'countByTransport', 'countUsers', 'get']
  },
  {
    held: 'roomIndex',
    type: 'RoomRegistry',
    file: 'src/server/services/room-registry.service.ts',
    reads: ['countApplicationRooms', 'list', 'members', 'roomsOf', 'size']
  },
  {
    held: 'service',
    type: 'RealtimeService',
    file: 'src/server/services/realtime.service.ts',
    reads: ['isPubSubReady']
  }
]
const PORT_NAMES = new Set([
  ...PORTS.map((port) => port.type),
  'IRealtimePubSub',
  'InMemoryPubSub',
  'REALTIME_PUBSUB_TOKEN'
])
const INTERNAL = new Set([
  ...PORT_NAMES,
  'ADMISSION_ROOM_LIMITS',
  'BymaxRealtimeModuleOptions',
  'ConnectionRecord',
  'DEFAULT_AUTHENTICATE_TIMEOUT_MS',
  'DEFAULT_HOOK_TIMEOUT_MS',
  'DEFAULT_MAX_CONNECTIONS',
  'DEFAULT_MAX_PENDING_HANDSHAKES',
  'DEFAULT_SSE',
  'DEFAULT_WS_MAX_CONNECTIONS_PER_USER',
  'REALTIME_ERROR_CODES',
  'REALTIME_INSTANCE_ID_TOKEN',
  'REALTIME_METRIC_NAMES',
  'REALTIME_OPTIONS_TOKEN',
  'RESERVED_EVENT_NAMES',
  'ROOM_PREFIXES',
  'RealtimeErrorCode',
  'awaitable',
  'callHostMethod',
  'hostMethod',
  'isArray',
  'logEvent',
  'readHostKey',
  'realtimeError',
  'resolvePolicy',
  'runHook',
  'socketNamespace',
  'unavailableError',
  'windowedReport'
])

/** The parsed syntax tree of a file. */
function parse(root, path) {
  const text = readFileSync(join(root, path), 'utf8')
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
}

/** The public method names of a class declared in a file. */
function methodsOf(root, { file, type }) {
  const names = []
  const hidden = ts.ModifierFlags.Private | ts.ModifierFlags.Protected
  const visit = (node) => {
    if (ts.isClassDeclaration(node) && node.name?.text === type) {
      for (const member of node.members) {
        if (!ts.isMethodDeclaration(member) || ts.getCombinedModifierFlags(member) & hidden)
          continue
        names.push(member.name.getText())
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(parse(root, file))
  if (names.length === 0) throw new Error(`${file} declares no method of ${type}`)
  return names
}

/** The methods of the ports that nothing in the subpath may name in an access. */
function refusedMethods(root) {
  return new Set(
    PORTS.flatMap((port) => methodsOf(root, port).filter((name) => !port.reads.includes(name)))
  )
}

/** The member an access or a destructuring names, when the node is one. */
function memberNamed(node) {
  if (node.expression && ts.isArrayLiteralExpression(node.expression)) return undefined
  if (ts.isPropertyAccessExpression(node)) return node.name.text
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text
  }
  if (ts.isBindingElement(node)) return (node.propertyName ?? node.name).getText()
  return undefined
}

/** The problems of an import or an export that names a module. */
function moduleProblems(node) {
  const from = node.moduleSpecifier.text
  if (!/^\.\/[\w.-]+$/.test(from) && !MODULES.has(from)) return [`imports ${from}`]
  const bindings = ts.isImportDeclaration(node) ? node.importClause : node.exportClause
  const named = ts.isImportDeclaration(node) ? bindings?.namedBindings : bindings
  const isNamed = named !== undefined && (ts.isNamedImports(named) || ts.isNamedExports(named))
  if (!isNamed || (ts.isImportDeclaration(node) && bindings.name !== undefined)) {
    return [`imports ${from} without naming each binding`]
  }
  if (from !== INTERNAL_MODULE) return []
  return named.elements
    .map((element) => (element.propertyName ?? element.name).text)
    .filter((name) => !INTERNAL.has(name))
    .map((name) => `imports ${name} from the internal bundle`)
}

/** Whether a node is one side of a comparison with `undefined`. */
function isComparedWithUndefined(node) {
  const { parent } = node
  if (!ts.isBinaryExpression(parent)) return false
  const kind = parent.operatorToken.kind
  const isEquality =
    kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    kind === ts.SyntaxKind.ExclamationEqualsEqualsToken
  return isEquality && [parent.left, parent.right].some((side) => side.getText() === 'undefined')
}

/** Whether a node is an argument of a call to the named function. */
function isArgumentOf(node, name) {
  const { parent } = node
  return (
    ts.isCallExpression(parent) &&
    parent.expression.getText() === name &&
    parent.arguments.includes(node)
  )
}

/** The problems of reaching into the host's options or of using a host method. */
function hostProblems(node, path) {
  if (ts.isPropertyAccessExpression(node) && HOST_OPTIONS.has(node.name.text)) {
    if (isComparedWithUndefined(node) || isArgumentOf(node, 'hostMethod')) return []
    return [`uses ${node.name.text} of the host's options`]
  }
  const isProbe = ts.isCallExpression(node) && node.expression.getText() === 'hostMethod'
  if (isProbe && path !== OPTIONS_SITE && !isComparedWithUndefined(node)) {
    return ['keeps a method of the host']
  }
  return []
}

/** Whether `.client` is read as the target of the one call that sends a command. */
function isCommandTarget(node, path) {
  return (
    path === COMMAND_SITE &&
    node.getText() === 'this.options.client' &&
    isArgumentOf(node, 'callHostMethod') &&
    node.parent.arguments[0] === node
  )
}

/** The problems of the command site's rule. */
function commandProblems(node, path) {
  if (ts.isPropertyAccessExpression(node) && node.name.text === 'client') {
    return isCommandTarget(node, path) ? [] : ['reaches the client outside the command site']
  }
  if (ts.isIdentifier(node) && node.text === 'callHostMethod') {
    if (path !== COMMAND_SITE) return ['names callHostMethod outside the command site']
    const { parent } = node
    const isUse = ts.isImportSpecifier(parent) || ts.isCallExpression(parent)
    return isUse ? [] : ['passes callHostMethod on']
  }
  const isSend =
    path === COMMAND_SITE && ts.isCallExpression(node) && node.expression.getText() === 'this.call'
  if (!isSend) return []
  const command = node.arguments[0]
  const isListed = command && ts.isStringLiteral(command) && COMMANDS.has(command.text)
  return isListed ? [] : ['sends a command that is not a listed literal']
}

/** Whether an identifier only names a property, so that it refers to nothing. */
function isPropertyName(node) {
  const { parent } = node
  const isNamed =
    ts.isPropertyAssignment(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isPropertySignature(parent) ||
    ts.isPropertyAccessExpression(parent)
  return isNamed && parent.name === node
}

/** The problems of one node that hold in every file of the subpath. */
function commonProblems(node, path, refused) {
  const isModule = ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
  if (isModule && node.moduleSpecifier !== undefined) return moduleProblems(node)
  const isLoad =
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      node.expression.getText() === 'require')
  if (isLoad || ts.isImportEqualsDeclaration(node)) return ['loads a module at run time']
  if (ts.isIdentifier(node) && GLOBALS.has(node.text) && !isPropertyName(node)) {
    return [`names ${node.text}`]
  }
  const member = memberNamed(node)
  if (member !== undefined && refused.has(member)) return [`reaches ${member}`]
  if (path !== SITE && ts.isIdentifier(node) && PORT_NAMES.has(node.text)) {
    return [`names ${node.text}`]
  }
  return [...hostProblems(node, path), ...commandProblems(node, path)]
}

/** Whether a use of `this.<held>` is one the site may make. */
function isAllowedUse(node, held) {
  const { parent } = node
  if (held === 'bus') {
    return (
      ts.isBinaryExpression(parent) &&
      parent.left === node &&
      parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword
    )
  }
  const { reads } = PORTS.find((port) => port.held === held)
  return (
    ts.isPropertyAccessExpression(parent) &&
    reads.includes(parent.name.text) &&
    ts.isCallExpression(parent.parent) &&
    parent.parent.expression === parent
  )
}

/** The problems of one node that hold in the port site only. */
function siteProblems(node) {
  if (node.kind !== ts.SyntaxKind.ThisKeyword) return []
  const access = node.parent
  if (!ts.isPropertyAccessExpression(access)) return ['uses `this` on its own']
  const held = access.name.text
  const isPort = held === 'bus' || PORTS.some((port) => port.held === held)
  if (!isPort) return [`holds nothing called ${held}`]
  return isAllowedUse(access, held) ? [] : [`uses this.${held} for something other than a read`]
}

/** The problems of one file, each with its line. */
function problemsOf(root, path, refused) {
  const file = parse(root, path)
  const problems = []
  const visit = (node) => {
    const found = commonProblems(node, path, refused)
    if (path === SITE) found.push(...siteProblems(node))
    if (found.length > 0) {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart())
      problems.push(...found.map((text) => `${path}:${line + 1} ${text}`))
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return problems
}

/**
 * Every problem of the admin sources under a root.
 *
 * @param {string} root The repository root.
 * @returns {string[]} One line per problem; empty when the subpath only reads.
 * @throws {Error} When there is no admin source or a port declaration cannot be read.
 */
export function checkAdminReadonly(root) {
  const directory = join(root, 'src/admin')
  const files = existsSync(directory)
    ? readdirSync(directory, { recursive: true })
        .map((name) => `src/admin/${name}`)
        .filter((path) => path.endsWith('.ts') && !path.endsWith('.spec.ts'))
    : []
  if (files.length === 0) throw new Error('no admin source to check')
  const refused = refusedMethods(root)
  return files.sort().flatMap((path) => problemsOf(root, path, refused))
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const flag = process.argv.indexOf('--root')
  const root = resolve(flag === -1 ? '.' : process.argv[flag + 1])
  const problems = checkAdminReadonly(root)
  for (const problem of problems) console.error(problem)
  if (problems.length > 0) {
    console.error(`check:admin-readonly: ${problems.length} problem(s)`)
    process.exit(1)
  }
  console.log('check:admin-readonly: the admin subpath only reads')
}
