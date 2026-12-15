/**
 * @fileoverview Tests for the read-only gate of `./admin`: it passes the real sources and fails each
 * way of reaching a mutation, a command or a port outside the one place that holds it.
 * @layer scripts
 *
 * A gate that never fails proves nothing, so each case runs the real command over a copy of the real
 * sources with one bypass added.
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'check-admin-readonly.mjs')
const REPOSITORY = join(dirname(SCRIPT), '..')
const SITE = 'src/admin/admin-reads.ts'
const OTHER = 'src/admin/room-views.ts'
const STORE = 'src/admin/snapshot-store.ts'
const CONFIG = 'src/admin/describe-config.ts'
const OPTIONS = 'src/admin/admin-options.ts'
const SENDER = 'src/admin/test-emit-sender.ts'
const SECOND = 'src/admin/realtime-test-emit.service.ts'
const EMIT = 'return this.transport.emitReporting(aim, event, data)'
const WRITE = "callHostMethod(this.sink, 'record', [record])"
const SEND = 'callHostMethod<unknown>(this.options.client, method, args)'
const roots = []

/**
 * Runs the gate over a copy of the sources in which `edit` rewrote one file.
 *
 * @param {string} [path] The file to rewrite.
 * @param {(text: string) => string} [edit] The rewrite.
 * @returns {{ status: number | null, output: string }} The exit status and combined output.
 */
