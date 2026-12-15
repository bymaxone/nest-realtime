/**
 * @fileoverview The single auth contract the library owns (auth inversion).
 * @layer contracts
 */

/**
 * Transport-agnostic context passed to `IConnectionAuthenticator.authenticate`.
 *
 * Built from the HTTP request (SSE) or the Socket.IO handshake (WebSocket).
 * Cookies are parsed; header names are normalized to lowercase.
 */
export interface ConnectionAuthContext {
  /** Cookies parsed from the request/handshake headers. */
  readonly cookies: Record<string, string>
  /**
   * Selected headers (lowercase keys). `authorization` is always stripped for SSE:
   * an `EventSource` cannot send custom headers, so it is never a valid SSE auth
   * channel (use a cookie or the ticket pattern). It is available for WebSocket.
   */
  readonly headers: Record<string, string | undefined>
  /**
   * Query string parameters — useful for the ticket pattern.
   *
   * On WebSocket a repeated key (`?a=1&a=2`) arrives as a `string[]`, except the
   * `ticket` parameter, which the gateway collapses to a single string. On SSE only
   * a single string value is kept; a repeated key arrives as `undefined`.
   * Authenticators that expect a single value should check `typeof value === 'string'`.
   */
  readonly query: Record<string, string | string[] | undefined>
  /**
   * Client IP. On SSE it is the address the application's `trust proxy` setting produced
   * (`req.ip`, else the nearest trusted hop, else the socket peer), so `X-Forwarded-For` is
   * believed only as far as that setting reaches and is never read directly. On WebSocket
   * it is the handshake's peer address, which behind a proxy is the proxy's. `''` when no
   * channel carries an address; a header text that is not an address is never returned.
   */
  readonly ip: string
  /**
   * The TCP peer address of the connection: the socket's own `remoteAddress`, never read
   * from a header, so a client cannot forge it. It is the proxy's address when one sits
   * in front of the application, and it is distinct from `ip`, which on SSE follows the
   * application's `trust proxy` setting. Use it to decide whether a forwarded header such as
   * `X-Forwarded-Host` may be believed, by checking it against the proxies you trust.
   *
   * `undefined` when the socket reports no address. A peer on IPv4 can arrive in its
   * IPv4-mapped IPv6 form (`::ffff:10.0.0.1`); the value is passed through as the socket
   * reports it.
   */
  readonly remoteAddress?: string | undefined
  /** Raw User-Agent. */
  readonly userAgent: string | undefined
  /** Transport kind initiating the connection. */
  readonly transport: 'sse' | 'websocket'
}

/**
 * Authenticated traits returned by a successful `authenticate()` call. Consumers
 * may carry extra fields through the `metadata` bag.
 */
export interface AuthenticationResult {
  /**
   * The authenticated account. Must be a non-empty string: a blank one indexes
   * every such connection under a single key and joins them all to the room
   * `user:`, so it is refused at connection bootstrap rather than registered.
   *
   * Must be unique across tenants, not only inside one. The `user:{userId}` room, the
   * connection registry, the SSE replay buffer and the offline queue are all keyed on
   * `userId` alone, so two tenants that each have a user `42` share one room, one replay
   * ring and one offline queue: an event for one reaches the other, live and again when a
   * reconnecting client replays what it missed. When ids are only unique per tenant,
   * return an unambiguous composite such as `JSON.stringify([tenantId, id])` here; a plain
   * `${tenantId}:${id}` join collides when either part can contain the separator.
   */
  readonly userId: string
  /**
   * The tenant this connection routes on, or absent when it belongs to none.
   *
   * Absent and empty are different. Omitting it — or returning `undefined` or
   * `null` — means no tenant: indexed under none, joining no tenant room. An empty
   * or whitespace-only string is refused, because it is a shared bucket rather than
   * a missing value: every connection carrying `''` lands under the same key.
   */
  readonly tenantId?: string
  readonly roles?: readonly string[]
  /**
   * Extra rooms to join this connection to at admission, beside `user:` and `tenant:`.
   *
   * They are joined before the connection is announced or `onConnect` runs, so no event
   * published to one of them can fall between admission and a later `joinRoom` — the
   * window a join from `onConnect` leaves open. On SSE `onConnect` is not awaited
   * and a hook that throws is only logged (unless `onConnectFailure` is `'close'`), so a
   * connection scoped from there can go live, and stay, without its room; scope in `rooms`,
   * not in `onConnect`.
   *
   * Each name must be a non-blank string of at most `ADMISSION_ROOM_LIMITS.MAX_ROOM_NAME_LENGTH`
   * characters, must be well-formed UTF-16 (no unpaired surrogate), must not start with
   * `user:`, `tenant:` or `connection:` (the library
   * composes those from the identity it resolved, or reserves them), and the list may
   * hold at most `ADMISSION_ROOM_LIMITS.MAX_ROOMS` entries; duplicates join once.
   * A result that breaks a rule is a contract violation, refused like a blank `userId`:
   * a server fault, not a 401. The limits are bounds against abuse, not measurements.
   * They apply to this field only; `joinRoom` has no limit on count or length and refuses only the reserved prefixes.
   *
   * The rooms are fixed at admission. `revalidate` is handed them back, but a different
   * set returned later is not re-synchronized; use `joinRoom` and `leaveRoom` for
   * changes during the connection.
   */
  readonly rooms?: readonly string[]
  /**
   * Free-form extras for downstream code (e.g. feature flags, plan tier, a
   * correlation id read off the handshake headers).
   *
   * Carried verbatim — the library never reads a key. It reaches
   * `ConnectionEventMeta.metadata` in the three hooks that receive that type —
   * `onConnect`, `onDisconnect` and `onReauthenticationFailed` — and is handed
   * back to `revalidate` as part of the original result. `onError` takes a
   * narrower payload and carries no `metadata`.
   */
  readonly metadata?: Record<string, unknown>
}

