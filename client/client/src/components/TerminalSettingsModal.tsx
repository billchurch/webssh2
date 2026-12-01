import type { Component } from 'solid-js'
import { createSignal, createEffect, Show, For } from 'solid-js'
import { Modal } from './Modal'
import {
  ChevronDown,
  ChevronUp,
  ShieldCheck,
  Trash2,
  Download,
  Upload,
  Plus,
  AlertTriangle
} from 'lucide-solid'
import type { ITerminalOptions, ITheme } from '@xterm/xterm'
import { getStoredSettings, saveTerminalSettings } from '../utils/settings.js'
import { defaultSettings } from '../utils/index.js'
import { playPromptSound } from '../utils/prompt-sounds.js'
import { getAvailableThemes, validateThemeJson } from '../utils/themes.js'
import type {
  TerminalSettings,
  KeyboardCaptureSettings,
  PromptSoundSettings,
  ClientThemingConfig,
  ClientThemingEnabled
} from '../types/config.d'
import { hostKeyVerifyConfig } from '../stores/terminal'
import { config as clientConfig } from '../stores/config.js'
import * as hostKeyStore from '../services/host-key-store'
import type {
  ConflictFingerprints,
  ImportPlan
} from '../services/host-key-store'

interface TerminalSettingsModalProps {
  isOpen: boolean
  onClose: () => void
  onSave: (
    settings: Partial<ITerminalOptions> & Partial<TerminalSettings>
  ) => void
}

interface PendingImport {
  plan: ImportPlan
  /** SHA-256 fingerprints per conflict, in plan.conflicts order */
  fingerprints: ConflictFingerprints[] | null
  fingerprintError: boolean
}

/**
 * Replace stays unavailable until the old and new fingerprint of every
 * conflict is on screen, so a pinned key is never replaced unseen.
 */
const canReplace = (pending: PendingImport | null): boolean =>
  pending !== null &&
  pending.fingerprints !== null &&
  pending.fingerprints.length === pending.plan.conflicts.length

interface TerminalSettingsForm {
  fontSize: number
  fontFamily: string
  cursorBlink: boolean
  scrollback: number
  tabStopWidth: number
  bellStyle: 'sound' | 'none'
  clipboardAutoSelectToCopy: boolean
  clipboardEnableMiddleClickPaste: boolean
  clipboardEnableKeyboardShortcuts: boolean
  keyboardCapture: KeyboardCaptureSettings
  shiftEnterNewline: boolean
  promptSounds: PromptSoundSettings
  themeName: string
  customThemeJson: string
  customTheme: ITheme | null
}

const themingFromConfig = (): ClientThemingConfig | undefined =>
  clientConfig().theming

const isThemingEnabled = (
  cfg: ClientThemingConfig | undefined
): cfg is ClientThemingEnabled => cfg !== undefined && cfg.enabled === true

const themeOptionTitle = (license?: string, source?: string): string => {
  if (license !== undefined && source !== undefined) {
    return `${license} — ${source}`
  }
  if (license !== undefined) {
    return license
  }
  if (source !== undefined) {
    return source
  }
  return ''
}

