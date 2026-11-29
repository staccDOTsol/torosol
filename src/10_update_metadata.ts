#!/usr/bin/env bun
/**
 * 10_update_metadata.ts — Audit & update toroSOL Token-2022 on-chain metadata safely.
 *
 * Dry-run by default (simulates with sigVerify=true via simulateOrSendTx).
 * Enforces the 331 (manager) >= 0.205 SOL guardrail before any on-chain tx,
 * calculates exact Token-2022 realloc rent deficit (topping up in the same atomic tx
 * if needed), and NEVER revokes any authority.
 *
 * Usage:
 *   bun run src/10_update_metadata.ts --inspect
 *   bun run src/10_update_metadata.ts                                 # dry-run adding website=https://torosol.fun/
 *   bun run src/10_update_metadata.ts --execute                       # broadcast mainnet UpdateField tx
 *   bun run src/10_update_metadata.ts --field website=https://torosol.fun/ --execute
 *   bun run src/10_update_metadata.ts --uri https://... [--execute]
 */

import {
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js'
import {
  getMetadataPointerState,
  getMint,
  getTokenMetadata,
} from '@solana/spl-token'
import {
  createUpdateFieldInstruction,
  pack,
  TokenMetadata,
} from '@solana/spl-token-metadata'
import {
  loadDeployment,
  loadManagerKeypair,
  TOKEN_2022_PROGRAM,
} from './config'
import { createConnection, log, simulateOrSendTx } from './tx'

const MIN_MANAGER_SOL = 0.205
const DEFAULT_WEBSITE = 'https://torosol.fun/'
const METAPLEX_METADATA_PROGRAM = new PublicKey('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s')

interface ParsedArgs {
  inspectOnly: boolean
  execute: boolean
  newUri?: string
  fields: Array<[string, string]>
}

function parseArgs(argv: string[]): ParsedArgs {
  const inspectOnly = argv.includes('--inspect')
  const execute = argv.includes('--execute')
  let newUri: string | undefined
  const fields: Array<[string, string]> = []

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--uri') {
      const val = argv[++i]
      if (!val || !val.startsWith('https://')) {
        throw new Error('--uri requires an https:// URL')
      }
      newUri = val
    } else if (arg === '--field') {
      const raw = argv[++i] ?? ''
      const eq = raw.indexOf('=')
      if (eq <= 0 || eq === raw.length - 1) {
        throw new Error('--field requires key=value format')
      }
      const key = raw.slice(0, eq).trim()
      const value = raw.slice(eq + 1).trim()
      if (!key || !value) throw new Error('--field key and value must be non-empty')
      fields.push([key, value])
    }
  }

  if (!inspectOnly && !newUri && fields.length === 0) {
    fields.push(['website', DEFAULT_WEBSITE])
  }

  return { inspectOnly, execute, newUri, fields }
}

async function fetchAndValidateUri(uri: string): Promise<{
  finalUrl: string
  status: number
  cacheStatus: string
  sourceAge: string
  servedBy: string
  json: Record<string, unknown>
}> {
  const res = await fetch(uri, { redirect: 'follow' })
  if (!res.ok) {
    throw new Error(`URI fetch failed: HTTP ${res.status} for ${uri} (final=${res.url})`)
  }
  const text = await res.text()
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (err) {
    throw new Error(`URI did not return valid JSON (${uri}): ${String(err)}`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`URI JSON root is not an object (${uri})`)
  }
  return {
    finalUrl: res.url,
    status: res.status,
    cacheStatus: res.headers.get('x-cache') ?? '',
    sourceAge: res.headers.get('source-age') ?? '',
    servedBy: res.headers.get('x-served-by') ?? '',
    json: parsed as Record<string, unknown>,
  }
}

function hasWebsite(json: Record<string, unknown>, website: string): boolean {
  const ext = (json.extensions ?? {}) as Record<string, unknown>
  return json.website === website || json.external_url === website || ext.website === website
}

