/**
 * @fileoverview A re-authentication cycle runs when the configured interval has elapsed, in seconds, not before.
 * @layer services
 */
import {
  build,
  flush,
  mkAuth,
  mkConnections,
  mkOptions,
  mkRealtime,
  mkRecord
} from '../../../test/fixtures/reauthentication/harness'

describe('ReauthenticationService interval', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  // Scenario: an interval of 10 seconds, one connection, a revalidate that answers true, the timer's delay read before
  // the clock moves, then the clock moved in three steps with the microtasks drained after each. Expected: the timer is
  // armed for 10000 ms, nothing is revalidated 1 ms after the start, nothing 1 ms before the interval, and exactly one
  // call at it; the rule is that a cycle runs when the configured seconds have elapsed, not before. The delay is read
  // first because a timer armed for under a millisecond makes the fake clock loop inside the first advance and never
  // reach an assertion; an interval off by a millisecond shows at the step that crosses it.
  it('arms a 10000 ms timer, and revalidates once after 10 s, not after 1 ms or 9999 ms', async () => {
    const arm = jest.spyOn(globalThis, 'setInterval')
    const revalidate = jest.fn().mockResolvedValue(true)
    const service = build(
      mkConnections([mkRecord()]),
      mkRealtime(),
      mkAuth(revalidate),
      mkOptions({ intervalSeconds: 10 })
    )
    service.onModuleInit()
    try {
      expect(arm).toHaveBeenCalledWith(expect.any(Function), 10_000)

      jest.advanceTimersByTime(1)
      await flush()
      expect(revalidate).not.toHaveBeenCalled()

      jest.advanceTimersByTime(9_998)
      await flush()
      expect(revalidate).not.toHaveBeenCalled()

      jest.advanceTimersByTime(1)
      await flush()
      expect(revalidate).toHaveBeenCalledTimes(1)
    } finally {
      service.onApplicationShutdown()
    }
  })
})