export const TerminalSettingsModal: Component<TerminalSettingsModalProps> = (
  props
) => {
  const [settings, setSettings] = createSignal<TerminalSettingsForm>({
    fontSize: defaultSettings.fontSize,
    fontFamily: defaultSettings.fontFamily,
    cursorBlink: defaultSettings.cursorBlink,
    scrollback: defaultSettings.scrollback,
    tabStopWidth: defaultSettings.tabStopWidth,
    bellStyle: 'none',
    clipboardAutoSelectToCopy: defaultSettings.clipboardAutoSelectToCopy,
    clipboardEnableMiddleClickPaste:
      defaultSettings.clipboardEnableMiddleClickPaste,
    clipboardEnableKeyboardShortcuts:
      defaultSettings.clipboardEnableKeyboardShortcuts,
    keyboardCapture: defaultSettings.keyboardCapture,
    shiftEnterNewline: defaultSettings.shiftEnterNewline,
    promptSounds: defaultSettings.promptSounds,
    themeName: defaultSettings.themeName ?? 'Default',
    customThemeJson: '',
    customTheme: defaultSettings.customTheme ?? null
  })

  const [clipboardExpanded, setClipboardExpanded] = createSignal(false)
  const [keyboardExpanded, setKeyboardExpanded] = createSignal(false)
  const [soundsExpanded, setSoundsExpanded] = createSignal(false)
  const [hostKeysExpanded, setHostKeysExpanded] = createSignal(false)
  const [themeExpanded, setThemeExpanded] = createSignal(false)
  const [themeJsonError, setThemeJsonError] = createSignal<string | null>(null)

  // Host key management state
  const [storedKeys, setStoredKeys] = createSignal<
    [string, Record<string, { key: string; addedAt: string }>][]
  >([])
  const [hostKeyFingerprints, setHostKeyFingerprints] = createSignal<
    Record<string, Record<string, string>>
  >({})
  const [addKeyHost, setAddKeyHost] = createSignal('')
  const [addKeyPort, setAddKeyPort] = createSignal('22')
  const [addKeyPublicKey, setAddKeyPublicKey] = createSignal('')
  const [addKeyError, setAddKeyError] = createSignal<string | null>(null)
  const [importError, setImportError] = createSignal<string | null>(null)
  const [importStatus, setImportStatus] = createSignal<string | null>(null)
  const [pendingImport, setPendingImport] = createSignal<PendingImport | null>(
    null
  )
  let importFileInput: HTMLInputElement | undefined
  let skipConflictsButton: HTMLButtonElement | undefined

  /**
   * Refresh fingerprint cache for all stored host keys. Fire-and-forget for
   * event handlers and effects: a failure is logged and the previous
   * fingerprints stay on screen.
   */
  function refreshFingerprints(): void {
    loadFingerprints().catch((error: unknown) => {
      console.error('Error refreshing host key fingerprints:', error)
    })
  }

  async function loadFingerprints(): Promise<void> {
    const allKeys = hostKeyStore.getAll()
    setStoredKeys(Object.entries(allKeys))
    const fingerprints: Record<string, Record<string, string>> = {}

    // Build a flat list of promises to avoid await-in-loop
    const tasks: Array<{
      hostPort: string
      algo: string
      promise: Promise<string>
    }> = []

    for (const [hostPort, algorithms] of Object.entries(allKeys)) {
      fingerprints[hostPort] = {}
      for (const [algo, entry] of Object.entries(algorithms)) {
        tasks.push({
          hostPort,
          algo,
          promise: hostKeyStore
            .computeFingerprint(entry.key)
            .catch(() => '(error computing fingerprint)')
        })
      }
    }

    const results = await Promise.all(tasks.map((t) => t.promise))
    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i]
      const result = results[i]
      if (task && result !== undefined) {
        fingerprints[task.hostPort]![task.algo] = result
      }
    }

    setHostKeyFingerprints(fingerprints)
  }

  /**
   * Write an import plan to the store and report the counts.
   */
  function finishImport(plan: ImportPlan, replaceConflicts: boolean) {
    setPendingImport(null)
    const summary = hostKeyStore.applyImport(plan, { replaceConflicts })
    const unchanged =
      plan.unchanged > 0 ? ` (${plan.unchanged} already trusted)` : ''
    setImportStatus(
      `Import complete: ${summary.added} added, ${summary.skipped} skipped, ${summary.replaced} replaced${unchanged}`
    )
    refreshFingerprints()
  }

  /**
   * Compare an import file with the store. Import at once when no pinned key
   * would change; otherwise ask the user how to handle the conflicts.
   */
  function startImport(json: string) {
    setImportError(null)
    setImportStatus(null)
    setPendingImport(null)
    const preview = hostKeyStore.previewImport(json)
    if (!preview.success) {
      setImportError(preview.error)
      return
    }
    const { plan } = preview
    if (plan.conflicts.length === 0) {
      finishImport(plan, false)
      return
    }
    setPendingImport({ plan, fingerprints: null, fingerprintError: false })
    requestAnimationFrame(() => skipConflictsButton?.focus())
    hostKeyStore
      .fingerprintConflicts(plan.conflicts)
      .then((fingerprints) => {
        // Ignore results for a plan the user has already dismissed
        if (pendingImport()?.plan === plan) {
          setPendingImport({ plan, fingerprints, fingerprintError: false })
        }
      })
      .catch(() => {
        if (pendingImport()?.plan === plan) {
          setPendingImport({ plan, fingerprints: null, fingerprintError: true })
        }
      })
  }

  /**
   * Replace the listed conflicts, but only once their fingerprints are shown.
   */
  function confirmReplace() {
    const pending = pendingImport()
    if (pending === null || !canReplace(pending)) return
    finishImport(pending.plan, true)
  }

  // Refresh host key fingerprints when section is expanded
  createEffect(() => {
    if (hostKeysExpanded()) {
      refreshFingerprints()
    }
  })

  // Load current settings when modal opens
  createEffect(() => {
    if (props.isOpen) {
      const stored = getStoredSettings() as Partial<TerminalSettings>
      const theming = themingFromConfig()
      const fallbackName = isThemingEnabled(theming)
        ? theming.defaultTheme
        : 'Default'
      const resolvedThemeName =
        stored.themeName !== undefined && stored.themeName !== ''
          ? stored.themeName
          : fallbackName
      const resolvedCustomTheme =
        stored.customTheme === undefined ? null : stored.customTheme
      const resolvedCustomJson =
        resolvedThemeName === 'custom' && resolvedCustomTheme !== null
          ? JSON.stringify(resolvedCustomTheme, null, 2)
          : ''
      setThemeJsonError(null)
      setPendingImport(null)
      setImportError(null)
      setImportStatus(null)
      setSettings({
        fontSize:
          stored.fontSize != null &&
          stored.fontSize !== 0 &&
          !Number.isNaN(stored.fontSize)
            ? stored.fontSize
            : defaultSettings.fontSize,
        fontFamily:
          stored.fontFamily != null && stored.fontFamily !== ''
            ? stored.fontFamily
            : defaultSettings.fontFamily,
        cursorBlink: stored.cursorBlink ?? defaultSettings.cursorBlink,
        scrollback:
          stored.scrollback != null &&
          stored.scrollback !== 0 &&
          !Number.isNaN(stored.scrollback)
            ? stored.scrollback
            : defaultSettings.scrollback,
        tabStopWidth:
          stored.tabStopWidth != null &&
          stored.tabStopWidth !== 0 &&
          !Number.isNaN(stored.tabStopWidth)
            ? stored.tabStopWidth
            : defaultSettings.tabStopWidth,
        bellStyle: (stored.bellStyle as 'sound' | 'none') || 'none',
        clipboardAutoSelectToCopy:
          stored.clipboardAutoSelectToCopy ??
          defaultSettings.clipboardAutoSelectToCopy,
        clipboardEnableMiddleClickPaste:
          stored.clipboardEnableMiddleClickPaste ??
          defaultSettings.clipboardEnableMiddleClickPaste,
        clipboardEnableKeyboardShortcuts:
          stored.clipboardEnableKeyboardShortcuts ??
          defaultSettings.clipboardEnableKeyboardShortcuts,
        keyboardCapture:
          stored.keyboardCapture || defaultSettings.keyboardCapture,
        shiftEnterNewline:
          stored.shiftEnterNewline ?? clientConfig().terminal.shiftEnterNewline,
        promptSounds: stored.promptSounds
          ? {
              enabled:
                stored.promptSounds.enabled ??
                defaultSettings.promptSounds.enabled,
              severities: {
                info:
                  stored.promptSounds.severities?.info ??
                  defaultSettings.promptSounds.severities.info,
                warning:
                  stored.promptSounds.severities?.warning ??
                  defaultSettings.promptSounds.severities.warning,
                error:
                  stored.promptSounds.severities?.error ??
                  defaultSettings.promptSounds.severities.error,
                success:
                  stored.promptSounds.severities?.success ??
                  defaultSettings.promptSounds.severities.success
              }
            }
          : defaultSettings.promptSounds,
        themeName: resolvedThemeName,
        customThemeJson: resolvedCustomJson,
        customTheme: resolvedCustomTheme
      })
    }
  })

  const updateSetting = <K extends keyof TerminalSettingsForm>(
    key: K,
    value: TerminalSettingsForm[K]
  ) => {
    setSettings((prev) => ({ ...prev, [key]: value }))
  }

  const handleSubmit = (e: Event) => {
    e.preventDefault()
    const currentSettings = settings()

    // Convert to ITerminalOptions format
    const terminalOptions: Partial<ITerminalOptions> = {
      fontSize: currentSettings.fontSize,
      fontFamily: currentSettings.fontFamily,
      cursorBlink: currentSettings.cursorBlink,
      scrollback: currentSettings.scrollback,
      tabStopWidth: currentSettings.tabStopWidth
    }

    // Theme: if user picked "custom" but we have no validated theme,
    // fall back to Default to avoid persisting a broken state.
    const submittedThemeName =
      currentSettings.themeName === 'custom' &&
      currentSettings.customTheme === null
        ? 'Default'
        : currentSettings.themeName
    const submittedCustomTheme =
      submittedThemeName === 'custom' ? currentSettings.customTheme : null

    // Save settings
    const persisted = {
      ...currentSettings,
      themeName: submittedThemeName,
      customTheme: submittedCustomTheme
    }
    // customThemeJson is UI-only state, drop before persisting.
    const { customThemeJson: _customThemeJson, ...persistable } = persisted
    saveTerminalSettings(persistable as unknown as Record<string, unknown>)

    // Apply to terminal - pass ALL settings including clipboard, keyboard capture, and prompt sounds
    props.onSave({
      ...terminalOptions,
      clipboardAutoSelectToCopy: currentSettings.clipboardAutoSelectToCopy,
      clipboardEnableMiddleClickPaste:
        currentSettings.clipboardEnableMiddleClickPaste,
      clipboardEnableKeyboardShortcuts:
        currentSettings.clipboardEnableKeyboardShortcuts,
      keyboardCapture: currentSettings.keyboardCapture,
      shiftEnterNewline: currentSettings.shiftEnterNewline,
      promptSounds: currentSettings.promptSounds,
      themeName: submittedThemeName,
      customTheme: submittedCustomTheme
    } as Partial<ITerminalOptions> & Partial<TerminalSettings>)
    props.onClose()
  }

  const handleCancel = () => {
    props.onClose()
  }

  return (
    <Modal
      isOpen={props.isOpen}
      onClose={props.onClose}
      showCloseButton={false}
      closeOnBackdropClick={false}
    >
      <div class="relative w-80 rounded-md border border-neutral-300 bg-white p-6 text-slate-800 shadow-md sm:w-xl">
        <h2 class="mb-4 text-lg font-semibold text-slate-900">
          Terminal Settings
        </h2>
        <form onSubmit={handleSubmit} class="space-y-4">
          <fieldset class="grid grid-cols-1 items-center gap-x-4 gap-y-3 sm:grid-cols-[auto_1fr]">
            <legend class="sr-only">Terminal Options</legend>

            {/* Font Size */}
            <label class="contents">
              <span class="pr-3 text-sm font-medium whitespace-nowrap text-slate-700 sm:text-right">
                Font Size
              </span>
              <input
                type="number"
                name="fontSize"
                min="8"
                max="72"
                required
                class="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                value={settings().fontSize}
                onInput={(e) =>
                  updateSetting(
                    'fontSize',
                    Number.parseInt(e.currentTarget.value, 10) ||
                      defaultSettings.fontSize
                  )
                }
              />
            </label>

            {/* Font Family */}
            <label class="contents">
              <span class="pr-3 text-sm font-medium whitespace-nowrap text-slate-700 sm:text-right">
                Font Family
              </span>
              <input
                type="text"
                name="fontFamily"
                required
                class="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                value={settings().fontFamily}
                onInput={(e) =>
                  updateSetting('fontFamily', e.currentTarget.value)
                }
              />
            </label>

            {/* Cursor Blink */}
            <label class="contents">
              <span class="pr-3 text-sm font-medium whitespace-nowrap text-slate-700 sm:text-right">
                Cursor Blink
              </span>
              <select
                name="cursorBlink"
                class="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                value={settings().cursorBlink ? 'true' : 'false'}
                onChange={(e) =>
                  updateSetting('cursorBlink', e.currentTarget.value === 'true')
                }
              >
                <option value="true">On</option>
                <option value="false">Off</option>
              </select>
            </label>

            {/* Scrollback */}
            <label class="contents">
              <span class="pr-3 text-sm font-medium whitespace-nowrap text-slate-700 sm:text-right">
                Scrollback
              </span>
              <input
                type="number"
                name="scrollback"
                min="1"
                max="200000"
                required
                class="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                value={settings().scrollback}
                onInput={(e) =>
                  updateSetting(
                    'scrollback',
                    Number.parseInt(e.currentTarget.value, 10) ||
                      defaultSettings.scrollback
                  )
                }
              />
            </label>

            {/* Tab Stop Width */}
            <label class="contents">
              <span class="pr-3 text-sm font-medium whitespace-nowrap text-slate-700 sm:text-right">
                Tab Stop Width
              </span>
              <input
                type="number"
                name="tabStopWidth"
                min="1"
                max="100"
                required
                class="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                value={settings().tabStopWidth}
                onInput={(e) =>
                  updateSetting(
                    'tabStopWidth',
                    Number.parseInt(e.currentTarget.value, 10) ||
                      defaultSettings.tabStopWidth
                  )
                }
              />
            </label>

            {/* Bell Style */}
            <label class="contents">
              <span class="pr-3 text-sm font-medium whitespace-nowrap text-slate-700 sm:text-right">
                Bell Style
              </span>
              <select
                name="bellStyle"
                class="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                value={settings().bellStyle}
                onChange={(e) =>
                  updateSetting(
                    'bellStyle',
                    e.currentTarget.value as 'sound' | 'none'
                  )
                }
              >
                <option value="sound">Sound</option>
                <option value="none">None</option>
              </select>
            </label>

            {/* Terminal Theme Section - gated on server theming.enabled */}
            <Show when={clientConfig().theming?.enabled === true}>
              <div class="col-span-full mt-4 mb-2 border-t pt-2">
                <button
                  type="button"
                  class="flex w-full items-center justify-between text-sm font-semibold text-slate-900 hover:text-slate-700 focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:outline-hidden"
                  onClick={() => setThemeExpanded(!themeExpanded())}
                  aria-expanded={themeExpanded()}
                >
                  <span>Terminal Theme</span>
                  {themeExpanded() ? (
                    <ChevronUp class="size-4" />
                  ) : (
                    <ChevronDown class="size-4" />
                  )}
                </button>
                <Show when={themeExpanded()}>
                  <p class="mt-1 text-xs text-slate-600">
                    Choose a built-in palette. Changes apply on Save.
                  </p>
                </Show>
              </div>

              <Show when={themeExpanded()}>
                {/* Theme Picker */}
                <label class="contents">
                  <span class="pr-3 text-sm font-medium whitespace-nowrap text-slate-700 sm:text-right">
                    Theme
                  </span>
                  <select
                    name="themeName"
                    class="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                    value={settings().themeName}
                    onChange={(e) => {
                      // Local state only — never live-apply.
                      updateSetting('themeName', e.currentTarget.value)
                    }}
                  >
                    <For
                      each={
                        isThemingEnabled(themingFromConfig())
                          ? getAvailableThemes(
                              themingFromConfig() as ClientThemingConfig
                            )
                          : []
                      }
                    >
                      {(t) => (
                        <option
                          value={t.name}
                          title={themeOptionTitle(t.license, t.source)}
                        >
                          {t.name}
                        </option>
                      )}
                    </For>
                    <Show
                      when={
                        isThemingEnabled(themingFromConfig()) &&
                        (themingFromConfig() as ClientThemingEnabled)
                          .allowCustom === true
                      }
                    >
                      <option value="custom">Custom…</option>
                    </Show>
                  </select>
                </label>

                {/* Custom theme JSON — only when allowCustom and picker is custom */}
                <Show
                  when={
                    isThemingEnabled(themingFromConfig()) &&
                    (themingFromConfig() as ClientThemingEnabled)
                      .allowCustom === true &&
                    settings().themeName === 'custom'
                  }
                >
                  <label class="contents">
                    <span class="pr-3 text-sm font-medium whitespace-nowrap text-slate-700 sm:text-right">
                      Custom JSON
                    </span>
                    <div class="flex flex-col gap-1">
                      <textarea
                        name="customThemeJson"
                        rows={6}
                        placeholder='{"background":"#1a1b26","foreground":"#c0caf5"}'
                        class="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                        value={settings().customThemeJson}
                        onInput={(e) => {
                          // Local state only — never live-apply.
                          const text = e.currentTarget.value
                          updateSetting('customThemeJson', text)
                          if (text.trim() === '') {
                            setThemeJsonError(null)
                            updateSetting('customTheme', null)
                            return
                          }
                          const result = validateThemeJson(text)
                          if (result.ok) {
                            setThemeJsonError(null)
                            updateSetting('customTheme', result.value)
                          } else {
                            setThemeJsonError(result.error)
                            updateSetting('customTheme', null)
                          }
                        }}
                      />
                      <Show when={themeJsonError() !== null}>
                        <p class="text-xs text-red-600">{themeJsonError()}</p>
                      </Show>
                    </div>
                  </label>
                </Show>
              </Show>
            </Show>

            {/* Clipboard Settings Section Header */}
            <div class="col-span-full mt-4 mb-2 border-t pt-2">
              <button
                type="button"
                class="flex w-full items-center justify-between text-sm font-semibold text-slate-900 hover:text-slate-700 focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:outline-hidden"
                onClick={() => setClipboardExpanded(!clipboardExpanded())}
                aria-expanded={clipboardExpanded()}
              >
                <span>Clipboard Settings</span>
                {clipboardExpanded() ? (
                  <ChevronUp class="size-4" />
                ) : (
                  <ChevronDown class="size-4" />
                )}
              </button>
            </div>

            <Show when={clipboardExpanded()}>
              {/* Auto-copy Selection */}
              <label class="contents">
                <span class="pr-3 text-sm font-medium whitespace-nowrap text-slate-700 sm:text-right">
                  Auto-copy Selection
                </span>
                <select
                  name="clipboardAutoSelectToCopy"
                  class="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                  value={
                    settings().clipboardAutoSelectToCopy ? 'true' : 'false'
                  }
                  onChange={(e) =>
                    updateSetting(
                      'clipboardAutoSelectToCopy',
                      e.currentTarget.value === 'true'
                    )
                  }
                >
                  <option value="true">Enabled (selection to clipboard)</option>
                  <option value="false">Disabled</option>
                </select>
              </label>

              {/* Middle-click Paste */}
              <label class="contents">
                <span class="pr-3 text-sm font-medium whitespace-nowrap text-slate-700 sm:text-right">
                  Middle-click Paste
                </span>
                <select
                  name="clipboardEnableMiddleClickPaste"
                  class="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                  value={
                    settings().clipboardEnableMiddleClickPaste
                      ? 'true'
                      : 'false'
                  }
                  onChange={(e) =>
                    updateSetting(
                      'clipboardEnableMiddleClickPaste',
                      e.currentTarget.value === 'true'
                    )
                  }
                >
                  <option value="true">Enabled</option>
                  <option value="false">Disabled</option>
                </select>
              </label>

              {/* Keyboard Shortcuts */}
              <label class="contents">
                <span class="pr-3 text-sm font-medium whitespace-nowrap text-slate-700 sm:text-right">
                  Keyboard Shortcuts
                </span>
                <select
                  name="clipboardEnableKeyboardShortcuts"
                  class="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                  value={
                    settings().clipboardEnableKeyboardShortcuts
                      ? 'true'
                      : 'false'
                  }
                  onChange={(e) =>
                    updateSetting(
                      'clipboardEnableKeyboardShortcuts',
                      e.currentTarget.value === 'true'
                    )
                  }
                  title="Ctrl+Shift+C/V (or Cmd+Shift+C/V on Mac)"
                >
                  <option value="true">Enabled (Ctrl+Shift+C/V)</option>
                  <option value="false">Disabled</option>
                </select>
              </label>
            </Show>

            {/* Keyboard Capture Settings Section Header */}
            <div class="col-span-full mt-4 mb-2 border-t pt-2">
              <button
                type="button"
                class="flex w-full items-center justify-between text-sm font-semibold text-slate-900 hover:text-slate-700 focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:outline-hidden"
                onClick={() => setKeyboardExpanded(!keyboardExpanded())}
                aria-expanded={keyboardExpanded()}
              >
                <span>Keyboard Capture Settings</span>
                {keyboardExpanded() ? (
                  <ChevronUp class="size-4" />
                ) : (
                  <ChevronDown class="size-4" />
                )}
              </button>
              <Show when={keyboardExpanded()}>
                <p class="mt-1 text-xs text-slate-600">
                  Control which keys are sent to the terminal instead of being
                  handled by the UI
                </p>
              </Show>
            </div>

            <Show when={keyboardExpanded()}>
              {/* Capture Escape */}
              <label class="contents">
                <span class="pr-3 text-sm font-medium whitespace-nowrap text-slate-700 sm:text-right">
                  Capture Escape
                </span>
                <select
                  name="keyboardCaptureEscape"
                  class="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                  value={
                    settings().keyboardCapture.captureEscape ? 'true' : 'false'
                  }
                  onChange={(e) =>
                    updateSetting('keyboardCapture', {
                      ...settings().keyboardCapture,
                      captureEscape: e.currentTarget.value === 'true'
                    })
                  }
                  title="Prevent Escape from closing modals/search, send to terminal instead"
                >
                  <option value="true">Enabled (fixes vi Escape issue)</option>
                  <option value="false">Disabled (default)</option>
                </select>
              </label>

              {/* Shift+Enter newline (billchurch/webssh2#497) */}
              <label class="contents">
                <span class="pr-3 text-sm font-medium whitespace-nowrap text-slate-700 sm:text-right">
                  Shift+Enter Newline
                </span>
                <select
                  name="shiftEnterNewline"
                  class="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                  value={settings().shiftEnterNewline ? 'true' : 'false'}
                  onChange={(e) =>
                    updateSetting(
                      'shiftEnterNewline',
                      e.currentTarget.value === 'true'
                    )
                  }
                  title="Send ESC+CR instead of CR for Shift+Enter (inserts a newline in Claude Code and similar TUIs)"
                >
                  <option value="true">Enabled (sends ESC+CR)</option>
                  <option value="false">Disabled (sends CR)</option>
                </select>
              </label>

              {/* Capture Ctrl+B */}
              <label class="contents">
                <span class="pr-3 text-sm font-medium whitespace-nowrap text-slate-700 sm:text-right">
                  Capture Ctrl+B
                </span>
                <select
                  name="keyboardCaptureCtrlB"
                  class="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                  value={
                    settings().keyboardCapture.captureCtrlB ? 'true' : 'false'
                  }
                  onChange={(e) =>
                    updateSetting('keyboardCapture', {
                      ...settings().keyboardCapture,
                      captureCtrlB: e.currentTarget.value === 'true'
                    })
                  }
                  title="Prevent Ctrl+B from opening browser bookmarks, send to terminal instead"
                >
                  <option value="true">Enabled (for tmux)</option>
                  <option value="false">Disabled (default)</option>
                </select>
              </label>

              {/* Custom Capture Keys */}
              <label class="contents">
                <span class="pr-3 text-sm font-medium whitespace-nowrap text-slate-700 sm:text-right">
                  Custom Keys
                </span>
                <input
                  type="text"
                  name="keyboardCaptureCustomKeys"
                  placeholder="e.g., F11, Ctrl+T, Alt+D"
                  class="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                  value={settings().keyboardCapture.customCaptureKeys.join(
                    ', '
                  )}
                  onInput={(e) => {
                    const value = e.currentTarget.value
                    const keys = value
                      .split(',')
                      .map((k) => k.trim())
                      .filter((k) => k.length > 0)
                    updateSetting('keyboardCapture', {
                      ...settings().keyboardCapture,
                      customCaptureKeys: keys
                    })
                  }}
                  title="Comma-separated list of keys to capture (e.g., F11, Ctrl+T, Alt+D)"
                />
              </label>
            </Show>

            {/* Prompt Sounds Settings Section Header */}
            <div class="col-span-full mt-4 mb-2 border-t pt-2">
              <button
                type="button"
                class="flex w-full items-center justify-between text-sm font-semibold text-slate-900 hover:text-slate-700 focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:outline-hidden"
                onClick={() => setSoundsExpanded(!soundsExpanded())}
                aria-expanded={soundsExpanded()}
              >
                <span>Prompt Sounds</span>
                {soundsExpanded() ? (
                  <ChevronUp class="size-4" />
                ) : (
                  <ChevronDown class="size-4" />
                )}
              </button>
              <Show when={soundsExpanded()}>
                <p class="mt-1 text-xs text-slate-600">
                  Configure audio notifications for server prompts
                </p>
              </Show>
            </div>

            <Show when={soundsExpanded()}>
              {/* Enable Sounds */}
              <label class="contents">
                <span class="pr-3 text-sm font-medium whitespace-nowrap text-slate-700 sm:text-right">
                  Enable Sounds
                </span>
                <select
                  name="promptSoundsEnabled"
                  class="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                  value={settings().promptSounds.enabled ? 'true' : 'false'}
                  onChange={(e) => {
                    const enabled = e.currentTarget.value === 'true'
                    updateSetting('promptSounds', {
                      ...settings().promptSounds,
                      enabled
                    })
                  }}
                >
                  <option value="true">Enabled</option>
                  <option value="false">Disabled</option>
                </select>
              </label>

              {/* Per-severity toggles - only show when sounds enabled */}
              <Show when={settings().promptSounds.enabled}>
                <div class="col-span-full mt-2">
                  <span class="text-xs font-medium text-slate-600">
                    Severity Levels:
                  </span>
                </div>

                {/* Info Toggle */}
                <label class="contents">
                  <span class="pr-3 text-sm font-medium whitespace-nowrap text-slate-700 sm:text-right">
                    Info
                  </span>
                  <div class="flex items-center gap-2">
                    <select
                      class="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                      value={
                        settings().promptSounds.severities.info
                          ? 'true'
                          : 'false'
                      }
                      onChange={(e) =>
                        updateSetting('promptSounds', {
                          ...settings().promptSounds,
                          severities: {
                            ...settings().promptSounds.severities,
                            info: e.currentTarget.value === 'true'
                          }
                        })
                      }
                    >
                      <option value="true">On</option>
                      <option value="false">Off</option>
                    </select>
                    <button
                      type="button"
                      class="shrink-0 rounded-sm px-2 py-1 text-xs text-blue-600 hover:bg-blue-50"
                      onClick={() => playPromptSound('info', true)}
                      title="Test info sound"
                    >
                      Test
                    </button>
                  </div>
                </label>

                {/* Warning Toggle */}
                <label class="contents">
                  <span class="pr-3 text-sm font-medium whitespace-nowrap text-slate-700 sm:text-right">
                    Warning
                  </span>
                  <div class="flex items-center gap-2">
                    <select
                      class="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                      value={
                        settings().promptSounds.severities.warning
                          ? 'true'
                          : 'false'
                      }
                      onChange={(e) =>
                        updateSetting('promptSounds', {
                          ...settings().promptSounds,
                          severities: {
                            ...settings().promptSounds.severities,
                            warning: e.currentTarget.value === 'true'
                          }
                        })
                      }
                    >
                      <option value="true">On</option>
                      <option value="false">Off</option>
                    </select>
                    <button
                      type="button"
                      class="shrink-0 rounded-sm px-2 py-1 text-xs text-blue-600 hover:bg-blue-50"
                      onClick={() => playPromptSound('warning', true)}
                      title="Test warning sound"
                    >
                      Test
                    </button>
                  </div>
                </label>

                {/* Error Toggle */}
                <label class="contents">
                  <span class="pr-3 text-sm font-medium whitespace-nowrap text-slate-700 sm:text-right">
                    Error
                  </span>
                  <div class="flex items-center gap-2">
                    <select
                      class="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                      value={
                        settings().promptSounds.severities.error
                          ? 'true'
                          : 'false'
                      }
                      onChange={(e) =>
                        updateSetting('promptSounds', {
                          ...settings().promptSounds,
                          severities: {
                            ...settings().promptSounds.severities,
                            error: e.currentTarget.value === 'true'
                          }
                        })
                      }
                    >
                      <option value="true">On</option>
                      <option value="false">Off</option>
                    </select>
                    <button
                      type="button"
                      class="shrink-0 rounded-sm px-2 py-1 text-xs text-blue-600 hover:bg-blue-50"
                      onClick={() => playPromptSound('error', true)}
                      title="Test error sound"
                    >
                      Test
                    </button>
                  </div>
                </label>

                {/* Success Toggle */}
                <label class="contents">
                  <span class="pr-3 text-sm font-medium whitespace-nowrap text-slate-700 sm:text-right">
                    Success
                  </span>
                  <div class="flex items-center gap-2">
                    <select
                      class="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                      value={
                        settings().promptSounds.severities.success
                          ? 'true'
                          : 'false'
                      }
                      onChange={(e) =>
                        updateSetting('promptSounds', {
                          ...settings().promptSounds,
                          severities: {
                            ...settings().promptSounds.severities,
                            success: e.currentTarget.value === 'true'
                          }
                        })
                      }
                    >
                      <option value="true">On</option>
                      <option value="false">Off</option>
                    </select>
                    <button
                      type="button"
                      class="shrink-0 rounded-sm px-2 py-1 text-xs text-blue-600 hover:bg-blue-50"
                      onClick={() => playPromptSound('success', true)}
                      title="Test success sound"
                    >
                      Test
                    </button>
                  </div>
                </label>
              </Show>
            </Show>

            {/* Trusted Host Keys Section - only when client store is enabled */}
            <Show when={hostKeyVerifyConfig()?.clientStoreEnabled}>
              <div class="col-span-full mt-4 mb-2 border-t pt-2">
                <button
                  type="button"
                  class="flex w-full items-center justify-between text-sm font-semibold text-slate-900 hover:text-slate-700 focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:outline-hidden"
                  onClick={() => setHostKeysExpanded(!hostKeysExpanded())}
                  aria-expanded={hostKeysExpanded()}
                >
                  <span class="flex items-center gap-1.5">
                    <ShieldCheck class="size-4" />
                    Trusted Host Keys
                  </span>
                  {hostKeysExpanded() ? (
                    <ChevronUp class="size-4" />
                  ) : (
                    <ChevronDown class="size-4" />
                  )}
                </button>
                <Show when={hostKeysExpanded()}>
                  <p class="mt-1 text-xs text-slate-600">
                    Manage SSH host keys stored in this browser
                  </p>
                </Show>
              </div>

              <Show when={hostKeysExpanded()}>
                {/* List of stored keys */}
                <div class="col-span-full space-y-2">
                  <For
                    each={storedKeys()}
                    fallback={
                      <p class="py-2 text-center text-sm text-slate-500">
                        No stored host keys
                      </p>
                    }
                  >
                    {([hostPort, algorithms]) => (
                      <For each={Object.entries(algorithms)}>
                        {([algo, _entry]) => (
                          <div class="flex items-center justify-between rounded-md bg-slate-50 p-2">
                            <div class="min-w-0 flex-1">
                              <div class="flex items-center gap-2 text-sm">
                                <span class="font-mono font-medium text-slate-800">
                                  {hostPort}
                                </span>
                                <span class="rounded-sm bg-slate-200 px-1.5 py-0.5 text-xs text-slate-600">
                                  {algo}
                                </span>
                              </div>
                              <div class="mt-0.5 truncate font-mono text-xs text-slate-500">
                                {(() => {
                                  const fingerprint =
                                    hostKeyFingerprints()[hostPort]?.[algo]
                                  return fingerprint != null &&
                                    fingerprint !== ''
                                    ? fingerprint
                                    : 'Computing...'
                                })()}
                              </div>
                            </div>
                            <button
                              type="button"
                              class="ml-2 shrink-0 rounded-sm p-1 text-red-500 hover:bg-red-50 hover:text-red-700"
                              onClick={() => {
                                const parts = hostPort.split(':')
                                const host = parts
                                  .slice(0, parts.length - 1)
                                  .join(':')
                                const portStr = parts[parts.length - 1] ?? '22'
                                const port = Number.parseInt(portStr, 10)
                                hostKeyStore.remove(host, port, algo)
                                setStoredKeys(
                                  Object.entries(hostKeyStore.getAll())
                                )
                                setHostKeyFingerprints((prev) => {
                                  const updated = { ...prev }
                                  if (updated[hostPort]) {
                                    const algos = { ...updated[hostPort] }
                                    delete algos[algo]
                                    if (Object.keys(algos).length === 0) {
                                      delete updated[hostPort]
                                    } else {
                                      updated[hostPort] = algos
                                    }
                                  }
                                  return updated
                                })
                              }}
                              title={`Remove ${algo} key for ${hostPort}`}
                              aria-label={`Remove ${algo} key for ${hostPort}`}
                            >
                              <Trash2 class="size-4" />
                            </button>
                          </div>
                        )}
                      </For>
                    )}
                  </For>

                  {/* Add Key Form */}
                  <div class="rounded-md border border-slate-200 p-3">
                    <div class="mb-2 text-xs font-semibold text-slate-700">
                      Add Key Manually
                    </div>
                    <div class="space-y-2">
                      <div class="flex gap-2">
                        <input
                          type="text"
                          placeholder="Host"
                          class="block flex-1 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 focus:outline-hidden"
                          value={addKeyHost()}
                          onInput={(e) => setAddKeyHost(e.currentTarget.value)}
                        />
                        <input
                          type="number"
                          placeholder="Port"
                          min="1"
                          max="65535"
                          class="block w-20 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 focus:outline-hidden"
                          value={addKeyPort()}
                          onInput={(e) => setAddKeyPort(e.currentTarget.value)}
                        />
                      </div>
                      <textarea
                        placeholder="Public key (e.g., ssh-ed25519 AAAA... comment)"
                        rows={3}
                        class="block w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 focus:outline-hidden"
                        value={addKeyPublicKey()}
                        onInput={(e) =>
                          setAddKeyPublicKey(e.currentTarget.value)
                        }
                      />
                      <Show when={addKeyError()}>
                        <p class="text-xs text-red-600">{addKeyError()}</p>
                      </Show>
                      <button
                        type="button"
                        class="inline-flex items-center gap-1 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 focus:ring-2 focus:ring-blue-500 focus:ring-offset-1 focus:outline-hidden"
                        onClick={() => {
                          setAddKeyError(null)
                          const port = Number.parseInt(addKeyPort(), 10) || 22
                          const result = hostKeyStore.addManualKey(
                            addKeyHost(),
                            port,
                            addKeyPublicKey()
                          )
                          if (result.success) {
                            setAddKeyHost('')
                            setAddKeyPort('22')
                            setAddKeyPublicKey('')
                            refreshFingerprints()
                          } else {
                            setAddKeyError(
                              result.error != null && result.error !== ''
                                ? result.error
                                : 'Failed to add key'
                            )
                          }
                        }}
                      >
                        <Plus class="size-3" />
                        Add Key
                      </button>
                    </div>
                  </div>

                  {/* Export / Import buttons */}
                  <div class="flex gap-2">
                    <button
                      type="button"
                      class="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 focus:ring-2 focus:ring-blue-500 focus:ring-offset-1 focus:outline-hidden"
                      onClick={() => {
                        const json = hostKeyStore.exportKeys()
                        const blob = new Blob([json], {
                          type: 'application/json'
                        })
                        const url = URL.createObjectURL(blob)
                        const a = document.createElement('a')
                        a.href = url
                        a.download = 'webssh2-hostkeys.json'
                        document.body.appendChild(a)
                        a.click()
                        document.body.removeChild(a)
                        URL.revokeObjectURL(url)
                      }}
                    >
                      <Download class="size-3" />
                      Export Keys
                    </button>
                    <button
                      type="button"
                      class="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 focus:ring-2 focus:ring-blue-500 focus:ring-offset-1 focus:outline-hidden"
                      onClick={() => importFileInput?.click()}
                    >
                      <Upload class="size-3" />
                      Import Keys
                    </button>
                    <input
                      ref={importFileInput}
                      type="file"
                      accept=".json,application/json"
                      class="hidden"
                      onChange={(e) => {
                        setImportError(null)
                        setImportStatus(null)
                        const file = e.currentTarget.files?.[0]
                        if (!file) return
                        const reader = new FileReader()
                        reader.onload = () => {
                          startImport(reader.result as string)
                        }
                        reader.readAsText(file)
                        // Reset file input so same file can be re-selected
                        e.currentTarget.value = ''
                      }}
                    />
                  </div>
                  <Show when={importError()}>
                    <p class="text-xs text-red-600">{importError()}</p>
                  </Show>
                  <Show when={importStatus()}>
                    <p class="text-xs text-slate-700" role="status">
                      {importStatus()}
                    </p>
                  </Show>

                  {/* Import conflict confirmation */}
                  <Show when={pendingImport()}>
                    {(pending) => (
                      <div
                        class="rounded-md border border-amber-300 bg-amber-50 p-3"
                        role="alertdialog"
                        aria-labelledby="import-conflicts-title"
                        aria-describedby="import-conflicts-desc"
                      >
                        <div
                          id="import-conflicts-title"
                          class="flex items-center gap-1.5 text-sm font-semibold text-amber-900"
                        >
                          <AlertTriangle class="size-4" />
                          Import would replace {
                            pending().plan.conflicts.length
                          }{' '}
                          trusted{' '}
                          {pending().plan.conflicts.length === 1
                            ? 'key'
                            : 'keys'}
                        </div>
                        <p
                          id="import-conflicts-desc"
                          class="mt-1 text-xs text-amber-900"
                        >
                          The file has a different key for{' '}
                          {pending().plan.conflicts.length === 1
                            ? 'a host that is'
                            : 'hosts that are'}{' '}
                          already trusted. Replace a key only if you know the
                          host key really changed.{' '}
                          {pending().plan.additions.length} new{' '}
                          {pending().plan.additions.length === 1
                            ? 'key'
                            : 'keys'}{' '}
                          will be added either way.
                        </p>
                        <ul class="mt-2 space-y-2">
                          <For each={pending().plan.conflicts}>
                            {(conflict, index) => (
                              <li class="rounded-sm bg-white p-2 text-xs">
                                <div class="flex flex-wrap items-center gap-2">
                                  <span class="font-mono font-medium text-slate-800">
                                    {conflict.host}
                                  </span>
                                  <span class="text-slate-600">
                                    port {conflict.port}
                                  </span>
                                  <span class="rounded-sm bg-slate-200 px-1.5 py-0.5 text-slate-600">
                                    {conflict.algorithm}
                                  </span>
                                </div>
                                <div class="mt-1 text-slate-500">Current</div>
                                <div class="font-mono break-all text-slate-800">
                                  {pending().fingerprints?.[index()]
                                    ?.existing ??
                                    (pending().fingerprintError
                                      ? '(error computing fingerprint)'
                                      : 'Computing...')}
                                </div>
                                <div class="mt-1 text-slate-500">From file</div>
                                <div class="font-mono break-all text-red-700">
                                  {pending().fingerprints?.[index()]
                                    ?.imported ??
                                    (pending().fingerprintError
                                      ? '(error computing fingerprint)'
                                      : 'Computing...')}
                                </div>
                              </li>
                            )}
                          </For>
                        </ul>
                        <Show when={pending().fingerprintError}>
                          <p class="mt-2 text-xs text-red-700" role="alert">
                            Fingerprints could not be computed, so Replace is
                            unavailable. Skip the conflicts or cancel.
                          </p>
                        </Show>
                        <div class="mt-3 flex flex-wrap gap-2">
                          <button
                            ref={skipConflictsButton}
                            type="button"
                            class="inline-flex items-center rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 focus:ring-2 focus:ring-blue-500 focus:ring-offset-1 focus:outline-hidden"
                            onClick={() => finishImport(pending().plan, false)}
                          >
                            Skip conflicts
                          </button>
                          <button
                            type="button"
                            class="inline-flex items-center rounded-md border border-red-300 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 focus:ring-2 focus:ring-red-500 focus:ring-offset-1 focus:outline-hidden disabled:cursor-not-allowed disabled:opacity-50"
                            disabled={!canReplace(pending())}
                            title={
                              canReplace(pending())
                                ? undefined
                                : 'Available once both fingerprints are shown'
                            }
                            onClick={confirmReplace}
                          >
                            Replace
                          </button>
                          <button
                            type="button"
                            class="inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 focus:ring-2 focus:ring-blue-500 focus:ring-offset-1 focus:outline-hidden"
                            onClick={() => {
                              setPendingImport(null)
                              setImportStatus(
                                'Import cancelled: no keys changed'
                              )
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </Show>
                </div>
              </Show>
            </Show>
          </fieldset>

          {/* Buttons */}
          <div class="flex justify-end gap-2 pt-4">
            <button
              type="submit"
              class="inline-flex items-center justify-center rounded-md border border-transparent bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none disabled:opacity-50"
            >
              Save
            </button>
            <button
              type="button"
              class="inline-flex items-center justify-center rounded-md border border-transparent bg-slate-700 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 focus:ring-2 focus:ring-slate-500 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none disabled:opacity-50"
              onClick={handleCancel}
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    </Modal>
  )
}
