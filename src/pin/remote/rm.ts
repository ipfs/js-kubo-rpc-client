import { encodeQuery } from './utils.ts'
import type { PinRemoteAPI } from './index.ts'
import type { HTTPRPCClient } from '../../lib/core.ts'

export function createRm (client: HTTPRPCClient): PinRemoteAPI['rm'] {
  return async function rm ({ timeout, signal, headers, ...query }) {
    const res = await client.post('pin/remote/rm', {
      timeout,
      signal,
      headers,
      searchParams: encodeQuery({
        ...query,
        all: false
      })
    })

    // the request is over once its body has been read
    await res.arrayBuffer()
  }
}
