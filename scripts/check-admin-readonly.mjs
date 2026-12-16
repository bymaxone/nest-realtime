/**
 * @fileoverview Gate of the `./admin` subpath: an allowlist of what its source may import and may
 * do with the running library, with the application's Redis client and with its audit sink.
 * @layer scripts
 *
 * The rules, over every `.ts` file under `src/admin/` that is not a spec:
 *
 * 1. A module is imported only when it is a sibling (`./name`) or in {@link MODULES}, by named
 *    bindings, and a module of the platform only for the names in {@link BINDINGS}. There is no
 *    `export *`, dynamic `import` or `require`, and none of {@link GLOBALS} is named.
 * 2. From the internal bundle only the names in {@link INTERNAL} are imported, under their own
 *    names.
 * 3. The names in {@link PORT_NAMES}, the registry's record among them, appear in {@link SITE} only. There the constructor takes the
 *    ports under their held names, and each is reached through `this` alone, to call one of its
 *    reads or, for the bus, as the left of `instanceof`.
 * 4. No public method of the classes in {@link PORTS}, other than a read, is accessed or
 *    destructured. The methods are read from the class declarations, so a method added to one is
 *    refused until it is listed here. A member of an array literal is the array's and not a port's.
 *    Nor are the members of a record in {@link HANDLES}, which send to or close a connection.
 * 5. There is one command site: {@link COMMAND_SITE}. Its `call` method alone calls
 *    `callHostMethod`, on `this.options.client` and with its own `method` parameter, and `call` is
 *    only used as `this.call` with one of {@link COMMANDS} written as a literal. Nothing else
 *    reaches `.client`, a value named `client` is only declared, probed, checked or put back under that name, and `this.options` is
 *    not passed on.
 * 6. A member of the host's options in {@link HOST_OPTIONS} is only compared with `undefined` or
 *    passed to `hostMethod`, whose answer is only compared with `undefined`.
 * 7. The names the rules above hold ({@link GUARDED}) are not written as strings, a member of
 *    `this` is not named at run time, and nothing is assigned by destructuring.
 * 8. There is one sending site: {@link SENDER_SITE}. The names in {@link SENDER_ONLY} are imported
 *    there alone, the transport's token only to be injected. There `this` is only the left of a
 *    property access, the transport is reached only to call `this.transport.emitReporting`, and the
 *    sink only as the first argument of `hostMethod` or `callHostMethod` beside the literal
 *    `'record'`. `emitReporting` is named nowhere else.
 *
 * And one rule over the other sources under `src/`: none reaches `./admin`, by path or by package
 * name, since what it reached would be bundled into an entry that must not carry it.
 *
 * The check reads the syntax tree and not the types, so it holds the names fixed. It stops a change
 * that reaches further by the ordinary spellings, not code written to get around it.
 *
 * Usage: node scripts/check-admin-readonly.mjs [--root <dir>]
 */

import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join, posix, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import ts from 'typescript'

const INTERNAL_MODULE = '@bymax-one/nest-realtime/internal'
const ADMIN_MODULE = '@bymax-one/nest-realtime/admin'
const MODULES = new Set(['@nestjs/common', 'node:crypto', 'node:net', INTERNAL_MODULE])
/** The names a module of the platform may be imported for; each can do more than the subpath may. */
const BINDINGS = new Map([
  ['node:crypto', new Set(['createHash'])],
  ['node:net', new Set(['isIPv4', 'isIPv6'])]
])
const SITE = 'src/admin/admin-reads.ts'
const COMMAND_SITE = 'src/admin/snapshot-store.ts'
const SENDER_SITE = 'src/admin/test-emit-sender.ts'
/** The names of the internal bundle that only the sending site imports. */
const SENDER_ONLY = new Set(['IReportingTransport', 'REALTIME_TRANSPORT_TOKEN'])
const OPTIONS_SITE = 'src/admin/admin-options.ts'
const CLIENT_OPTIONS = new Set(['client', 'intervalMs', 'key'])
const COMMANDS = new Set(['hset', 'hgetall', 'hdel'])
const GLOBALS = new Set([
  'EventSource',
  'Function',
  'Reflect',
  'WebSocket',
  'arguments',
  'eval',
  'fetch',
  'global',
  'globalThis',
  'process'
])
const HOST_OPTIONS = new Set([
  'authenticator',
  'hooks',
  'offlineQueue',
  'presence',
  'pubsub',
  'redisAdapter',
  'tenantResolver'
])
/** The members of a registry record that send to or close its connection. */
const HANDLES = ['subject', 'close$']
const GUARDED = new Set(['call', 'client', 'emitReporting', ...HOST_OPTIONS])

