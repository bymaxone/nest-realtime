/**
 * @fileoverview The boot window of the Socket.IO Redis adapter's first SUBSCRIBE commands: which answers refuse the
 * boot, which let it go on, and that its timer never outlives it.
 * @layer infrastructure
 */
import { ADAPTER_BOOT_WAIT_MS, AdapterBootWindow } from './adapter-boot-window'

/** What the window settled on: its refusal once it has ended, or nothing. */
async function outcome(window: AdapterBootWindow): Promise<Error | undefined> {
  await window.ended
  return window.refusal()
}

/** What ioredis rejects with when the server answers a command with an error: named `ReplyError`, text from the server. */
function replyError(message: string): Error {
  const error = new Error(message)
  error.name = 'ReplyError'
  return error
}

/** A pending command that stays unanswered, and the means to answer it later. */
function deferred(): {
  promise: Promise<unknown>
  resolve: () => void
  reject: (e: unknown) => void
} {
  let resolve: () => void = () => undefined
  let reject: (e: unknown) => void = () => undefined
  const promise = new Promise<unknown>((res, rej) => {
    resolve = () => res(1)
    reject = rej
  })
  return { promise, resolve, reject }
}

/** Built at run time, so the source holds no literal credential URL for a secret scanner to read. */
const CREDENTIAL_URL = ['redis:', '//admin:hunter2@10.9.8.7:6379'].join('')

