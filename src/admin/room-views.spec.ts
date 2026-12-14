/**
 * @fileoverview Unit tests for the rooms of the platform and of one tenant.
 * @layer infrastructure
 */
import { registries } from '../../test/fixtures/admin/admin-records'
import { platformRoom, roomKind, tenantRoom, tenantRooms } from './room-views'

/** One user connected under two tenants, a connection with none, and rooms shared and not. */
const sources = () =>
  registries([
    { connectionId: 'a1', userId: 'u1', tenantId: 'a', rooms: ['only-a', 'shared', 'open'] },
    { connectionId: 'a2', userId: 'u2', tenantId: 'a', transport: 'websocket', rooms: ['only-a'] },
    { connectionId: 'b1', userId: 'u1', tenantId: 'b', rooms: ['shared', 'only-b'] },
    { connectionId: 'n1', userId: 'u3', rooms: ['open'] }
  ]).reads

describe('room views', () => {
  // The kind follows the prefix the library composes.
  it('names the kind of a room', () => {
    expect([roomKind('user:u1'), roomKind('tenant:a'), roomKind('users')]).toEqual([
      'user',
      'tenant',
      'application'
    ])
  })

  // The platform counts every connection in a room, whatever its tenant or transport.
  it('counts every member for the platform', () => {
    expect(platformRoom(sources(), 'shared')).toEqual({
      roomId: 'shared',
      kind: 'application',
      members: 2
    })
    expect(platformRoom(sources(), 'empty').members).toBe(0)
  })

  // A user under two tenants shows each tenant its own connections only.
  it('counts only the tenant in a user room', () => {
    expect(tenantRoom(sources(), 'user:u1', 'a')).toEqual({
      roomId: 'user:u1',
      kind: 'user',
      members: 1
    })
  })

  // A user of another tenant answers as a user with no connection does, so presence cannot be probed.
  it('answers zero for a user with no connection in the tenant', () => {
    expect(tenantRoom(sources(), 'user:u2', 'b')?.members).toBe(0)
    expect(tenantRoom(sources(), 'user:nobody', 'b')?.members).toBe(0)
  })

  // The tenant's own room is its connections; another tenant's is out of scope.
  it('shows a tenant room only to its tenant', () => {
    expect(tenantRoom(sources(), 'tenant:a', 'a')?.members).toBe(2)
    expect(tenantRoom(sources(), 'tenant:b', 'a')).toBeUndefined()
    expect(tenantRoom(sources(), 'tenant:none', 'a')).toBeUndefined()
  })

  // An application room shared with another tenant, or with a connection that has none, is left out.
  it('shows an application room only when every member is the tenant', () => {
    expect(tenantRoom(sources(), 'only-a', 'a')?.members).toBe(2)
    expect(tenantRoom(sources(), 'shared', 'a')).toBeUndefined()
    expect(tenantRoom(sources(), 'open', 'a')).toBeUndefined()
    expect(tenantRoom(sources(), 'only-b', 'a')).toBeUndefined()
    expect(tenantRoom(sources(), 'empty', 'a')?.members).toBe(0)
  })

  // The listing is the rooms of the tenant's connections that pass the same rule.
  it('lists the rooms of one tenant', () => {
    expect(tenantRooms(sources(), 'a').sort((l, r) => (l.roomId < r.roomId ? -1 : 1))).toEqual([
      { roomId: 'only-a', kind: 'application', members: 2 },
      { roomId: 'tenant:a', kind: 'tenant', members: 2 },
      { roomId: 'user:u1', kind: 'user', members: 1 },
      { roomId: 'user:u2', kind: 'user', members: 1 }
    ])
    expect(tenantRooms(sources(), 'nobody')).toEqual([])
  })

  // A connection leaving between the index and the room read is not listed as a room with nobody.
  it('leaves out a room that counts no member', () => {
    const held = registries([{ connectionId: 'a1', userId: 'u1', tenantId: 'a' }])
    held.rooms.join('a1', 'tenant:b')
    held.rooms.join('a1', 'user:other')
    expect(tenantRooms(held.reads, 'a').map((view) => view.roomId)).toEqual(['user:u1', 'tenant:a'])
  })
})
