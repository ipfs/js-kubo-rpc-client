import { generateKeyPair, privateKeyToProtobuf } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { expect } from 'aegir/chai'
import { base36 } from 'multiformats/bases/base36'
import { nanoid } from 'nanoid'
import { concat as uint8ArrayConcat } from 'uint8arrays/concat'
import { fromString as uint8ArrayFromString } from 'uint8arrays/from-string'
import { toString as uint8ArrayToString } from 'uint8arrays/to-string'
import { getDescribe, getIt } from '../utils/mocha.ts'
import type { KuboRPCClient } from '../../../../src/index.ts'
import type { MochaConfig } from '../utils/mocha.ts'
import type { Ed25519PrivateKey } from '@libp2p/interface'
import type { Factory, KuboNode } from 'ipfsd-ctl'

// DER prefix of a PKCS #8 Ed25519 private key; the 32-byte seed follows it (RFC 8410)
const PKCS8_ED25519_PREFIX = uint8ArrayFromString('302e020100300506032b657004220420', 'base16')

function toPkcs8Pem (key: Ed25519PrivateKey): string {
  const der = uint8ArrayConcat([PKCS8_ED25519_PREFIX, key.raw.subarray(0, 32)])
  const body = uint8ArrayToString(der, 'base64pad').match(/.{1,64}/g)?.join('\n') ?? ''
  return `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`
}

export function testImport (factory: Factory<KuboNode>, options: MochaConfig): void {
  const describe = getDescribe(options)
  const it = getIt(options)

  describe('.key.import', () => {
    let ipfs: KuboRPCClient

    before(async function () {
      ipfs = (await factory.spawn()).api
    })

    after(async function () {
      await factory.clean()
    })

    it('should import a key given as libp2p protobuf bytes', async () => {
      const name = nanoid()
      const key = await generateKeyPair('Ed25519')
      const peerId = peerIdFromPrivateKey(key)

      const imported = await ipfs.key.import(name, privateKeyToProtobuf(key), { ipnsBase: 'b58mh' })
      expect(imported).to.deep.equal({ name, id: peerId.toString() })

      const keys = await ipfs.key.list()
      const listed = keys.find(k => k.name === name)
      expect(listed?.id).to.equal(peerId.toCID().toString(base36))
    })

    it('should import a key given as a PKCS #8 PEM string', async () => {
      const name = nanoid()
      const key = await generateKeyPair('Ed25519')
      const peerId = peerIdFromPrivateKey(key)

      const imported = await ipfs.key.import(name, toPkcs8Pem(key), { ipnsBase: 'b58mh' })
      expect(imported).to.deep.equal({ name, id: peerId.toString() })
    })

    it('should default the format of a PEM string when format is passed as undefined', async () => {
      const name = nanoid()
      const key = await generateKeyPair('Ed25519')
      const peerId = peerIdFromPrivateKey(key)

      const imported = await ipfs.key.import(name, toPkcs8Pem(key), { format: undefined, ipnsBase: 'b58mh' })
      expect(imported).to.deep.equal({ name, id: peerId.toString() })
    })

    it('should refuse the removed password argument', async () => {
      const key = await generateKeyPair('Ed25519')

      // @ts-expect-error - the old (name, pem, password) signature
      await expect(ipfs.key.import(nanoid(), toPkcs8Pem(key), 'password'))
        .to.eventually.be.rejectedWith(/does not take a password/)
    })

    it('should reject a key name that is already taken', async () => {
      const name = nanoid()
      const key = await generateKeyPair('Ed25519')
      await ipfs.key.import(name, privateKeyToProtobuf(key))

      await expect(ipfs.key.import(name, privateKeyToProtobuf(await generateKeyPair('Ed25519'))))
        .to.eventually.be.rejectedWith(/already exists/)
    })
  })
}
