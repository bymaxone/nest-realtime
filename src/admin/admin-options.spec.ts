/**
 * @fileoverview Unit tests for the check of the admin module's options.
 * @layer composition
 */
import { FakeHash } from '../../test/fixtures/admin/admin-records'
import { resolveAdminOptions } from './admin-options'

const client = new FakeHash()

describe('resolveAdminOptions', () => {
  // Every option is optional.
  it.each([undefined, {}, { isGlobal: true }, { testEmit: {} }])(
    'resolves %p to defaults',
    (raw) => {
      expect(resolveAdminOptions(raw)).toStrictEqual({
        snapshots: undefined,
        testEmit: { isBroadcastAllowed: false, maxPayloadBytes: 16_384 }
      })
    }
  )

  // The bounds a host may set, at both ends of the range.
  it.each([1, 1_048_576])('takes a payload ceiling of %p and an allowed broadcast', (max) => {
    const raw = { testEmit: { isBroadcastAllowed: true, maxPayloadBytes: max } }
    expect(resolveAdminOptions(raw).testEmit).toStrictEqual(raw.testEmit)
  })

  // Boundaries of the interval, and its default.
  it.each([
    [undefined, 10_000],
    [1_000, 1_000],
    [300_000, 300_000]
  ])('takes an interval of %p as %p', (intervalMs, expected) => {
    expect(resolveAdminOptions({ snapshots: { client, key: 'k', intervalMs } }).snapshots).toEqual({
      client,
      key: 'k',
      intervalMs: expected
    })
  })

  // A wrong option stops the boot, naming the option and nothing of its value.
  it.each([
    [7, 'the options'],
    [null, 'the options'],
    [{ snapshots: 7 }, '`snapshots`'],
    [{ snapshots: null }, '`snapshots`'],
    [{ testEmit: 7 }, '`testEmit`'],
    [{ testEmit: null }, '`testEmit`'],
    [{ testEmit: { isBroadcastAllowed: 'yes' } }, '`testEmit.isBroadcastAllowed`'],
    [{ testEmit: { maxPayloadBytes: 0 } }, '`testEmit.maxPayloadBytes`'],
    [{ testEmit: { maxPayloadBytes: 1_048_577 } }, '`testEmit.maxPayloadBytes`'],
    [{ testEmit: { maxPayloadBytes: 10.5 } }, '`testEmit.maxPayloadBytes`'],
    [{ testEmit: { maxPayloadBytes: '10' } }, '`testEmit.maxPayloadBytes`'],
    [{ snapshots: { key: 'k' } }, '`snapshots.client`'],
    [{ snapshots: { client: 'redis://user:secret@host', key: 'k' } }, '`snapshots.client`'],
    [{ snapshots: { client: null, key: 'k' } }, '`snapshots.client`'],
    [{ snapshots: { client: { hset: 1, hgetall: 1, hdel: 1 }, key: 'k' } }, '`snapshots.client`'],
    [{ snapshots: { client } }, '`snapshots.key`'],
    [{ snapshots: { client, key: '  ' } }, '`snapshots.key`'],
    [{ snapshots: { client, key: 'k'.repeat(513) } }, '`snapshots.key`'],
    [{ snapshots: { client, key: 'k', intervalMs: 999 } }, '`snapshots.intervalMs`'],
    [{ snapshots: { client, key: 'k', intervalMs: 300_001 } }, '`snapshots.intervalMs`'],
    [{ snapshots: { client, key: 'k', intervalMs: 1_000.5 } }, '`snapshots.intervalMs`'],
    [{ snapshots: { client, key: 'k', intervalMs: '5000' } }, '`snapshots.intervalMs`'],
    [{ snapshots: { client: { hset() {}, hgetall() {} }, key: 'k' } }, '`snapshots.client`'],
    [
      {
        snapshots: {
          client: Object.assign(() => {}, { hset() {}, hgetall() {}, hdel() {} }),
          key: 'k'
        }
      },
      '`snapshots.client`'
    ]
  ])('refuses %p', (raw, names) => {
    const attempt = () => resolveAdminOptions(raw)
    expect(attempt).toThrow(expect.objectContaining({ code: 'REALTIME_INVALID_OPTIONS' }))
    expect(attempt).toThrow(names)
    expect(attempt).toThrow('BymaxRealtimeAdminModule')
    expect(attempt).not.toThrow(/secret/)
  })

  // The longest key accepted.
  it('takes a key of 512 characters', () => {
    const key = 'k'.repeat(512)
    expect(resolveAdminOptions({ snapshots: { client, key } }).snapshots?.key).toBe(key)
  })
})
