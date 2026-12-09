import { getEventListeners } from 'node:events'
import http from 'node:http'
import { expect } from 'aegir/chai'
import { create } from '../../src/index.ts'
import { fromStream } from '../../src/lib/http.ts'

// a fake node; `answer` decides what happens to each request
async function startServer (answer: (res: http.ServerResponse) => void): Promise<{ url: string, close(): Promise<void> }> {
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => { answer(res) })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address == null || typeof address === 'string') {
    throw new Error('no port')
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => { resolve() }))
    }
  }
}

describe('timeout', function () {
  let close: (() => Promise<void>) | undefined

  afterEach(async () => {
    await close?.()
    close = undefined
  })

  it('ends a request whose response does not start in time', async () => {
    const server = await startServer(() => {})
    close = server.close
    const ipfs = create({ url: server.url, timeout: 300 })

    const started = Date.now()
    await expect(ipfs.id()).to.eventually.be.rejected().with.property('name', 'TimeoutError')
    expect(Date.now() - started).to.be.lessThan(2000)
  })

  it('ends a request whose response body stalls', async () => {
    const server = await startServer((res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.write('{"ID":')
    })
    close = server.close
    const ipfs = create({ url: server.url, timeout: 300 })

    await expect(ipfs.id()).to.eventually.be.rejected().with.property('name', 'TimeoutError')
  })

  it('leaves nothing on the caller\'s signal once a call has returned', async () => {
    const server = await startServer((res) => {
      res.writeHead(200, { 'content-type': 'application/octet-stream' })
      res.end('content')
    })
    close = server.close
    const ipfs = create({ url: server.url, timeout: 60_000 })
    const signal = new AbortController().signal
    const listeners = (): number => getEventListeners(signal, 'abort').length

    await ipfs.pin.remote.service.add('service', { endpoint: new URL('http://127.0.0.1:1'), key: 'key', signal })
    expect(listeners(), 'pin.remote.service.add').to.equal(0)

    await ipfs.pin.remote.service.rm('service', { signal })
    expect(listeners(), 'pin.remote.service.rm').to.equal(0)

    await ipfs.pin.remote.rm({ service: 'service', name: 'pin', signal })
    expect(listeners(), 'pin.remote.rm').to.equal(0)

    await ipfs.pin.remote.rmAll({ service: 'service', name: 'pin', signal })
    expect(listeners(), 'pin.remote.rmAll').to.equal(0)

    const chunks: Uint8Array[] = []
    for await (const chunk of ipfs.files.read('/file', { signal })) {
      chunks.push(chunk)
    }
    expect(new TextDecoder().decode(chunks[0])).to.equal('content')
    expect(listeners(), 'files.read').to.equal(0)
  })

  it('does not end a byte stream once it started, however long it takes', async () => {
    const server = await startServer((res) => {
      // how Kubo answers cat, get, files/read and dag/export
      res.writeHead(200, { 'content-type': 'text/plain', 'x-stream-output': '1' })
      let sent = 0
      const timer = setInterval(() => {
        res.write('chunk')
        if (++sent === 5) {
          clearInterval(timer)
          res.end()
        }
      }, 150)
    })
    close = server.close
    const ipfs = create({ url: server.url, timeout: 300 })

    let text = ''
    for await (const chunk of ipfs.cat('QmPZ9gcCEpqKTo6aq61g2nXGUhM4iCL3ewB6LDXZCtioEB')) {
      text += new TextDecoder().decode(chunk)
    }
    expect(text).to.equal('chunk'.repeat(5))
  })

  it('does not end a streamed response once it started', async () => {
    let ended = false
    const server = await startServer((res) => {
      res.on('close', () => { ended = true })
      res.writeHead(200, { 'content-type': 'application/json', 'x-chunked-output': '1' })
      res.flushHeaders()
    })
    close = server.close
    const ipfs = create({ url: server.url, timeout: 300 })
    const errors: Error[] = []

    await ipfs.pubsub.subscribe('topic', () => {}, { onError: (err) => errors.push(err) })
    await new Promise(resolve => setTimeout(resolve, 800))

    expect(errors).to.be.empty()
    expect(ended).to.be.false()
    await ipfs.pubsub.unsubscribe('topic').catch(() => {})
  })

  it('is no timeout at all when it is too long for a timer', async () => {
    const server = await startServer((res) => {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{"Version":"0.37.0"}')
      }, 100)
    })
    close = server.close

    // a timer longer than 2^31 - 1 ms fires at once
    for (const timeout of [Infinity, '30d', 2 ** 31]) {
      const ipfs = create({ url: server.url, timeout })
      await expect(ipfs.version(), String(timeout)).to.eventually.have.property('version', '0.37.0')
    }
  })

  it('fails a pubsub subscription the node does not answer in time', async () => {
    const server = await startServer(() => {})
    close = server.close
    // longer than a second, which subscribe() once waited before it assumed
    // the subscription was made
    const ipfs = create({ url: server.url, timeout: 1500 })

    await expect(ipfs.pubsub.subscribe('topic', () => {})).to.eventually.be.rejected().with.property('name', 'TimeoutError')
  })

  it('cancels a body read through a reader when its reading stops early', async () => {
    // browsers whose ReadableStream is not async iterable (WebKit) are read
    // through getReader()
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      pull: (controller) => { controller.enqueue(new Uint8Array([1])) },
      cancel: () => { cancelled = true }
    })
    const body = { getReader: () => stream.getReader() }

    // read one chunk, then stop, as a `break` out of `for await` does
    const chunks = fromStream<Uint8Array>(body)[Symbol.asyncIterator]()
    expect((await chunks.next()).value).to.deep.equal(new Uint8Array([1]))
    await chunks.return?.()

    expect(cancelled).to.be.true()
  })
})
