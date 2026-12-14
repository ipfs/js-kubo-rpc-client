import { anySignal } from 'any-signal'
import { fromString as uint8ArrayFromString } from 'uint8arrays/from-string'
import { multipartRequest } from '../lib/multipart-request.ts'
import { objectToCamel } from '../lib/object-to-camel.ts'
import { toUrlSearchParams } from '../lib/to-url-search-params.ts'
import type { Key, KeyAPI } from './index.ts'
import type { HTTPRPCClient } from '../lib/core.ts'

export function createImport (client: HTTPRPCClient): KeyAPI['import'] {
  return async function importKey (name, key, options = {}) {
    // the removed third argument was a password: Kubo only imports cleartext keys
    if (typeof options === 'string') {
      throw new TypeError('key.import does not take a password: Kubo only imports cleartext keys')
    }

    const { signal: userSignal, headers, ...rest } = options
    const isPem = typeof key === 'string'
    const body = isPem ? uint8ArrayFromString(key) : key

    // allow aborting requests on body errors
    const controller = new AbortController()
    const signal = anySignal([controller.signal, userSignal])

    try {
      const res = await client.post('key/import', {
        signal,
        searchParams: toUrlSearchParams({
          ...rest,
          arg: name,
          // an explicit `format: undefined` still gets the default for a string
          format: rest.format ?? (isPem ? 'pem-pkcs8-cleartext' : undefined)
        }),
        ...(
          await multipartRequest([body], controller, headers)
        )
      })
      return objectToCamel<Key>(await res.json())
    } finally {
      signal.clear()
    }
  }
}
