import { createServer } from 'ipfsd-ctl'
import http from 'node:http'
import EchoServer from 'aegir/echo-server'

// a server whose answers take time: /hang never answers, /stream sends a
// streamed response's headers and first value at once (a browser may hold
// the headers back until some of the body has come) and its last a second
// later, /quiet sends a streamed response's headers and nothing more, as
// Kubo does for a pubsub subscription to a quiet topic
async function startSlowServer () {
  const server = http.createServer((req, res) => {
    res.setHeader('access-control-allow-origin', '*')
    res.setHeader('access-control-allow-headers', '*')
    res.setHeader('access-control-allow-methods', 'GET, POST')
    res.setHeader('access-control-expose-headers', 'X-Chunked-Output, X-Stream-Output')
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end()
      return
    }
    req.resume()
    req.on('end', () => {
      if (req.url?.startsWith('/stream') === true) {
        res.writeHead(200, { 'content-type': 'application/json', 'x-chunked-output': '1' })
        res.write('{"started":true}\n')
        setTimeout(() => { res.end('{"done":true}\n') }, 1000)
      } else if (req.url?.startsWith('/quiet') === true) {
        res.writeHead(200, { 'content-type': 'application/json', 'x-chunked-output': '1' })
        res.flushHeaders()
      }
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: async () => {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
    }
  }
}

/**
 * @typedef {object} BeforeType
 * @property {import('ipfsd-ctl').Controller} server
 * @property {EchoServer} echoServer
 * @property {{ url: string, close(): Promise<void> }} slowServer
 * @property {typeof import('./test/utils/mock-pinning-service.js')} pinningService
 * @property {Record<string, string>} env
 */
/** @type {import('aegir').PartialOptions} */
export default {
  build: {
    bundlesizeMax: '42KB'
  },
  test: {
    /**
     * @param {Parameters<import('aegir').Options['test']['before']>[0]} options
     * @returns {Promise<BeforeType>}
     */
    async before (options) {
      const { PinningService } = await import('./dist/test/utils/mock-pinning-service.js')
      const pinningService = await PinningService.start()
      const server = createServer({
        port: 0
      }, {
        type: 'kubo',
        rpc: (await import('./dist/src/index.js')).create,
        bin: (await import('kubo')).default.path()
      })

      const echoServer = new EchoServer()
      await echoServer.start()
      const slowServer = await startSlowServer()

      await server.start()
      /**
       * @type {BeforeType}
       */
      return {
        server,
        echoServer,
        slowServer,
        pinningService,
        env: {
          IPFSD_SERVER: `http://${server.host}:${server.server.info.port}`,
          PINNING_SERVICE_ENDPOINT: pinningService.endpoint,
          PINNING_SERVICE_KEY: 'secret',
          ECHO_SERVER: `http://${echoServer.host}:${echoServer.port}`,
          SLOW_SERVER: slowServer.url
        }
      }
    },
    async after (options, before) {
      await before.echoServer.stop()
      await before.slowServer.close()
      await before.server.stop()
      await before.pinningService.stop()
    }
  }
}
