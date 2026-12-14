/**
 * @fileoverview Unit tests for the view of one connection.
 * @layer utils
 */
import { record } from '../../test/fixtures/admin/admin-records'
import { connectionView } from './connection-view'

describe('connectionView', () => {
  // Exactly the listed fields: nothing the authentication produced travels with a connection.
  it('builds the view field by field', () => {
    const view = connectionView(
      record({ connectionId: 'c1', userId: 'u1', tenantId: 't1', userAgent: 'agent' }),
      3
    )
    expect(view).toStrictEqual({
      connectionId: 'c1',
      userId: 'u1',
      tenantId: 't1',
      transport: 'sse',
      connectedAt: '1970-01-01T00:00:01.000Z',
      maskedIp: '203.0.113.x',
      userAgent: 'agent',
      rooms: 3
    })
  })

  // Absent tenant and agent are null, not missing keys.
  it('answers null for what the connection has not', () => {
    const view = connectionView(record({ connectionId: 'c1', userId: 'u1' }), 0)
    expect([view.tenantId, view.userAgent]).toEqual([null, null])
  })

  // The agent is bounded, and the cut does not leave half a surrogate pair.
  it.each([
    ['a'.repeat(201), 'a'.repeat(200)],
    ['a'.repeat(199) + '😀', 'a'.repeat(199)],
    ['a'.repeat(198) + '😀', 'a'.repeat(198) + '😀']
  ])('truncates a long user agent (%#)', (userAgent, expected) => {
    expect(connectionView(record({ connectionId: 'c', userId: 'u', userAgent }), 0).userAgent).toBe(
      expected
    )
  })
})
