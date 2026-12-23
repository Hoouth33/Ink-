import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Cuer } from 'cuer'
import { expect, it } from 'vitest'

// RainbowKit draws the WalletConnect QR code with cuer, which breaks with qr 0.6 and later. See "overrides" in package.json.
it('draws the WalletConnect QR code', () => {
  const uri = `wc:${'a'.repeat(64)}@2?relay-protocol=irn&symKey=${'b'.repeat(64)}`
  expect(renderToStaticMarkup(createElement(Cuer, { value: uri }))).toContain('<svg')
})
