import http from 'node:http'
import { expect } from 'aegir/chai'
import { create } from '../../src/index.ts'

describe('search params', function () {
  let server: http.Server
  let urls: string[]
  let url: string

  beforeEach(async () => {
    urls = []
    // a fake node that answers every request with the headers of a streamed response
    server = http.createServer((req, res) => {
      urls.push(req.url ?? '')
      req.resume()
      res.writeHead(200, { 'content-type': 'application/json', 'x-chunked-output': '1' })
      res.flushHeaders()
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address == null || typeof address === 'string') {
      throw new Error('no port')
    }
    url = `http://127.0.0.1:${address.port}`
  })

  afterEach(async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => { resolve() }))
  })

  it('pubsub.subscribe sends none of the client-side options to the node', async () => {
    const ipfs = create({ url })
    const handler = (): void => {}

    await ipfs.pubsub.subscribe('topic', handler, {
      onError: (err) => { throw new Error(`not sent to the node: ${err.message}`) },
      headers: { authorization: 'Bearer YOLO' }
    })
    await ipfs.pubsub.unsubscribe('topic', handler)

    expect(urls).to.have.lengthOf(1)
    const params = new URL(urls[0], url).searchParams
    expect([...params.keys()]).to.deep.equal(['arg'])
  })
})
