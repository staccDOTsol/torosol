import { createContext, useContext, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { RouterSwapView } from './RouterSwapView'
import type { ArenaState, LaunchedAssetItem } from '../lib/types'

export interface SwapModalOpenOptions {
  inMint?: string
  outMint?: string
  amount?: string
}

export interface SwapModalContextValue {
  openSwapModal: (opts?: SwapModalOpenOptions) => void
  closeSwapModal: () => void
}

export const SwapModalContext = createContext<SwapModalContextValue>({
  openSwapModal: () => {},
  closeSwapModal: () => {},
})

export function useSwapModal(): SwapModalContextValue {
  return useContext(SwapModalContext)
}

export interface SwapModalProps {
  open: boolean
  inMint: string
  outMint: string
  amount: string
  refWallet: string | null
  state: ArenaState | null
  assets: LaunchedAssetItem[]
  walletConnected: boolean
  walletAddress: string | null
  walletSolBalance: number | null
  walletToroBalance: number | null
  onClose: () => void
  onOpenConnectWallet: () => void
  onSignAndBroadcast: (base64Tx: string) => Promise<string>
  onSelectTokenChart: (mint: string) => void
  onOpenFullRouter: (inMint: string, outMint: string, amount: string) => void
  onRefreshAfterTx: () => void
}

export function SwapModal({
  open,
  inMint,
  outMint,
  amount,
  refWallet,
  state,
  assets,
  walletConnected,
  walletAddress,
  walletSolBalance,
  walletToroBalance,
  onClose,
  onOpenConnectWallet,
  onSignAndBroadcast,
  onSelectTokenChart,
  onOpenFullRouter,
  onRefreshAfterTx,
}: SwapModalProps) {
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    const prevOverflow = typeof document !== 'undefined' ? document.body.style.overflow : ''
    if (typeof document !== 'undefined') document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      if (typeof document !== 'undefined') document.body.style.overflow = prevOverflow
    }
  }, [open, onClose])

  if (!open || typeof document === 'undefined') return null

  return createPortal(
    <div
      className="d4-swap-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="toroWtvp Quick Swap"
      data-testid="swap-modal-backdrop"
      onClick={onClose}
    >
      <div className="d4-swap-modal-shell" onClick={(e) => e.stopPropagation()}>
        <RouterSwapView
          variant="modal"
          defaultInMint={inMint}
          defaultOutMint={outMint}
          defaultAmount={amount}
          refWallet={refWallet}
          state={state}
          assets={assets}
          walletConnected={walletConnected}
          walletAddress={walletAddress}
          walletSolBalance={walletSolBalance}
          walletToroBalance={walletToroBalance}
          onOpenConnectWallet={onOpenConnectWallet}
          onSignAndBroadcast={onSignAndBroadcast}
          onSelectTokenChart={onSelectTokenChart}
          onOpenFullRouter={onOpenFullRouter}
          onRefreshAfterTx={onRefreshAfterTx}
          onClose={onClose}
        />
      </div>
    </div>,
    document.body,
  )
}
