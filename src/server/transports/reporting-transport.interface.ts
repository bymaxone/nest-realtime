/**
 * @fileoverview An emit that says whether it reached the path to other instances. Not public API.
 * @layer contracts
 *
 * `ITransport` is what an application may implement and `RealtimeService` calls, and neither learns
 * anything from an emit. The three transports of this library also answer this one method, which
 * the admin subpath calls so that it can report where a test event went.
 */

/** Who an emit is aimed at. `tenant-user` is one user's connections under one tenant. */
export type EmitAim =
  | { readonly kind: 'user'; readonly userId: string }
  | { readonly kind: 'tenant-user'; readonly tenantId: string; readonly userId: string }
  | { readonly kind: 'tenant'; readonly tenantId: string }
  | { readonly kind: 'room'; readonly roomId: string }
  | { readonly kind: 'all' }

/** A transport that reports whether the path to other instances took an event. */
export interface IReportingTransport {
  /**
   * Emit to this instance and to the others.
   *
   * @returns `true` when the event was also handed to a path that reaches other instances: a
   *   distributed bus that took the publish, or a Socket.IO server with the Redis adapter.
   *   `false` when there is no such path or it refused. It says nothing about delivery there.
   */
  emitReporting(aim: EmitAim, event: string, data: unknown): Promise<boolean>
}
