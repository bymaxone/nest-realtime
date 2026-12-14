/**
 * @fileoverview Unit tests for the reads of the running library.
 * @layer infrastructure
 */
import { registries } from '../../test/fixtures/admin/admin-records'

const held = () =>
  registries([
    { connectionId: 'a1', userId: 'u1', tenantId: 'a', rooms: ['lobby'] },
    { connectionId: 'b1', userId: 'u1', tenantId: 'b', transport: 'websocket' }
  ]).reads

describe('RealtimeReads', () => {
  // Each read answers from the registry it names.
  it('reads the connections', () => {
    const reads = held()
    expect([reads.countConnections(), reads.countUsers()]).toEqual([2, 1])
    expect([reads.countByTransport('sse'), reads.countByTenant('b')]).toEqual([1, 1])
    expect(reads.connection('a1')?.tenantId).toBe('a')
    expect(reads.connectionsOfTenant('a', 'websocket')).toEqual([])
    expect(reads.connectionsOfUser('u1')).toHaveLength(2)
  })

  // Each read answers from the room index.
  it('reads the rooms', () => {
    const reads = held()
    expect(reads.roomNames()).toContain('lobby')
    expect([reads.roomSize('lobby'), reads.countApplicationRooms()]).toEqual([1, 1])
    expect(reads.roomMembers('lobby')).toEqual(['a1'])
    expect(reads.roomsOf('a1')).toContain('lobby')
  })

  // The in-memory bus reaches no other instance.
  it('reads the state of the bus', () => {
    expect([held().isPubSubReady(), held().isPubSubDistributed()]).toEqual([true, false])
  })
})
