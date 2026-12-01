import { createContext, useContext } from 'react'

export const FX_STORAGE_KEY = 'torosol_fx_enabled'

function syncHtmlFxAttr(enabled: boolean): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.fx = enabled ? 'on' : 'off'
  }
}

export function getInitialFxEnabled(): boolean {
  if (typeof window === 'undefined') return true
  let enabled = true
  let foundSaved = false
  try {
    const saved = window.localStorage.getItem(FX_STORAGE_KEY)
    if (saved === '0') {
      enabled = false
      foundSaved = true
    } else if (saved === '1') {
      enabled = true
      foundSaved = true
    }
  } catch {
    // Ignore storage access errors (private browsing / sandboxed iframes)
  }
  if (!foundSaved) {
    try {
      if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        enabled = false
      }
    } catch {
      // Ignore matchMedia errors
    }
  }
  syncHtmlFxAttr(enabled)
  return enabled
}

export const FxContext = createContext<boolean>(true)

export function useFxEnabled(): boolean {
  return useContext(FxContext)
}