/** What `IConnectionAuthenticator.authenticate` and `revalidate` are handed besides their subject. */
export interface AuthenticatorCallOptions {
  /**
   * Aborted when the call has not settled in time: `authenticateTimeoutMs` for `authenticate`, after
   * which the handshake is refused, and `reauthenticationPolicy.revalidateTimeoutMs` for
   * `revalidate`, after which the connection is disconnected, whatever the call returns later. Pass
   * it to the work behind the call so that it stops.
   */
  readonly signal: AbortSignal
}

/**
 * Connection authenticator contract — the only auth surface the library owns.
 *
 * Implementations bridge the library to whatever auth strategy the consumer uses
 * (cookie JWT, the ticket pattern, a bearer header in WS, etc.). The library
 * NEVER imports a concrete auth library; see `docs/technical_specification.md`
 * §1.6 ("auth inversion").
 *
 * @example
 * ```ts
 * class CookieAuthenticator implements IConnectionAuthenticator {
 *   async authenticate(ctx: ConnectionAuthContext): Promise<AuthenticationResult | null> {
 *     const token = ctx.cookies['access_token']
 *     if (!token) return null
 *     const claims = await verify(token)
 *     return { userId: claims.sub, tenantId: claims.tid, roles: claims.roles }
 *   }
 * }
 * ```
 */
export interface IConnectionAuthenticator {
  /**
   * Authenticate a new connection request.
   *
   * @returns the authenticated result, or `null` to reject the connection (the
   *          transport replies 401 / disconnects accordingly).
   *
   * Returning a result whose `userId` is blank, or whose `tenantId` is present but
   * blank, is not a second way to reject: it is a contract violation. The connection
   * is refused either way, but it surfaces as a server fault rather than a 401,
   * because the credentials were accepted and the fault is in this method. Return
   * `null` to reject a client.
   */
  authenticate(
    context: ConnectionAuthContext,
    options?: AuthenticatorCallOptions
  ): Promise<AuthenticationResult | null>

  /**
   * Optionally re-validate during long sessions. Called periodically based on
   * `reauthenticationPolicy.intervalSeconds`.
   *
   * A call that has not settled within `reauthenticationPolicy.revalidateTimeoutMs` is treated as
   * one that threw: the connection is disconnected, not kept, whatever the call returns later.
   * Pass `options.signal` to the work behind it (a `fetch`, a query) so that it stops then too.
   *
   * @returns `true` to keep the connection alive. `false` disconnects it, and so does anything
   * else (including no return value): only an explicit `true` keeps it.
   */
  revalidate?(
    connectionId: string,
    originalAuth: AuthenticationResult,
    options?: AuthenticatorCallOptions
  ): Promise<boolean>
}
