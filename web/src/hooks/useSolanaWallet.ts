import { useCallback, useEffect, useState } from 'react'
import { Transaction, VersionedTransaction } from '@solana/web3.js'
import { getWallets } from '@wallet-standard/app'
import type { ConnectedWallet, WalletHookState } from '../lib/types'

const PREFERRED_WALLET_STORAGE_KEY = 'holosol_sol_wallet'

interface InjectedSolanaProvider {
  isBackpack?: boolean
  isBraveWallet?: boolean
  isCoinbaseWallet?: boolean
  isGlow?: boolean
  isOkxWallet?: boolean
  isPhantom?: boolean
  isSolflare?: boolean
  publicKey?: { toBase58?: () => string; toString?: () => string } | null
  connect: (opts?: { onlyIfTrusted?: boolean }) => Promise<{ publicKey?: { toBase58?: () => string; toString?: () => string } } | void>
  disconnect?: () => Promise<void>
  signAndSendTransaction?: (
    tx: VersionedTransaction | Transaction,
    opts?: Record<string, unknown>,
  ) => Promise<string | { signature: string }>
  signTransaction?: (tx: VersionedTransaction | Transaction) => Promise<VersionedTransaction | Transaction>
  signAllTransactions?: (
    txs: Array<VersionedTransaction | Transaction>,
  ) => Promise<Array<VersionedTransaction | Transaction>>
}

function isSolanaWallet(w: any): boolean {
  return (
    Array.isArray(w?.chains) &&
    w.chains.some((c: string) => c.startsWith('solana:')) &&
    'standard:connect' in (w.features ?? {}) &&
    ('solana:signTransaction' in (w.features ?? {}) || 'solana:signAndSendTransaction' in (w.features ?? {}))
  )
}

function readRememberedWalletName(): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null
    const val = window.localStorage.getItem(PREFERRED_WALLET_STORAGE_KEY)
    return val && val.trim() ? val.trim() : null
  } catch {
    return null
  }
}

function saveRememberedWalletName(name: string | null): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    if (name && name.trim()) window.localStorage.setItem(PREFERRED_WALLET_STORAGE_KEY, name.trim())
    else window.localStorage.removeItem(PREFERRED_WALLET_STORAGE_KEY)
  } catch {
    // ignore storage restrictions
  }
}

function getInjectedSolanaCandidates(): Array<{ name: string; provider: InjectedSolanaProvider }> {
  if (typeof window === 'undefined') return []
  const w = window as unknown as Record<string, any>
  const out: Array<{ name: string; provider: InjectedSolanaProvider }> = []
  const seen = new Set<unknown>()
  const push = (name: string, p: any) => {
    if (!p || typeof p !== 'object' || typeof p.connect !== 'function' || seen.has(p)) return
    if (typeof p.signAndSendTransaction !== 'function' && typeof p.signTransaction !== 'function') return
    seen.add(p)
    out.push({ name, provider: p as InjectedSolanaProvider })
  }
  // Neutral alphabetical probe order across Solana browser wallets (zero single-wallet bias)
  push('Backpack', w.backpack?.solana ?? w.xnft?.solana)
  push('Brave Wallet', w.braveSolana)
  push('Coinbase Wallet', w.coinbaseSolana)
  push('Glow', w.glowSolana ?? w.glow)
  push('OKX Wallet', w.okxwallet?.solana)
  push('Phantom', w.phantom?.solana)
  push('Solflare', w.solflare)
  if (w.solana) {
    const label = w.solana.isBackpack
      ? 'Backpack'
      : w.solana.isSolflare
        ? 'Solflare'
        : w.solana.isBraveWallet
          ? 'Brave Wallet'
          : w.solana.isCoinbaseWallet
            ? 'Coinbase Wallet'
            : w.solana.isGlow
              ? 'Glow'
              : w.solana.isOkxWallet
                ? 'OKX Wallet'
                : w.solana.isPhantom
                  ? 'Phantom'
                  : 'Solana Wallet'
    push(label, w.solana)
  }
  return out
}

function wrapInjectedProvider(name: string, provider: InjectedSolanaProvider) {
  return {
    name,
    icon: undefined,
    chains: ['solana:mainnet'],
    __injectedProvider: provider,
    features: {
      'standard:connect': {
        connect: async () => {
          const res = await provider.connect()
          const pk = (res as any)?.publicKey ?? provider.publicKey
          const address =
            typeof pk?.toBase58 === 'function'
              ? pk.toBase58()
              : typeof pk?.toString === 'function'
                ? pk.toString()
                : ''
          if (!address) throw new Error('Wallet returned no Solana public key')
          return { accounts: [{ address, chains: ['solana:mainnet'] }] }
        },
      },
      ...(typeof provider.disconnect === 'function'
        ? {
            'standard:disconnect': {
              disconnect: async () => {
                await provider.disconnect?.()
              },
            },
          }
        : {}),
    },
  }
}

