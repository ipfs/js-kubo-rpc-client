import { Agent } from 'undici'
import type { Dispatcher } from 'undici'

/**
 * The dispatcher a client sends its requests through in Node.js when none is
 * passed to `create()`. Each client gets its own, so the global dispatcher of
 * the process (`setGlobalDispatcher`) has no effect on it.
 *
 * `bodyTimeout` is off: undici's default ends a response body that receives
 * nothing for 300 seconds, and a pubsub subscription to a quiet topic, or any
 * other streaming command, can stay silent for much longer than that. 0 is
 * undici's "no timeout".
 */
export function createDispatcher (): Dispatcher {
  return new Agent({ bodyTimeout: 0 })
}
