import http from 'node:http'
import net from 'node:net'
import { expect } from 'aegir/chai'
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from 'undici'
import { create as httpClient } from '../../src/index.ts'
import type { Dispatcher } from 'undici'

const ID = 'QmfGBRT6BbWJd7yUc2uYdaUZJBbnEFvTqehPFoSMQ6wgdr'

// answers every request like `ipfs id` and remembers the paths it was asked for
async function startServer (): Promise<{ url: string, paths: string[], openConnections(): number, close(): Promise<void> }> {
  const paths: string[] = []
  let open = 0
  const server = http.createServer((req, res) => {
    paths.push(req.url ?? '')
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ID, Addresses: [] }))
    })
  })
  server.on('connection', (socket) => {
    open++
    socket.once('close', () => { open-- })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address == null || typeof address === 'string') {
    throw new Error('no port')
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    paths,
    openConnections: () => open,
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => { resolve() }))
    }
  }
}

// resolves once `condition` holds, or after `ms`
async function until (condition: () => boolean, ms: number): Promise<void> {
  const end = Date.now() + ms
  while (!condition() && Date.now() < end) {
    await new Promise(resolve => setTimeout(resolve, 10))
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

  describe('close()', () => {
    const waitForNoConnections = async (): Promise<void> => { await until(() => server.openConnections() === 0, 2000) }

    it('closes the connections of the dispatcher the client made for itself', async () => {
      const ipfs = httpClient(server.url)
      await ipfs.id()
      expect(server.openConnections()).to.equal(1, 'the connection is kept alive after the request')

      await ipfs.close()
      await waitForNoConnections()

      expect(server.openConnections()).to.equal(0)
    })

    it('fails a request made after it', async () => {
      const ipfs = httpClient(server.url)
      await ipfs.id()
      await ipfs.close()

      await expect(ipfs.id()).to.eventually.be.rejected()
    })

    it('closes a connection whose request the node has not answered yet', async () => {
      // a node that accepts connections and never answers
      let open = 0
      const sockets = new Set<net.Socket>()
      const silent = net.createServer((socket) => {
        open++
        sockets.add(socket)
        // read, or the client closing the connection goes unnoticed
        socket.resume()
        socket.once('close', () => { open--; sockets.delete(socket) })
      })
      await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve))
      const address = silent.address()
      if (address == null || typeof address === 'string') {
        throw new Error('no port')
      }
      try {
        const ipfs = httpClient(`http://127.0.0.1:${address.port}`)
        const request = ipfs.id().then(() => 'answered', () => 'failed')
        await until(() => open > 0, 1000)
        expect(open).to.equal(1, 'the request connected')

        await ipfs.close()
        await until(() => open === 0, 500)

        expect(open).to.equal(0, 'the connection is still open')
        expect(await request).to.equal('failed')
      } finally {
        sockets.forEach(socket => socket.destroy())
        await new Promise<void>(resolve => silent.close(() => { resolve() }))
      }
    })

    it('leaves a dispatcher passed to create() open', async () => {
      const agent = new Agent()
      try {
        const ipfs = httpClient({ url: server.url, dispatcher: agent })
        await ipfs.id()
        await ipfs.close()

        expect(agent.closed).to.be.false()
        expect(agent.destroyed).to.be.false()
        expect(server.openConnections()).to.equal(1)
      } finally {
        await agent.close()
      }
    })
  })
})