function applyPlannedUpdates(
  meta: TokenMetadata,
  newUri: string | undefined,
  fields: Array<[string, string]>,
): { nextMeta: TokenMetadata; uriChanged: boolean; changedFields: Array<[string, string]> } {
  const uriChanged = Boolean(newUri && newUri !== meta.uri)
  const nextAdditional = new Map<string, string>(meta.additionalMetadata)
  const changedFields: Array<[string, string]> = []

  for (const [k, v] of fields) {
    if (nextAdditional.get(k) !== v) {
      nextAdditional.set(k, v)
      changedFields.push([k, v])
    }
  }

  const nextMeta: TokenMetadata = {
    updateAuthority: meta.updateAuthority,
    mint: meta.mint,
    name: meta.name,
    symbol: meta.symbol,
    uri: newUri ?? meta.uri,
    additionalMetadata: Array.from(nextAdditional.entries()),
  }
  return { nextMeta, uriChanged, changedFields }
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2))
  const dep = loadDeployment()
  if (!dep) throw new Error('state/deployment.json not found')

  const conn = createConnection()
  const manager = loadManagerKeypair()
  const mint = new PublicKey(dep.mint)

  const [mintAccInfo, mintInfo, meta, managerLamports] = await Promise.all([
    conn.getAccountInfo(mint, 'confirmed'),
    getMint(conn, mint, 'confirmed', TOKEN_2022_PROGRAM),
    getTokenMetadata(conn, mint, 'confirmed', TOKEN_2022_PROGRAM),
    conn.getBalance(manager.publicKey, 'confirmed'),
  ])

  if (!mintAccInfo || !meta) {
    throw new Error(`Token-2022 metadata not found on mint ${mint.toBase58()}`)
  }

  const pointer = getMetadataPointerState(mintInfo)
  const [mplPda] = PublicKey.findProgramAddressSync(
    [Buffer.from('metadata'), METAPLEX_METADATA_PROGRAM.toBuffer(), mint.toBuffer()],
    METAPLEX_METADATA_PROGRAM,
  )
  const mplInfo = await conn.getAccountInfo(mplPda, 'confirmed')
  const managerSol = managerLamports / LAMPORTS_PER_SOL

  log(`=== 10_update_metadata (${parsed.inspectOnly ? 'INSPECT' : parsed.execute ? 'MAINNET EXECUTE' : 'DRY-RUN'}) ===`)
  log(`mint:              ${mint.toBase58()} (len=${mintAccInfo.data.length}, lamports=${mintAccInfo.lamports})`)
  log(`manager (331):     ${manager.publicKey.toBase58()} | balance=${managerSol.toFixed(6)} SOL (min=${MIN_MANAGER_SOL} SOL)`)
  log(`metadataPointer:   authority=${pointer?.authority?.toBase58() ?? 'none'} | address=${pointer?.metadataAddress?.toBase58() ?? 'none'}`)
  log(`updateAuthority:   ${meta.updateAuthority?.toBase58() ?? 'none'}`)
  log(`name / symbol:     ${meta.name} / ${meta.symbol}`)
  log(`uri:               ${meta.uri}`)
  log(`additionalMeta:    ${JSON.stringify(meta.additionalMetadata)}`)
  log(`metaplexPda:       ${mplPda.toBase58()} (exists=${Boolean(mplInfo)})`)

  // Fetch & inspect current (or target) URI JSON
  const targetUri = parsed.newUri ?? meta.uri
  const fetched = await fetchAndValidateUri(targetUri)
  const ext = (fetched.json.extensions ?? {}) as Record<string, unknown>
  log(`live URI check:    HTTP ${fetched.status} -> ${fetched.finalUrl}`)
  log(
    `live JSON summary: name=${String(fetched.json.name ?? '')} | symbol=${String(fetched.json.symbol ?? '')} | ` +
      `image=${String(fetched.json.image ?? '')} | website=${String(fetched.json.website ?? '')} | ` +
      `external_url=${String(fetched.json.external_url ?? '')} | extensions.website=${String(ext.website ?? '')}`,
  )

  if (parsed.inspectOnly) return

  // Verify updateAuthority matches manager keypair
  if (!meta.updateAuthority || !meta.updateAuthority.equals(manager.publicKey)) {
    throw new Error(
      `Signer mismatch: on-chain updateAuthority=${meta.updateAuthority?.toBase58() ?? 'none'} != manager=${manager.publicKey.toBase58()}`,
    )
  }

  // Compute planned updates
  const { nextMeta, uriChanged, changedFields } = applyPlannedUpdates(meta, parsed.newUri, parsed.fields)
  if (!uriChanged && changedFields.length === 0) {
    log(`On-chain TokenMetadata already matches requested values; nothing to send.`)
    return
  }

  // Validate live JSON contains required fields before touching chain
  if (!fetched.json.name || !fetched.json.symbol || !fetched.json.image) {
    throw new Error('Target URI JSON is missing required name/symbol/image fields')
  }
  const websitePresent = hasWebsite(fetched.json, DEFAULT_WEBSITE)
  if (!websitePresent) {
    const cdnHint = fetched.servedBy
      ? ` (edge=${fetched.servedBy} x-cache=${fetched.cacheStatus} age=${fetched.sourceAge}s)`
      : ''
    throw new Error(
      `Target URI (${targetUri}) does not yet serve ${DEFAULT_WEBSITE}${cdnHint} — push hosted JSON and wait for CDN TTL!`,
    )
  }

  // Compute exact Token-2022 realloc rent requirement
  const curPackedLen = pack(meta).length
  const nextPackedLen = pack(nextMeta).length
  const deltaBytes = nextPackedLen - curPackedLen
  const projectedDataLen = Math.max(mintAccInfo.data.length, mintAccInfo.data.length + deltaBytes)
  const minRentForProjected = await conn.getMinimumBalanceForRentExemption(projectedDataLen)
  const rentDeficitLamports = Math.max(0, minRentForProjected - mintAccInfo.lamports)

  log(
    `realloc math:      packed ${curPackedLen} -> ${nextPackedLen} (delta=${deltaBytes >= 0 ? '+' : ''}${deltaBytes}B) | ` +
      `acctLen ${mintAccInfo.data.length} -> ${projectedDataLen} | minRent=${minRentForProjected} | ` +
      `curLamports=${mintAccInfo.lamports} | rentTopUp=${rentDeficitLamports} lamports`,
  )

  // Hard SOL reserve guardrail check (before AND projected after tx)
  const estimatedFeeLamports = 20_000
  const postTxSol = (managerLamports - rentDeficitLamports - estimatedFeeLamports) / LAMPORTS_PER_SOL
  if (managerSol < MIN_MANAGER_SOL || postTxSol < MIN_MANAGER_SOL) {
    throw new Error(
      `Guardrail abort: manager SOL=${managerSol.toFixed(6)} (projected post-tx=${postTxSol.toFixed(6)}) < ${MIN_MANAGER_SOL} SOL`,
    )
  }

  const ixs: TransactionInstruction[] = []
  if (rentDeficitLamports > 0) {
    ixs.push(
      SystemProgram.transfer({
        fromPubkey: manager.publicKey,
        toPubkey: mint,
        lamports: rentDeficitLamports,
      }),
    )
  }
  if (uriChanged && parsed.newUri) {
    ixs.push(
      createUpdateFieldInstruction({
        programId: TOKEN_2022_PROGRAM,
        metadata: mint,
        updateAuthority: manager.publicKey,
        field: 'uri',
        value: parsed.newUri,
      }),
    )
  }
  for (const [key, value] of changedFields) {
    ixs.push(
      createUpdateFieldInstruction({
        programId: TOKEN_2022_PROGRAM,
        metadata: mint,
        updateAuthority: manager.publicKey,
        field: key,
        value,
      }),
    )
  }

  const label = [
    uriChanged ? 'update-uri' : null,
    ...changedFields.map(([k]) => `update-field:${k}`),
  ]
    .filter(Boolean)
    .join('+')

  const res = await simulateOrSendTx(conn, ixs, manager, [], {
    cuLimit: 120_000,
    cuPriceMicroLamports: 15_000,
    dryRun: !parsed.execute,
    label,
  })

  if (!parsed.execute) {
    log(`DRY-RUN PASSED (cu=${res.unitsConsumed ?? '?'}). Re-run with --execute to broadcast on mainnet.`)
    return
  }

  // Post-execution on-chain verification
  const [postMeta, postBal] = await Promise.all([
    getTokenMetadata(conn, mint, 'confirmed', TOKEN_2022_PROGRAM),
    conn.getBalance(manager.publicKey, 'confirmed'),
  ])
  log(`=== POST-EXECUTION ON-CHAIN STATE ===`)
  log(`txSig:             ${res.sig}`)
  log(`updateAuthority:   ${postMeta?.updateAuthority?.toBase58() ?? 'none'}`)
  log(`uri:               ${postMeta?.uri ?? 'none'}`)
  log(`additionalMeta:    ${JSON.stringify(postMeta?.additionalMetadata ?? [])}`)
  log(`manager (331):     ${(postBal / LAMPORTS_PER_SOL).toFixed(6)} SOL`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
