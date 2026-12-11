import { publicKeyFromProtobuf } from '@libp2p/crypto/keys'
import { logger } from '@libp2p/logger'
import { peerIdFromString } from '@libp2p/peer-id'
import { isBrowser, isElectronRenderer, isWebWorker } from 'wherearewe'
import { textToUrlSafeRpc, rpcToText, rpcToBytes, rpcToBigInt } from '../lib/http-rpc-wire-format.ts'
import { toUrlSearchParams } from '../lib/to-url-search-params.ts'
import type { PubSubAPI, PubsubApiErrorHandlerFn, Message } from './index.ts'
import type { SubscriptionTracker } from './subscription-tracker.ts'
import type { HTTPRPCClient } from '../lib/core.ts'
import type { AbortError } from '../lib/errors.ts'
import type { ExtendedResponse } from '../lib/http.ts'

const log = logger('js-kubo-rpc-client:pubsub:subscribe')

const isFirefox = (): boolean => globalThis.navigator?.userAgent?.toLowerCase().includes('firefox') === true
const FIREFOX_ANSWER_WAIT = 1000

export function createSubscribe (client: HTTPRPCClient, subsTracker: SubscriptionTracker): PubSubAPI['subscribe'] {
  return async function subscribe (topic, handler, options = {}) {
    const signal = options.signal = subsTracker.subscribe(topic, handler, options.signal)

    // Resolves once the node answered: Kubo sends the response headers as soon
    // as it has subscribed, before any message. A refused subscription
    // (an error status, or no connection) rejects.
    const answer = client.post('pubsub/sub', {
      signal,
      searchParams: toUrlSearchParams({
        arg: textToUrlSafeRpc(topic),
        ...options
      }),
      headers: options.headers,
      // in browsers the client's timeout does not apply: Firefox resolves
      // fetch for a streamed response only once its first data has come,
      // and a topic may stay quiet for ever, so there the timeout cannot
      // tell a node that does not answer from a quiet topic
      timeout: isBrowser || isWebWorker || isElectronRenderer ? 0 : undefined
    })

    const read = (response: ExtendedResponse): void => {
      void readMessages(response, {
        signal,
        onMessage: (message) => {
          if (handler == null) {
            return
          }

          if (typeof handler === 'function') {
            handler(message)
            return
          }

          if (typeof handler.handleEvent === 'function') {
            handler.handleEvent(message)
          }
        },
        onEnd: () => {
          subsTracker.end(topic, signal)
        },
        onError: options.onError
      })
    }

    // Firefox resolves fetch for a streamed response only once its first data
    // arrived, which for a subscription is its first message. There it
    // resolves after a second with no answer, as before, and a refusal that
    // comes later is reported to onError as fatal.
    if (isFirefox()) {
      let waited = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const settled = answer.then((response) => {
        read(response)
      }, (err) => {
        // read before unsubscribing, which aborts this signal
        const endedHere = signal.aborted
        subsTracker.end(topic, signal)
        if (!waited) {
          throw err
        }
        if (!endedHere && !isAbortError(err)) {
          (options.onError ?? log)(err, true)
        }
      })
      try {
        await Promise.race([
          settled,
          new Promise<void>(resolve => {
            timer = setTimeout(() => {
              waited = true
              resolve()
            }, FIREFOX_ANSWER_WAIT)
          })
        ])
      } finally {
        clearTimeout(timer)
      }
      return
    }

    let response: ExtendedResponse
    try {
      response = await answer
    } catch (err) {
      subsTracker.end(topic, signal)
      throw err
    }
    read(response)
  }
}

interface ReadMessagesOptions {
  // aborted when the subscription is ended on this side (unsubscribe, or the caller's signal)
  signal: AbortSignal
  onMessage(message: Message): void
  onEnd(): void
  onError?: PubsubApiErrorHandlerFn
}

/**
 * A subscription that ends without being ended on this side is lost, and is
 * reported as a fatal error, so that whoever subscribed can subscribe again:
 * the stream failed (the connection dropped), or the node ended it, cleanly
 * or with an error in its `X-Stream-Error` trailer. The subscription is gone
 * from the tracker by the time the error is reported.
 */
async function readMessages (response: ExtendedResponse, { signal, onMessage, onEnd, onError }: ReadMessagesOptions): Promise<void> {
  onError = onError ?? log
  let lost: Error | undefined

  try {
    for await (const msg of response.ndjson()) {
      try {
        if (msg.from == null) {
          continue
        }

        if (msg.from != null && msg.seqno != null) {
          onMessage({
            type: 'signed',
            from: peerIdFromString(msg.from),
            data: rpcToBytes(msg.data),
            sequenceNumber: rpcToBigInt(msg.seqno),
            topic: rpcToText(msg.topicIDs[0]),
            // @ts-expect-error kubo does not supply the key
            key: msg.key != null ? publicKeyFromProtobuf(rpcToBytes(msg.key ?? 'u')) : undefined,
            signature: rpcToBytes(msg.signature ?? 'u')
          })
        } else {
          onMessage({
            type: 'unsigned',
            data: rpcToBytes(msg.data),
            topic: rpcToText(msg.topicIDs[0])
          })
        }
      } catch (err: any) {
        err.message = `Failed to parse pubsub message: ${err.message}`
        onError(err, false, msg) // Not fatal
      }
    }
    if (!signal.aborted) {
      lost = new Error('The node ended the pubsub subscription')
    }
  } catch (err: any) {
    if (!isAbortError(err) && !signal.aborted) {
      lost = err
    }
  } finally {
    onEnd()
  }

  if (lost != null) {
    onError(lost, true) // Fatal
  }
}

const isAbortError = (error: any): error is AbortError => {
  switch (error.type) {
    case 'aborted':
      return true
    // It is `abort` in Electron instead of `aborted`
    case 'abort':
      return true
    default:
      // FIXME: In testing with Chrome, err.type is undefined (should not be!)
      // Temporarily use the name property instead.
      return error.name === 'AbortError'
  }
}
