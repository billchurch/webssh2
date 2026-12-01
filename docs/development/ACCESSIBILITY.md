# Accessibility (WCAG 2.2 AA)

[← Back to Documentation](../)

The browser client aims at WCAG 2.2 AA. This page is the guide for reviewing
and changing its UI: the checks to apply, the terminal-specific rules, the
tooling, and a manual checklist to run before merging a UI change.

The client is a SolidJS app in `client/client/src/`: one page
(`index.html`, built to `client.htm`) styled with Tailwind CSS, with its
components in `components/`. See [Client Architecture](../architecture/CLIENT.md).

## Core checks

1. **Landmarks and semantics**
   - Use semantic regions (`header`, `main`, `footer`), one `<h1>` and a
     logical heading order.
   - Put click handlers on native controls (`<button>`), not on `div` or
     `span`.
   - Provide a skip link to the terminal region.
2. **Roles and ARIA**
   - Prefer native semantics; add ARIA only when needed and valid for the
     element.
   - `aria-label`, `aria-labelledby` and `aria-describedby` must reference
     IDs that exist.
   - Never put `aria-hidden="true"` on a focusable or interactive element.
   - The status region (`#status`) has `role="status"` or
     `aria-live="polite"` and announces connection state and errors.
3. **Forms (login and prompts)**
   - Every input has a programmatic label (`<label for>` or
     `aria-labelledby`), not just a placeholder.
   - Required and invalid states are exposed programmatically.
   - Use `autocomplete` tokens (`username`, `current-password`).
   - Errors are announced (`role="alert"` or a live region) and focus moves
     to the error message.
4. **Keyboard and focus**
   - Every control works from the keyboard; no positive `tabindex`.
   - Focus is always visible (prefer `:focus-visible`); never remove
     outlines.
   - Dialogs trap focus while open, are labelled by a heading, and return
     focus to the invoker on close.
   - Document terminal shortcuts and keep them clear of screen-reader and
     system keys (see [Keyboard Capture](../client/KEYBOARD_CAPTURE.md)).
5. **Page load and dynamic updates**
   - Set `document.title` on major state changes (the terminal title already
     does this).
   - On load and on major transitions, move focus to the most relevant
     element (for example the first login field).
   - Announce connection, reconnection and error states through the status
     region.
6. **Media and icons**
   - Every `<img>` has a meaningful `alt`, or `alt=""` when decorative.
   - Decorative icons are `aria-hidden="true"`; meaningful icons are
     labelled.
7. **Tables** (if added): `<th>` with `scope` and a `<caption>`.
8. **Colour and motion**
   - Contrast: 4.5:1 for text, 3:1 for large text and UI components.
   - Never use colour alone to carry meaning.
   - Respect `prefers-reduced-motion` and avoid flashing; turning off the
     cursor blink is the terminal's main lever.
9. **Language and direction**: set `html[lang]`, and `dir` for RTL.

## Terminal (xterm.js)

- **Screen reader mode:** xterm.js has a `screenReaderMode` option. Test with
  VoiceOver or NVDA before offering it in Settings.
- **Terminal region:** the terminal container is focusable and named (for
  example `aria-label="Terminal"`). Avoid `role="application"`.
- **Live announcements:** never stream terminal output into a live region;
  it overwhelms assistive technology. Announce discrete events (connect,
  disconnect, errors) through `#status`.
- **Bell:** with `bellStyle: 'sound'`, provide a visual alternative.
- **Shortcuts:** document custom keybindings and give alternatives where they
  conflict with assistive technology or the browser.

## Patterns to flag in review

- `onclick` on `div`/`span`, or `role="button"` without keyboard handling
- `tabindex` greater than 0, `outline: none`, or `aria-hidden="true"` on a
  focusable element
- `<img>` without `alt`; SVGs with a `title` but no semantics
- `innerHTML`, `outerHTML` or `insertAdjacentHTML` with user content (the
  client lints these out; use `textContent` and the xterm.js APIs)
- dialogs without focus management or a label

## Tooling

The client's tests live in `client/tests/` and run with `node --test`
(`npm run test:client` from the root):

- `a11y-terminal.test.js`: JSDOM plus `jest-axe` over the page; fails on
  critical axe violations and checks the status live region
- `css-outline-guard.test.js`: guards against focus outlines being removed
- `modal-keyboard.test.js`: dialog keyboard behaviour
- `npm run lint:html --workspace client`: html-validate over the templates

For a live page, run the axe DevTools browser extension or Lighthouse's
accessibility audit against the dev server (`http://localhost:3000`, see
[Development Setup](./SETUP.md)). `@axe-core/cli` is not used: its
ChromeDriver dependency chain carries unpatched advisories.

## Manual checklist

Run these before merging a UI change.

- **Page structure**
  - `<html lang>` is set.
  - Landmarks are present, with one `<h1>` and logical headings.
  - A skip link to the terminal (nice to have).
- **Forms (login, prompts)**
  - Every input has a programmatic label.
  - Required fields are marked; errors show in the error dialog and are
    announced.
  - `autocomplete` is set where useful (`username`, `current-password`).
- **Dialogs (error, prompt, settings)**
  - Each has a clear heading; close buttons have `type="button"`.
  - Focus moves into the dialog on open and back to the invoker on close.
- **Keyboard and focus**
  - Every control works from the keyboard, in a logical tab order.
  - No positive `tabindex`; focus is visible (`:focus-visible`).
- **Live region**
  - `#status` has `role="status"` and announces connect, disconnect and
    errors.
- **Colour and motion**
  - Text contrast 4.5:1; large text and UI 3:1.
  - Reduced motion is respected.
- **Terminal**
  - The terminal container is focusable and named.
  - Terminal output is not streamed into live regions.

### Runbook

1. Start the server and the client dev server (see
   [Development Setup](./SETUP.md)).
2. `npm run lint:html --workspace client`
3. `npm run test:client`
4. Run axe DevTools or Lighthouse against `http://localhost:3000`.