function run(path, edit) {
  const root = mkdtempSync(join(tmpdir(), 'admin-readonly-'))
  roots.push(root)
  for (const directory of ['src/admin', 'src/server', 'src/websocket', 'src/internal']) {
    cpSync(join(REPOSITORY, directory), join(root, directory), { recursive: true })
  }
  if (path !== undefined) {
    const text = readFileSync(join(root, path), 'utf8')
    const changed = edit(text)
    assert.notEqual(changed, text, 'the bypass changed nothing')
    writeFileSync(join(root, path), changed)
  }
  const result = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' })
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

/** Appends a line to a file. */
function line(code) {
  return (text) => `${text}\n${code}\n`
}

/** Adds a method to the class that holds the ports. */
function method(body) {
  return (text) =>
    text.replace('  /** Open connections on this instance. */', `  bypass() { ${body} }\n\n$&`)
}

/** Replaces one piece of a file. */
function swap(from, to) {
  return (text) => text.replace(from, to)
}

/** The ways of sending or writing from outside the sending site, or of doing more inside it. */
const SENDING = [
  [
    'a second file that takes the transport',
    SECOND,
    line("import { REALTIME_TRANSPORT_TOKEN } from '@bymax-one/nest-realtime/internal'"),
    /imports REALTIME_TRANSPORT_TOKEN from the internal bundle/
  ],
  [
    'a second file that names the transport type',
    SECOND,
    line("import type { IReportingTransport } from '@bymax-one/nest-realtime/internal'"),
    /imports IReportingTransport from the internal bundle/
  ],
  [
    'a second file that emits',
    OTHER,
    line("export const f = (t: any) => t.emitReporting({ kind: 'all' }, 'e', 1)"),
    /reaches emitReporting outside the sending site/
  ],
  [
    'the emit named by a string',
    OTHER,
    line("export const name = 'emitReporting'"),
    /writes 'emitReporting'/
  ],
  [
    'a second file that calls the sink',
    OTHER,
    line("export const f = (s: object) => callHostMethod(s, 'record', [])"),
    /names callHostMethod outside the command site/
  ],
  [
    'another method of the transport',
    SENDER,
    swap(EMIT, "return this.transport.disconnect('c') as never"),
    /uses the transport to do more/
  ],
  [
    'the transport passed on',
    SENDER,
    swap(EMIT, 'return this.transport as never'),
    /uses the transport to do more/
  ],
  [
    'another transport emitting in the site',
    SENDER,
    swap(EMIT, 'return (data as IReportingTransport).emitReporting(aim, event, data)'),
    /reaches emitReporting outside the sending site/
  ],
  [
    'another method of the sink',
    SENDER,
    swap(WRITE, "callHostMethod(this.sink, 'purge', [record])"),
    /uses the sink to do more/
  ],
  [
    'another object called through callHostMethod',
    SENDER,
    swap(WRITE, "callHostMethod(this.options, 'record', [record])"),
    /something other than the sink/
  ],
  ['the sink passed on', SENDER, swap(WRITE, 'this.sink'), /uses the sink to do more/],
  [
    'the sender taken by another name',
    SENDER,
    swap(EMIT, 'return (this as any).transport'),
    /on its own/
  ],
  [
    'the transport token provided on',
    SENDER,
    line('export const token = REALTIME_TRANSPORT_TOKEN'),
    /passes the transport token on/
  ]
]

/** The bypasses the gate has to refuse: name, file, rewrite and what the report says. */
const BYPASSES = [
  ['a mutation through a port', SITE, method("this.roomIndex.join('c', 'r')"), /reaches join/],
  ['an emit through the service', SITE, method('this.service.broadcast()'), /reaches broadcast/],
  ['a port passed on', SITE, method('return this.registry'), /other than a read/],
  [
    'a read taken without calling it',
    SITE,
    method('return this.registry.get'),
    /other than a read/
  ],
  ['a port taken by another name', SITE, method('const { registry } = this'), /on its own/],
  ['a port reached by a computed name', SITE, method("this['roomIndex']"), /on its own/],
  ['the bus used to publish', SITE, method("this.bus.publish('c', 'm')"), /other than a read/],
  ['a port named outside its site', OTHER, line('let held: ConnectionRegistry'), /names Connec/],
  [
    'a mutation named outside the site',
    OTHER,
    line("export const f = (x: any) => x.disconnect('c')"),
    /reaches disconnect/
  ],
  [
    'a module outside the list',
    OTHER,
    line("import { spawn } from 'node:child_process'"),
    /imports node:child_process/
  ],
  [
    'a relative path into the server sources',
    OTHER,
    line("import { x } from '../server/services/realtime.service'"),
    /imports \.\.\/server/
  ],
  [
    'a namespace import',
    OTHER,
    line("import * as all from '@bymax-one/nest-realtime/internal'"),
    /without naming/
  ],
  [
    'an internal name outside the list',
    OTHER,
    line("import { composeForRoot } from '@bymax-one/nest-realtime/internal'"),
    /composeForRoot from the internal bundle/
  ],
  [
    'the parent directory taken as a sibling',
    OTHER,
    line("import { x } from './..'"),
    /imports \.\/\.\./
  ],
  ...[
    ['an event sent through a held stream', 'r.subject?.next(e)', /reaches subject/],
    ['a held stream completed by a literal key', "r['subject'].complete()", /reaches subject/],
    ['a held stream taken by destructuring', 'const { subject } = r', /reaches subject/],
    ['a connection closed through its signal', 'r.close$?.next()', /reaches close\$/]
  ].map(([name, code, expected]) => [name, OTHER, line(code), expected]),
  [
    'a stream reached where the ports are held',
    SITE,
    method("this.registry.get('c')?.subject?.next()"),
    /reaches subject/
  ],
  [
    'a registry record named outside its site',
    OTHER,
    line('let kept: ConnectionRecord'),
    /names ConnectionRecord/
  ],
  ...['hooks', 'presence', 'tenantResolver'].map((member) => [
    `a call through the host's ${member}`,
    CONFIG,
    line(`export const f = (o: any) => o.${member}.call()`),
    new RegExp(`uses ${member} of the host's options`)
  ]),
  ['a dynamic import', OTHER, line("void import('./cursor')"), /at run time/],
  ['a global', OTHER, line("void fetch('http://x')"), /names fetch/],
  [
    'a command outside the list',
    STORE,
    (text) => text.replace("this.call('hdel'", "this.call('del'"),
    /not a listed literal/
  ],
  [
    'a command held in a variable',
    STORE,
    (text) => text.replace("this.call('hdel'", 'this.call(command'),
    /not a listed literal/
  ],
  [
    'the client taken away from the site',
    STORE,
    line('export const f = (x: any) => x.options.client'),
    /outside the command site/
  ],
  [
    'a second command site',
    OTHER,
    line("import { callHostMethod } from '@bymax-one/nest-realtime/internal'"),
    /callHostMethod outside/
  ],
  [
    'a host object used',
    CONFIG,
    line('export const f = (o: any) => o.offlineQueue.drain()'),
    /offlineQueue of the host/
  ],
  [
    'a host method kept',
    CONFIG,
    line("export const f = (o: any) => hostMethod(o.authenticator, 'revalidate')"),
    /keeps a method/
  ],
  [
    'a command sent past the listed calls',
    STORE,
    swap(SEND, "callHostMethod<unknown>(this.options.client, 'flushall', args)"),
    /reaches the client/
  ],
  [
    'a command name shadowed where it is sent',
    STORE,
    swap('reply = await', "const method = 'flushall'\n      reply = await"),
    /uses `method`/
  ],
  [
    'a command name replaced before it is sent',
    STORE,
    swap('reply = await', "method = 'flushall' as never\n      reply = await"),
    /uses `method`/
  ],
  [
    'the sending method reached by a literal name',
    STORE,
    swap("this.call('hdel', ", "this['call']('del', "),
    /uses `call`/
  ],
  [
    'the sending method taken by another name',
    STORE,
    swap('let reply: unknown', 'const send = this.call'),
    /uses `call`/
  ],
  [
    'the sending method destructured',
    STORE,
    swap('let reply: unknown', 'const { call: send } = this'),
    /uses `call`/
  ],
  [
    'the options of the command site passed on',
    STORE,
    swap('let reply: unknown', 'const all = Object.values(this.options)'),
    /passes this\.options on/
  ],
  [
    'a member of this named at run time',
    STORE,
    swap('let reply: unknown', 'const send = this[method]'),
    /computed name/
  ],
  [
    'the client reached by a literal name',
    OTHER,
    line("export const f = (s: any) => s.options['client'].flushall()"),
    /outside the command site/
  ],
  [
    'the client destructured',
    OTHER,
    line('export const f = (s: any) => { const { client } = s.options; client.flushall() }'),
    /outside the command site/
  ],
  [
    'the client taken by assignment',
    OTHER,
    line('export const f = (s: any) => { let c: any; ({ client: c } = s.options); c.flushall() }'),
    /assigns by destructuring/
  ],
  [
    'the client named for a computed access',
    OTHER,
    line("export const key = 'client'"),
    /writes 'client'/
  ],
  [
    'the client read at the options site and used',
    OPTIONS,
    swap("const key = readHostKey(raw, 'key')", 'void (client as any).flushall()\n  $&'),
    /passes the client on/
  ],
  [
    'the client kept under another name',
    OPTIONS,
    swap("const key = readHostKey(raw, 'key')", 'const held = client as any\n  $&'),
    /passes the client on/
  ],
  [
    'the client read into another name',
    OPTIONS,
    swap("const key = readHostKey(raw, 'key')", "const held = readHostKey(raw, 'client')\n  $&"),
    /under another name/
  ],
  [
    'a socket opened from the net module',
    OTHER,
    line("import { connect } from 'node:net'"),
    /imports connect from node:net/
  ],
  [
    'another name of the crypto module',
    OTHER,
    line("export { webcrypto } from 'node:crypto'"),
    /imports webcrypto from node:crypto/
  ],
  [
    'a web socket',
    OTHER,
    line("export const s = () => new WebSocket('ws://h')"),
    /names WebSocket/
  ],
  [
    'an event source',
    OTHER,
    line("export const s = () => new EventSource('http://h')"),
    /names EventSource/
  ],
  [
    'the client kept through a fallback',
    OPTIONS,
    swap("const key = readHostKey(raw, 'key')", 'const held = client ?? null\n  $&'),
    /passes the client on/
  ],
  [
    'a host object destructured and used',
    CONFIG,
    line('export const f = (o: any) => { const { pubsub } = o; pubsub.publish() }'),
    /pubsub of the host/
  ],
  [
    'a method of the client kept at the options site',
    OPTIONS,
    swap(
      "const key = readHostKey(raw, 'key')",
      "const send = hostMethod(client, 'flushall')\n  $&"
    ),
    /keeps a method/
  ],
  ['the probe passed on', CONFIG, line('export const probe = hostMethod'), /passes hostMethod on/],
  [
    'an internal name taken under another',
    CONFIG,
    line("import { hostMethod as probe } from '@bymax-one/nest-realtime/internal'"),
    /under another name/
  ],
  [
    'the bus used before it is held',
    SITE,
    swap(
      'private readonly bus: IRealtimePubSub\n  ) {}',
      'private readonly bus: IRealtimePubSub\n  ) { bus.publish({} as never) }'
    ),
    /uses bus other than through this/
  ],
  [
    'a port held under another name',
    SITE,
    swap('private readonly bus: IRealtimePubSub', 'private readonly other: IRealtimePubSub'),
    /takes other/
  ],
  ['the arguments of the constructor', SITE, method('return arguments'), /names arguments/],
  ...SENDING,
  ...[
    ['imports the subpath by path', "import { x } from '../../admin/cursor'"],
    ['imports its types by path', "import type { RoomView } from '../../admin/admin.interface'"],
    ['exports it by path', "export * from '../../admin'"],
    ['loads it at run time', "void import('../../admin/index')"],
    ['requires it', "require('../../admin')"],
    ['names it by package', "import { x } from '@bymax-one/nest-realtime/admin'"],
    ['names it in a type', "export type T = import('../../admin/cursor').Cursor"]
  ].map(([name, code]) => [
    `a server source that ${name}`,
    'src/server/services/realtime.service.ts',
    line(code),
    /src\/server\/services\/realtime\.service\.ts:\d+ reaches the admin subpath/
  ])
]

describe('check:admin-readonly', () => {
  after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true })
  })

  // The sources as they are pass, so a failure below comes from the bypass alone.
  it('passes the sources of the repository', () => {
    const { status, output } = run()
    assert.equal(status, 0, output)
  })

  for (const [name, path, edit, expected] of BYPASSES) {
    // Each bypass is refused, and for the reason it was written to show.
    it(`refuses ${name}`, () => {
      const { status, output } = run(path, edit)
      assert.equal(status, 1, output)
      assert.match(output, expected)
    })
  }
})
