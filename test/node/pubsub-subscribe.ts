import http from 'node:http'
import { expect } from 'aegir/chai'
import { create } from '../../src/index.ts'
import type { KuboRPCClient } from '../../src/index.ts'

type Answer = (req: http.IncomingMessage, res: http.ServerResponse) => void

// a fake node that answers pubsub/sub with `answer`
async function startServer (answer: Answer): Promise<{ ipfs: KuboRPCClient, close(): Promise<void> }> {
  const server = http.createServer((req, res) => {
    req.resume()
    answer(req, res)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address == null || typeof address === 'string') {
    throw new Error('no port')
  }
  return {
    // over HTTP/1.1: a Node.js HTTP/1.1 server lets the test write trailers
    ipfs: create({ url: `http://127.0.0.1:${address.port}` }),
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => { resolve() }))
    }
  }
}

const streaming = (res: http.ServerResponse, trailer = false): void => {
  res.writeHead(200, {
    'content-type': 'application/json',
    'x-chunked-output': '1',
    ...(trailer ? { trailer: 'X-Stream-Error' } : {})
  })
}

describe('pubsub.subscribe', function () {
  let close: (() => Promise<void>) | undefined

  afterEach(async () => {
    await close?.()
    close = undefined
  })

  it('rejects when the node refuses the subscription, however long it takes to answer', async () => {
    let requests = 0
    const server = await startServer((_req, res) => {
      requests++
      setTimeout(() => {
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ Message: 'pubsub is disabled', Code: 0, Type: 'error' }))
      }, 1500)
    })
    close = server.close

    const handler = (): void => {}

    await expect(server.ipfs.pubsub.subscribe('topic', handler)).to.eventually.be.rejectedWith(/pubsub is disabled/)
    // the refused subscription is forgotten: subscribing again with the same handler asks the node again
    await expect(server.ipfs.pubsub.subscribe('topic', handler)).to.eventually.be.rejectedWith(/pubsub is disabled/)
    expect(requests).to.equal(2)
  })

  it('in Firefox, resolves after a second with no answer, and reports a later refusal as fatal', async () => {
    // Firefox resolves fetch for a streamed response only once its first data
    // arrived: stand in for it
    const navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
    Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Mozilla/5.0 Firefox/140.0' }, configurable: true })
    try {
      let requests = 0
      const server = await startServer((_req, res) => {
        requests++
        setTimeout(() => {
          res.writeHead(500, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ Message: 'pubsub is disabled', Code: 0, Type: 'error' }))
        }, 1500)
      })
      close = server.close

      const handler = (): void => {}
      const reported = new Promise<{ err: Error, fatal: boolean }>((resolve) => {
        void server.ipfs.pubsub.subscribe('topic', handler, { onError: (err, fatal) => { resolve({ err, fatal }) } })
          .then(() => { resolvedAt = Date.now() })
      })
      const started = Date.now()
      let resolvedAt: number | undefined
      const { err, fatal } = await reported

      expect(resolvedAt, 'subscribe() resolved before the refusal').to.be.a('number')
      expect((resolvedAt ?? 0) - started).to.be.lessThan(1400)
      expect(err.message).to.match(/pubsub is disabled/)
      expect(fatal).to.be.true()
      // the refused subscription is forgotten: subscribing again with the same handler asks the node again
      await server.ipfs.pubsub.subscribe('topic', handler, { onError: () => {} })
      expect(requests).to.equal(2)
    } finally {
      if (navigator != null) {
        Object.defineProperty(globalThis, 'navigator', navigator)
      }
    }
  })

  it('resolves once the node answered, before any message', async () => {
    const server = await startServer((_req, res) => {
      streaming(res)
      res.flushHeaders()
    })
    close = server.close

    const started = Date.now()
    await server.ipfs.pubsub.subscribe('topic', () => {})

    expect(Date.now() - started).to.be.lessThan(900)
  })

  it('reports a subscription the node ended as fatal, after it was unsubscribed', async () => {
    const server = await startServer((_req, res) => {
      streaming(res)
      res.flushHeaders()
      setTimeout(() => res.end(), 100)
    })
    close = server.close
    const handler = (): void => {}

    const reported = new Promise<{ err: Error, fatal: boolean, resubscribed: boolean }>((resolve) => {
      void server.ipfs.pubsub.subscribe('topic', handler, {
        onError: (err, fatal) => {
          // subscribing again with the same handler from onError works: the lost one is gone
          server.ipfs.pubsub.subscribe('topic', handler).then(() => { resolve({ err, fatal, resubscribed: true }) }, () => { resolve({ err, fatal, resubscribed: false }) })
        }
      })
    })
    const { err, fatal, resubscribed } = await reported

    expect(err.message).to.equal('The node ended the pubsub subscription')
    expect(fatal).to.be.true()
    expect(resubscribed).to.be.true()
  })

  it('does not let the signal of a lost subscription end the one that replaced it', async () => {
    const answers: http.ServerResponse[] = []
    const server = await startServer((_req, res) => {
      answers.push(res)
      streaming(res)
      res.flushHeaders()
    })
    close = server.close
    const handler = (): void => {}
    const first = new AbortController()

    const lost = new Promise<void>((resolve) => {
      void server.ipfs.pubsub.subscribe('topic', handler, { signal: first.signal, onError: () => { resolve() } })
    })
    while (answers.length < 1) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    answers[0].end()
    await lost
    await server.ipfs.pubsub.subscribe('topic', handler, { signal: new AbortController().signal })
    let ended = false
    answers[1].on('close', () => { ended = true })

    first.abort()
    await new Promise(resolve => setTimeout(resolve, 300))

    expect(ended).to.be.false()
  })

  it('does not let a subscription that was unsubscribed end the one that replaced it with the same handler', async () => {
    const answers: http.ServerResponse[] = []
    const server = await startServer((_req, res) => {
      answers.push(res)
      streaming(res)
      res.flushHeaders()
    })
    close = server.close
    const handler = (): void => {}

    await server.ipfs.pubsub.subscribe('topic', handler)
    await server.ipfs.pubsub.unsubscribe('topic', handler)
    await server.ipfs.pubsub.subscribe('topic', handler)
    while (answers.length < 2) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    let ended = false
    answers[1].on('close', () => { ended = true })
    await new Promise(resolve => setTimeout(resolve, 300))

    expect(ended).to.be.false()
  })

  it('does not let a subscription unsubscribed before its answer end the one that replaced it with the same handler', async () => {
    const answers: http.ServerResponse[] = []
    const server = await startServer((_req, res) => {
      answers.push(res)
      // the first is not answered
      if (answers.length > 1) {
        streaming(res)
        res.flushHeaders()
      }
    })
    close = server.close
    const handler = (): void => {}

    const first = server.ipfs.pubsub.subscribe('topic', handler)
    while (answers.length < 1) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    await server.ipfs.pubsub.unsubscribe('topic', handler)
    const second = server.ipfs.pubsub.subscribe('topic', handler)
    await expect(first).to.eventually.be.rejected()
    await second
    while (answers.length < 2) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    let ended = false
    answers[1].on('close', () => { ended = true })
    await new Promise(resolve => setTimeout(resolve, 300))

    expect(ended).to.be.false()
  })

  it('reports the error of an X-Stream-Error trailer as fatal', async () => {
    const server = await startServer((_req, res) => {
      streaming(res, true)
      res.flushHeaders()
      setTimeout(() => {
        res.addTrailers({ 'X-Stream-Error': JSON.stringify({ Message: 'the topic was closed', Code: 0 }) })
        res.end()
      }, 100)
    })
    close = server.close

    const reported = new Promise<{ err: Error, fatal: boolean }>((resolve) => {
      void server.ipfs.pubsub.subscribe('topic', () => {}, { onError: (err, fatal) => { resolve({ err, fatal }) } })
    })
    const { err, fatal } = await reported

    expect(err).to.have.property('name', 'StreamError')
    expect(err).to.have.property('message', 'the topic was closed')
    expect(fatal).to.be.true()
  })

  it('reports the error of an X-Stream-Error trailer that arrives with the headers', async () => {
    const server = await startServer((_req, res) => {
      streaming(res, true)
      res.addTrailers({ 'X-Stream-Error': JSON.stringify({ Message: 'the topic was closed', Code: 0 }) })
      res.end()
    })
    close = server.close

    const reported = new Promise<{ err: Error, fatal: boolean }>((resolve) => {
      void server.ipfs.pubsub.subscribe('topic', () => {}, { onError: (err, fatal) => { resolve({ err, fatal }) } })
    })
    const { err, fatal } = await reported

    expect(err).to.have.property('message', 'the topic was closed')
    expect(fatal).to.be.true()
  })

  it('reports nothing for a subscription ended on this side', async () => {
    const server = await startServer((_req, res) => {
      streaming(res)
      res.flushHeaders()
    })
    close = server.close
    const errors: Error[] = []
    const handler = (): void => {}

    await server.ipfs.pubsub.subscribe('topic', handler, { onError: (err) => errors.push(err) })
    await server.ipfs.pubsub.unsubscribe('topic', handler)
    await new Promise(resolve => setTimeout(resolve, 300))

    expect(errors).to.be.empty()
  })

  it('reports a running subscription as lost when the client is closed', async () => {
    const server = await startServer((_req, res) => {
      streaming(res)
      res.flushHeaders()
    })
    close = server.close

    let lostResolve: (value: { err: Error, fatal?: boolean }) => void = () => {}
    const lost = new Promise<{ err: Error, fatal?: boolean }>((resolve) => { lostResolve = resolve })
    // running: the node has answered
    await server.ipfs.pubsub.subscribe('topic', () => {}, { onError: (err, fatal) => { lostResolve({ err, fatal }) } })
    await server.ipfs.close()

    const { fatal } = await lost
    expect(fatal).to.not.equal(false)
  })
})
