import { createSignal, createEffect, onCleanup } from 'solid-js'
import { Terminal } from '@xterm/xterm'
import type { ITerminalAddon } from '@xterm/xterm'
import type { XTermProps, TerminalRef, XTermEventHandlers } from '../types'
import { AddonManager } from '../utils/addon-manager'
import { EventManager } from '../utils/event-manager'

// Import default xterm.js styles conditionally
let stylesLoaded = false
const loadDefaultStyles = () => {
  if (!stylesLoaded) {
    stylesLoaded = true
    import('@xterm/xterm/css/xterm.css').catch((error: unknown) => {
      // Let the next terminal mount try again
      stylesLoaded = false
      console.error('Error loading xterm.js styles:', error)
    })
  }
}

// Fallback SearchAddon for when the global one is not available
class FallbackSearchAddon implements ITerminalAddon {
  activate(): void {
    /* no-op */
  }

  dispose(): void {
    /* no-op */
  }

  findNext() {
    return false
  }

  findPrevious() {
    return false
  }
}

// Typed view of optionally-present xterm addons exposed on the global scope
// (populated by the host bundle). Avoids `as any` member access.
const addonGlobals = globalThis as typeof globalThis & {
  SearchAddon?: new (...args: unknown[]) => ITerminalAddon
}

const EVENT_HANDLER_KEYS = [
  'onBell',
  'onBinary',
  'onCursorMove',
  'onData',
  'onKey',
  'onLineFeed',
  'onRender',
  'onResize',
  'onScroll',
  'onSelectionChange',
  'onTitleChange',
  'onWriteParsed'
] as const satisfies ReadonlyArray<keyof XTermEventHandlers>

// The event handlers the props define, leaving out undefined ones
function collectEventHandlers(props: XTermEventHandlers): XTermEventHandlers {
  return Object.fromEntries(
    EVENT_HANDLER_KEYS.flatMap((key) => {
      const handler = props[key]
      return handler === undefined ? [] : [[key, handler]]
    })
  ) as XTermEventHandlers
}

/**
 * A production-ready SolidJS wrapper for xterm.js
 *
 * Features:
 * - Proper memory management and cleanup
 * - Consolidated event handling (no memory leaks)
 * - Full addon support with type safety
 * - Imperative API via refs
 * - Optimized reactive patterns
 *
 * @example
 * ```tsx
 * <XTerm
 *   options={{ fontSize: 14, cursorBlink: true }}
 *   onData={(data) => sendToSSH(data)}
 *   onMount={(terminal, ref) => {
 *     ref.write('Welcome to XTerm!\n');
 *   }}
 *   addons={[FitAddon, SearchAddon]}
 * />
 * ```
 */
export function XTerm(props: XTermProps) {
  const [terminal, setTerminal] = createSignal<Terminal>()
  const [containerRef, setContainerRef] = createSignal<HTMLDivElement>()

  let addonManager: AddonManager | undefined
  let eventManager: EventManager | undefined
  let mountCleanup: (() => void) | undefined

  // Create terminal reference for imperative access
  const createTerminalRef = (term: Terminal): TerminalRef => ({
    get terminal() {
      return term
    },
    write: (data: string | Uint8Array) => term.write(data),
    writeln: (data: string) => term.writeln(data),
    clear: () => term.clear(),
    reset: () => term.reset(),
    focus: () => term.focus(),
    blur: () => term.blur(),
    scrollToTop: () => term.scrollToTop(),
    scrollToBottom: () => term.scrollToBottom(),
    scrollToLine: (line: number) => term.scrollToLine(line),
    select: (col: number, row: number, length: number) =>
      term.select(col, row, length),
    selectAll: () => term.selectAll(),
    selectLines: (start: number, end: number) => term.selectLines(start, end),
    clearSelection: () => term.clearSelection(),
    getSelection: () => term.getSelection(),
    hasSelection: () => term.hasSelection(),
    resize: (cols: number, rows: number) => term.resize(cols, rows),
    // Addon-specific methods (available only if addons are loaded)
    fit: () => {
      // Try to get FitAddon from our addon manager
      const addons = addonManager?.getAllAddons() ?? []
      const fitAddon = addons.find(
        (addon) =>
          addon.constructor.name === 'FitAddon' &&
          typeof (addon as unknown as Record<string, unknown>)['fit'] ===
            'function'
      )

      if (fitAddon) {
        const fit = (fitAddon as unknown as Record<string, () => void>)['fit']
        if (fit) {
          fit()
        }
      }
    },
    findNext: (term: string) => {
      const searchAddon = addonManager?.getAddon(
        addonGlobals.SearchAddon ?? FallbackSearchAddon
      )
      if (searchAddon && 'findNext' in searchAddon) {
        return (searchAddon as { findNext(term: string): boolean }).findNext(
          term
        )
      }
      return false
    },
    findPrevious: (term: string) => {
      const searchAddon = addonManager?.getAddon(
        addonGlobals.SearchAddon ?? FallbackSearchAddon
      )
      if (searchAddon && 'findPrevious' in searchAddon) {
        return (
          searchAddon as { findPrevious(term: string): boolean }
        ).findPrevious(term)
      }
      return false
    }
  })

  // Initialize terminal when container is ready
  createEffect(() => {
    const container = containerRef()
    if (!container) return

    // Load default styles if requested
    if (props.loadDefaultStyles !== false) {
      loadDefaultStyles()
    }

    // Create terminal instance
    const term = new Terminal(props.options)

    // Initialize managers
    addonManager = new AddonManager()
    eventManager = new EventManager()

    // Load addons before opening terminal
    if (props.addons && props.addons.length > 0) {
      addonManager.loadAddons(term, props.addons)
    }

    // Open terminal in container
    term.open(container)

    // Set up event listeners - filter out undefined handlers
    const eventHandlers = collectEventHandlers(props)
    eventManager.setupEventListeners(term, eventHandlers)

    // Create terminal reference
    const terminalRef = createTerminalRef(term)

    // Call mount callback
    if (props.onMount) {
      const cleanup = props.onMount(term, terminalRef)
      if (typeof cleanup === 'function') {
        mountCleanup = cleanup
      }
    }

    // Provide ref to parent if requested
    if (props.ref) {
      props.ref(terminalRef)
    }

    // Auto-focus if requested
    if (props.autoFocus === true) {
      // Use requestAnimationFrame to ensure terminal is fully initialized
      requestAnimationFrame(() => term.focus())
    }

    setTerminal(term)
  })

  // Update event handlers when props change
  createEffect((prevHandlers) => {
    const term = terminal()
    if (term == null || eventManager == null) return undefined

    const currentHandlers = collectEventHandlers(props)

    // Only update if handlers actually changed
    if (JSON.stringify(currentHandlers) !== JSON.stringify(prevHandlers)) {
      eventManager.updateEventHandlers(
        term,
        currentHandlers,
        prevHandlers as XTermEventHandlers
      )
    }

    return currentHandlers
  })

  // Cleanup on unmount
  onCleanup(() => {
    const term = terminal()

    // Call unmount callback
    if (props.onUnmount && term) {
      props.onUnmount(term)
    }

    // Call mount cleanup
    if (mountCleanup) {
      mountCleanup()
      mountCleanup = undefined
    }

    // Cleanup managers
    if (eventManager != null) {
      eventManager.dispose()
    }
    if (addonManager != null) {
      addonManager.dispose()
    }

    // Dispose terminal
    if (term) {
      term.dispose()
    }
  })

  return (
    <div
      ref={setContainerRef}
      class={
        props.class != null && props.class !== '' ? props.class : 'size-full'
      }
      style={props.style}
    />
  )
}
