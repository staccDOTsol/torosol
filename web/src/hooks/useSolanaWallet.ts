import { useCallback, useEffect, useState } from 'react'
import { getWallets } from '@wallet-standard/app'
import type { ConnectedWallet, WalletHookState } from '../lib/types'

function isSolanaWallet(w: any): boolean {
  return (
    Array.isArray(w?.chains) &&
    w.chains.some((c: string) => c.startsWith('solana:')) &&
    'standard:connect' in (w.features ?? {}) &&
    ('solana:signTransaction' in (w.features ?? {}) || 'solana:signAndSendTransaction' in (w.features ?? {}))
  )
}

function encodeBase58(bytes: Uint8Array): string {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  let n = 0n
  for (const b of bytes) n = (n << 8n) + BigInt(b)
  let out = ''
  while (n > 0n) {
    out = alphabet[Number(n % 58n)] + out
    n /= 58n
  }
  for (const b of bytes) {
    if (b === 0) out = '1' + out
    else break
  }
  return out
}

export function useSolanaWallet(): WalletHookState {
  const [wallets, setWallets] = useState<any[]>([])
  const [connected, setConnected] = useState<ConnectedWallet | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [solBalance, setSolBalance] = useState<number | null>(null)
  const [toroBalance, setToroBalance] = useState<number | null>(null)

  useEffect(() => {
    const registry = getWallets()
    const sync = () => {
      const seen = new Map<string, any>()
      for (const w of registry.get()) {
        if (isSolanaWallet(w) && !seen.has(w.name)) seen.set(w.name, w)
      }
      setWallets([...seen.values()])
    }
    sync()
    const offReg = registry.on('register', sync)
    const offUnreg = registry.on('unregister', sync)
    return () => {
      offReg()
      offUnreg()
    }
  }, [])

  const refreshBalances = useCallback(async (addrOverride?: string) => {
    const addr = addrOverride ?? connected?.address
    if (!addr) {
      setSolBalance(null)
      setToroBalance(null)
      return
    }
    try {
      const r = await fetch(`/api/wallet-balance?owner=${encodeURIComponent(addr)}`, { cache: 'no-store' })
      if (!r.ok) return
      const j = (await r.json()) as { solBalance?: number; toroBalance?: number }
      if (Number.isFinite(j.solBalance)) setSolBalance(Number(j.solBalance))
      if (Number.isFinite(j.toroBalance)) setToroBalance(Number(j.toroBalance))
    } catch {
      // ignore transient balance fetch failures
    }
  }, [connected?.address])

  useEffect(() => {
    if (!connected?.address) {
      setSolBalance(null)
      setToroBalance(null)
      return
    }
    void refreshBalances(connected.address)
    const timer = window.setInterval(() => void refreshBalances(connected.address), 20_000)
    return () => window.clearInterval(timer)
  }, [connected?.address, refreshBalances])

  const connect = useCallback(async (wallet: any) => {
    setConnecting(true)
    setError(null)
    try {
      const res = await wallet.features['standard:connect'].connect()
      const acct =
        res.accounts.find((a: any) => Array.isArray(a.chains) && a.chains.some((c: string) => c.startsWith('solana:'))) ??
        res.accounts[0]
      if (!acct) throw new Error('Wallet returned no Solana accounts')
      setConnected({
        name: wallet.name,
        icon: wallet.icon,
        address: acct.address,
        wallet,
        account: acct,
      })
    } catch (e: any) {
      setError(e?.message || 'Wallet connection cancelled')
    } finally {
      setConnecting(false)
    }
  }, [])

  const disconnect = useCallback(async () => {
    if (connected && 'standard:disconnect' in connected.wallet.features) {
      try {
        await connected.wallet.features['standard:disconnect'].disconnect()
      } catch {}
    }
    setConnected(null)
    setSolBalance(null)
    setToroBalance(null)
  }, [connected])

  const signAndBroadcast = useCallback(
    async (unsignedTxBase64: string): Promise<string> => {
      if (!connected) throw new Error('Connect a Solana wallet first')
      const raw = atob(unsignedTxBase64)
      const bytes = new Uint8Array(raw.length)
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)

      if ('solana:signTransaction' in connected.wallet.features) {
        const signer = connected.wallet.features['solana:signTransaction']
        const [signed] = await signer.signTransaction({
          transaction: bytes,
          account: connected.account,
          chain: 'solana:mainnet',
        })
        let bin = ''
        for (let i = 0; i < signed.signedTransaction.length; i++) {
          bin += String.fromCharCode(signed.signedTransaction[i])
        }
        const res = await fetch('/api/send-tx', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ signedTxBase64: btoa(bin) }),
        })
        const json = (await res.json()) as { signature?: string; error?: string }
        if (!res.ok || !json.signature) throw new Error(json.error || 'Broadcast failed')
        void refreshBalances()
        return json.signature
      }

      if ('solana:signAndSendTransaction' in connected.wallet.features) {
        const signer = connected.wallet.features['solana:signAndSendTransaction']
        const [out] = await signer.signAndSendTransaction({
          transaction: bytes,
          account: connected.account,
          chain: 'solana:mainnet',
        })
        void refreshBalances()
        return encodeBase58(out.signature)
      }

      throw new Error('Wallet does not support Solana signing')
    },
    [connected, refreshBalances],
  )

  return {
    wallets,
    connected,
    connecting,
    error,
    connect,
    disconnect,
    signAndBroadcast,
    solBalance,
    toroBalance,
    refreshBalances: () => refreshBalances(),
  }
}
