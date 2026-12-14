/**
 * @fileoverview What the SSE hook does between two attempts: the backoff, the application's say in
 * it, and the calls to the application that a newer one overtakes.
 * @layer react/internal
 *
 * A call to the application (`resolveUrl`, `onReconnectDecision`) may answer late or never. Each
 * one gets an `AbortSignal`; the next call, or closing the stream, aborts it, and the answer of an
 * aborted call is dropped. There is no timeout: a call that hangs waits until it is overtaken.
 */
'use client'
import type { MutableRefObject } from 'react'
import { jitteredDelay, nextBackoff, validDelay } from './backoff'

/** What `resolveUrl` is told about the attempt it is asked a url for. */
export interface RealtimeResolveUrlContext {
  /** The attempt about to be made, counted from 1 since the last successful open. */
  attempt: number
  /** `false` only for the first attempt after mount, after `enabled` turns true or after `url` changes. */
  isReconnect: boolean
  /** Aborted when the answer is no longer wanted: a newer attempt, a disabled or unmounted hook. */
  signal: AbortSignal
}

/** What `onReconnectDecision` is told about the failure it decides on. */
export interface RealtimeReconnectDecisionContext {
  /** The attempt that a `'retry'` would make, counted from 1 since the last successful open. */
  attempt: number
  /**
   * The name of the last named event of the failed attempt, or `null` when there was none. A
   * `connection:reauthentication-failed` that names another connection is not counted.
   */
  lastEventName: string | null
  /** Aborted when the answer is no longer wanted: a newer attempt, a disabled or unmounted hook. */
  signal: AbortSignal
}

/** The answer of `onReconnectDecision`. */
export type RealtimeReconnectDecision = 'retry' | 'stop'

/**
 * The options that give the application control of each SSE attempt. With either one set, a failed
 * stream is closed, so that the browser does not restart it with the same url and every attempt is
 * the hook's own.
 */
export interface RealtimeReconnectControls {
  /**
   * SSE only: called before every connection attempt, and its result is the url of that attempt.
   * Lets a client put a fresh single-use ticket on each one. `url` stays the identity of the
   * stream: the replay position is kept under it. A call that throws or rejects counts as a failed
   * attempt.
   */
  resolveUrl?: (context: RealtimeResolveUrlContext) => string | Promise<string>
  /**
   * SSE only: called after a failed attempt, before the backoff timer is armed. `'stop'` closes the
   * stream until `reconnect` is called; `'retry'`, a throw or a rejection arms the timer. Not
   * called once `maxAttempts` is reached.
   */
  onReconnectDecision?: (
    context: RealtimeReconnectDecisionContext
  ) => RealtimeReconnectDecision | Promise<RealtimeReconnectDecision>
}

/** The controls as the latest render gave them. */
export type LatestControls = {
  readonly [K in keyof RealtimeReconnectControls]: RealtimeReconnectControls[K] | undefined
}

/** The parts of a hook instance that a failed attempt reads and writes. */
export interface ReconnectContext {
  readonly setConnected: (connected: boolean) => void
  readonly setError: (error: Error | undefined) => void
  readonly setReconnectAttempts: (attempts: number) => void
  readonly setCloseReason: (
    reason: 'error' | 'reauthentication_failed' | 'stopped' | 'max_attempts'
  ) => void
  /** Whether the server said, during the current attempt, that reauthentication failed for this connection. */
  readonly reauthFailedRef: MutableRefObject<boolean | undefined>
  /** The `connectionId` of the current attempt, from its `connection:established`. */
  readonly connectionIdRef: MutableRefObject<string | undefined>
  /** The name of the last named event of the current attempt. */
  readonly lastEventNameRef: MutableRefObject<string | null>
  /** The controller of the call to the application the hook is waiting on. */
  readonly pendingRef: MutableRefObject<AbortController | null>
  readonly latestRef: MutableRefObject<LatestControls>
  readonly reconnectMsRef: MutableRefObject<number>
  readonly attemptsRef: MutableRefObject<number>
  readonly timerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>
  readonly clearReconnectTimer: () => void
}

