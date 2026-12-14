import { createGen } from './gen.ts'
import { createImport } from './import.ts'
import { createList } from './list.ts'
import { createRename } from './rename.ts'
import { createRm } from './rm.ts'
import type { HTTPRPCOptions } from '../index.ts'
import type { HTTPRPCClient } from '../lib/core.ts'

export type KeyType = 'ed25519' | 'rsa'

export interface KeyGenOptions extends HTTPRPCOptions {
  type?: KeyType
  size?: number
  'ipns-base'?: string
}

export type KeyImportFormat = 'libp2p-protobuf-cleartext' | 'pem-pkcs8-cleartext'

export interface KeyImportOptions extends HTTPRPCOptions {
  /**
   * The encoding of the key. Defaults to `libp2p-protobuf-cleartext` for
   * bytes and to `pem-pkcs8-cleartext` for a string
   */
  format?: KeyImportFormat

  /**
   * The encoding of the returned IPNS name, e.g. `b58mh` or `base36`
   */
  ipnsBase?: string

  /**
   * Import a key of a type Kubo would refuse to use for IPNS
   */
  allowAnyKeyType?: boolean
}

export interface Key {
  id: string
  name: string
}

export interface KeyRenameResult {
  id: string
  was: string
  now: string
  overwrite: boolean
}

export interface KeyAPI {
  /**
   * Generate a new key
   *
   * @example
   * ```js
   * const key = await ipfs.key.gen('my-key', {
   *   type: 'rsa',
   *   size: 2048
   * })
   *
   * console.log(key)
   * // { id: 'QmYWqAFvLWb2G5A69JGXui2JJXzaHXiUEmQkQgor6kNNcJ',
   * //  name: 'my-key' }
   * ```
   */
  gen(name: string, options?: KeyGenOptions): Promise<Key>

  /**
   * List all the keys
   *
   * @example
   * ```js
   * const keys = await ipfs.key.list()
   *
   * console.log(keys)
   * // [
   * //   { id: 'QmTe4tuceM2sAmuZiFsJ9tmAopA8au71NabBDdpPYDjxAb',
   * //     name: 'self' },
   * //   { id: 'QmWETF5QvzGnP7jKq5sPDiRjSM2fzwzNsna4wSBEzRzK6W',
   * //     name: 'my-key' }
   * // ]
   * ```
   */
  list(options?: HTTPRPCOptions): Promise<Key[]>

  /**
   * Remove a key
   *
   * @example
   * ```js
   * const key = await ipfs.key.rm('my-key')
   *
   * console.log(key)
   * // { id: 'QmWETF5QvzGnP7jKq5sPDiRjSM2fzwzNsna4wSBEzRzK6W',
   * //   name: 'my-key' }
   * ```
   */
  rm(name: string, options?: HTTPRPCOptions): Promise<Key>

  /**
   * Rename a key
   *
   * @example
   * ```js
   * const key = await ipfs.key.rename('my-key', 'my-new-key')
   *
   * console.log(key)
   * // { id: 'Qmd4xC46Um6s24MradViGLFtMitvrR4SVexKUgPgFjMNzg',
   * //   was: 'my-key',
   * //   now: 'my-new-key',
   * //   overwrite: false }
   * ```
   */
  rename(oldName: string, newName: string, options?: HTTPRPCOptions): Promise<KeyRenameResult>

  /**
   * Import a cleartext private key: libp2p protobuf bytes, as made by
   * `privateKeyToProtobuf` from `@libp2p/crypto/keys`, or a PKCS #8 PEM
   * string. Kubo does not import password-protected keys
   *
   * @example
   * ```js
   * const key = await ipfs.key.import('clone', privateKeyToProtobuf(privateKey))
   *
   * console.log(key)
   * // { id: 'k51qzi5uqu5dl...',
   * //   name: 'clone' }
   * ```
   */
  import(name: string, key: Uint8Array | string, options?: KeyImportOptions): Promise<Key>
}

export function createKey (client: HTTPRPCClient): KeyAPI {
  return {
    gen: createGen(client),
    import: createImport(client),
    list: createList(client),
    rename: createRename(client),
    rm: createRm(client)
  }
}
