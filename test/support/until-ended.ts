/**
 * @fileoverview Waits, at the end of a test, for the ioredis clients it closed to finish closing.
 * @layer test
 */
import type Redis from 'ioredis'

/**
 * Resolves once every client in `clients` has the status `end`, or once `limitMs` has passed. A
 * closing connection still delivers what was on its way: a reply already sent, and the rejection of
 * each command still queued. Node reads a socket's data before its `close`, and ioredis rejects the
 * queue there, so once a client has ended both have happened, inside the hook that awaited this, and
 * not after the file has finished, where nothing owns them and the process is the one that fails.
 * The wait turns the loop on `setImmediate` and reads `Date.now()`, so it needs real timers: under
 * Jest's default fake clock it neither turns nor reaches its deadline.
 *
 * @param clients - The clients the hook disconnected.
 * @param limitMs - How long to wait for the last of them.
 */
export async function untilEnded(clients: readonly Redis[], limitMs = 1_000): Promise<void> {
  const deadline = Date.now() + limitMs
  while (clients.some((client) => client.status !== 'end') && Date.now() < deadline) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}