function discoverAllSolanaWallets(): any[] {
  const seen = new Map<string, any>()
  // 1. Wallet Standard discovery FIRST
  try {
    const registry = getWallets()
    for (const w of registry.get()) {
      if (isSolanaWallet(w) && !seen.has(w.name.toLowerCase())) {
        seen.set(w.name.toLowerCase(), w)
      }
    }
  } catch {
    // non-browser / fallback
  }
  // 2. Deduplicated legacy injected providers (neutral alphabetical order)
  for (const inj of getInjectedSolanaCandidates()) {
    const key = inj.name.toLowerCase()
    if (!seen.has(key)) {
      seen.set(key, wrapInjectedProvider(inj.name, inj.provider))
    }
  }
  return [...seen.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)))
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

function deserializeSolanaTx(bytes: Uint8Array): VersionedTransaction | Transaction {
  try {
    return VersionedTransaction.deserialize(bytes)
  } catch {
    return Transaction.from(bytes)
  }
}

export function useSolanaWallet(): WalletHookState {
  const [wallets, setWallets] = useState<any[]>(() => discoverAllSolanaWallets())
  const [connected, setConnected] = useState<ConnectedWallet | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [solBalance, setSolBalance] = useState<number | null>(null)
  const [toroBalance, setToroBalance] = useState<number | null>(null)

  useEffect(() => {
    const registry = getWallets()
    const sync = () => {
      setWallets(discoverAllSolanaWallets())
    }
    sync()
    const offReg = registry.on('register', sync)
    const offUnreg = registry.on('unregister', sync)
    const onAppReady = () => sync()
    window.addEventListener('wallet-standard:register-wallet', onAppReady)
    const timer = window.setTimeout(sync, 600)
    return () => {
      offReg()
      offUnreg()
      window.removeEventListener('wallet-standard:register-wallet', onAppReady)
      window.clearTimeout(timer)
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

  const connectInternal = useCallback(async (wallet: any): Promise<ConnectedWallet> => {
    setConnecting(true)
    setError(null)
    try {
      const res = await wallet.features['standard:connect'].connect()
      const acct =
        res.accounts.find((a: any) => Array.isArray(a.chains) && a.chains.some((c: string) => c.startsWith('solana:'))) ??
        res.accounts[0]
      if (!acct?.address) throw new Error('Wallet returned no Solana accounts')
      const next: ConnectedWallet = {
        name: wallet.name,
        icon: wallet.icon,
        address: acct.address,
        wallet,
        account: acct,
      }
      saveRememberedWalletName(wallet.name)
      setConnected(next)
      return next
    } catch (e: any) {
      const msg = e?.message || 'Wallet connection cancelled'
      setError(msg)
      throw new Error(msg)
    } finally {
      setConnecting(false)
    }
  }, [])

  const connect = useCallback(
    async (wallet: any): Promise<ConnectedWallet | null> => {
      try {
        return await connectInternal(wallet)
      } catch {
        return null
      }
    },
    [connectInternal],
  )

  const connectOneTap = useCallback(async (): Promise<ConnectedWallet | null> => {
    if (connected) return connected
    const detected = discoverAllSolanaWallets()
    setWallets(detected)
    // 1. If user previously chose a wallet, reconnect it in 1 tap
    const remembered = readRememberedWalletName()
    if (remembered) {
      const hit = detected.find((w) => String(w.name).toLowerCase() === remembered.toLowerCase())
      if (hit) return await connectInternal(hit)
    }
    // 2. If exactly 1 Solana wallet is installed, connect in 1 tap
    if (detected.length === 1) {
      return await connectInternal(detected[0])
    }
    // 3. If 2+ wallets (or 0 wallets) are detected, return null so the Multi-Wallet Modal opens neutrally
    return null
  }, [connected, connectInternal])

  const disconnect = useCallback(async () => {
    if (connected && 'standard:disconnect' in connected.wallet.features) {
      try {
        await connected.wallet.features['standard:disconnect'].disconnect()
      } catch {}
    }
    saveRememberedWalletName(null)
    setConnected(null)
    setSolBalance(null)
    setToroBalance(null)
  }, [connected])

  const signAndBroadcast = useCallback(
    async (unsignedTxBase64: string, walletOverride?: ConnectedWallet): Promise<string> => {
      const active = walletOverride ?? connected
      if (!active) throw new Error('Connect a Solana wallet first')
      const raw = atob(unsignedTxBase64)
      const bytes = new Uint8Array(raw.length)
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)

      const injectedProvider = active.wallet?.__injectedProvider as InjectedSolanaProvider | undefined
      if (injectedProvider) {
        const txObj = deserializeSolanaTx(bytes)
        if (typeof injectedProvider.signAndSendTransaction === 'function') {
          const out = await injectedProvider.signAndSendTransaction(txObj)
          const sig = typeof out === 'string' ? out : out?.signature
          if (!sig) throw new Error('Wallet did not return a transaction signature')
          void refreshBalances(active.address)
          return sig
        }
        if (typeof injectedProvider.signTransaction === 'function') {
          const signedTx = await injectedProvider.signTransaction(txObj)
          const signedBytes = signedTx.serialize()
          let bin = ''
          for (let i = 0; i < signedBytes.length; i++) bin += String.fromCharCode(signedBytes[i]!)
          const res = await fetch('/api/send-tx', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ signedTxBase64: btoa(bin) }),
          })
          const json = (await res.json()) as { signature?: string; error?: string }
          if (!res.ok || !json.signature) throw new Error(json.error || 'Broadcast failed')
          void refreshBalances(active.address)
          return json.signature
        }
      }

      if ('solana:signTransaction' in active.wallet.features) {
        const signer = active.wallet.features['solana:signTransaction']
        const [signed] = await signer.signTransaction({
          transaction: bytes,
          account: active.account,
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
        void refreshBalances(active.address)
        return json.signature
      }

      if ('solana:signAndSendTransaction' in active.wallet.features) {
        const signer = active.wallet.features['solana:signAndSendTransaction']
        const [out] = await signer.signAndSendTransaction({
          transaction: bytes,
          account: active.account,
          chain: 'solana:mainnet',
        })
        void refreshBalances(active.address)
        return encodeBase58(out.signature)
      }

      throw new Error('Wallet does not support Solana signing')
    },
    [connected, refreshBalances],
  )

  const signAndBroadcastBatch = useCallback(
    async (
      unsignedTxsBase64: string[],
      walletOverride?: ConnectedWallet,
      onProgress?: (label: string) => void,
    ): Promise<string[]> => {
      if (unsignedTxsBase64.length === 0) return []
      if (unsignedTxsBase64.length === 1) {
        onProgress?.('approve 1 tx in your wallet...')
        const sig = await signAndBroadcast(unsignedTxsBase64[0]!, walletOverride)
        return [sig]
      }
      const active = walletOverride ?? connected
      if (!active) throw new Error('Connect a Solana wallet first')

      const decodedList = unsignedTxsBase64.map((b64) => {
        const raw = atob(b64)
        const bytes = new Uint8Array(raw.length)
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
        return bytes
      })

      const broadcastSignedBytes = async (signedBytes: Uint8Array, waitForConfirmed: boolean): Promise<string> => {
        let bin = ''
        for (let i = 0; i < signedBytes.length; i++) bin += String.fromCharCode(signedBytes[i]!)
        const res = await fetch('/api/send-tx', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ signedTxBase64: btoa(bin), waitForConfirmed }),
        })
        const json = (await res.json()) as { signature?: string; error?: string }
        if (!res.ok || !json.signature) throw new Error(json.error || 'Broadcast failed')
        return json.signature
      }

      // 1. Injected provider batch signAllTransactions = strictly 1 human approval popup!
      const injectedProvider = active.wallet?.__injectedProvider as InjectedSolanaProvider | undefined
      if (injectedProvider && typeof injectedProvider.signAllTransactions === 'function') {
        onProgress?.('approve once in your wallet...')
        const txObjs = decodedList.map((b) => deserializeSolanaTx(b))
        const signedTxs = await injectedProvider.signAllTransactions(txObjs)
        const sigs: string[] = []
        for (let i = 0; i < signedTxs.length; i++) {
          onProgress?.(`broadcasting ${i + 1}/${signedTxs.length} to Solana...`)
          sigs.push(await broadcastSignedBytes(signedTxs[i]!.serialize(), i < signedTxs.length - 1))
        }
        void refreshBalances(active.address)
        return sigs
      }

      // 2. Wallet Standard multi-input signTransaction(...inputs) = strictly 1 human approval popup!
      if ('solana:signTransaction' in active.wallet.features) {
        onProgress?.('approve once in your wallet...')
        const signer = active.wallet.features['solana:signTransaction']
        const inputs = decodedList.map((bytes) => ({
          transaction: bytes,
          account: active.account,
          chain: 'solana:mainnet',
        }))
        const signedOutputs = await signer.signTransaction(...inputs)
        const sigs: string[] = []
        for (let i = 0; i < signedOutputs.length; i++) {
          onProgress?.(`broadcasting ${i + 1}/${signedOutputs.length} to Solana...`)
          sigs.push(
            await broadcastSignedBytes(signedOutputs[i]!.signedTransaction, i < signedOutputs.length - 1),
          )
        }
        void refreshBalances(active.address)
        return sigs
      }

      // 3. Wallet Standard multi-input signAndSendTransaction(...inputs) = strictly 1 human approval popup!
      if ('solana:signAndSendTransaction' in active.wallet.features) {
        onProgress?.('approve once in your wallet...')
        const signer = active.wallet.features['solana:signAndSendTransaction']
        const inputs = decodedList.map((bytes) => ({
          transaction: bytes,
          account: active.account,
          chain: 'solana:mainnet',
        }))
        const outputs = await signer.signAndSendTransaction(...inputs)
        void refreshBalances(active.address)
        return outputs.map((o: { signature: Uint8Array }) => encodeBase58(o.signature))
      }

      throw new Error('Wallet does not support single-approval batch signing (signAllTransactions)')
    },
    [connected, refreshBalances, signAndBroadcast],
  )

  return {
    wallets,
    connected,
    connecting,
    error,
    connect,
    connectOneTap,
    disconnect,
    signAndBroadcast,
    signAndBroadcastBatch,
    solBalance,
    toroBalance,
    refreshBalances: () => refreshBalances(),
  }
}
