/**
 * @fileoverview The boot window of the Socket.IO Redis adapter's first SUBSCRIBE commands.
 * @layer infrastructure
 *
 * Mirrors the rule the SSE bus applies to its own first SUBSCRIBE (`SUBSCRIBE_WAIT_MS` and `negotiate` in
 * `redis-realtime-pubsub.ts`): an error reply from the server inside the window is a refusal and fails the
 * boot; any other failure, or no answer inside the window, lets the boot go on, and a later answer is only logged.
 */
import {
  REALTIME_ERROR_CODES,
  assertBuiltinsIntact,
  awaitable,
  isErrorReply,
  realtimeError,
  redisFailure,
  shielded,
  started
} from '@bymax-one/nest-realtime/internal'
import type { CodedError } from '@bymax-one/nest-realtime/internal'

/** How long the first SUBSCRIBE commands have to be answered, as for the SSE bus. */
export const ADAPTER_BOOT_WAIT_MS = 2_000

/** The boot's refusal: the command is the library's own name for it, and no text of the client is forwarded. */
function refusalOf(who: string, command: string, error: unknown): CodedError {
  const cause = redisFailure(error)
  return realtimeError(
    REALTIME_ERROR_CODES.REDIS_ADAPTER_FAILED,
    `the Redis server refused ${command} of the Socket.IO Redis adapter (${cause.message}); this instance would not receive what the others publish`,
    { who, cause }
  )
}

/**
 * What the boot of one adapter asks of the first SUBSCRIBE commands, and what became of them. The timer does not keep
 * the process alive and is cleared when the window ends.
 */
export class AdapterBootWindow {
  /** Settles, with no value, when the window is over: refused, answered, out of time or stopped. */
  readonly ended: Promise<void>
  private finish!: () => void
  private readonly timer: NodeJS.Timeout
  private open = 0
  private sealed = false
  private over = false
  private refused: CodedError | undefined

  /** @param who - The class named in the error. */
  constructor(private readonly who: string) {
    // Settles with no value, so nothing is read from it: a value is read for a `then` when a promise resolves with it.
    this.ended = shielded(
      new Promise<void>((resolve) => {
        this.finish = resolve
      })
    )
    this.timer = setTimeout(() => this.end(), ADAPTER_BOOT_WAIT_MS)
    this.timer.unref()
  }

  /** The refusal the server answered inside the window; read once `ended` has settled. */
  refusal(): CodedError | undefined {
    return this.refused
  }

  /** Watches one command's answer; the command name is the library's own constant, never text from the client. */
  track(command: string, pending: unknown): void {
    if (this.over) return
    this.open += 1
    void this.settle(
      command,
      started(() => pending as PromiseLike<unknown>)
    )
  }

  /** Declares that every command of the install has been issued; the window ends when all are answered. */
  seal(): void {
    this.sealed = true
    if (this.open === 0) this.end()
  }

  /** Ends the window now, with the refusal if there is one, and releases its timer. */
  end(refusal?: CodedError): void {
    if (this.over) return
    this.over = true
    this.refused = refusal
    clearTimeout(this.timer)
    this.finish()
  }

  /** Reads one command's answer, as the SSE bus reads its first SUBSCRIBE: the call is pinned before it is awaited. */
  private async settle(command: string, sent: PromiseLike<unknown> | unknown): Promise<void> {
    try {
      assertBuiltinsIntact()
      await awaitable(sent)
    } catch (error) {
      if (!this.over && isErrorReply(error)) {
        this.end(refusalOf(this.who, command, error))
        return
      }
    }
    this.open -= 1
    if (this.sealed && this.open === 0) this.end()
  }
}
