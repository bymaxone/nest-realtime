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
  for (const directory of ['src/admin', 'src/server/services']) {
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
  ]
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
