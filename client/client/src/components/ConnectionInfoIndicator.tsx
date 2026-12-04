import type { Component } from 'solid-js'
import { createSignal, onCleanup, Show } from 'solid-js'
import { connectionInfo } from '../stores/terminal'
import { connectionTagLabel } from '../utils/connection-info'
import type { ConnectionSecurityTag } from '../types/events.d'

const TAG_CLASSES: Record<ConnectionSecurityTag, string> = {
  'post-quantum': 'bg-green-700 text-white',
  cnsa1: 'bg-sky-700 text-white',
  classical: 'bg-neutral-600 text-neutral-100'
}

/**
 * ConnectionInfoIndicator - Status bar tag naming how the SSH session's key
 * exchange is classed (post-quantum, CNSA 1.0 or classical), with a
 * click-to-expand popover listing the negotiated kex, host key and cipher.
 *
 * Renders only after the server's opt-in 'connection-info' event (#679).
 */
export const ConnectionInfoIndicator: Component = () => {
  const [isPopoverOpen, setIsPopoverOpen] = createSignal(false)
  let containerRef: HTMLDivElement | undefined

  const handleClickOutside = (e: MouseEvent) => {
    if (
      containerRef !== undefined &&
      !containerRef.contains(e.target as Node)
    ) {
      setIsPopoverOpen(false)
    }
  }

  const handleEscape = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      setIsPopoverOpen(false)
    }
  }

  document.addEventListener('mousedown', handleClickOutside)
  document.addEventListener('keydown', handleEscape)
  onCleanup(() => {
    document.removeEventListener('mousedown', handleClickOutside)
    document.removeEventListener('keydown', handleEscape)
  })

  return (
    <Show when={connectionInfo()}>
      {(info) => (
        <div
          ref={containerRef}
          class="relative border-l border-neutral-200 px-[10px]"
          data-testid="connection-info"
        >
          <button
            type="button"
            class={`rounded-sm px-1.5 text-xs leading-4 ${TAG_CLASSES[info().tag]}`}
            onClick={() => setIsPopoverOpen(!isPopoverOpen())}
            aria-label={`Connection security: ${connectionTagLabel(info().tag)}`}
            aria-expanded={isPopoverOpen()}
            title={`Key exchange: ${info().kex}`}
          >
            {connectionTagLabel(info().tag)}
          </button>

          <Show when={isPopoverOpen()}>
            {/* Non-modal: a native <dialog open>, as in HostKeyStatusIndicator */}
            <dialog
              open
              class="absolute right-0 bottom-full left-auto z-200 mx-0 mt-0 mb-2 w-96 max-w-[90vw] rounded-lg border border-slate-600 bg-slate-900 p-3 text-sm text-slate-100 shadow-xl"
              aria-label="Connection details"
            >
              <div class="mb-2 text-xs font-semibold tracking-wide text-slate-400 uppercase">
                Negotiated algorithms
              </div>
              <dl class="space-y-1.5">
                <div class="flex justify-between gap-3">
                  <dt class="text-slate-500">Key exchange</dt>
                  <dd class="font-mono break-all text-slate-300">
                    {info().kex}
                  </dd>
                </div>
                <div class="flex justify-between gap-3">
                  <dt class="text-slate-500">Host key</dt>
                  <dd class="font-mono break-all text-slate-300">
                    {info().serverHostKey}
                  </dd>
                </div>
                <div class="flex justify-between gap-3">
                  <dt class="text-slate-500">Cipher</dt>
                  <dd class="font-mono break-all text-slate-300">
                    {info().cipher}
                  </dd>
                </div>
                <div class="flex justify-between gap-3">
                  <dt class="text-slate-500">Class</dt>
                  <dd class="text-slate-300">
                    {connectionTagLabel(info().tag)}
                  </dd>
                </div>
              </dl>
            </dialog>
          </Show>
        </div>
      )}
    </Show>
  )
}
