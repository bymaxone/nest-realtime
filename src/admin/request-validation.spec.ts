/**
 * @fileoverview Unit tests for the checks on admin parameters.
 * @layer utils
 */
import {
  identifier,
  optionalIdentifier,
  pageLimit,
  parameters,
  prefixFilter,
  roomName,
  transportFilter
} from './request-validation'

/** What a refused parameter rejects with. */
const refused = (field: string) =>
  expect.objectContaining({
    code: 'REALTIME_ADMIN_INVALID_REQUEST',
    response: expect.objectContaining({ details: { field } })
  })

describe('request validation', () => {
  // A method called with something that is not an object is refused before a key is read.
  it.each([undefined, null, 'tenant', 7, ['t1']])('refuses %p as the parameters', (params) => {
    expect(() => parameters(params)).toThrow(refused('params'))
  })

  // A key that only a root prototype holds is not a parameter the caller sent.
  it('does not read a key planted on Object.prototype', () => {
    Object.defineProperty(Object.prototype, 'tenantId', { value: 'planted', configurable: true })
    try {
      expect(parameters({})('tenantId')).toBeUndefined()
      expect(parameters({ tenantId: 't1' })('tenantId')).toBe('t1')
    } finally {
      delete (Object.prototype as { tenantId?: string }).tenantId
    }
  })

  // An identifier is non-blank, bounded and has no control character of either block.
  it('accepts an identifier up to 256 characters', () => {
    expect(identifier('a'.repeat(256), 'tenantId')).toHaveLength(256)
  })

  it.each([undefined, 7, '', '   ', 'a'.repeat(257), 'a\n', 'a\u0000b', 'a\u009b'])(
    'refuses %p as an identifier',
    (value) => {
      expect(() => identifier(value, 'tenantId')).toThrow(refused('tenantId'))
    }
  )

  // Left out is allowed; present is checked like any other.
  it('checks an optional identifier only when given', () => {
    expect(optionalIdentifier(undefined, 'userId')).toBeUndefined()
    expect(optionalIdentifier('u1', 'userId')).toBe('u1')
    expect(() => optionalIdentifier('', 'userId')).toThrow(refused('userId'))
  })

  // Boundaries of the page size.
  it('defaults the limit to 50 and accepts 1 and 200', () => {
    expect([pageLimit(undefined), pageLimit(1), pageLimit(200)]).toEqual([50, 1, 200])
  })

  it.each([0, -1, 1.5, '10', Number.NaN, Number.POSITIVE_INFINITY, null])(
    'refuses %p as a limit',
    (value) => {
      expect(() => pageLimit(value)).toThrow(refused('limit'))
    }
  )

  // Above the ceiling is refused with the ceiling, never clamped.
  it('refuses 201 as above the ceiling', () => {
    expect(() => pageLimit(201)).toThrow(
      expect.objectContaining({
        code: 'REALTIME_ADMIN_LIMIT_EXCEEDED',
        response: expect.objectContaining({ details: { field: 'limit', max: 200 } })
      })
    )
  })

  // Only the two transports are a filter.
  it('accepts the two transports or none', () => {
    expect([
      transportFilter(undefined),
      transportFilter('sse'),
      transportFilter('websocket')
    ]).toEqual([undefined, 'sse', 'websocket'])
    expect(() => transportFilter('both')).toThrow(refused('transport'))
  })

  // A prefix filters application rooms, so a reserved one is refused.
  it('accepts a prefix of 1 to 64 characters', () => {
    expect([prefixFilter(undefined), prefixFilter('r'), prefixFilter('r'.repeat(64))]).toEqual([
      undefined,
      'r',
      'r'.repeat(64)
    ])
  })

  it.each([7, '', 'r'.repeat(65), 'user:', 'tenant:t1', 'connection:'])(
    'refuses %p as a prefix',
    (value) => {
      expect(() => prefixFilter(value)).toThrow(refused('prefix'))
    }
  )

  // A room name is bounded as a join is; the transport's own connection room is not one to ask about.
  it('accepts a room name up to the join ceiling', () => {
    expect(roomName('tenant:t1')).toBe('tenant:t1')
    expect(roomName('r'.repeat(256))).toHaveLength(256)
  })

  it.each([undefined, 7, '', 'r'.repeat(257), 'connection:c1'])(
    'refuses %p as a room name',
    (value) => {
      expect(() => roomName(value)).toThrow(refused('roomId'))
    }
  )

  // The message names the parameter and the rule, so a caller can correct the request.
  it.each([
    [() => parameters(null), '`params` must be an object'],
    [
      () => identifier('', 'userId'),
      '`userId` must be a non-blank string of at most 256 characters with no control character'
    ],
    [() => pageLimit(0), '`limit` must be an integer from 1 to 200'],
    [() => transportFilter('ws'), "`transport` must be 'sse' or 'websocket'"],
    [
      () => prefixFilter(''),
      '`prefix` must be 1 to 64 characters and not start with a reserved prefix'
    ],
    [() => roomName(''), '`roomId` must be a room name of 1 to ']
  ])('says what is wrong (%#)', (attempt, message) => {
    expect(attempt).toThrow(message)
  })
})

describe('request validation — unpaired surrogates', () => {
  // The name of a tenant, a user or a room is read the same way by every layer, so an unpaired
  // surrogate is refused as an invalid parameter; a valid pair and U+FFFD are characters.
  it.each(['t-\uD800', '\uDC00', 'a\uD800b'])('refuses %j as an identifier', (value) => {
    expect(() => identifier(value, 'tenantId')).toThrow(refused('tenantId'))
    expect(() => optionalIdentifier(value, 'actor')).toThrow(refused('actor'))
  })

  it.each(['r-\uD800', '\uDC00'])('refuses %j as a room name', (value) => {
    expect(() => roomName(value)).toThrow(refused('roomId'))
  })

  it('accepts a valid pair and U+FFFD', () => {
    expect(identifier('t-\u{10000}\uFFFD', 'tenantId')).toBe('t-\u{10000}\uFFFD')
    expect(roomName('r-\u{10000}\uFFFD')).toBe('r-\u{10000}\uFFFD')
  })

  it('names the rule in the message', () => {
    expect(() => identifier('t-\uD800', 'tenantId')).toThrow(
      '`tenantId` must be well-formed UTF-16: it holds an unpaired surrogate'
    )
  })
})
