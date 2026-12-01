import type { Component } from 'solid-js'
import { Show, createEffect, onCleanup } from 'solid-js'
import {
  Search,
  ChevronUp,
  ChevronDown,
  X,
  ToggleLeft,
  ToggleRight,
  Regex
} from 'lucide-solid'

import {
  isSearchVisible,
  setIsSearchVisible,
  searchTerm,
  setSearchTerm,
  searchOptions,
  setSearchOptions,
  searchResults,
  setSearchResults
} from '../stores/terminal'
import type { TerminalActions } from './Terminal'
import { shouldCaptureKey } from '../utils/keyboard-capture'
import { getStoredSettings } from '../utils/settings'
import { defaultSettings } from '../utils/index'
import type { TerminalSettings } from '../types/config.d'

interface TerminalSearchProps {
  terminalActions: TerminalActions | undefined
  class?: string
}

export const TerminalSearch: Component<TerminalSearchProps> = (props) => {
  let searchInputRef: HTMLInputElement | undefined
  let searchResultsCleanup: (() => void) | undefined

  const handleSearchInput = (event: Event) => {
    const target = event.target as HTMLInputElement
    setSearchTerm(target.value)
  }

  const handleSearchSubmit = (event: Event) => {
    event.preventDefault()
    performSearch(true)
  }

  const performSearch = (findNext = true) => {
    const actions = props.terminalActions

    if (!actions || !searchTerm().trim()) {
      setSearchResults({ currentIndex: 0, totalMatches: 0 })
      return
    }

    try {
      const searchOptions_ = searchOptions()
      const found = findNext
        ? actions.search.findNext(searchTerm(), searchOptions_)
        : actions.search.findPrevious(searchTerm(), searchOptions_)

      // Note: The search results will be updated via the onDidChangeResults event
      // which is set up in the createEffect below
      if (!found) {
        // If no results found, clear the counter
        setSearchResults({ currentIndex: 0, totalMatches: 0 })
      }
    } catch (error) {
      console.error('Error performing search:', error)
    }
  }

  const handleFindNext = () => {
    performSearch(true)
  }

  const handleFindPrevious = () => {
    performSearch(false)
  }

  const handleCloseSearch = () => {
    setIsSearchVisible(false)
    setSearchTerm('')
    setSearchResults({ currentIndex: 0, totalMatches: 0 })

    const actions = props.terminalActions
    if (actions) {
      // Clear search decorations/highlights
      actions.search.clearDecorations()

      // Use requestAnimationFrame to ensure DOM cleanup before focusing
      requestAnimationFrame(() => {
        actions.focus()
      })
    }
  }

  const toggleCaseSensitive = () => {
    setSearchOptions((prev) => ({
      ...prev,
      caseSensitive: !prev.caseSensitive
    }))
  }

  const toggleWholeWord = () => {
    setSearchOptions((prev) => ({ ...prev, wholeWord: !prev.wholeWord }))
  }

  const toggleRegex = () => {
    setSearchOptions((prev) => ({ ...prev, regex: !prev.regex }))
  }

  // Escape closes the search (unless the terminal captures it) and F3 /
  // Shift+F3 step through matches, from the input or any of its buttons.
  // Returns true when it handled the key.
  const handleSearchShortcut = (event: KeyboardEvent): boolean => {
    if (event.key === 'Escape') {
      // Check if Escape should be captured by the terminal
      const storedSettings = getStoredSettings() as Partial<TerminalSettings>
      const keyboardCaptureSettings =
        storedSettings.keyboardCapture || defaultSettings.keyboardCapture

      if (!shouldCaptureKey(event, keyboardCaptureSettings)) {
        handleCloseSearch()
      }
      return true
    }

    if (event.key === 'F3') {
      event.preventDefault()
      if (event.shiftKey) {
        handleFindPrevious()
      } else {
        handleFindNext()
      }
      return true
    }
    return false
  }

  // On the buttons, Enter and Space keep their native meaning (press it)
  const handleControlKeyDown = (event: KeyboardEvent) => {
    handleSearchShortcut(event)
  }

  // In the input, Enter / Shift+Enter also step through matches
  const handleInputKeyDown = (event: KeyboardEvent) => {
    if (handleSearchShortcut(event)) {
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (event.shiftKey) {
        handleFindPrevious()
      } else {
        handleFindNext()
      }
    }
  }

  createEffect(() => {
    if (isSearchVisible() && searchInputRef) {
      searchInputRef.focus()
      searchInputRef.select()
    }
  })

  // Set up search results listener
  createEffect(() => {
    const actions = props.terminalActions
    if (actions) {
      // Clean up previous listener
      if (searchResultsCleanup) {
        searchResultsCleanup()
      }

      // Set up new listener
      searchResultsCleanup = actions.search.onSearchResults((results) => {
        setSearchResults({
          currentIndex: results.resultIndex + 1, // Convert from 0-based to 1-based
          totalMatches: results.resultCount
        })
      })
    }
  })

  createEffect(() => {
    if (searchTerm().trim()) {
      performSearch(true)
    } else {
      setSearchResults({ currentIndex: 0, totalMatches: 0 })
    }
  })

  onCleanup(() => {
    if (searchResultsCleanup) {
      searchResultsCleanup()
    }
  })

  return (
    <Show when={isSearchVisible()}>
      <div
        class={`absolute top-2 right-2 z-50 flex items-center gap-1 rounded-lg border border-neutral-300 bg-white p-2 shadow-lg ${props.class ?? ''}`}
      >
        <form onSubmit={handleSearchSubmit} class="contents">
          <div class="relative">
            <Search class="absolute top-1/2 left-2 size-4 -translate-y-1/2 text-neutral-500" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchTerm()}
              onInput={handleSearchInput}
              onKeyDown={handleInputKeyDown}
              placeholder="Search terminal..."
              class="w-48 rounded-sm border border-neutral-300 bg-white py-1 pr-3 pl-8 text-sm text-neutral-900 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 focus:outline-hidden"
            />
          </div>
        </form>

        <div class="text-xs text-neutral-600">
          <Show when={searchResults().totalMatches > 0}>
            {searchResults().currentIndex}/{searchResults().totalMatches}
          </Show>
          <Show
            when={searchResults().totalMatches === 0 && searchTerm().trim()}
          >
            0/0
          </Show>
        </div>

        <div class="flex items-center gap-1">
          <button
            type="button"
            onKeyDown={handleControlKeyDown}
            onClick={handleFindPrevious}
            disabled={!searchTerm().trim()}
            class="rounded-sm p-1 text-neutral-600 hover:bg-neutral-100 disabled:opacity-50"
            title="Previous match (Shift+Enter)"
          >
            <ChevronUp class="size-4" />
          </button>

          <button
            type="button"
            onKeyDown={handleControlKeyDown}
            onClick={handleFindNext}
            disabled={!searchTerm().trim()}
            class="rounded-sm p-1 text-neutral-600 hover:bg-neutral-100 disabled:opacity-50"
            title="Next match (Enter)"
          >
            <ChevronDown class="size-4" />
          </button>
        </div>

        <div class="mx-1 h-6 w-px bg-neutral-300"></div>

        <div class="flex items-center gap-1">
          <button
            type="button"
            onKeyDown={handleControlKeyDown}
            onClick={toggleCaseSensitive}
            class="rounded-sm p-1 text-neutral-600 hover:bg-neutral-100"
            title="Match case"
          >
            {searchOptions().caseSensitive ? (
              <ToggleRight class="size-4 text-blue-600" />
            ) : (
              <ToggleLeft class="size-4" />
            )}
            <span class="sr-only">Aa</span>
          </button>

          <button
            type="button"
            onKeyDown={handleControlKeyDown}
            onClick={toggleWholeWord}
            class="rounded-sm px-2 py-1 font-mono text-xs text-neutral-600 hover:bg-neutral-100"
            classList={{
              'bg-blue-100 text-blue-600': searchOptions().wholeWord
            }}
            title="Match whole word"
          >
            Ab
          </button>

          <button
            type="button"
            onKeyDown={handleControlKeyDown}
            onClick={toggleRegex}
            class="rounded-sm p-1 text-neutral-600 hover:bg-neutral-100"
            classList={{
              'bg-blue-100 text-blue-600': searchOptions().regex
            }}
            title="Use regex"
          >
            <Regex class="size-4" />
          </button>
        </div>

        <div class="mx-1 h-6 w-px bg-neutral-300"></div>

        <button
          type="button"
          onKeyDown={handleControlKeyDown}
          onClick={handleCloseSearch}
          class="rounded-sm p-1 text-neutral-600 hover:bg-neutral-100"
          title="Close search (Escape)"
        >
          <X class="size-4" />
        </button>
      </div>
    </Show>
  )
}
