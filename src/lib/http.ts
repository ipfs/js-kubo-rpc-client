import { logger } from '@libp2p/logger'
import { anySignal } from 'any-signal'
import { URL, URLSearchParams } from 'iso-url'
// @ts-expect-error needs https://github.com/schnittstabil/merge-options/pull/28
import mergeOpts from 'merge-options'
import parseDuration from 'parse-duration'
import { isBrowser, isWebWorker } from 'wherearewe'
import { TimeoutError, HTTPError, StreamError } from './http/error.ts'
import { fetch } from './http/fetch.ts'
import type { UploadProgressFn } from '../index.ts'
import type { Readable } from 'node:stream'
import type { Dispatcher } from 'undici'

const merge = mergeOpts.bind({ ignoreUndefined: true })

const MAX_TIMER = 2 ** 31 - 1

const log = logger('kubo-rpc-client:fetch')

// fetch fails the body of a response that failed while being read with
// "terminated", the cause underneath: an error the node reported in its
// `X-Stream-Error` trailer is the one worth throwing
function streamErrorOf (err: unknown): unknown {
  const cause = (err as { cause?: unknown } | null)?.cause
  return cause instanceof StreamError ? cause : err
}

type Override<T, R> = Omit<T, keyof R> & R

export type FetchOptions = Override<RequestInit, {
  /**
   * Amount of time until request should timeout in ms.
   */
  timeout?: number | string
  /**
   * URL search param.
   */
  searchParams?: URLSearchParams
  /**
   * Can be passed to track upload progress.
   * Note that if this option in passed underlying request will be performed using `XMLHttpRequest` and response will not be streamed.
   */
  onUploadProgress?: UploadProgressFn
  /**
   * Can be passed to track download progress.
   */
  onDownloadProgress?: UploadProgressFn
  overrideMimeType?: string
  /**
   * Called with the response headers as soon as they arrive, before the
   * response resolves (only the `XMLHttpRequest` path, used for upload
   * progress, resolves later than that)
   */
  onResponseHeaders?(headers: Headers): void
}>

export interface HTTPOptions extends FetchOptions {
  json?: any
  /**
   * The base URL to use in case url is a relative URL
   */
  base?: string
  /**
   * Throw not ok responses as Errors
   */
  throwHttpErrors?: boolean
  /**
   * Transform search params
   */
  transformSearchParams?(params: URLSearchParams): URLSearchParams
  /**
   * When iterating the response body, transform each chunk with this function.
   */
  transform?(chunk: any): any
  /**
   * Handle errors
   */
  handleError?(rsp: Response): Promise<void>
  /**
   * The undici dispatcher requests are sent through (Node.js only)
   */
  dispatcher?: Dispatcher
}

export interface ExtendedResponse extends Response {
  iterator(): AsyncGenerator<Uint8Array, void, undefined>

  ndjson(): AsyncGenerator<any, void, undefined>
}

const defaults = {
  throwHttpErrors: true,
  credentials: 'same-origin'
}

export class HTTP {
  static HTTPError = HTTPError
  static TimeoutError = TimeoutError

  static post = async (resource: string | Request, options?: HTTPOptions): Promise<ExtendedResponse> => new HTTP(options).post(resource, options)
  static get = async (resource: string | Request, options?: HTTPOptions): Promise<ExtendedResponse> => new HTTP(options).get(resource, options)
  static put = async (resource: string | Request, options?: HTTPOptions): Promise<ExtendedResponse> => new HTTP(options).put(resource, options)
  static delete = async (resource: string | Request, options?: HTTPOptions): Promise<ExtendedResponse> => new HTTP(options).delete(resource, options)
  static options = async (resource: string | Request, options?: HTTPOptions): Promise<ExtendedResponse> => new HTTP(options).options(resource, options)

  public readonly opts: HTTPOptions

  constructor (options: HTTPOptions = {}) {
    this.opts = merge({}, defaults, options)
  }

