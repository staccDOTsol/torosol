import { createContext, useContext } from 'react'

export const FX_STORAGE_KEY = 'torosol_fx_enabled'

function syncHtmlFxAttr(enabled: boolean): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.fx = enabled ? 'on' : 'off'
  }
}

export function getInitialFxEnabled(): boolean {
  if (typeof window === 'undefined') return false
  syncHtmlFxAttr(false)
  return false
}

export const FxContext = createContext<boolean>(false)

export function useFxEnabled(): boolean {
  return useContext(FxContext)
}
