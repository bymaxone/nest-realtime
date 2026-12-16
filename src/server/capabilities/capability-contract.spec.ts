/**
 * @fileoverview Pins the local capability contract against the real one in `@bymax-one/nest-core`.
 * @layer composition
 *
 * The core is a development dependency only. The metadata key, the revision, the contribution shape
 * in both directions, and the rule for a name are compared with it; no application is booted.
 */
import {
  BYMAX_CAPABILITY_CONTRACT_VERSION,
  BYMAX_CAPABILITY_CONTRIBUTOR_METADATA,
  BymaxCapabilityContributor
} from '@bymax-one/nest-core/capabilities'
import type { CapabilityContribution, CapabilityEntry } from '@bymax-one/nest-core/capabilities'
import { Injectable } from '@nestjs/common'
import {
  BYMAX_REALTIME_CAPABILITIES,
  CAPABILITY_CONTRACT_VERSION,
  CAPABILITY_CONTRIBUTOR_METADATA
} from './capability-contract'
import type {
  IRealtimeCapabilityContribution,
  IRealtimeCapabilityEntry
} from './capability-contract'

/** True only when the two types are identical, not merely assignable in both directions. */
type IsSameType<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false

/** The rule the contract states for a name: dotted segments, each a camelCase word. */
const SEGMENT_RULE = /^[a-z][A-Za-z0-9]*$/

describe('the local capability contract', () => {
  // A changed key or revision in the core would leave every contribution unseen or refused.
  it('uses the metadata key and the revision of the real contract', () => {
    expect(CAPABILITY_CONTRIBUTOR_METADATA).toBe(BYMAX_CAPABILITY_CONTRIBUTOR_METADATA)
    expect(CAPABILITY_CONTRACT_VERSION).toBe(BYMAX_CAPABILITY_CONTRACT_VERSION)
  })

  // The decorator writes the metadata the contributor class carries; compare what it writes.
  it('marks a class with the same key the real decorator writes', () => {
    @BymaxCapabilityContributor(BYMAX_REALTIME_CAPABILITIES)
    @Injectable()
    class Real {}
    const written = Reflect.getMetadata(BYMAX_CAPABILITY_CONTRIBUTOR_METADATA, Real) as unknown
    expect(written).toEqual([...BYMAX_REALTIME_CAPABILITIES])
  })

  // Assignable both ways.
  it('has a contribution shape the real contract accepts, and the reverse', () => {
    const local: IRealtimeCapabilityContribution = {
      contractVersion: CAPABILITY_CONTRACT_VERSION,
      package: 'p',
      version: '1',
      capabilities: [{ name: 'realtime', isEnabled: true, isPublic: false }]
    }
    const real: CapabilityContribution = local
    const back: IRealtimeCapabilityContribution = real
    expect(back).toBe(local)
  })

  // A field the core adds or drops fails to compile.
  it('has the same type as the real contribution', () => {
    const sameContribution: IsSameType<IRealtimeCapabilityContribution, CapabilityContribution> =
      true
    const sameEntry: IsSameType<IRealtimeCapabilityEntry, CapabilityEntry> = true
    expect([sameContribution, sameEntry]).toEqual([true, true])
  })

  // The core refuses a name outside the rule or a list past 50.
  it('declares at most 50 names, each within the rule, 64 characters, and unique', () => {
    expect(BYMAX_REALTIME_CAPABILITIES.length).toBeLessThanOrEqual(50)
    expect(new Set(BYMAX_REALTIME_CAPABILITIES).size).toBe(BYMAX_REALTIME_CAPABILITIES.length)
    for (const name of BYMAX_REALTIME_CAPABILITIES) {
      for (const segment of name.split('.')) expect(segment).toMatch(SEGMENT_RULE)
      expect(name.length).toBeLessThanOrEqual(64)
      expect(name.split('.')[0]).toBe('realtime')
    }
  })

  // The set is the contract with a consumer: any change is a deliberate edit of this list.
  it('declares exactly the eight documented names, frozen', () => {
    expect([...BYMAX_REALTIME_CAPABILITIES]).toEqual([
      'realtime',
      'realtime.sse',
      'realtime.websocket',
      'realtime.reauthentication',
      'realtime.offlineQueue',
      'realtime.presence',
      'realtime.cluster',
      'realtime.admin'
    ])
    expect(Object.isFrozen(BYMAX_REALTIME_CAPABILITIES)).toBe(true)
  })
})