  /**
   * Fetch
   */
  async fetch (resource: string | Request, options: HTTPOptions = {}): Promise<ExtendedResponse> {
    const opts = merge({}, this.opts, options)
    const headers = new Headers(opts.headers)

    // validate resource type
    if (typeof resource !== 'string' && !(resource instanceof URL || resource instanceof Request)) {
      throw new TypeError('`resource` must be a string, URL, or Request')
    }

    const url = new URL(resource.toString(), opts.base)

    const {
      searchParams,
      transformSearchParams,
      json
    } = opts

    if (searchParams != null) {
      if (typeof transformSearchParams === 'function') {
        url.search = transformSearchParams(new URLSearchParams(opts.searchParams))
      } else {
        url.search = new URLSearchParams(opts.searchParams).toString()
      }
    }

    if (json != null) {
      opts.body = JSON.stringify(opts.json)
      headers.set('content-type', 'application/json')
    }

    // `timeout` bounds the whole request, until the response body has been
    // read, except for a streamed response (`X-Chunked-Output` or
    // `X-Stream-Output`, such as a pubsub subscription or `cat`), where it
    // bounds only the wait for the response headers: a stream may rightly
    // stay open, or keep sending, for longer. In browsers, a pubsub
    // subscription passes no timeout (see subscribe.ts)
    const timeout = typeof opts.timeout === 'string' ? parseDuration(opts.timeout) : opts.timeout
    const timedOut = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    // a timer longer than the most setTimeout takes (2^31 - 1 ms, about 24.8
    // days) fires at once: no request takes that long, so it is no timeout
    if (timeout != null && timeout > 0 && timeout <= MAX_TIMER) {
      timer = setTimeout(() => { timedOut.abort(new TimeoutError()) }, timeout)
    }
    const signal = anySignal([opts.signal, timedOut.signal])
    const stopTimer = (): void => { clearTimeout(timer) }
    // a stream (X-Chunked-Output: values, such as a pubsub subscription;
    // X-Stream-Output: bytes, such as cat or get) takes as long as it takes
    const stopTimerIfStreamed = (responseHeaders: Headers): void => {
      if (responseHeaders.get('x-chunked-output') === '1' || responseHeaders.get('x-stream-output') === '1') {
        stopTimer()
      }
    }
    let finished = false
    const finish = (): void => {
      if (!finished) {
        finished = true
        stopTimer()
        signal.clear()
      }
    }

    try {
      if (globalThis.ReadableStream != null && opts.body instanceof globalThis.ReadableStream && (isBrowser || isWebWorker)) {
        // https://bugzilla.mozilla.org/show_bug.cgi?id=1387483
        opts.body = new Blob(await readWhole(opts.body as ReadableStream<Uint8Array<ArrayBuffer>>, signal))
      }

      log.trace('outgoing headers', opts.headers)
      log.trace('%s %s', opts.method, url)

      // @ts-expect-error extra fields are added later
      const response: ExtendedResponse = await fetch(url.toString(), {
        ...opts,
        signal,
        timeout: undefined,
        headers,
        onResponseHeaders: stopTimerIfStreamed,

        // https://fetch.spec.whatwg.org/#dom-requestinit-duplex
        // https://github.com/whatwg/fetch/issues/1254
        duplex: 'half'
      })

      log('%s %s %d', opts.method, url, response.status)
      log.trace('incoming headers', response.headers)

      if (!response.ok && opts.throwHttpErrors === true) {
        if (opts.handleError != null) {
          await opts.handleError(response)
        }
        throw new HTTPError(response)
      }

      stopTimerIfStreamed(response.headers)

      // nothing to read: the request is over
      if (response.body == null) {
        finish()
      }

      // the request is over once its body has been read (or failed)
      for (const method of ['json', 'text', 'arrayBuffer', 'blob', 'bytes', 'formData'] as const) {
        const read = response[method] as (() => Promise<unknown>) | undefined
        if (typeof read === 'function') {
          Object.defineProperty(response, method, {
            value: async () => {
              try {
                return await read.call(response)
              } catch (err) {
                throw streamErrorOf(err)
              } finally {
                finish()
              }
            }
          })
        }
      }

      response.iterator = async function * () {
        try {
          yield * fromStream(response.body)
        } catch (err) {
          throw streamErrorOf(err)
        } finally {
          finish()
        }
      }

      response.ndjson = async function * () {
        for await (const chunk of ndjson(response.iterator())) {
          if (options.transform != null) {
            yield options.transform(chunk)
          } else {
            yield chunk
          }
        }
      }

      return response
    } catch (err) {
      finish()
      // the XMLHttpRequest path fails with its own AbortError whatever the
      // reason, so say it was the timeout when it was
      if (timedOut.signal.aborted && opts.signal?.aborted !== true) {
        throw timedOut.signal.reason
      }
      throw err
    }
  }

  async post (resource: string | Request, options: HTTPOptions = {}): Promise<ExtendedResponse> {
    return this.fetch(resource, { ...options, method: 'POST' })
  }