/** The options that bound the retries. */
export interface RetrySettings {
  readonly reconnectInitialMs: number | undefined
  readonly reconnectMaxMs: number | undefined
  readonly maxAttempts: number | undefined
}

/** Abort the call the hook is waiting on, and hand out the controller of the next one. */
export function supersede(context: ReconnectContext): AbortController {
  context.pendingRef.current?.abort()
  const controller = new AbortController()
  context.pendingRef.current = controller
  return controller
}

/**
 * Call the application now and take its answer, or its failure, unless the call was aborted first.
 * A synchronous throw is taken as a rejection.
 */
export function askApplication<T>(
  call: () => T | Promise<T>,
  signal: AbortSignal,
  onAnswer: (answer: T) => void,
  onFailure: (cause: unknown) => void
): void {
  void new Promise<T>((resolve) => resolve(call())).then(
    (answer) => {
      if (!signal.aborted) onAnswer(answer)
    },
    (cause: unknown) => {
      if (!signal.aborted) onFailure(cause)
    }
  )
}

/**
 * Arm the next attempt. The ceiling of the delay doubles on each failure up to `reconnectMaxMs`,
 * and the delay is drawn between the initial one and that ceiling, so that clients dropped together
 * do not come back together. One timer at a time: an earlier one is dropped.
 */
function scheduleRetry(context: ReconnectContext, opts: RetrySettings, retry: () => void): void {
  context.clearReconnectTimer()
  const ceiling = nextBackoff(
    context.reconnectMsRef.current,
    validDelay(opts.reconnectMaxMs, 30_000)
  )
  context.reconnectMsRef.current = ceiling
  context.timerRef.current = setTimeout(
    retry,
    jitteredDelay(validDelay(opts.reconnectInitialMs, 1_000), ceiling)
  )
}

/**
 * Count a failed attempt, then give up, ask the application, or arm `retry`.
 *
 * @param source - The stream that failed; absent when the attempt never opened one.
 */
export function failAttempt(
  context: ReconnectContext,
  opts: RetrySettings,
  error: Error,
  retry: () => void,
  source?: EventSource
): void {
  context.clearReconnectTimer()
  context.setConnected(false)
  context.setError(error)
  context.attemptsRef.current += 1
  context.setReconnectAttempts(context.attemptsRef.current)
  // What the server said holds for the attempt it arrived on: the next one, the browser's own
  // restart of this source included, starts without it.
  context.setCloseReason(context.reauthFailedRef.current ? 'reauthentication_failed' : 'error')
  const lastEventName = context.lastEventNameRef.current
  context.reauthFailedRef.current = false
  context.connectionIdRef.current = undefined
  context.lastEventNameRef.current = null
  // Give up once the caller's attempt budget is exhausted; `reconnect` resets it. Closing is what
  // stops the retrying: a browser restarts a dropped EventSource on its own, and only
  // readyState CLOSED ends that.
  if (opts.maxAttempts !== undefined && context.attemptsRef.current >= opts.maxAttempts) {
    context.setCloseReason('max_attempts')
    source?.close()
    return
  }
  const { resolveUrl, onReconnectDecision } = context.latestRef.current
  // With the application in control, the browser must not restart the source with a spent url.
  if (resolveUrl !== undefined || onReconnectDecision !== undefined) source?.close()
  if (onReconnectDecision === undefined) return scheduleRetry(context, opts, retry)
  const { signal } = supersede(context)
  const attempt = context.attemptsRef.current + 1
  askApplication(
    () => onReconnectDecision({ attempt, lastEventName, signal }),
    signal,
    (decision) => {
      if (decision === 'stop') context.setCloseReason('stopped')
      else scheduleRetry(context, opts, retry)
    },
    () => scheduleRetry(context, opts, retry)
  )
}
