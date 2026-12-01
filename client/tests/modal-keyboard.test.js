/**
 * Modal.tsx: the dialog that closes on a backdrop click also closes on
 * Escape from its own keydown handler (SonarCloud S1082), and clicks inside
 * the content never close it.
 *
 * Source-level checks, like the other component tests here: the test
 * runner does not compile Solid JSX.
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const source = await readFile(
  new URL('../client/src/components/Modal.tsx', import.meta.url),
  'utf8'
)

/** The opening <dialog ...> tag of the Modal component. */
const dialogTag = /<dialog\b[^>]*>/.exec(source)?.[0] ?? ''

describe('Modal keyboard and click handling', () => {
  it('handles keydown on the dialog that handles clicks', () => {
    assert.match(dialogTag, /onClick=\{handleDialogClick\}/)
    assert.match(dialogTag, /onKeyDown=\{handleKeyDown\}/)
  })

  it('closes on Escape unless the terminal captures it', () => {
    assert.match(source, /e\.key === 'Escape' && props\.isOpen/)
    assert.match(source, /shouldCaptureKey\(e, keyboardCaptureSettings\)/)
  })

  it('no longer listens for keydown on the whole document', () => {
    assert.doesNotMatch(source, /document\.addEventListener\('keydown'/)
  })

  it('ignores clicks whose target is inside the content', () => {
    assert.match(source, /if \(e\.target !== e\.currentTarget\) \{\s*return/)
    assert.doesNotMatch(source, /stopPropagation/)
  })
})
