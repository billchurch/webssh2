/**
 * The client uses native elements instead of ARIA roles (SonarCloud S6819,
 * S6845, S6847, S6848, S6811, S6853), keeping the same roles, names and
 * keyboard access:
 *
 * - dialogs are the Modal's native <dialog>, named by the content's heading;
 *   notices and errors are announced as alert dialogs
 * - file rows are <li> with a native <button>, so Tab, Enter and Space work
 *   without custom key handlers
 * - transfer progress is a native <progress>
 * - live status text is <output>; landmarks are <section> and <aside>
 *
 * Source-level checks, like the other component tests here: the test runner
 * does not compile Solid JSX.
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'

const componentsDir = new URL('../client/src/components/', import.meta.url)

async function tsxFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true })
  return entries
    .filter((e) => e.isFile() && e.name.endsWith('.tsx'))
    .map((e) => path.join(e.parentPath, e.name))
}

const read = (rel) => readFile(new URL(rel, componentsDir), 'utf8')

describe('native elements instead of ARIA roles', () => {
  it('no component sets a role that has a native element', async () => {
    const replaced = [
      'button',
      'complementary',
      'dialog',
      'document',
      'group',
      'list',
      'listitem',
      'progressbar',
      'region',
      'status'
    ]
    const pattern = new RegExp(`role=["'](${replaced.join('|')})["']`)
    for (const file of await tsxFiles(componentsDir)) {
      const source = await readFile(file, 'utf8')
      assert.doesNotMatch(source, pattern, file)
    }
  })

  it('Modal names its <dialog> and announces alerts as alertdialog', async () => {
    const source = await read('Modal.tsx')
    const dialogTag = /<dialog\b[^>]*>/.exec(source)?.[0] ?? ''
    assert.match(
      dialogTag,
      /role=\{props\.alert === true \? 'alertdialog' : undefined\}/
    )
    assert.match(dialogTag, /aria-modal="true"/)
    assert.match(dialogTag, /aria-labelledby=\{props\.labelledBy\}/)
    assert.match(dialogTag, /aria-describedby=\{props\.describedBy\}/)
  })

  it('error and notice prompts are alert dialogs named by their heading', async () => {
    const modal = await read('Modal.tsx')
    assert.match(
      modal,
      /alert\s+labelledBy="error-modal-title"\s+describedBy="error-modal-message"/
    )
    assert.match(modal, /labelledBy="prompt-modal-title"/)

    const prompt = await read('prompts/UniversalPrompt.tsx')
    assert.match(prompt, /alert=\{props\.prompt\.type === 'notice'\}/)
    assert.match(prompt, /labelledBy="prompt-title"/)
    assert.match(prompt, /describedBy: 'prompt-message'/)

    const fileInfo = await read('sftp/FileInfoModal.tsx')
    assert.match(fileInfo, /labelledBy="file-info-title"/)
    assert.match(fileInfo, /describedBy="file-info-description"/)
  })

  it('the host key popover is a named, non-modal native dialog', async () => {
    const source = await read('HostKeyStatusIndicator.tsx')
    assert.match(source, /<dialog\s+open\b[^>]*aria-label="Host key details"/)
  })

  it('file rows are list items holding a native button with the same name', async () => {
    const source = await read('sftp/FileEntry.tsx')
    assert.match(source, /<li\b[^>]*aria-label=\{entryLabel\(\)\}/)
    assert.match(
      source,
      /<button\s+type="button"[^>]*onClick=\{\(\) => props\.onClick\?\.\(\)\}\s+aria-label=\{entryLabel\(\)\}/
    )
    assert.match(source, /aria-label="Go to parent directory"/)
    // Only directories are announced as folders; symlinks and other entries
    // stay "File:" as before the change to native elements
    assert.match(
      source,
      /if \(props\.entry\.type === 'directory'\) \{\s*return `Folder: \$\{displayName\(\)\}`/
    )
    assert.doesNotMatch(source, /tabIndex|onKeyDown|aria-selected/)
  })

  it('the path bar is a native button', async () => {
    const source = await read('sftp/SftpToolbar.tsx')
    assert.match(
      source,
      /<button\s+type="button"[^>]*onClick=\{startEditingPath\}[^>]*aria-label=\{`Current path:/
    )
    assert.match(source, /<fieldset\b[^>]*aria-label="Create new folder"/)
    assert.match(
      source,
      /<label\s+for="new-folder-name"[^>]*>\s*<span>New folder:<\/span>\s*<input/
    )
  })

  it('transfers are a named section with a list, items and a native progress', async () => {
    const list = await read('sftp/TransferList.tsx')
    assert.match(list, /<section\b[^>]*aria-label="File transfers"/)
    assert.match(list, /<ul\b[^>]*aria-labelledby="transfers-label"/)
    assert.match(list, /<output\b[^>]*>\s*No active transfers/)

    const item = await read('sftp/TransferProgress.tsx')
    assert.match(item, /<li\b/)
    assert.match(
      item,
      /<progress\b[^>]*value=\{props\.transfer\.percentComplete\}\s+max=\{100\}/
    )
    // The styled bar is visual only
    assert.match(item, /aria-hidden="true"\s*>\s*<div\s+class=\{`h-full/)
  })

  it('landmarks are native <section> and <aside>', async () => {
    assert.match(
      await read('prompts/ToastContainer.tsx'),
      /<section\b[^>]*aria-label="Notifications"/
    )
    assert.match(
      await read('SpecialKeysPanel.tsx'),
      /<aside\b[^>]*aria-label="Special Keys Panel"/
    )
  })

  it('search keys are handled on the input and buttons, not a container', async () => {
    const source = await read('TerminalSearch.tsx')
    assert.match(source, /onKeyDown=\{handleInputKeyDown\}/)
    const buttons = source.match(/<button\b[^>]*>/g) ?? []
    assert.ok(buttons.length > 0)
    for (const tag of buttons) {
      assert.match(tag, /onKeyDown=\{handleControlKeyDown\}/)
    }
    assert.doesNotMatch(source, /<div\b[^>]*onKeyDown/)
  })
})
