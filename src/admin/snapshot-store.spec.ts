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
      skipped: 0
    })
  })

  // Three intervals is the last age accepted; older is left out and removed.
  it('leaves out and removes a stale snapshot', async () => {
    const client = new FakeHash()
    const store = storeOver(client)
    await storeOver(client).write(snapshot('edge', 7_000))
    await storeOver(client).write(snapshot('old', 6_999))
    await expect(store.read(10_000)).resolves.toEqual({
      live: [snapshot('edge', 7_000)],
      skipped: 1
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
    await expect(storeOver(client).read(10_000)).resolves.toEqual({ live: [], skipped: 1 })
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
    await expect(storeOver(client).read(10_000)).resolves.toEqual({ live: [], skipped: 1 })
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

  // A writer silent long enough for a reader to call its field stale writes under a new name, so a
  // removal decided before the write cannot take the new figures with it.
  it('keeps a snapshot written while a reader was about to remove the stale one', async () => {
    const client = new FakeHash()
    const writer = storeOver(client)
    await writer.write(snapshot('i1', 10_000))
    jest.spyOn(client, 'hgetall').mockImplementationOnce((async () => {
      const before = Object.fromEntries(client.fields)
      await writer.write(snapshot('i1', 20_000))
      return before
    }) as never)
    await storeOver(client).read(20_000)
    const after = await storeOver(client).read(20_000)
    expect(after.live).toEqual([snapshot('i1', 20_000)])
    expect(after.skipped).toBe(0)
  })

  // Between the write under the new name and the removal of the old one both fields are there.
  it('counts an instance once while its old field is still being removed', async () => {
    const client = new FakeHash()
    const writer = storeOver(client)
    await writer.write(snapshot('i1', 10_000))
    let during: unknown
    jest.spyOn(client, 'hdel').mockImplementationOnce((async () => {
      during = await storeOver(client).read(12_000)
      return 0
    }) as never)
    await writer.write(snapshot('i1', 12_000))
    expect(during).toEqual({ live: [snapshot('i1', 12_000)], skipped: 0 })
  })

  // The generation is part of the name, so it counts against the ceiling on its length.
  it('counts the generation in the length of a field name', async () => {
    const client = new FakeHash()
    const id = 'i'.repeat(63)
    client.fields.set(`${id}#1`, JSON.stringify(snapshot(id, 10_000)))
    await expect(storeOver(client).read(10_000)).resolves.toEqual({ live: [], skipped: 1 })
  })

  // Under two intervals the name stays; from two intervals on it changes and the old one goes.
  it.each([
    [11_999, ['i1']],
    [12_000, ['i1#1']]
  ])('writes at %p after 10000 under %p', async (at, fields) => {
    const client = new FakeHash()
    const store = storeOver(client)
    await store.write(snapshot('i1', 10_000))
    await store.write(snapshot('i1', at))
    expect([...client.fields.keys()]).toEqual(fields)
  })

  // Silence is measured from the first attempt too: a write that failed may still have landed.
  it('changes the name after writes that never succeeded', async () => {
    const client = new FakeHash()
    const store = storeOver(client)
    jest.spyOn(client, 'hset').mockImplementationOnce(() => {
      throw new Error('down')
    })
    await expect(store.write(snapshot('i1', 10_000))).rejects.toThrow('down')
    await store.write(snapshot('i1', 12_000))
    expect([...client.fields.keys()]).toEqual(['i1#1'])
  })

  // What is removed at shutdown is the field in use, whatever its name has become.
  it('removes its own field under the name in use', async () => {
    const client = new FakeHash()
    const store = storeOver(client)
    await store.write(snapshot('i1', 10_000))
    await store.write(snapshot('i1', 20_000))
    await store.write(snapshot('i1', 30_000))
    expect([...client.fields.keys()]).toEqual(['i1#2'])
    await store.removeOwn('i1')
    expect(client.fields.size).toBe(0)
  })

  // An old name whose removal failed is not a second instance: the newest figures count.
  it('counts an instance once when two of its fields are fresh', async () => {
    const client = new FakeHash()
    client.fields.set('i1#1', JSON.stringify(snapshot('i1', 10_500)))
    client.fields.set('i1', JSON.stringify(snapshot('i1', 10_000)))
    await expect(storeOver(client).read(11_000)).resolves.toEqual({
      live: [snapshot('i1', 10_500)],
      skipped: 0
    })
  })

  // A clock cannot be further ahead than the stated limit: such a date would never go stale.
  it('leaves out a snapshot dated more than one interval ahead, and keeps its field', async () => {
    const client = new FakeHash()
    client.fields.set('edge', JSON.stringify(snapshot('edge', 11_000)))
    client.fields.set('ahead', JSON.stringify(snapshot('ahead', 11_001)))
    const store = storeOver(client)
    // The bound grows by the time the reply takes: hold the clock so the edge is exact.
    const clock = jest.spyOn(Date, 'now').mockReturnValue(10_000)
    try {
      await expect(store.read(10_000)).resolves.toEqual({
        live: [snapshot('edge', 11_000)],
        skipped: 1
      })
    } finally {
      clock.mockRestore()
    }
    expect(client.fields.size).toBe(2)
    expect(client.calls).toEqual(['hgetall'])
  })

  // The newest field of an instance wins, so a date from the future would hide the true one.
  it('does not let a future date take the place of a fresh snapshot', async () => {
    const client = new FakeHash()
    client.fields.set('i1', JSON.stringify(snapshot('i1', 10_000)))
    client.fields.set('i1#1', JSON.stringify(snapshot('i1', Number.MAX_SAFE_INTEGER)))
    await expect(storeOver(client).read(10_000)).resolves.toEqual({
      live: [snapshot('i1', 10_000)],
      skipped: 1
    })
  })

  // Only the instance id and a generation name a field of an instance.
  it.each(['i1#', 'i1#0', 'i1#x', 'i1#1x', 'i1-1'])(
    'does not read %p as a field of i1',
    async (field) => {
      const client = new FakeHash()
      client.fields.set(field, JSON.stringify(snapshot('i1', 10_000)))
      await expect(storeOver(client).read(10_000)).resolves.toEqual({ live: [], skipped: 1 })
    }
  )

  // A field name longer than an instance can write is skipped and left where it is.
  it.each([
    [64, 1, 0],
    [65, 0, 1]
  ])('reads a field name of %p characters %p times', async (length, live, skipped) => {
    const client = new FakeHash()
    const id = 'i'.repeat(length)
    client.fields.set(id, JSON.stringify(snapshot(id, 10_000)))
    const read = await storeOver(client).read(10_000)
    expect([read.live.length, read.skipped, client.fields.size]).toEqual([live, skipped, 1])
  })

  // A hash holds as many fields as the client returns; only the first thousand are read.
  it('reads a thousand fields and counts the rest as skipped', async () => {
    const client = new FakeHash()
    for (let index = 0; index < 1_003; index += 1) {
      client.fields.set(`i${index}`, JSON.stringify(snapshot(`i${index}`, 10_000)))
    }
    const read = await storeOver(client).read(10_000)
    expect([read.live.length, read.skipped]).toEqual([1_000, 3])
  })

  // A field is this instance's own only as its id, or its id and `#` with a generation.
  it.each([
    [5, '5'],
    ['a', 'a-x#1']
  ])('leaves out instance %p written under %p', async (instanceId, field) => {
    const client = new FakeHash()
    client.fields.set(field, JSON.stringify({ ...snapshot('x', 10_000), instanceId }))
    await expect(storeOver(client).read(10_000)).resolves.toEqual({ live: [], skipped: 1 })
  })

  // Two names of one instance dated alike: the one listed first is kept.
  it('keeps the first of two snapshots of one instance with the same date', async () => {
    const client = new FakeHash()
    client.fields.set('a', JSON.stringify({ ...snapshot('a', 10_000), users: 1 }))
    client.fields.set('a#1', JSON.stringify({ ...snapshot('a', 10_000), users: 7 }))
    const { live } = await storeOver(client).read(10_000)
    expect(live.map((found) => found.users)).toEqual([1])
  })

  // The hash read is the configured one, and an answer that is not a hash is named as such.
  it('reads the configured key and refuses an answer that is not a hash', async () => {
    const client = new FakeHash()
    const read = jest.spyOn(client, 'hgetall').mockReturnValue(null as never)
    await expect(storeOver(client).read(10_000)).rejects.toThrow(
      'the snapshot store did not answer with a hash'
    )
    expect(read).toHaveBeenCalledWith('k')
  })
})
