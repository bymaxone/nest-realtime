/**
 * @fileoverview Unit tests for the refusal of ill-formed identifiers in `reserved-room`.
 * @layer utils
 */
import { REALTIME_ERROR_CODES } from '../../shared/constants/error-codes.constants'
import type { EmitAim } from '../transports/reporting-transport.interface'
import { refuseIllFormed, refuseIllFormedAim } from './reserved-room'

const LONE = '\uD800'

/** The message a refusal carries for an operation and a field, with the source named. */
function refusal(operation: string, field: string): string {
  return (
    `[RealtimeService] ${REALTIME_ERROR_CODES.AUTH_FAILED}: ${operation}: \`${field}\` ` +
    'must be well-formed UTF-16: it holds an unpaired surrogate'
  )
}

/** Runs `refuse` and returns what it threw, or `undefined` when it returned. */
function thrownBy(refuse: () => void): unknown {
  try {
    refuse()
  } catch (error) {
    return error
  }
  return undefined
}

describe('refuseIllFormed', () => {
  // Scenario: an ill-formed value. Expected: the code, the source, the operation and the field are all
  // in the message, and the value never is.
  it('names the source, the operation and the field, and never the value', () => {
    const failure = thrownBy(() => refuseIllFormed('emitToUser', 'userId', `u-${LONE}`))

    expect(failure).toMatchObject({ code: REALTIME_ERROR_CODES.AUTH_FAILED })
    expect((failure as Error).message).toBe(refusal('emitToUser', 'userId'))
  })

  // Scenario: a well-formed value. Expected: nothing is thrown.
  it('returns for a well-formed value', () => {
    expect(thrownBy(() => refuseIllFormed('emitToUser', 'userId', 'u-�'))).toBeUndefined()
  })
})

describe('refuseIllFormedAim', () => {
  // Scenario: each aim that names a tenant or a user, with the field that is ill-formed. Expected: the
  // refusal names the operation that aim stands for and that field.
  it.each<[string, EmitAim, string, string]>([
    ['user', { kind: 'user', userId: `u-${LONE}` }, 'emitToUser', 'userId'],
    ['tenant', { kind: 'tenant', tenantId: `t-${LONE}` }, 'emitToTenant', 'tenantId'],
    [
      'tenant-user tenant',
      { kind: 'tenant-user', tenantId: `t-${LONE}`, userId: 'u1' },
      'emitToTenantUser',
      'tenantId'
    ],
    [
      'tenant-user user',
      { kind: 'tenant-user', tenantId: 't1', userId: `u-${LONE}` },
      'emitToTenantUser',
      'userId'
    ]
  ])('refuses a %s aim and names the operation and the field', (_label, aim, operation, field) => {
    const failure = thrownBy(() => refuseIllFormedAim(aim))

    expect((failure as Error).message).toBe(refusal(operation, field))
  })

  // Scenario: aims that name a tenant and a user, both well-formed. Expected: nothing is thrown.
  it.each<EmitAim>([
    { kind: 'user', userId: 'u1' },
    { kind: 'tenant', tenantId: 't1' },
    { kind: 'tenant-user', tenantId: 't1', userId: 'u1' }
  ])('accepts the well-formed aim %j', (aim) => {
    expect(thrownBy(() => refuseIllFormedAim(aim))).toBeUndefined()
  })

  // Scenario: an aim at a room or at everyone, carrying a field it does not define. Expected: it is not
  // read here, because a room is checked where its name is required and an aim at everyone names nobody.
  it.each([
    { kind: 'room', roomId: 'r1', tenantId: LONE, userId: LONE },
    { kind: 'all', tenantId: LONE, userId: LONE }
  ])('does not read the tenant or user field of the aim %j', (aim) => {
    expect(thrownBy(() => refuseIllFormedAim(aim as unknown as EmitAim))).toBeUndefined()
  })
})
