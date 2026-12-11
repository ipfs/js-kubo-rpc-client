import { Agent } from 'undici'
import { StreamError } from './http/error.ts'
import type { Dispatcher } from 'undici'

const isPubsubSubscription = (options: Dispatcher.DispatchOptions): boolean => {
  const path = options.path ?? ''
  const query = path.indexOf('?')
  return (query < 0 ? path : path.slice(0, query)).endsWith('/pubsub/sub')
}

// A handler that passes every call on to `handler`
function forwarded (handler: Dispatcher.DispatchHandler): Dispatcher.DispatchHandler {
  return {
    onRequestStart: (controller, context) => handler.onRequestStart?.(controller, context),
    onRequestUpgrade: (controller, statusCode, headers, socket) => handler.onRequestUpgrade?.(controller, statusCode, headers, socket),
    onResponseStart: (controller, statusCode, headers, statusMessage) => handler.onResponseStart?.(controller, statusCode, headers, statusMessage),
    onResponseData: (controller, chunk) => handler.onResponseData?.(controller, chunk),
    onResponseStarted: () => handler.onResponseStarted?.(),
    onBodySent: (chunk) => handler.onBodySent?.(chunk),
    onRequestSent: () => handler.onRequestSent?.(),
    onResponseEnd: (controller, trailers) => handler.onResponseEnd?.(controller, trailers),
    onResponseError: (controller, error) => handler.onResponseError?.(controller, error)
  }
}

/**
 * Kubo reports an error that happens after a streamed response started in its
 * `X-Stream-Error` trailer (JSON with a `Message`), and then ends the response
 * as if it had succeeded. fetch gives no access to trailers, so the response
 * of a pubsub subscription fails here with that error instead, and reading
 * its body throws. Only there: other commands report what failed in their
 * body as well, as results (`QUERY_ERROR` events of `routing.findPeer`, the
 * error text of `files.rm`), and the trailer would take their place.
 */
function failOnStreamError (handler: Dispatcher.DispatchHandler): Dispatcher.DispatchHandler {
  return {
    ...forwarded(handler),
    onResponseEnd: (controller, trailers) => {
      const streamError = trailers?.['x-stream-error']
      if (streamError == null || streamError === '') {
        handler.onResponseEnd?.(controller, trailers)
        return
      }
      const text = Array.isArray(streamError) ? streamError.join(', ') : String(streamError)
      let message = text
      try {
        message = JSON.parse(text).Message ?? text
      } catch {}
      // Later, not now: undici's fetch hooks its response stream to errors a
      // few microtasks after the headers arrived, and a response that arrived
      // whole in one read ends before that. An error reported now would
      // leave the stream neither errored nor closed, and reading it would
      // never end (https://github.com/nodejs/undici/issues/6372).
      setImmediate(() => {
        handler.onResponseError?.(controller, new StreamError(message))
      })
    }
  }
}

// Fails the response of a pubsub subscription on its `X-Stream-Error`
// trailer. Only the handlers of fetch and of undici's own API: an old-style
// handler is passed on as it is.
const streamErrors: Dispatcher.DispatcherComposeInterceptor = (dispatch) => (options, handler) => {
  if (typeof handler.onRequestStart !== 'function' || !isPubsubSubscription(options)) {
    return dispatch(options, handler)
  }
  return dispatch(options, failOnStreamError(handler))
}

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
  return new Agent({ bodyTimeout: 0 }).compose(streamErrors)
}
