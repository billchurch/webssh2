/**
 * The toast slide animations run only when the user hasn't asked for
 * reduced motion (SonarCloud css:S9440, WCAG 2.3.3).
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const appCss = fs.readFileSync(path.join(here, '../client/src/app.css'), 'utf8')

// The body of the first `@media <query> { ... }` block, braces balanced
function mediaBlock(css, query) {
  const start = css.indexOf(`@media ${query}`)
  if (start === -1) return null
  const open = css.indexOf('{', start)
  let depth = 0
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++
    if (css[i] === '}') depth--
    if (depth === 0) return css.slice(open + 1, i)
  }
  return null
}

describe('app.css reduced motion', () => {
  const block = mediaBlock(appCss, '(prefers-reduced-motion: no-preference)')

  it('gates the slide animations on prefers-reduced-motion', () => {
    assert.notEqual(block, null)
    assert.match(block, /\.animate-slide-in\s*\{[^}]*animation:\s*slide-in/)
    assert.match(block, /\.animate-slide-out\s*\{[^}]*animation:\s*slide-out/)
  })

  it('declares no slide animation outside that block', () => {
    const outside = appCss.replace(block, '')
    assert.doesNotMatch(outside, /animation:\s*slide-(in|out)/)
  })
})