  async get (resource: string | Request, options: HTTPOptions = {}): Promise<ExtendedResponse> {
    return this.fetch(resource, { ...options, method: 'GET' })
  }

  async put (resource: string | Request, options: HTTPOptions = {}): Promise<ExtendedResponse> {
    return this.fetch(resource, { ...options, method: 'PUT' })
  }

  async delete (resource: string | Request, options: HTTPOptions = {}): Promise<ExtendedResponse> {
    return this.fetch(resource, { ...options, method: 'DELETE' })
  }

  async options (resource: string | Request, options: HTTPOptions = {}): Promise<ExtendedResponse> {
    return this.fetch(resource, { ...options, method: 'OPTIONS' })
  }
}

/**
 * Parses NDJSON chunks from an iterator
 */
const ndjson = async function * (source: AsyncIterable<Uint8Array>): AsyncIterable<any> {
  const decoder = new TextDecoder()
  let buf = ''

  for await (const chunk of source) {
    buf += decoder.decode(chunk, { stream: true })
    const lines = buf.split(/\r?\n/)

    for (let i = 0; i < lines.length - 1; i++) {
      const l = lines[i].trim()
      if (l.length > 0) {
        yield JSON.parse(l)
      }
    }
    buf = lines[lines.length - 1]
  }
  buf += decoder.decode()
  buf = buf.trim()
  if (buf.length !== 0) {
    yield JSON.parse(buf)
  }
}

/**
 * Reads a stream to its end, unless `signal` aborts first: then the stream is
 * cancelled and this rejects with the reason of the abort
 */
const readWhole = async <TChunk> (stream: ReadableStream<TChunk>, signal: AbortSignal): Promise<TChunk[]> => {
  const reader = stream.getReader()
  const onAbort = (): void => {
    reader.cancel(signal.reason).catch(() => {})
  }
  signal.addEventListener('abort', onAbort)
  // an abort that came before is not reported to the listener
  if (signal.aborted) {
    onAbort()
  }
  try {
    const chunks: TChunk[] = []
    while (true) {
      const { done, value } = await reader.read()
      // a cancelled reader reads as done
      signal.throwIfAborted()
      if (done) {
        return chunks
      }
      chunks.push(value)
    }
  } finally {
    signal.removeEventListener('abort', onAbort)
    reader.releaseLock()
  }
}

/**
 * Stream to AsyncIterable
 *
 * @template TChunk
 * @param {ReadableStream<TChunk> | NodeReadableStream | null} source
 * @returns {AsyncIterable<TChunk>}
 */
export const fromStream = <TChunk> (source: any | null): AsyncIterable<TChunk> => {
  if (isAsyncIterable<TChunk>(source)) {
    return source
  }

  // Workaround for https://github.com/node-fetch/node-fetch/issues/766
  if (isNodeReadableStream(source)) {
    const iter = source[Symbol.asyncIterator]()
    return {
      [Symbol.asyncIterator] () {
        return {
          next: iter.next.bind(iter),
          return (value: any): any {
            source.destroy()
            if (typeof iter.return === 'function') {
              return iter.return()
            }
            return Promise.resolve({ done: true, value })
          }
        }
      }
    }
  }

  if (isWebReadableStream<TChunk>(source)) {
    const reader = source.getReader()
    return (async function * () {
      let ended = false
      try {
        while (true) {
          // Read from the stream
          const { done, value } = await reader.read()
          // Exit if we're done
          if (done) {
            ended = true
            return
          }
          // Else yield the chunk
          if (value != null) {
            yield value
          }
        }
      } finally {
        // reading stopped early: end the download too, as the iterator of a
        // stream does
        if (!ended) {
          await reader.cancel().catch(() => {})
        }
        reader.releaseLock()
      }
    })()
  }

  throw new TypeError('Body can\'t be converted to AsyncIterable')
}

/**
 * Check if it's an AsyncIterable
 */
const isAsyncIterable = <TChunk> (value: any): value is AsyncIterable<TChunk> => {
  return value !== null && typeof value[Symbol.asyncIterator] === 'function'
}

/**
 * Check for web readable stream
 */
const isWebReadableStream = <TChunk> (value: any): value is ReadableStream<TChunk> => {
  return value != null && typeof value.getReader === 'function'
}

/**
 * Check for node readable stream
 */
const isNodeReadableStream = (value: any): value is Readable =>
  Object.prototype.hasOwnProperty.call(value, 'readable') &&
  Object.prototype.hasOwnProperty.call(value, 'writable')
