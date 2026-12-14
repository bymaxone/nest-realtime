/**
 * @fileoverview Unit tests for the snapshot hash.
 * @layer infrastructure
 */
import { FakeHash } from '../../test/fixtures/admin/admin-records'
import { SnapshotStore, type StoredSnapshot } from './snapshot-store'

/** A snapshot taken at `at`. */
const snapshot = (instanceId: string, at: number): StoredSnapshot => ({
  instanceId,
  connections: { total: 3, sse: 2, websocket: 1 },
  users: 2,
  rooms: 1,
  at
})

const storeOver = (client: FakeHash, timeoutMs = 1_000) =>
  new SnapshotStore({ client, key: 'k', intervalMs: 1_000 }, timeoutMs)

describe('SnapshotStore', () => {
  // What one instance writes, another reads.
  it('reads back what was written under the instance id', async () => {
    const client = new FakeHash()
    const store = storeOver(client)
    await store.write(snapshot('i1', 10_000))
    await expect(store.read(10_000)).resolves.toEqual({
      live: [snapshot('i1', 10_000)],
      isComplete: true
    })
  })

  // Three intervals is the last age accepted; older is left out and removed.
  it('leaves out and removes a stale snapshot', async () => {
    const client = new FakeHash()
    const store = storeOver(client)
    await store.write(snapshot('edge', 7_000))
    await store.write(snapshot('old', 6_999))
    await expect(store.read(10_000)).resolves.toEqual({
      live: [snapshot('edge', 7_000)],
      isComplete: false
    })
    expect([...client.fields.keys()]).toEqual(['edge'])
  })

  // A field this library cannot read is not counted and not deleted.
  it.each([
    7,
    'not json',
    'null',
    '[]',
    JSON.stringify({ ...snapshot('other', 10_000) }),
    JSON.stringify({ ...snapshot('x', 10_000), connections: null }),
    JSON.stringify({ ...snapshot('x', 10_000), connections: { total: -1, sse: 0, websocket: 0 } }),
    JSON.stringify({ ...snapshot('x', 10_000), connections: { total: 1, sse: '1', websocket: 0 } }),
    JSON.stringify({ ...snapshot('x', 10_000), connections: { total: 1, sse: 1, websocket: 0.5 } }),
    JSON.stringify({ ...snapshot('x', 10_000), users: null }),
    JSON.stringify({ ...snapshot('x', 10_000), rooms: undefined }),
    JSON.stringify({ ...snapshot('x', 10_000), at: 'now' })
  ])('reports an unreadable field %p and keeps it', async (value) => {
    const client = new FakeHash()
    client.fields.set('x', value as string)
    await expect(storeOver(client).read(10_000)).resolves.toEqual({ live: [], isComplete: false })
    expect(client.fields.size).toBe(1)
    expect(client.calls).toEqual(['hgetall'])
  })

  // A key a root prototype holds is not part of a stored snapshot.
  it('does not take a figure from Object.prototype', async () => {
    const client = new FakeHash()
    const { rooms: _rooms, ...partial } = snapshot('x', 10_000)
    client.fields.set('x', JSON.stringify(partial))
    Object.defineProperty(Object.prototype, 'rooms', { value: 9, configurable: true })
    try {
      await expect(storeOver(client).read(10_000)).resolves.toMatchObject({ live: [] })
    } finally {
      delete (Object.prototype as { rooms?: number }).rooms
    }
  })

  // Removing what is stale is housekeeping: the read answers even when it fails.
  it('answers when a stale field cannot be removed', async () => {
    const client = new FakeHash()
    await storeOver(client).write(snapshot('old', 0))
    jest.spyOn(client, 'hdel').mockImplementation(() => {
      throw new Error('down')
    })
    await expect(storeOver(client).read(10_000)).resolves.toEqual({ live: [], isComplete: false })
  })

  // A failing, silent or wrong client is a rejection, never an empty cluster.
  it('rejects with what the client threw', async () => {
    const client = new FakeHash()
    const failure = new Error('down')
    jest.spyOn(client, 'hgetall').mockImplementation(() => {
      throw failure
    })
    await expect(storeOver(client).read(1)).rejects.toBe(failure)
  })

  it('gives up on a client that does not answer', async () => {
    const client = new FakeHash()
    jest.spyOn(client, 'hgetall').mockReturnValue(new Promise(() => {}) as never)
    await expect(storeOver(client, 5).read(1)).rejects.toThrow()
  })

  it.each([null, 'OK'])('rejects a reply of %p', async (reply) => {
    const client = new FakeHash()
    jest.spyOn(client, 'hgetall').mockReturnValue(reply as never)
    await expect(storeOver(client).read(1)).rejects.toThrow(TypeError)
  })
})
