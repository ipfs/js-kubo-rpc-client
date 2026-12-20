import { expect } from 'aegir/chai'
import { toUrlSearchParams } from '../../src/lib/to-url-search-params.ts'

describe('toUrlSearchParams', () => {
  it('formats numeric timeout as ms', () => {
    expect(toUrlSearchParams({ timeout: 1000 }).get('timeout')).to.equal('1000ms')
    expect(toUrlSearchParams({ timeout: '10s' }).get('timeout')).to.equal('10s')
  })

  it('does not turn null, empty string, or boolean timeout into invalid ms strings', () => {
    expect(toUrlSearchParams({ timeout: null }).has('timeout')).to.equal(false)
    expect(toUrlSearchParams({ timeout: undefined }).has('timeout')).to.equal(false)
    expect(toUrlSearchParams({ timeout: '' }).get('timeout')).to.equal('')
    expect(toUrlSearchParams({ timeout: false }).get('timeout')).to.equal('false')
  })
})
