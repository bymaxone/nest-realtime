/**
 * @fileoverview Pins the Jest behaviour the "leaves no unhandled rejection" specs rely on: a rejection
 * left unhandled, or an exception thrown on a later turn, fails the test or the file it came from.
 * @layer test
 *
 * Inside a spec, `process` is the sandbox's copy, so a `process.on('unhandledRejection')` registered
 * there never fires. Those specs carry no listener of their own: Jest's runner attributes the leak to
 * the test whose async context created it, or to the file when no test owns it. A failing test cannot
 * be asserted from inside the run that fails it, so this spec runs Jest in a child process over small
 * fixture files and reads its JSON report. A Jest upgrade that stops attributing leaks fails here.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

jest.setTimeout(60_000)

/** One fixture file: its name and source. Plain CommonJS, so the child needs no transform. */
const FIXTURES: Readonly<Record<string, string>> = {
  'in-test.spec.js': `
const turn = () => new Promise((resolve) => setImmediate(resolve))
test('leaks', async () => { void Promise.reject(new Error('LEAK-IN-TEST')); await turn() })
test('handles', async () => { Promise.reject(new Error('HANDLED')).catch(() => undefined); await turn() })
test('throws later', async () => {
  setImmediate(() => { throw new Error('THROWN-IN-TEST') })
  await new Promise((resolve) => setTimeout(resolve, 20))
})
test('runs after', () => { expect(1).toBe(1) })
`,
  'in-hook.spec.js': `
const turn = () => new Promise((resolve) => setImmediate(resolve))
let first = true
beforeEach(async () => {
  if (first) { first = false; void Promise.reject(new Error('LEAK-IN-HOOK')) }
  await turn()
})
test('hooked', () => { expect(1).toBe(1) })
test('next', () => { expect(1).toBe(1) })
`,
  'no-owner.spec.js': `
afterAll(async () => {
  void Promise.reject(new Error('LEAK-IN-AFTERALL'))
  await new Promise((resolve) => setImmediate(resolve))
})
test('only', () => { expect(1).toBe(1) })
`
}

/** The parts of Jest's `--json` report these cases read. */
interface JestReport {
  readonly testResults: readonly {
    readonly name: string
    readonly status: string
    readonly message: string
    readonly assertionResults: readonly {
      readonly title: string
      readonly status: string
      readonly failureMessages: readonly string[]
    }[]
  }[]
}

let report: JestReport
let root: string

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'jest-attribution-'))
  for (const [name, source] of Object.entries(FIXTURES)) writeFileSync(join(root, name), source)
  const output = join(root, 'report.json')
  const config = {
    rootDir: root,
    testEnvironment: 'node',
    transform: {},
    testMatch: ['**/*.spec.js']
  }
  const child = spawnSync(
    process.execPath,
    [
      require.resolve('jest/bin/jest'),
      '--config',
      JSON.stringify(config),
      '--watchman=false',
      '--runInBand',
      '--ci',
      '--json',
      `--outputFile=${output}`
    ],
    { cwd: root, encoding: 'utf8' }
  )
  // The child exits non-zero by design, since its fixtures fail; what it must leave is the report.
  // Without one, the failure names why the child ended, not only that a file is missing.
  if (child.error !== undefined || !existsSync(output)) {
    throw new Error(
      `the child Jest run wrote no report (status ${String(child.status)}, signal ${String(child.signal)}): ${child.error?.message ?? child.stderr}`
    )
  }
  report = JSON.parse(readFileSync(output, 'utf8')) as JestReport
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

/** The report of one fixture file. */
function file(name: string): JestReport['testResults'][number] {
  const found = report.testResults.find((result) => result.name.endsWith(`/${name}`))
  if (found === undefined) throw new Error(`the child run reported nothing for ${name}`)
  return found
}

/** The status of one test, and its first failure message. */
function outcome(name: string, title: string): { status: string; failure: string } {
  const test = file(name).assertionResults.find((result) => result.title === title)
  if (test === undefined) throw new Error(`the child run reported no test "${title}" in ${name}`)
  return { status: test.status, failure: test.failureMessages[0] ?? '' }
}

describe('Jest attributes what a spec leaves unhandled', () => {
  /*
   * Given a test that rejects a promise and attaches no handler
   * When the child run reports it
   * Then that test failed with the rejection's message, and the same rejection handled passed
   */
  it('fails the test that left a rejection unhandled, and only that test', () => {
    expect(outcome('in-test.spec.js', 'leaks')).toMatchObject({
      status: 'failed',
      failure: expect.stringContaining('LEAK-IN-TEST') as unknown
    })
    expect(outcome('in-test.spec.js', 'handles').status).toBe('passed')
    expect(outcome('in-test.spec.js', 'runs after').status).toBe('passed')
  })

  /*
   * Given a test that throws from a later turn of the event loop
   * When the child run reports it
   * Then that test failed with the exception's message
   */
  it('fails the test that threw on a later turn', () => {
    expect(outcome('in-test.spec.js', 'throws later')).toMatchObject({
      status: 'failed',
      failure: expect.stringContaining('THROWN-IN-TEST') as unknown
    })
  })

  /*
   * Given a beforeEach that leaves a rejection unhandled once
   * When the child run reports it
   * Then the test it ran for failed with the rejection's message, and the next test passed
   */
  it('fails the test whose beforeEach left a rejection unhandled', () => {
    expect(outcome('in-hook.spec.js', 'hooked')).toMatchObject({
      status: 'failed',
      failure: expect.stringContaining('LEAK-IN-HOOK') as unknown
    })
    expect(outcome('in-hook.spec.js', 'next').status).toBe('passed')
  })

  /*
   * Given an afterAll that leaves a rejection unhandled, which no test owns
   * When the child run reports it
   * Then the file failed to run with the rejection's message, though its test passed
   */
  it('fails the file when no test owns the rejection', () => {
    const result = file('no-owner.spec.js')

    expect(result.status).toBe('failed')
    expect(result.message).toContain('Test suite failed to run')
    expect(result.message).toContain('LEAK-IN-AFTERALL')
    expect(outcome('no-owner.spec.js', 'only').status).toBe('passed')
  })
})
