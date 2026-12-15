/**
 * @fileoverview Unit tests for the checks of what a test emit was asked to do.
 * @layer utils
 */
import {
  auditActor,
  auditTarget,
  payloadWithin,
  platformAim,
  serializePayload,
  targetKind,
  tenantAim,
  testEventName
} from './test-emit-validation'

/** The refusal of one field, as it is thrown. */
const refusalOf = (field: string) =>
  expect.objectContaining({
    code: 'REALTIME_ADMIN_INVALID_REQUEST',
    response: expect.objectContaining({ statusCode: 400, details: { field } })
  })

describe('testEventName', () => {
  // The whole alphabet and the longest name accepted.
  it.each(['a', 'order.updated', 'Order_1-x:y', 'a'.repeat(128), 'connections', 'xroom:a'])(
    'takes %p',
    (name) => {
      expect(testEventName(name)).toBe(name)
    }
  )

  // Shape: not a string, empty, too long, or a character outside the alphabet at either end.
  it.each([7, undefined, '', 'a'.repeat(129), 'a b', ' a', 'a\n', 'é'])('refuses %p', (name) => {
    expect(() => testEventName(name)).toThrow(refusalOf('event'))
  })

  // Names the library, the presence hook or a Socket.IO or EventSource client treats as its own.
  it.each([
    'error',
    'message',
    'open',
    'ping',
    'connect',
    'connect_error',
    'disconnect',
    'disconnecting',
    'newListener',
    'removeListener',
    'connection:x',
    'connection:established',
    'room:x',
    'presence:online'
  ])('refuses the reserved %p', (name) => {
    expect(() => testEventName(name)).toThrow(refusalOf('event'))
  })
})

describe('auditActor', () => {
  // Only the three parts are copied; anything else the principal holds stays out of the audit.
  it('copies the id, the plane and the tenant and nothing else', () => {
    const given = { id: 'u', plane: 'platform', tenantId: 't', token: 'secret' }
    expect(auditActor(given)).toStrictEqual({ id: 'u', plane: 'platform', tenantId: 't' })
    expect(auditActor({ id: 'i'.repeat(200) })).toStrictEqual({ id: 'i'.repeat(200) })
  })

  // Boundaries and characters that print nothing or break a line.
  it.each([
    undefined,
    null,
    'u',
    {},
    { id: 7 },
    { id: '' },
    { id: '  ' },
    { id: 'i'.repeat(201) },
    { id: 'a\nb' },
    { id: 'a\u202eb' },
    { id: 'a b' },
    { id: 'a b' },
    { id: 'u', plane: '' },
    { id: 'u', tenantId: ' ' }
  ])('refuses %p', (given) => {
    expect(() => auditActor(given)).toThrow(refusalOf('actor'))
  })
})

describe('targetKind', () => {
  // Only an object that is not an array has a kind.
  it.each([undefined, null, 'all', 7, ['all']])('reads none from %p', (target) => {
    expect(targetKind(target)).toBeUndefined()
  })

  // The kind is what the object says.
  it('reads the kind of an object', () => {
    expect(targetKind({ kind: 'all' })).toBe('all')
  })
})

describe('tenantAim', () => {
  // The tenant is the call's, whatever the target says.
  it('aims at the tenant of the call', () => {
    expect(tenantAim({ kind: 'tenant', tenantId: 'other' }, 't')).toStrictEqual({
      kind: 'tenant',
      tenantId: 't'
    })
    expect(tenantAim({ kind: 'user', userId: 'u', tenantId: 'other' }, 't')).toStrictEqual({
      kind: 'tenant-user',
      tenantId: 't',
      userId: 'u'
    })
  })

  // A tenant-scoped call reaches no room and no broadcast.
  it.each([undefined, { kind: 'all' }, { kind: 'room', roomId: 'r' }])('refuses %p', (target) => {
    expect(() => tenantAim(target, 't')).toThrow(refusalOf('target'))
  })

  // The user of a user target is required.
  it('refuses a user target with no user', () => {
    expect(() => tenantAim({ kind: 'user' }, 't')).toThrow(refusalOf('userId'))
  })
})

