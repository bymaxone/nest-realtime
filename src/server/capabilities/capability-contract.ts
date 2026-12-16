/**
 * @fileoverview The capability contract this package writes against, declared locally.
 * @layer composition
 *
 * `@bymax-one/nest-core` finds a contributor by a metadata key and reads the plain data it
 * returns, so the key, the revision and the shape are restated here instead of imported: the
 * package keeps no runtime reference to the core. A spec compares each of them with the real
 * contract.
 */

/** The revision of the contract the contribution is written against. */
export const CAPABILITY_CONTRACT_VERSION = 1

/** The metadata key under which a provider announces that it contributes capabilities. */
export const CAPABILITY_CONTRIBUTOR_METADATA = 'bymax-one:capability-contributor'

/** One feature of this package and whether the deployment has it switched on. */
export interface IRealtimeCapabilityEntry {
  /** A constant dotted name from {@link BYMAX_REALTIME_CAPABILITIES}. */
  readonly name: string
  /** Whether the feature is on in this deployment. */
  readonly isEnabled: boolean
  /** Whether the public capability document may carry the entry. Omitted: it may not. */
  readonly isPublic?: boolean
}

/** What this package says about itself to `@bymax-one/nest-core`. */
export interface IRealtimeCapabilityContribution {
  /** The contract revision. */
  readonly contractVersion: typeof CAPABILITY_CONTRACT_VERSION
  /** The package name. */
  readonly package: string
  /** The package version. */
  readonly version: string
  /** One entry per name in {@link BYMAX_REALTIME_CAPABILITIES}. */
  readonly capabilities: readonly IRealtimeCapabilityEntry[]
}

/**
 * The closed list of names this package may contribute. The README says what each means, when it
 * is enabled and whether it is public.
 */
export const BYMAX_REALTIME_CAPABILITIES = Object.freeze([
  'realtime',
  'realtime.sse',
  'realtime.websocket',
  'realtime.reauthentication',
  'realtime.offlineQueue',
  'realtime.presence',
  'realtime.cluster',
  'realtime.admin'
] as const)
