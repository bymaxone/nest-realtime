/**
 * @fileoverview Unit tests for the timer that reports an instance to the snapshot store.
 * @layer infrastructure
 */
import { Logger } from '@nestjs/common'
import type { BymaxRealtimeModuleOptions } from '@bymax-one/nest-realtime/internal'
import { FakeHash } from '../../test/fixtures/admin/admin-records'
import { lineOf } from '../../test/support/log-lines'
import type { RealtimeInspectionService } from './realtime-inspection.service'
import { SnapshotPublisher } from './snapshot-publisher'

/** A publisher over `client`, with an inspection service that answers a fixed instance. */
function publisher(client: FakeHash | undefined) {
  const inspection = {
    snapshot: (at: number) => ({
      instanceId: 'self',
      connections: { total: 0, sse: 0, websocket: 0 },
      users: 0,
      rooms: 0,
      at
    })
  } as RealtimeInspectionService
  return new SnapshotPublisher(
    inspection,
    {
      snapshots: client === undefined ? undefined : { client, key: 'k', intervalMs: 1_000 },
      testEmit: { isBroadcastAllowed: false, maxPayloadBytes: 16_384 }
    },
    {} as BymaxRealtimeModuleOptions
  )
}

describe('SnapshotPublisher', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  // Without a store there is no timer and nothing to remove.
  it('does nothing when snapshots are not configured', async () => {
    const reported = publisher(undefined)
    reported.onApplicationBootstrap()
    expect(jest.getTimerCount()).toBe(0)
    await reported.onApplicationShutdown()
  })

  // At once, then on each interval; the field goes away on shutdown and the timer with it.
  it('writes on every interval and removes itself on shutdown', async () => {
    const client = new FakeHash()
    const reported = publisher(client)
    reported.onApplicationBootstrap()
    await jest.advanceTimersByTimeAsync(2_000)
    expect(client.calls).toEqual(['hset', 'hset', 'hset'])
    await reported.onApplicationShutdown()
    expect(client.fields.size).toBe(0)
    expect(jest.getTimerCount()).toBe(0)
  })

  // The timer never keeps a process alive.
  it('unrefs its timer', () => {
    const unref = jest.fn()
    jest.spyOn(global, 'setInterval').mockReturnValue({ unref } as unknown as NodeJS.Timeout)
    publisher(new FakeHash()).onApplicationBootstrap()
    expect(unref).toHaveBeenCalledTimes(1)
  })

  // A write still on its way is not overtaken, and shutdown removes the field after it lands.
  it('waits for the write on its way before removing', async () => {
    const client = new FakeHash()
    let release = () => {}
    const write = jest.spyOn(client, 'hset').mockImplementation(
      (_key, field, value) =>
        new Promise<number>((resolve) => {
          release = () => {
            client.fields.set(field, value)
            resolve(1)
          }
        }) as never
    )
    const reported = publisher(client)
    reported.onApplicationBootstrap()
    await jest.advanceTimersByTimeAsync(2_000)
    expect(write).toHaveBeenCalledTimes(1)
    const stopped = reported.onApplicationShutdown()
    release()
    await stopped
    expect(client.fields.size).toBe(0)
  })

  // A failing store is logged once a window, never thrown, and the count of a window is not lost.
  it('logs a failure once a window and never throws', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {})
    const client = new FakeHash()
    jest.spyOn(client, 'hset').mockImplementation(() => {
      throw new Error('down')
    })
    jest.spyOn(client, 'hdel').mockImplementation(() => {
      throw new Error('down')
    })
    const reported = publisher(client)
    reported.onApplicationBootstrap()
    await jest.advanceTimersByTimeAsync(2_000)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toMatchObject({
      event: 'REALTIME_ADMIN_SNAPSHOT_FAILED',
      failures: 1
    })
    await reported.onApplicationShutdown()
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn.mock.calls[1]?.[0]).toMatchObject({ failures: 3 })
    expect(lineOf(warn.mock.calls[0]?.[0])).not.toContain('down')
  })

  // The line says which module and what could not be done.
  it('names the module and the failure in its warning', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {})
    const client = new FakeHash()
    jest.spyOn(client, 'hset').mockImplementation(() => {
      throw new Error('down')
    })
    const reported = publisher(client)
    reported.onApplicationBootstrap()
    await jest.advanceTimersByTimeAsync(0)
    expect(warn.mock.contexts[0]).toMatchObject({ context: 'BymaxRealtimeAdminModule' })
    expect(warn.mock.calls[0]?.[0]).toMatchObject({
      message: 'The snapshot of this instance could not be written or removed'
    })
    await reported.onApplicationShutdown()
  })
})