describe('platformAim', () => {
  // Each kind, with only the parts that kind has.
  it.each([
    [
      { kind: 'user', userId: 'u', x: 1 },
      { kind: 'user', userId: 'u' }
    ],
    [
      { kind: 'tenant', tenantId: 't' },
      { kind: 'tenant', tenantId: 't' }
    ],
    [
      { kind: 'room', roomId: 'r' },
      { kind: 'room', roomId: 'r' }
    ],
    [
      { kind: 'room', roomId: 'r'.repeat(256) },
      { kind: 'room', roomId: 'r'.repeat(256) }
    ],
    [{ kind: 'all', isConfirmed: true }, { kind: 'all' }]
  ])('takes %p', (target, aim) => {
    expect(platformAim(target)).toStrictEqual(aim)
  })

  // Missing or wrong parts, each named; a composed room is reached by its own target kind.
  it.each([
    [undefined, 'target'],
    [{ kind: 'x' }, 'target'],
    [{ kind: 'user' }, 'userId'],
    [{ kind: 'tenant', tenantId: '' }, 'tenantId'],
    [{ kind: 'room' }, 'roomId'],
    [{ kind: 'room', roomId: '' }, 'roomId'],
    [{ kind: 'room', roomId: 'r'.repeat(257) }, 'roomId'],
    [{ kind: 'room', roomId: 'user:u' }, 'roomId'],
    [{ kind: 'room', roomId: 'tenant:t' }, 'roomId'],
    [{ kind: 'room', roomId: 'connection:c' }, 'roomId'],
    [{ kind: 'all' }, 'isConfirmed'],
    [{ kind: 'all', isConfirmed: 'true' }, 'isConfirmed'],
    [{ kind: 'all', isConfirmed: false }, 'isConfirmed']
  ])('refuses %p naming %s', (target, field) => {
    expect(() => platformAim(target)).toThrow(refusalOf(field))
  })
})

describe('auditTarget', () => {
  // The audit says who was aimed at; a broadcast names nobody.
  it.each([
    [
      { kind: 'user', userId: 'u' },
      { kind: 'user', id: 'u' }
    ],
    [
      { kind: 'tenant-user', tenantId: 't', userId: 'u' },
      { kind: 'user', id: 'u' }
    ],
    [
      { kind: 'tenant', tenantId: 't' },
      { kind: 'tenant', id: 't' }
    ],
    [
      { kind: 'room', roomId: 'r' },
      { kind: 'room', id: 'r' }
    ],
    [{ kind: 'all' }, { kind: 'all', id: null }]
  ] as const)('records %p', (aim, target) => {
    expect(auditTarget(aim)).toStrictEqual(target)
  })
})

describe('serializePayload', () => {
  // The size is in bytes, and what is left out is sent as null.
  it.each([
    [undefined, 'null', 4],
    [null, 'null', 4],
    ['é', '"é"', 4],
    [{ a: [1] }, '{"a":[1]}', 9]
  ])('serializes %p', (value, json, bytes) => {
    expect(serializePayload(value)).toStrictEqual({ json, bytes })
  })

  // What JSON cannot hold, including a `toJSON` whose error carries the value.
  const cycle: Record<string, unknown> = {}
  cycle['self'] = cycle
  it.each([
    cycle,
    1n,
    () => 1,
    Symbol('s'),
    {
      toJSON() {
        throw new Error('secret')
      }
    }
  ])('refuses payload %#', (value) => {
    expect(() => serializePayload(value)).toThrow(refusalOf('payload'))
    expect(() => serializePayload(value)).not.toThrow('secret')
  })
})

describe('payloadWithin', () => {
  // At the ceiling the parsed copy is what is sent.
  it('answers a copy at the ceiling', () => {
    expect(payloadWithin({ json: '{"a":1}', bytes: 7 }, 7)).toStrictEqual({
      data: { a: 1 },
      bytes: 7
    })
  })

  // One byte above, with the ceiling in the details.
  it('refuses above the ceiling', () => {
    expect(() => payloadWithin({ json: '{"a":1}', bytes: 7 }, 6)).toThrow(
      expect.objectContaining({
        code: 'REALTIME_ADMIN_LIMIT_EXCEEDED',
        response: expect.objectContaining({ details: { field: 'payload', max: 6 } })
      })
    )
  })
})

/** The refusal of one field with its exact text, which no value the caller sent can reach. */
const wordedAs = (field: string, rule: string) =>
  expect.objectContaining({
    response: expect.objectContaining({
      message: `REALTIME_ADMIN_INVALID_REQUEST: \`${field}\` ${rule}`,
      details: { field }
    })
  })

describe('what a refusal says', () => {
  // The caller reads these words, so each rule is stated exactly and the field is the one that failed.
  it.each([
    [
      () => testEventName(7),
      'event',
      'must be 1 to 128 characters of A-Z a-z 0-9 _ . : - and no reserved name'
    ],
    [
      () => auditActor({ id: '' }),
      'actor',
      'must have an id, and a plane if any, of 1 to 200 printable characters'
    ],
    [() => auditActor('admin'), 'actor', 'must be an object'],
    [() => tenantAim({ kind: 'room' }, 't'), 'target', "must have the kind 'user' or 'tenant'"],
    [
      () => platformAim({ kind: 'room', roomId: 'user:a' }),
      'roomId',
      'must be an application room of 1 to 256 characters'
    ],
    [() => platformAim({ kind: 'all' }), 'isConfirmed', 'must be true'],
    [
      () => platformAim({ kind: 'other' }),
      'target',
      "must have the kind 'user', 'tenant', 'room' or 'all'"
    ],
    [() => serializePayload(Symbol('s')), 'payload', 'must be a value JSON can hold']
  ])('words the refusal of a request (%#)', (refuse, field, rule) => {
    expect(refuse).toThrow(wordedAs(field, rule))
  })
})
