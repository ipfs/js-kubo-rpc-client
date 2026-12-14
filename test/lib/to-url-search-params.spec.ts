import { expect } from 'aegir/chai'
import { toUrlSearchParams } from '../../src/lib/to-url-search-params.ts'

describe('toUrlSearchParams', function () {
  it('keeps the options the node takes', function () {
    const params = toUrlSearchParams({ arg: 'a', recursive: true, count: 2, name: 'n' })

    expect(params.toString()).to.equal('recursive=true&count=2&name=n&arg=a')
  })

  it('leaves out callbacks', function () {
    const params = toUrlSearchParams({ arg: 'a', onError: (err: Error) => { throw err }, progress: () => {} })

    expect(params.toString()).to.equal('arg=a')
  })

  it('leaves out the request headers', function () {
    const params = toUrlSearchParams({ arg: 'a', headers: { authorization: 'Bearer YOLO' } })

    expect(params.toString()).to.equal('arg=a')
  })

  it('leaves out callbacks and headers passed as searchParams', function () {
    const params = toUrlSearchParams({ arg: 'a', searchParams: { onError: () => {}, headers: {}, quiet: true } })

    expect(params.toString()).to.equal('quiet=true&arg=a')
  })
})
