import http from 'node:http'
import { expect } from 'aegir/chai'
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from 'undici'
import { create as httpClient } from '../../src/index.ts'
import type { Dispatcher } from 'undici'

const ID = 'QmfGBRT6BbWJd7yUc2uYdaUZJBbnEFvTqehPFoSMQ6wgdr'

// answers every request like `ipfs id` and remembers the paths it was asked for
async function startServer (): Promise<{ url: string, paths: string[], close(): Promise<void> }> {
  const paths: string[] = []
  const server = http.createServer((req, res) => {
    paths.push(req.url ?? '')
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ID, Addresses: [] }))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address == null || typeof address === 'string') {
    throw new Error('no port')
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    paths,
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => { resolve() }))
    }
  }
}

describe('dispatcher', function () {
  let server: Awaited<ReturnType<typeof startServer>>

  beforeEach(async () => {
    server = await startServer()
  })

  afterEach(async () => {
    await server.close()
  })

  it('sends every request through the dispatcher passed to create()', async () => {
    const agent = new Agent()
    const dispatched: string[] = []
    const dispatcher = agent.compose((dispatch) => (options, handler) => {
      dispatched.push(String(options.path))
      return dispatch(options, handler)
    })

    const ipfs = httpClient({ url: server.url, dispatcher })
    const id = await ipfs.id()

    expect(id.id.toString()).to.equal(ID)
    expect(dispatched).to.have.lengthOf(1)
    expect(dispatched[0]).to.match(/^\/api\/v0\/id/)
    await agent.close()
  })

  it('does not use the global dispatcher of the process', async () => {
    const previous = getGlobalDispatcher()
    const used: string[] = []
    // a global dispatcher that refuses everything
    const refusing = new Agent().compose(() => (options, handler): boolean => {
      used.push(String(options.path))
      handler.onResponseError?.(null as unknown as Dispatcher.DispatchController, new Error('the global dispatcher was used'))
      return true
    })
    setGlobalDispatcher(refusing)
    try {
      const ipfs = httpClient(server.url)
      const id = await ipfs.id()

      expect(id.id.toString()).to.equal(ID)
      expect(used).to.be.empty()
      expect(server.paths).to.have.lengthOf(1)
    } finally {
      setGlobalDispatcher(previous)
    }
  })
})
