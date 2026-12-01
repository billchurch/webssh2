/**
 * Modal.tsx: the dialog that handles backdrop clicks has its own keyboard
 * handler (SonarCloud S1082). Escape closes it through the dialog's `cancel`
 * event, which the browser fires whatever has focus, and always via
 * props.onClose so the dialog and isOpen agree. When the terminal captures
 * Escape, the keydown is cancelled, so no close request follows. Clicks
 * inside the content never close it.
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
  it('handles keydown and cancel on the dialog that handles clicks', () => {
    assert.match(dialogTag, /onClick=\{handleDialogClick\}/)
    assert.match(dialogTag, /onKeyDown=\{handleKeyDown\}/)
    assert.match(dialogTag, /onCancel=\{handleCancel\}/)
  })

  it('closes on a close request through props, never natively', () => {
    assert.match(
      source,
      /const handleCancel = \(e: Event\) => \{\s*e\.preventDefault\(\)\s*if \(props\.isOpen\) \{\s*props\.onClose\(\)/
    )
  })

  it('cancels the Escape keydown when the terminal captures it', () => {
    assert.match(
      source,
      /if \(shouldCaptureKey\(e, keyboardCaptureSettings\)\) \{\s*e\.preventDefault\(\)/
    )
  })

  it('no longer listens for keydown on the whole document', () => {
    assert.doesNotMatch(source, /document\.addEventListener\('keydown'/)
  })

  it('ignores clicks whose target is inside the content', () => {
    assert.match(source, /if \(e\.target !== e\.currentTarget\) \{\s*return/)
    assert.doesNotMatch(source, /stopPropagation/)
  })
})
