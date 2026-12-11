import { expect } from 'aegir/chai'
import { create } from '../src/index.ts'

const SLOW_SERVER = process.env.SLOW_SERVER ?? ''

describe('timeout', function () {
  it('does not end a pubsub subscription to a quiet topic', async function () {
    // Firefox resolves fetch for a streamed response only once its first
    // data has come, so in browsers the timeout does not apply to a
    // subscription (in Node.js it bounds the wait for the headers)
    const ipfs = create({ url: `${SLOW_SERVER}/quiet`, timeout: 300 })
    const errors: Error[] = []

    await ipfs.pubsub.subscribe('topic', () => {}, { onError: (err) => errors.push(err) })
    await new Promise(resolve => setTimeout(resolve, 1000))

    expect(errors).to.be.empty()
    await ipfs.pubsub.unsubscribe('topic').catch(() => {})
  })
})
