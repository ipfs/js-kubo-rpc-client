import { toUrlSearchParams } from '../../../lib/to-url-search-params.ts'
import type { PinRemoteServiceAPI } from './index.ts'
import type { HTTPRPCClient } from '../../../lib/core.ts'

export function createRm (client: HTTPRPCClient): PinRemoteServiceAPI['rm'] {
  return async function rm (name, options = {}) {
    const res = await client.post('pin/remote/service/rm', {
      signal: options.signal,
      headers: options.headers,
      searchParams: toUrlSearchParams({
        arg: name
      })
    })

    // the request is over once its body has been read
    await res.arrayBuffer()
  }
}