describe('AdapterBootWindow', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  // Scenario: the server answers the first SUBSCRIBE with an error reply inside the window. Expected: the boot is
  // refused with the adapter's coded error, which names the command and the reply code. Why: as on the SSE bus, an
  // error reply in time is the server's refusal and leaves this instance deaf to the others.
  it('refuses the boot on an error reply inside the window, naming the command and the reply code', async () => {
    const window = new AdapterBootWindow('RealtimeIoAdapter')
    window.track('SUBSCRIBE', Promise.reject(replyError('NOPERM this user has no permissions')))
    window.seal()

    const refusal = await outcome(window)

    expect(refusal?.message).toMatch(/^\[RealtimeIoAdapter\] REALTIME_REDIS_ADAPTER_FAILED: /)
    expect(refusal?.message).toContain('refused SUBSCRIBE')
    expect(refusal?.message).toContain('NOPERM')
    expect(refusal?.message).not.toContain('has no permissions')
  })

  // Scenario: the error reply carries a host and a credential, as a driver's message can. Expected: neither reaches the
  // error text or its cause. Why: the command name is the library's own constant; the client's text is not forwarded.
  it('forwards no text of the client: not in the message, not in the cause', async () => {
    const window = new AdapterBootWindow('RealtimeIoAdapter')
    window.track('PSUBSCRIBE', Promise.reject(replyError(`NOPERM ${CREDENTIAL_URL} refused`)))
    window.seal()

    const refusal = (await outcome(window)) as Error & { cause?: Error }
    const everything = `${refusal.message} ${refusal.cause?.message ?? ''} ${refusal.stack ?? ''}`

    expect(refusal.message).toContain('refused PSUBSCRIBE')
    for (const secret of ['hunter2', '10.9.8.7', 'admin']) expect(everything).not.toContain(secret)
  })

  // Scenario: a command fails with something that is not an error reply, as a lost connection does. Expected: the boot
  // goes on. Why: reconnecting stays with the client; an unreachable Redis is not a refusal.
  it('lets the boot go on when a command fails without an error reply', async () => {
    const window = new AdapterBootWindow('RealtimeIoAdapter')
    window.track('SUBSCRIBE', Promise.reject(new Error('connect ECONNREFUSED 10.9.8.7:6379')))
    window.seal()

    await expect(outcome(window)).resolves.toBeUndefined()
  })

  // Scenario: no answer in the window, then a refusal. Expected: still unsettled one millisecond before the bound, the
  // boot goes on at the bound, and the late refusal changes nothing. Why: the same two seconds as the SSE bus, and a
  // refusal after them is only logged.
  it('lets the boot go on at the bound, and ignores a refusal that comes after it', async () => {
    const window = new AdapterBootWindow('RealtimeIoAdapter')
    const late = deferred()
    window.track('SUBSCRIBE', late.promise)
    window.seal()
    let done = false
    void window.ended.then(() => {
      done = true
    })

    await jest.advanceTimersByTimeAsync(ADAPTER_BOOT_WAIT_MS - 1)
    expect(done).toBe(false)
    await jest.advanceTimersByTimeAsync(1)
    expect(done).toBe(true)
    late.reject(replyError('NOPERM'))
    await jest.advanceTimersByTimeAsync(0)

    await expect(outcome(window)).resolves.toBeUndefined()
  })

  // Scenario: every command is answered inside the window. Expected: the window ends at once, with nothing left on the
  // timer queue. Why: a window that outlived its answers would hold an open handle.
  it('ends when every command is answered, and leaves no timer', async () => {
    const window = new AdapterBootWindow('RealtimeIoAdapter')
    window.track('SUBSCRIBE', Promise.resolve(1))
    window.track('PSUBSCRIBE', Promise.resolve(1))
    window.seal()

    await expect(outcome(window)).resolves.toBeUndefined()
    expect(jest.getTimerCount()).toBe(0)
  })

  // Scenario: a command is tracked after the window ended, and the server refuses it. Expected: nothing changes. Why: a
  // refusal after the window is only logged, and a late command must not reopen a boot that went on.
  it('ignores a command tracked after the window ended', async () => {
    const window = new AdapterBootWindow('RealtimeIoAdapter')
    window.end()

    // The adapter logs this rejection itself; the window never reads it, so the test reads it here.
    const refused = Promise.reject(replyError('NOPERM'))
    refused.catch(() => undefined)
    window.track('SUBSCRIBE', refused)

    await expect(outcome(window)).resolves.toBeUndefined()
  })

  // Scenario: the install issued no SUBSCRIBE at all. Expected: the window ends when it is sealed. Why: nothing is left
  // to wait for.
  it('ends at once when sealed with nothing tracked', async () => {
    const window = new AdapterBootWindow('RealtimeIoAdapter')
    window.seal()

    await expect(outcome(window)).resolves.toBeUndefined()
    expect(jest.getTimerCount()).toBe(0)
  })

  // Scenario: shutdown while a command is unanswered. Expected: the window ends with no refusal and no timer. Why: a
  // closed adapter must not keep the process, or a refusal for a boot that is over.
  it('is ended by stop, with no refusal and no timer', async () => {
    const window = new AdapterBootWindow('RealtimeIoAdapter')
    window.track('SUBSCRIBE', deferred().promise)
    window.seal()

    window.end()

    await expect(outcome(window)).resolves.toBeUndefined()
    expect(jest.getTimerCount()).toBe(0)
  })

  // Scenario: the timer is created. Expected: it does not keep the process alive. Why: a boot that fails elsewhere must
  // not wait two seconds for this one.
  it('does not keep the process alive', () => {
    const created = jest.spyOn(global, 'setTimeout')
    const window = new AdapterBootWindow('RealtimeIoAdapter')
    const timer = created.mock.results[0]?.value as { hasRef: () => boolean }

    expect(timer.hasRef()).toBe(false)
    window.end()
    created.mockRestore()
  })

  // Scenario: a command is answered before the install has issued the next one. Expected: the window stays open and the
  // later command's refusal still fails the boot. Why: the window may end only once the install is sealed.
  it('stays open for a command issued after an earlier one was answered', async () => {
    const window = new AdapterBootWindow('RealtimeIoAdapter')
    window.track('PSUBSCRIBE', Promise.resolve(1))
    await Promise.resolve()
    await Promise.resolve()
    window.track('SUBSCRIBE', Promise.reject(replyError('NOPERM')))
    window.seal()

    expect((await outcome(window))?.message).toContain('refused SUBSCRIBE')
  })

  // Scenario: the install is sealed while two commands are open and one is answered. Expected: the window waits for
  // the other, whose refusal fails the boot. Why: the window ends when every command is answered, not the first.
  it('waits for every open command once sealed', async () => {
    const window = new AdapterBootWindow('RealtimeIoAdapter')
    const first = deferred()
    const second = deferred()
    window.track('PSUBSCRIBE', first.promise)
    window.track('SUBSCRIBE', second.promise)
    window.seal()

    first.resolve()
    await Promise.resolve()
    await Promise.resolve()
    second.reject(replyError('NOPERM'))

    expect((await outcome(window))?.message).toContain('refused SUBSCRIBE')
  })

  // Scenario: end is called twice, the first time with a refusal. Expected: the refusal stands. Why: the first end
  // decides the window; a later stop must not erase what the server answered.
  it('keeps the refusal when it is ended again', async () => {
    const window = new AdapterBootWindow('RealtimeIoAdapter')
    window.track('SUBSCRIBE', Promise.reject(replyError('NOPERM')))
    window.seal()
    await window.ended

    window.end()

    expect(window.refusal()?.message).toContain('refused SUBSCRIBE')
  })

  // Scenario: a command is tracked after the window ended. Expected: its answer is never read. Why: nothing can change
  // after the end, and a late command must not be touched.
  it('does not read a command tracked after the window ended', () => {
    const window = new AdapterBootWindow('RealtimeIoAdapter')
    window.end()
    const read = jest.fn()

    window.track('SUBSCRIBE', {
      get then() {
        read()
        return undefined
      }
    })

    expect(read).not.toHaveBeenCalled()
  })
})
