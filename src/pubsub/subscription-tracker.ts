import type { Message } from './index.ts'
import type { EventHandler } from '@libp2p/interface'

export interface PubsubSubscription {
  handler: EventHandler<Message>
  controller: AbortController
  // removes the listener on the caller's signal
  release?(): void
}

export class SubscriptionTracker {
  private readonly _subs: Map<string, PubsubSubscription[]>

  constructor () {
    this._subs = new Map()
  }

  subscribe (topic: string, handler: EventHandler<Message>, signal?: AbortSignal): AbortSignal {
    const topicSubs = this._subs.get(topic) ?? []

    if (topicSubs.find(s => s.handler === handler) != null) {
      throw new Error(`Already subscribed to ${topic} with this handler`)
    }

    // Create controller so a call to unsubscribe can cancel the request
    const controller = new AbortController()

    const subscription: PubsubSubscription = { handler, controller }
    this._subs.set(topic, [subscription].concat(topicSubs))

    // If there is an external signal, forward the abort event, to this
    // subscription only: once it ended, the same handler may be subscribed
    // again, with another signal
    if (signal != null) {
      const onAbort = (): void => {
        this.end(topic, controller.signal)
      }
      signal.addEventListener('abort', onAbort)
      subscription.release = () => { signal.removeEventListener('abort', onAbort) }
    }

    return controller.signal
  }

  /**
   * Ends the one subscription whose signal is `signal`, if it is still
   * tracked: the cleanup of a subscription that ended must not end another
   * one made since with the same handler
   */
  end (topic: string, signal: AbortSignal): void {
    const subs = this._subs.get(topic) ?? []
    const subscription = subs.find(s => s.controller.signal === signal)
    if (subscription == null) {
      return
    }
    const rest = subs.filter(s => s !== subscription)
    if (rest.length === 0) {
      this._subs.delete(topic)
    } else {
      this._subs.set(topic, rest)
    }
    subscription.release?.()
    subscription.controller.abort()
  }

  unsubscribe (topic: string, handler?: EventHandler<Message>): void {
    const subs = this._subs.get(topic) ?? []
    let unsubs

    if (handler != null) {
      this._subs.set(topic, subs.filter(s => s.handler !== handler))
      unsubs = subs.filter(s => s.handler === handler)
    } else {
      this._subs.set(topic, [])
      unsubs = subs
    }

    if ((this._subs.get(topic) ?? []).length === 0) {
      this._subs.delete(topic)
    }

    unsubs.forEach(s => {
      s.release?.()
      s.controller.abort()
    })
  }
}