const EQUALITIES = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken
])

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
  'ConnectionRecord',
  'IRealtimePubSub',
  'InMemoryPubSub',
  'REALTIME_PUBSUB_TOKEN'
])
const INTERNAL = new Set([
  ...PORT_NAMES,
  ...SENDER_ONLY,
  'ADMISSION_ROOM_LIMITS',
  'BymaxRealtimeModuleOptions',
  'DEFAULT_AUTHENTICATE_TIMEOUT_MS',
  'DEFAULT_HOOK_TIMEOUT_MS',
  'DEFAULT_MAX_CONNECTIONS',
  'DEFAULT_MAX_PENDING_HANDSHAKES',
  'DEFAULT_SSE',
  'DEFAULT_WS_MAX_CONNECTIONS_PER_USER',
  'EmitAim',
  'REALTIME_ADMIN_MARKER_TOKEN',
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
  'isWellFormed',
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

/** The stream handles and the methods of the ports that nothing in the subpath may name in an access. */
function refusedMethods(root) {
  return new Set([
    ...HANDLES,
    ...PORTS.flatMap((port) => methodsOf(root, port).filter((name) => !port.reads.includes(name)))
  ])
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
function moduleProblems(node, path) {
  const from = node.moduleSpecifier.text
  if (!/^\.\/[\w-][\w.-]*$/.test(from) && !MODULES.has(from)) return [`imports ${from}`]
  const bindings = ts.isImportDeclaration(node) ? node.importClause : node.exportClause
  const named = ts.isImportDeclaration(node) ? bindings?.namedBindings : bindings
  const isNamed = named !== undefined && (ts.isNamedImports(named) || ts.isNamedExports(named))
  if (!isNamed || (ts.isImportDeclaration(node) && bindings.name !== undefined)) {
    return [`imports ${from} without naming each binding`]
  }
  if (from === INTERNAL_MODULE) return internalProblems(named.elements, path)
  return bindingProblems(named.elements, from)
}

/** The problems of the names taken from a module of the platform. */
function bindingProblems(elements, from) {
  const allowed = BINDINGS.get(from)
  if (!allowed) return []
  return elements
    .map((element) => (element.propertyName ?? element.name).text)
    .filter((name) => !allowed.has(name))
    .map((name) => `imports ${name} from ${from}`)
}

/** The problems of the names taken from the internal bundle. */
function internalProblems(elements, path) {
  return elements.flatMap((element) => {
    const name = (element.propertyName ?? element.name).text
    const isElsewhere = SENDER_ONLY.has(name) && path !== SENDER_SITE
    if (!INTERNAL.has(name) || isElsewhere) return [`imports ${name} from the internal bundle`]
    return element.propertyName === undefined ? [] : [`imports ${name} under another name`]
  })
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

/** Whether an identifier is named other than by an import or by a call of it. */
function isPassedOn(node, name) {
  if (!ts.isIdentifier(node) || node.text !== name) return false
  const { parent } = node
  const isCallee = ts.isCallExpression(parent) && parent.expression === node
  return !isCallee && !ts.isImportSpecifier(parent)
}

/** The problems of reaching into the host's options or of using a host method. */
function hostProblems(node) {
  const member = memberNamed(node)
  if (member !== undefined && HOST_OPTIONS.has(member)) {
    if (isComparedWithUndefined(node) || isArgumentOf(node, 'hostMethod')) return []
    return [`uses ${member} of the host's options`]
  }
  if (isPassedOn(node, 'hostMethod')) return ['passes hostMethod on']
  const isProbe = ts.isCallExpression(node) && node.expression.getText() === 'hostMethod'
  return isProbe && !isComparedWithUndefined(node) ? ['keeps a method of the host'] : []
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

/** The value a node is, once the type wrappers around it are counted in. */
function wrapped(node) {
  let value = node
  while (
    ts.isAsExpression(value.parent) ||
    ts.isNonNullExpression(value.parent) ||
    ts.isParenthesizedExpression(value.parent) ||
    ts.isSatisfiesExpression(value.parent)
  ) {
    value = value.parent
  }
  return value
}

/** Whether a value named `client` is declared, probed, checked or put back under that name. */
function isClientUse(node) {
  const { parent } = wrapped(node)
  if (isPropertyName(node) || isArgumentOf(node, 'hostMethod')) return true
  if (ts.isVariableDeclaration(node.parent) && node.parent.name === node) return true
  if (ts.isTypeOfExpression(parent)) return true
  if (ts.isBinaryExpression(parent)) {
    const isEquality = EQUALITIES.has(parent.operatorToken.kind)
    return isEquality && parent.right.getText() === 'null'
  }
  return ts.isPropertyAssignment(parent) && parent.name.getText() === 'client'
}

/** Whether `readHostKey(…, 'client')` is bound to a variable of another name. */
function isRenamedRead(node) {
  if (!ts.isCallExpression(node) || node.expression.getText() !== 'readHostKey') return false
  const key = node.arguments[1]
  if (!key || !ts.isStringLiteral(key) || key.text !== 'client') return false
  const { parent } = node
  return !ts.isVariableDeclaration(parent) || parent.name.getText() !== 'client'
}

/** The problems of reaching the application's client. */
function clientProblems(node, path) {
  if (memberNamed(node) === 'client' && !isCommandTarget(node, path)) {
    return ['reaches the client outside the command site']
  }
  if (isRenamedRead(node)) return ['reads the client under another name']
  const isStray = ts.isIdentifier(node) && node.text === 'client' && !isClientUse(node)
  return isStray ? ['passes the client on'] : []
}

/** Whether a node is the `method` parameter of the method named `call`. */
function isSendingParameter(node) {
  const { parent } = node
  return (
    ts.isParameter(parent) &&
    parent.name === node &&
    ts.isMethodDeclaration(parent.parent) &&
    parent.parent.name.getText() === 'call' &&
    parent.parent.parameters[0] === parent
  )
}

/** Whether `method` is where it is declared or where it is handed to the client. */
function isMethodUse(node) {
  if (isSendingParameter(node) || isPropertyName(node)) return true
  return isArgumentOf(node, 'callHostMethod') && node.parent.arguments[1] === node
}

/** Whether a `callHostMethod` call writes to the sink's `record`. */
function isAuditWrite({ arguments: [target, name] }) {
  return target?.getText() === 'this.sink' && name?.getText() === "'record'"
}

/** The problems of the calls that hand a command to the client or a record to the sink. */
function handOverProblems(node, path) {
  if (isPassedOn(node, 'callHostMethod')) return ['passes callHostMethod on']
  const isSite = path === COMMAND_SITE || path === SENDER_SITE
  if (ts.isIdentifier(node) && node.text === 'callHostMethod' && !isSite) {
    return ['names callHostMethod outside the command site']
  }
  const isSend = ts.isCallExpression(node) && node.expression.getText() === 'callHostMethod'
  if (isSend && path !== SENDER_SITE && node.arguments[1]?.getText() !== 'method') {
    return ['reaches the client with a command `call` was not given']
  }
  const isStray = path === COMMAND_SITE && ts.isIdentifier(node) && node.text === 'method'
  if (isSend && path === SENDER_SITE && !isAuditWrite(node)) {
    return ['reaches something other than the sink with `record`']
  }
  return isStray && !isMethodUse(node) ? ['uses `method` other than to send it'] : []
}

/** The problems of one use of the method that sends a command. */
function sendProblems(node, path) {
  if (memberNamed(node) !== 'call') return []
  const { parent } = node
  const isSend =
    path === COMMAND_SITE &&
    ts.isPropertyAccessExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ThisKeyword &&
    ts.isCallExpression(parent) &&
    parent.expression === node
  if (!isSend) return ['uses `call` other than to send a listed command']
  const command = parent.arguments[0]
  const isListed = command && ts.isStringLiteral(command) && COMMANDS.has(command.text)
  return isListed ? [] : ['sends a command that is not a listed literal']
}

/** Whether a node is the object `emitReporting` is called on: the one use of the transport. */
function isEmit(node) {
  const { parent } = node
  return (
    ts.isPropertyAccessExpression(parent) &&
    parent.name.text === 'emitReporting' &&
    ts.isCallExpression(parent.parent) &&
    parent.parent.expression === parent
  )
}

/** Whether a node is the sink handed to the call of its `record`. */
function isRecord(node) {
  const { parent } = node
  return (
    ts.isCallExpression(parent) &&
    ['callHostMethod', 'hostMethod'].includes(parent.expression.getText()) &&
    parent.arguments[0] === node &&
    parent.arguments[1]?.getText() === "'record'"
  )
}

/** The problems of the transport's one method, and of its token used other than to inject it. */
function transportProblems(node, path) {
  if (memberNamed(node) === 'emitReporting') {
    const isAllowed = path === SENDER_SITE && node.expression?.getText() === 'this.transport'
    return isAllowed ? [] : ['reaches emitReporting outside the sending site']
  }
  if (!ts.isIdentifier(node) || node.text !== 'REALTIME_TRANSPORT_TOKEN') return []
  const isImport = ts.isImportSpecifier(node.parent)
  return isImport || isArgumentOf(node, 'Inject') ? [] : ['passes the transport token on']
}

/** The problems of one node that hold in the sending site only. */
function senderProblems(node) {
  if (node.kind === ts.SyntaxKind.ThisKeyword) {
    return ts.isPropertyAccessExpression(node.parent) ? [] : ['uses `this` on its own']
  }
  if (ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword) {
    if (node.name.text === 'transport') return isEmit(node) ? [] : ['uses the transport to do more']
    if (node.name.text === 'sink') return isRecord(node) ? [] : ['uses the sink to do more']
    return []
  }
  const isHeldName = ts.isIdentifier(node) && ['sink', 'transport'].includes(node.text)
  if (!isHeldName || isPropertyName(node)) return []
  const { parent } = node
  const isDeclared = ts.isParameter(parent) && ts.isConstructorDeclaration(parent.parent)
  return isDeclared ? [] : [`uses ${node.text} other than through this`]
}

/** The problems of the command site's options being handed to something else. */
function optionsProblems(node, path) {
  if (path !== COMMAND_SITE || !ts.isPropertyAccessExpression(node)) return []
  if (node.getText() !== 'this.options') return []
  const { parent } = node
  const isRead = ts.isPropertyAccessExpression(parent) && CLIENT_OPTIONS.has(parent.name.text)
  return isRead ? [] : ['passes this.options on']
}

/** The problems of a spelling that would hide a name from the rules. */
function hidingProblems(node, path) {
  const isHeldName =
    ts.isStringLiteralLike(node) &&
    GUARDED.has(node.text) &&
    !ts.isLiteralTypeNode(node.parent) &&
    !(path === OPTIONS_SITE && isArgumentOf(node, 'readHostKey'))
  if (isHeldName) return [`writes '${node.text}', a name the gate holds`]
  const isComputed =
    ts.isElementAccessExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ThisKeyword &&
    !ts.isStringLiteralLike(node.argumentExpression)
  if (isComputed) return ['names a member of this by a computed name']
  const isPattern =
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    (ts.isObjectLiteralExpression(node.left) || ts.isArrayLiteralExpression(node.left))
  return isPattern ? ['assigns by destructuring'] : []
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
  if (isModule && node.moduleSpecifier !== undefined) return moduleProblems(node, path)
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
  return [
    ...hostProblems(node),
    ...clientProblems(node, path),
    ...handOverProblems(node, path),
    ...sendProblems(node, path),
    ...transportProblems(node, path),
    ...optionsProblems(node, path),
    ...hidingProblems(node, path)
  ]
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

/** Whether a name is one under which the site holds a port. */
function isHeld(name) {
  return name === 'bus' || PORTS.some((port) => port.held === name)
}

/** The problems of a port reached other than through `this`. */
function bareProblems(node) {
  if (ts.isConstructorDeclaration(node)) {
    return node.parameters
      .map((parameter) => parameter.name.getText())
      .filter((name) => !isHeld(name))
      .map((name) => `takes ${name}, which is no port`)
  }
  if (!ts.isIdentifier(node) || !isHeld(node.text) || isPropertyName(node)) return []
  const { parent } = node
  const isDeclared = ts.isParameter(parent) && ts.isConstructorDeclaration(parent.parent)
  return isDeclared ? [] : [`uses ${node.text} other than through this`]
}

/** The problems of one node that hold in the port site only. */
function siteProblems(node) {
  if (node.kind !== ts.SyntaxKind.ThisKeyword) return []
  const access = node.parent
  if (!ts.isPropertyAccessExpression(access)) return ['uses `this` on its own']
  const held = access.name.text
  if (!isHeld(held)) return [`holds nothing called ${held}`]
  return isAllowedUse(access, held) ? [] : [`uses this.${held} for something other than a read`]
}

/** The problems of one file, each with its line. */
function problemsOf(root, path, refused) {
  const file = parse(root, path)
  const problems = []
  const visit = (node) => {
    const found = commonProblems(node, path, refused)
    if (path === SITE) found.push(...bareProblems(node), ...siteProblems(node))
    if (path === SENDER_SITE) found.push(...senderProblems(node))
    if (found.length > 0) {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart())
      problems.push(...found.map((text) => `${path}:${line + 1} ${text}`))
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return problems
}

/** The module a node names, whether it imports it, exports from it, loads it or names its types. */
function moduleNamed(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier
  if (ts.isExternalModuleReference(node)) return node.expression
  if (ts.isImportTypeNode(node)) return node.argument.literal
  const isLoad =
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      node.expression.getText() === 'require')
  return isLoad ? node.arguments[0] : undefined
}

/** Whether a module named in a file is the admin subpath, by package name or by path. */
function isAdminModule(from, path) {
  const target = from.startsWith('.') ? posix.join(posix.dirname(path), from) : from
  return [ADMIN_MODULE, 'src/admin'].some((top) => target === top || target.startsWith(`${top}/`))
}

/** The places where a source outside the subpath reaches it, which would bundle it there. */
function reachProblems(root, path) {
  const file = parse(root, path)
  const problems = []
  const visit = (node) => {
    const named = moduleNamed(node)
    if (named && ts.isStringLiteralLike(named) && isAdminModule(named.text, path)) {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart())
      problems.push(`${path}:${line + 1} reaches the admin subpath`)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return problems
}

/** The source files under a directory of the root that are not specs. */
function sourcesUnder(root, top) {
  const directory = join(root, top)
  if (!existsSync(directory)) return []
  return readdirSync(directory, { recursive: true })
    .map((name) => `${top}/${name}`)
    .filter((path) => /\.tsx?$/.test(path) && !/\.spec\.tsx?$/.test(path))
    .sort()
}

/**
 * Every problem of the admin sources under a root.
 *
 * @param {string} root The repository root.
 * @returns {string[]} One line per problem; empty when the subpath keeps the rules above.
 * @throws {Error} When there is no admin source or a port declaration cannot be read.
 */
export function checkAdminReadonly(root) {
  const files = sourcesUnder(root, 'src/admin')
  if (files.length === 0) throw new Error('no admin source to check')
  const refused = refusedMethods(root)
  const outside = sourcesUnder(root, 'src').filter((path) => !path.startsWith('src/admin/'))
  return [
    ...files.flatMap((path) => problemsOf(root, path, refused)),
    ...outside.flatMap((path) => reachProblems(root, path))
  ]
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
  console.log(
    'check:admin-readonly: the admin subpath sends from one place only, and nothing else reaches it'
  )
}
