#!/usr/bin/env bun
/**
 * 49_durable_nonces_reclaimer.ts — Global Live Durable Nonce Accounts Reclaimer (#649 / #657)
 *
 * Reclaims +0.3727 SOL (~$26.50) across 256 live initialized 80-byte Durable Nonce accounts
 * discovered by scanning all 6,777,567 global Solana initialized nonces against our 30,705 signable keys:
 *   - AgfwxWsn (clean 0-lamport EOA): 246 nonces = +0.356208 SOL
 *   - WzMaL78s (clean 0-lamport EOA):   9 nonces = +0.013584 SOL
 *   - 89VB5Umv (nonce-hijacked, delta89VB === 0 strictly!): 1 nonce (BUkfJaLb...) = +0.002948 SOL
 *
 * Uses Solana Transaction `v1` (`0x81`, <= 3,950 B, zero ALT) with local Ed25519 signature verification
 * packing up to 40 `SystemProgram.nonceWithdraw(..., toPubkey = 331n)` instructions per tx (9 txs total).
 *
 * HARD FAIL-CLOSED GUARDRAILS:
 *   1. Default is strictly DRY_RUN=1. LIVE broadcast requires BOTH `DRY_RUN=0` AND `--execute`
 *      (and NO `--dry-run` / `--plan`). `--dry-run` or `DRY_RUN=1` ALWAYS overrides `--execute`.
 *   2. ZERO DRY-RUN STATE MUTATION: Never writes `state/durable_nonces_reclaimer_state.json`,
 *      `state/proceeds_split_durable_nonces.json`, or any lockfile under DRY_RUN=1 / --plan.
 *   3. STRICT OPSEC:
 *      - Loads vault keypairs strictly IN-MEMORY; NEVER prints, logs, or persists secrets or local paths.
 *      - Hard-blocks all 10 hijacked nonce wallet pubkeys as `noncePubkey` targets (NEVER touches a hijacked
 *        wallet's own account; ONLY withdraws dedicated initialized 80B nonce accounts to `331n`).
 *      - Always uses `feePayer = 331n`, verified on `v1` wire header + local Ed25519 check.
 *      - Simulates EVERY tx with `sigVerify: true, replaceRecentBlockhash: false` inside a tight
 *        `preBefore === preAfter` bracket (hard-aborts `CONCURRENT_BALANCE_MOVED` on final retry).
 *      - Strict `val.accounts` non-null checks, `deltaSigners === 0`, `targetsClosed === true`,
 *        `post331 >= 0.25 SOL`, `confirmByPolling(..., lastValidBlockHeight, 90_000, Buffer.from(rawBytes))`
 *        + `conf.err === null` gate, exact bracket-verified `BigInt(simDelta331)` credited to
 *        `lib_proceeds_split.ts` v2 (`>= $1.10` Swig floor), and `BigInt`-safe `writeJsonAtomic`.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/49_durable_nonces_reclaimer.ts --plan
 *   DRY_RUN=1 bun run src/49_durable_nonces_reclaimer.ts
 *   DRY_RUN=0 bun run src/49_durable_nonces_reclaimer.ts --execute
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js'
import { loadManagerKeypair, RPC_URL, STATE_DIR } from './config'
import {
  accruePendingProceedsSplit,
  flushCombinedProceedsSplits,
  PROCEEDS_SPLIT_RECIPIENT_STR,
} from './lib_proceeds_split'
import {
  buildV1Transaction,
  inspectV1TransactionWire,
  V1_MAX_TX_BYTES,
  verifyV1Signature,
} from './lib_v1_atomic_claim'
import { confirmByPolling, createConnection, log, sleep } from './tx'

// ------------------------------------------------------------------- constants
export const NONCES_STATE_FILE = path.join(STATE_DIR, 'durable_nonces_reclaimer_state.json')
export const MAX_V1_BYTES = 3_950
export const MIN_POST_331_LAMPORTS = 250_000_000n // Keep 331n >= 0.25 SOL strictly
export const DEFAULT_V1_PRIO_FEE_LAMPORTS = Number(process.env.NONCES_PRIO_FEE_LAMPORTS ?? '5000')

const SYSTEM_PROG_STR = SystemProgram.programId.toBase58()

const VAULT_FILENAMES = [
  'local_vault.json',
  'gmail_vault.json',
  'gdrive_vault.json',
  'gdrive_ft_vault.json',
  'blindspot_vault.json',
  'local_p2_vault.json',
  'gmail_p2_vault.json',
] as const

// Hard OPSEC blocklist: NEVER target any of the 10 nonce-hijacked wallets or core wallets as a noncePubkey
const FORBIDDEN_NONCE_TARGET_PREFIXES = [
  '89VB5U',
  '99VXri',
  'PoNA1q',
  'mXU7y3',
  '7ihN8Q',
  'CMVfmx',
  '94Q2ra',
  'F9fER1',
  'F9Z3JW',
  'jbsdFg',
  '331nEB',
  '12Nqk2',
] as const

// 256 live-verified initialized 80-byte Durable Nonce accounts controlled by owned local authorities
const GLOBAL_CLAIMABLE_NONCE_ACCOUNTS: readonly string[] = [
  '13gRk4CBZXTkpoDnLj2ZMDqju2hrgAYU6wfZYNXjKWg5',
  '1EK1ePeMD87w5C2twYz249bPzPEPcym9qbiJz5UdMmt',
  '2BE3jjHW7mdYsod58DKVNWEeNneASA5zVqcJpJGjG1A7',
  '2BrabiYn3BXvkfJo9D76WobiccYdR4hEcC6oMn9ggKBz',
  '2DGW3FP4U4pxhu4d6s1vUv7eK2BsR9Cu8uhyCisiJVss',
  '2QscjC1UwJHbRdBM2o3W9Yrdz5Y11UHAUNhVxscpnChJ',
  '2bZyXZtuxaVheVHXM4KnHM1oY6h9eXBpoACxs5vKBxLV',
  '2duGhtNJb43iYVX6HpGj9uqcD3pNf7GazKu2JJcjbpaP',
  '2gc8zunzmoFAcRiDBJHHXWpSsN7cQ9FZy98WVhRStWbA',
  '2n7NxbKwXLsGe44FptKRJuoXY9EUUj7zFbudL4Q4ukz3',
  '2uUzyUZjtsvMDNmooJ543qDvKWxnnapuKt7u8mE8uAnM',
  '2vsfK2A4PyYjKN75tYUygN2gGQwrWSMtW6YknMNS9aMP',
  '31tu1nVPbcQbiAAJJthXmiftPTaCCixZ8RH1Ni4dZ5rq',
  '36eJmy1STTVHowBwojQLtJ5PA4Q3TfJW6LMi6SHrwHax',
  '36rxASibc5Tbvw73y7SkmSLVSNfEetYr8ZUGw9zD3onq',
  '37fp67AY1tVPdDNhcMLDjxoVytLdJHgG945VuuRuvTnp',
  '37h8DAyQ9eWzB2wXiwCrVtZSMzgVqx7DpSWakLfTYRWn',
  '39qoig4Wbwuk9mQhks6imQiKXs4wDrm91u9rNNRxJaUa',
  '3FUJmewaxoXaH516Gb9sEie6DWEo7hYXf5XrVg5VBHb4',
  '3FYC9NvtRAvdAzgzd9ru9bXKRtEec75fQmoTnFNj7Rvf',
  '3FxbCWDnS5ZTtKEDsVHurPnfrD6gp83CFfjKKGC3WAmB',
  '3G9mMb2TmHGp7oazi1vAqhxSedQwbqnAabChbQZ7Bspu',
  '3TpS8KTqNDptLYtbQUj6bFP8V3STCBkdM33J51TNtTvG',
  '3Y7mM8yGgAYrWreFfbLEubJTAo1muYyXiM49EkwbiRGm',
  '3cCczC5vs9rDC2RvbE9EcFquRyECsbkf8kGiYDSJxri8',
  '3d7WTsRngSrZhPW15VPaWmNPYF9an42Aby5HMMg7Httn',
  '3eUBqAYT8UNoPio5ZhL1J9JLZ4ny43JRzHFNRugM5oMR',
  '3fs1Thogffb57RiDTRSixS3LHCutiD2DarYMNsVnSeH4',
  '3gQVUWS5aNWhPoAkbuzctYLu31KjDYJ72JhGzh1Z6Yni',
  '3ojsQA2EQjAAKFLQSTWcproouNbMTCBBTrjeZVSCyZyo',
  '4328gofiBrng7HbAk5bkrQX7CjocjtK9PK2uUpXguVMj',
  '442oVZ52Kt7WZaJeZK83HNpV2hjfoEYuim8SRBrJu3ko',
  '46Kk4nECjrK1u6TxYy5bFbSTY6H8s3xnbeoQ9h2QzCV1',
  '4881hX7Vw27ezpbbuvmbj1m5wuZi2K6q8pwgSQo9RFh7',
  '49KM9yv8stpVz2vHVM6bA7ZPjj7MLKomatp27n4KcDZR',
  '4BmT5Vhk1dkhKaNnS7PZzT6oPt2Aow5uBYfK7BAK2wC5',
  '4N5PJT1sWbxEkEjYLFeo7VAGV8ZPHvsjMtBSb2fnMM1q',
  '4Pf8tH4GGwVCfv7UZd8TDC3DDyt5aQY6P9CSsS8KNrY5',
  '4TX1Rsk5sgLY6UXedwbgRT34N36DWjX1ozY7KvX9xR3g',
  '4erBgCGQwDWUU39kVwU8psuZk1WTH3eCsKEf1c7NvLkS',
  '4g7jJ5opEJCvYngFutybmHPcrRQerLgjHZHmHk9pyZJq',
  '4jhx68bRhBACNTaRvgM3n3zWhP3afCKM4LgAW4iaxzTn',
  '4ke3o4JizBMQBJ7qWikD448v5WJXCik3px5EaJTna5ge',
  '4nmjNNAKo3oXSFttiUDRX3SBLxNpwjKae3qhe8UaJoA5',
  '4xiR7YGXuQxmNExB6nHVhawgGRW1Umb8nFRSKJ5fzUwg',
  '597YL8b92XJEepyD7Wn6WTxSGD8Sc1PxPv2sE4x1tC62',
  '5FBu95FkZ8quNFAoZozNEbrBoafsf4SsJS9AvWLk7aLd',
  '5FC86oeVZUWZA2rr7ogub3ShkkCZxbANQMpyyPnJcJfF',
  '5NWGwEpBLomcMqrkAvhsX8anh8WsmWsD5UpyaNL2fR3m',
  '5S1U3EBcdY7Ry76zt1rb7kQEBthL4HZrUTfgU8MZBaje',
  '5SMNUbW1tJPTLjFkUcanRQqUQ6J73EMT6xUL2iwwo8T3',
  '5V6rqbUbHBDrhtoJnBJCv28DNJMcMQMSqZcVPCGyNKQH',
  '5bkb1MqgzFtR3KgF8j9LZrmE8rFQHyW9sFKcn8aPAVkU',
  '5d6ecvSUp4sC6D9JLakr2sjoYrqZu8JeePVKw7sxAgeP',
  '5ezJadBXo4kUqEQPAzy4gmKLkJ6StFm3Z1CXbgPWGpEY',
  '5fnXDrMxajqADFZCo7SJxJTSK42zKnoujrBhMnm6Nk7H',
  '5iKXiTM3iBH7hKeaV3ZxDXoUp8jwJ6XHncnZ3sgqo7zz',
  '5pGBMFsFNTKoFeLQa7L73uHiy1dW1BgLm3FyheZhfpco',
  '5u7QUqv55yxcPU7XFMQo7QMGE9eqEVQKJQgBPXuA6hte',
  '6AL2M4ZimNpD6DkEDX5gjckUXvmDzYw3fsiQAQLBtxa4',
  '6DR4NsHBcXDpVjF4CWdFvQPazff17J78D2EpTsTdevo4',
  '6HMs54Sa5DpKst5tu1YtSREybQMMngu9NW4oTESLQHzY',
  '6Km67toBWDE6fz26FZtcMHhtZZzmt8AXc9Xa41QpLimG',
  '6R7LarhugacHiQsZVSsjdNBkGrmjfU24eXuQGUEYJ36r',
  '6Z7T66EqjqQAXq8VQZLKPYs5PEpB1Z6RioEN79jzJkTP',
  '6aY9n43ziZd6zZmnV3Bd6NVjxxTUhHTv2MRHweDumn6c',
  '6c9M6X1xx6mus82wmTsZzkmfUFvn7cLaafDkhmS7iGCv',
  '6mQsn8BMURQDWS4GSYqRF2HyqpVfDKeyQZotZ1WsKrqy',
  '6t11M6W5QEFA2kwuQ18GJe81CWQbN1FTNLmgNyx4rUS8',
  '6uGE1t2Bpayce9XxxxaZadjK8f1zUuhn7fiVSvYKdsjp',
  '71nhMw36HHvpxkcABVZndrCUbkjFZVcnQFhLXqotmeUk',
  '72VUpRoxLRoZoTfUEvCh3aEhv2sAHH2E3VaatbVBtoq9',
  '755iAH8FB3EGZQAXN65ueSXpsu1MLpnH9GF9gz2Tr6pr',
  '7FQknLZHSxfte3xkhA9n7MEodC4nZkFEins9vEuQX1u2',
  '7HV2ckditZa8ifYRJG2GQUdKeGrqQXVTaxDmMR5uAhCz',
  '7P7VZtTMPPdW6dxt1WvqCe8Lp2GrZiZn1cnBa3nH5s4Y',
  '7QPQ7E8y5iW1Kegs6XTYnPMVFjsaW19ahrifSAVF2d4S',
  '7YReeXRwuD5CKi7yzzKSob8Y9LcKygTQonJjGxWJVpJG',
  '7i2BjTjvVE9th4Qwm2C6WCXMiGDDSizU4KYtwVnu5njd',
  '7kSyh5V9xdomnFFNXP9XpXTJbqmo78R8AFfsbbutGxHN',
  '7mzpPrkC6uXoWvEyHShUk3x5TFALWHYtoZm8cMnAJFDy',
  '7oFbyiYYoCktLSaJgTaVfg7qpFe4qXSBhg7tbvBU86Sv',
  '7qsotw8AfmUrPdXZ729AmeHg7asTG3uPfwBcTcH6iPHr',
  '7woDBtFvQzBRkxtVQaMFAkqNTzNtoVYsVd1vbpqcakQX',
  '7yHFruxoA7cXc9JaSGeYE9rQhNWt2TnpRHXPudAWGPTs',
  '88JRCbhfjkwAsv3gahpmeFM4DvAesRunArdwqTWZKPkT',
  '8BBnh6Ghpwcb4siXjMWexCVrsTfFuSMBjsbK3v454E8J',
  '8CoHMjxZVjHLjgUNkkCHXhjjEv7vzHpGLuuD5CsVCKAj',
  '8DTXkZ7PWews2gqccPHuB3zjfwT5hAXnB76AwJhRVfaE',
  '8N77V6bSvpx6L1KRkNhFBjpycfkTCesp3DrwZ2AwWiyJ',
  '8QUjMsZQC1D5vwD1dxGzpw2cs3dDsHZH94dQPjCGak1Q',
  '8cMwNGUbQ78cqBzW17DLNsQeJtKwEx5E2iPqvZjNGNui',
  '8gDmLhdLwdYByrB2d7SkCM1YnnzTrk1ep6QLYa1JRzrc',
  '8rNKmozoyQbcdXEDPZSi42AXCeH5t7ZNNemf8C2khqrw',
  '8uGGQYit1Z4Z5kJhAzYZJibpoioQEpDxJ1GRuorBfYxa',
  '8uL3BJejkjcceAu2hHMiZqUPoeUXZhi67C18BoRpx8ms',
  '8wPtKWSayXqaPyBvms21FiCaCLcyAByGGm4YsaxDuMNL',
  '93sMykffJjXfxLNVnVo7ZiVtmota3NYVzqBt2mqQdiS',
  '9ARUTzda2J5JW3xhYb7mvoEG17ef2tgNUePKikZTECGv',
  '9BkCciYd1jaBUvL1JPuTJPE6cyP85z26J6HkbHZLoj4p',
  '9GMB27qT2aKpLTXuWQrg3X6ZpJsk9q4yRhhRnWicSvtV',
  '9HtW3xBn2m9Dg4S576NsbpiT31EurvcXhdhwT3G9fANj',
  '9KQgPY6mGvop8U7K5Vz5zkW36qqU1HZHssL6c4a2Leyk',
  '9deqRcPkD7142uAY4bG69TLC8YPeLmnXcTEc8vc2KBxJ',
  '9i8hKqe6f1cjHNpKcqe6tbAAevieRcv8XkWGDTLsPiej',
  '9j9bKuPBdDXgnpzFgsnXyEJTyXjUj6jkH1tNeNi5oNsf',
  '9pZd5RwNq5a2qqSf3PX7ZAPbwyDAZX9BuqYxrryAVbNv',
  '9pmCYKZz3ztS3qU91jw8ZZdWok1HQn2s6rtBPJ1jxeD1',
  '9qqVyFCq9i1YkyTyXALPqQssmaJ6mEFzfEtAQVqtLTyV',
  '9vhos7CZzYjj5fc1W1qDhk9av6zYcEM4egQTAPaaRtHE',
  '9z9KbsTiqARMwvr8N1MTxXRjY82UdLgK25Vd4cK7Nufb',
  'A4Sqv8Pdy7QmD5EaYaunS6hBKmCKE3zRiD8igm9JiEPD',
  'AFw9PCa78579nxJHDzczrtZdDHFzPLDZMpB1Br9osuJe',
  'AR7K3vSrTcjw79weNZyPZe9GVz41mUX9Wc6sSRC5x4jA',
  'AVLTrfjVfcDDCWKDGTrw6SgkNuFaU5SgS7uvcecK9Lmd',
  'AX5XYDyYwYdQ6GKsoHeAzXp42rjwVStdN1KaXRbnNQXv',
  'AXBdG4UpXi6UDn3MHsMigHwv8LtizQammruXYzz6pxCu',
  'AZszA9dBMmoyg5b5rdzZmQmYzTyTDUirbHGKhz6RCGfp',
  'AhgwqGZk8tUDRrWJ1YDgq3tHo8yN7DLjMwjUdEJ3QwsL',
  'Apvd3vRa8N8M4uocWoi5EZhMT13vuvsgYFaLWiSxNExv',
  'AvKzWUFJHfpD555Q8kjix9AdwXytfgDrQyjitznX1rW8',
  'Aypf2qzPDMgdFKPnd9gM58VjU3z7YgwFHN4oRihxUuzJ',
  'B1qH8Kfz9mY61xfgum68aSRaqh5SpW1VzYtPZEDkyMoL',
  'BBMwLccnzgESb7NCjPNWaBhmfsGwvnRKAJYjASGnt1E7',
  'BF7tDv4mioDihporcViVarLKcXo8k6Vsdj3x6NBgTCwv',
  'BGaX8mRqVTUVT7BErPb1XTt187njm7bJV8BjmtR8vFSX',
  'BJDAUiBkwgUvCWJS1pvEK7Nky8PR98NE4ogf8fkFe251',
  'BPigaeC7Uy8PrsZDE9nrXYCbnBqsXuEX9SdeAiZjx8Zp',
  'BUkfJaLbYBb6VQiaJKzP2i76t81YC52kuJPAT1tgnqnX',
  'Ba5jzPRrkvkdKbKYFZ1tDrdwyZ2K33vsfrePHwtjJU9c',
  'Bbvyet65AgZX7vsFFL4PhqWiZwbTb3fnsVvkqMdWCbmp',
  'BdpTR4cRSpyh8MgAkQuScAi3pwnjQ74cuK6bhuCz86n9',
  'BhAJGCgTovJhEbxa3CCh7DQKjLFNoqPxUVyfjTVHeChL',
  'BmSJf4eFbvjBAsZ95TpaK226HmPG9TH1yxUeq74WJU2A',
  'BphWFhw7JPS6KqmhS9FLF1L9pquVWCcgcywzULpcUTWq',
  'BrYR6VnHtsSTkf8CExVTezgQwvXkncJnotHtFYk5aj87',
  'C2aneB1c1BHW4TvfoBt2jyZEu6xQvQDfnTqfTUedvdcX',
  'CBR5Zkowg4orgr8PvY6P81LVqZEFvHcKByXSzPrBoVJh',
  'CEBJr5pidX4HdajyTZEGkrDcZLfwCVUhMdUANdH52F9E',
  'CPsnqBJMnWHrWqh3eDCT4qWS783gaQqfsxvfENJumJKB',
  'CQ1AmGRchhVgKE8b2uE573R2eNmWKGv73ZtyGqRv1wxF',
  'CYb329G96VSwWU712i8FPVdCY7Vcu6aC6gdyRm2bh8LU',
  'CZ6nDaoqLcFSLAdpHpHMDbYeLMSHhooqCZGjdScXMaCf',
  'Cdapo2ySy29KMgmmr3pYHYFHfgMW5gjixuueT9gztPmM',
  'CfPHtvgpDtgQc2fLcWFU4uosfzz5Dr8VcAaKTB963XJE',
  'CgLzy3QepsN4wxm28YNTZDiHkenS4eDLYJQPx8QYuiLR',
  'CmGzAsC9DL65CDHsUYtPh54ft1BPuQzJhNEsF1BvUzv5',
  'CrkJ6xqkFTRjHNSAnrcSD7Dys3xvD91oWPx3y9Qx4UvC',
  'Crpu5zXgPYZMM7NGx61WtfMjzdfFCFoy2asvHMmmSwZm',
  'CxRFjvWRXt3bza5k86wywokK7TJXtjGqi195cysyiCfX',
  'D7Z6o9YR6uxHfHvFCpjwtSmrK5aAPuq2xbdJqiFyyZyh',
  'D81Udr4s8cwkJ3WeeQmdCv9Kj19ZX1oGZr9gPQUPu7H3',
  'DADZ6GWsYGHeu1VgxcAGFKqm8FqYcdKGfGy9tng62BHE',
  'DJKsESGon7bnY4pbho3wRdnQCSuMVMTHXudhcKopbLzf',
  'DW1KGYTmMx9bDYTzhtvkcQpPswE2bhgkpmittwBxpQ5R',
  'DcBnoqu56LDvWVnaaJ929CnQWWoFn3dqE9ZaAUu8UQWU',
  'Dgmu6NUHZ1awPYBEffADFvqyExqnwbtyJGUgBscXSaY1',
  'DiTATb1RA6W2hTLUPrMeEHYRXmzaZPyzy37xp5miaVbk',
  'DjLzCxW9fuAKQFFowReb9BVTjbYUVqyib3GjD52Su3Bf',
  'DnnNYT5AKwv32uG87ZuDbCrB93SNY7rSHaLp6RcUC2oK',
  'Dpk6dnQ7E4q8w4BwZ4x6wwBHwQ8v8FaiCmPnNR3P1tL9',
  'DqA99NSA5q2fHsn2vgr9Lu5YmZzyzHzjzzWdgacJXvWk',
  'DqVeaZkYvx3Qrbzr8hddmbJsa7yvusJVNuDe8E8Z8EaN',
  'DrU92zaU7Ma5J6uBbeygix2UuFmiS6rZFQKm2CxiqPtp',
  'DrxVRpBaHqqE9WVhAj5HfaLuZTMn5G7v6pfeZcuhmQE',
  'E2KeTf76udpJU7y3nSUiu1EnttShimdak18xWCArX3mU',
  'E8L1nLMv2kAPLWKFhXhXGf1eGKS3pamPfGQnvVSrdM3i',
  'E8wTRzGUR6hLyDUNZiALkNemyuUxrHeHVkE38KNypGzU',
  'EA62SjAShpEbwfxLSq1GmT7CxtxygP73bFqoeTthtMCR',
  'EAqgihxnETLmVEmfNtKPKVF83CbNVyuXaCZQGTSyriCX',
  'EDCzR1GtpguGJfysWsJ5EqNZB1TNiY7ESbqKsiLXWx1g',
  'EH9PUnjWnxeTK4Vr6bVCF4KjVVKFrgwBF1sFq7MMKJnQ',
  'EHyXaUjbmfzNYJsuj9TjdxzieWNiVYPxiycz475rAC5u',
  'EJtt9qNzEPuBrZxGCu9ED3wn3FDMLJpWTYgBSX6WHyxk',
  'EMWjxdiP7tJdJnrjQY4bMbkmy8E5qXZzs1Za9WHwgmoq',
  'EP881AowgrZ6yoir76L63iNfnq6CehvbnpLULGKx6ZaR',
  'ETKExAyQm9QUhMzWPmdGCKR2JavYxhzbp5ofLz2hNvbA',
  'ETyzaQsj5ZbhVpnLKMmwLCz7eWm6kxVXq9kbkeHWrt5q',
  'EUkwXA2KNif3brjSj4XKtWVeandEX3PMo4ecjbgRBypy',
  'EVLFZ9mhX55jNgzzG812yM2uLFkxB1kuA8mt1KsV48R5',
  'EXGQT6Uzv1px897s5dJ9QzNzCHihvPRkA2j527aXXWXb',
  'EagR58fRPfKv1WzCDTGsoxSvmphpjA4hw4eMG9DjAsqt',
  'Eg2ttEA854kpiKbvRBsFQvHooJowyJ211vgjdtEKDkii',
  'EnAktwNqxBZNfZDVE2jhJJpTyj5rjNQgzadA3QCH9wt',
  'ErFaXbFFVzYreCSRKs7eJmM3e3wcc2PbXnFTSxYeH7Xs',
  'ExtHWoaCTYYmiHfWSUVehrm9ZEND4Be6uBBMBRip812D',
  'EzzDidRXMBMQDXNxZocoD3DohWPz9gQwG3jfffXg2ZaC',
  'F6Kosdoksrx78xN5tLpJ7fuX7gDvXDuzjjfMM1Jsht6M',
  'F78nCDxTLV9J7Hzdab7KFEysWm8VV89mwVrP9N7eVR27',
  'FBo68CyYDiyPwpXsByhNsXnyEmzy48UAHLUw7nHXvEcZ',
  'FLL7wibVAXq8s78SZ5gViCsctMrk5Ah5mYJPqLbkgWGm',
  'FRBktF1sxV9jmxR5ziViHN4U1gSCF7CieZ2fzYtxw5Y6',
  'FRyoR8a93vwmQNtbeUVqUawezkAaXeW2D6hggrbrs23F',
  'FTwnUwWrCfAQDLzYCanZn5FgShAQArToMsBJcCGMRWeq',
  'FUWc3cpZH5Q1Pffaiuojucnq8Wackyokxr5ixtEPHy8h',
  'FY41xgCyqpxV8BRZWF471arQCh4W1cPyyQw9TGe7Z3rX',
  'FbK5xkfAX7fLtqwY7Lqfnku6Na28zdswHekjBcGqY4FN',
  'Fc6nH6uuXrn77NNkDgmhg8KubZs7o2rVAyZyuoLAYhc8',
  'FfeBvvHV7y8nKMgnwmNFwL7tpvTwd5de7XJ8dkpnUxvz',
  'Fg9X28uL3KLu9ZerkkPfikZQJ2srB2DvKXBrGsaZVqrF',
  'Fhp7ntPbe4zuMbqRxRdSp2Q8mD38Pw9ViRuQigkVN41F',
  'Fisyi8ue4wUKxosQvgUm7D78mzn7BMFGtkYxWYBjvP5v',
  'FpaERNULwyb5WCEas7UWyLVPog7aP6kkQj8YxF8ZoEXL',
  'FpbisuWkC2YhY51UbdosCemgwM3mWcGcwzFks5dUE9rg',
  'FrufV5o3TC1zYP9FzRfrFZKo8mC8GDQssKsdoFFWTxLN',
  'Fs6a3UR3BnDZN7hsH9TLCUqFV8qtP8UsZQ1wawtGCHiK',
  'FvxGAwebfu6zVAS8WMTi9QgTCVa2cvU3cFnWtFXW6a8j',
  'FwNWLVFMWbogSzGYvqfS1i9MtPEcGbLGYN5TjL7niJUK',
  'FxgSY1aWWogX4NjVe5LzQJiN6uGgYa6PKuxgRKKQcz2k',
  'FzU6nSgPrRgpm5AZgmLHKfp4pCyftYehQDmXN8tovCEV',
  'G56LRdYPnfWrihKGb9tQHB3i74UoZUZJwbm4iARXmFT6',
  'G6WH63Nb7E7mPTMRY9JkDpjHQ7VgmrkNGHj8wkn3x99R',
  'G6zUKSajiLntvDHMFEFtcyoY4hef1pB3WRCiEXrcek1s',
  'GBYJEL3tfSh7SyGcMZG18nuq41VVQ9d3actYnrZNy4UN',
  'GFFHcbsxSCW6Fd843L3gCVGvXBLfhtth8aYJdAxsC45h',
  'GHdXoMqYo651x34u84PViTFeZYEU89AwFSLtHcoAkDd7',
  'GSRmRLZkSekDh1owFJNgGvDoVfQr69QLMvYYfTPkYHtX',
  'GY5eaRTaS8Hqh9ChoQ27R1gb8wWkejDtRq5Krbnh4be2',
  'GaTD4Ld7Yuuv493Ehv99eeQeWoqB2eLWkUmY8gtnj25r',
  'Gfx2mDUnSxhch67LaNMqJTeVYRiGguyR3yrrWoMx6Nff',
  'GqjfUDiLFumF9EXDKrfBMuwUkFxpKwbbEV2HtM6CmPHg',
  'Gr8S2ZuTR1GKJEWgE5jV4o9bYrCysNjAuwG8p8XzDaw2',
  'H1WND8cLHFTZc4Kyuk4qKUEbP1CDmfRmke4qmMWabcqU',
  'H1iHCKqcL8S4Vw31hn6V9xnHHnb6SuHp7LSYHAgiFJKk',
  'H4iWM7UtfEHjs7SRYmxohYh7mWkq43bkjummLrkZwWfy',
  'H6nZrRsw226LiDiYaVwUBmcZNgNQxYfcmfNtGzVEwp67',
  'H7X2u4xYpZxmP4UiMRWiStukk4KJEQUxqGkKb49VkCKt',
  'HBjRFTdodqCpdRox1gv447LXxTQN4hjLoPGoWrpYSKzG',
  'HBxm8qC6m6JehnrhmJWzL3ihaiH6Btd8Qc75dvJEjgKQ',
  'HCsHNEzPFMpExZKdATjyswPyLDYTtYAD8zwV82R154aN',
  'HFsF81UDSfCjtTVBBiiR6SeDAhtHSQti4VQwxyNbPwfe',
  'HGfazQXgVzMVvoPuS5f4woAiGMfno6BHPBQppLYUkCUd',
  'HJ2SjN6BHJNu71pLrVhUptNurvCh6JP8b4pEWKp43ofg',
  'HK33LMq71gcViUVK15awopkL8zN4bcLSKN3LcxeD5mtC',
  'HKUrjiR5S1irf37E3MBdoNZxWDVBJXKw8sUpVBUpr1A7',
  'HUX78boTuquCcTYEUfsyxkSaLqYfLrXXi6ejEjQavMq1',
  'HaDukNbUXV4SrEPqJ2Er7NuQW3PXhMvwvsJth3oMQYye',
  'HasanLU2wP3gHXkYP11fX62HeuqJw7xAChQ1TtkwM5A6',
  'HbjZsHqCesosJGwqakCkriN4swcS43nM3LZafM2Kku3d',
  'HgQw8visPXo7T4eCsEVHHm34rRBzPxRPcVBb1caWkRdz',
  'Hww7HTJxJXnFEHjKr4yTav4DuhVM7UV54i9r78UDP2FM',
  'J44xXDreNotTy9pokcjS4Av9c5dHuZenXu27ZDwmdoXi',
  'J9TQQ1z6JjVtMvrCX8xcjK7WSwePNyZxXDYrbBGzGRLZ',
  'JA6ykHUEbbRzjYxiz4zKVh5WAjeUPDC236V2TxPjjMTc',
  'K1bjR1gD9ABKrpMQYPVDhXuL3HTctYAdDKMfBsiQ9Tq',
  'Lf6SQj8x93sU19Z5yGWr732nAMZmADWZ9M57dUBJqT2',
  'YUWnoNwrnFN5E3hcZouYqA9B9QtNx8eZPpkXRRQMTyr',
  'Ym8dXN4ntXsBANAHLD9kNy5tGPgT3rMfmvVJU2USCi6',
  'ZgDbnXR9sTh2baiSf4wE9ZK6Qn5DdDZCHjpNce6Uv9D',
  'cBfMPiHfkU7zk6puuYMqTf3ewnRVQwfAWbfXJmmiAVM',
  'cByzomQUnSmV3n4Xq6pWWmVgM1KoSmMTrupbRhA43o7',
  'djaPLpeyUus3tPPgYMP3qU83BCubynZg4eCVEuShRec',
  'kDZqoLukgMXFvYnveMuVFZEztpRQU5ooDasYtJ9eExY',
  'vU4ZGWR1Ko74bo5hPB81m1sddtJ4UB6Sz3YNmae8TAA',
  'w74fbi4RjzVR7gzduRNxoMuEMxQLbJ7dziW52Tk1Q6b',
  'xmzxFmPsZ7eiCUbdDeLour7hPSRp2erQib2aXCuF5jV',
]

// ------------------------------------------------------------------- Base58 helper
const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const B58_MAP: Record<string, number> = {}
for (let i = 0; i < B58_ALPHABET.length; i++) B58_MAP[B58_ALPHABET[i]!] = i

function decodeBase58(s: string): Buffer | null {
  try {
    let n = 0n
    for (let i = 0; i < s.length; i++) {
      const v = B58_MAP[s[i]!]
      if (v === undefined) return null
      n = n * 58n + BigInt(v)
    }
    const bytes: number[] = []
    while (n > 0n) {
      bytes.push(Number(n & 0xffn))
      n >>= 8n
    }
    bytes.reverse()
    let leadingZeros = 0
    while (leadingZeros < s.length && s[leadingZeros] === '1') leadingZeros++
    return Buffer.concat([Buffer.alloc(leadingZeros, 0), Buffer.from(bytes)])
  } catch {
    return null
  }
}

// ------------------------------------------------------------------- CLI (strict fail-closed)
export interface CliConfig {
  mode: 'plan' | 'dry-run' | 'execute'
  execute: boolean
  explicitExecute: boolean
  explicitDryRun: boolean
  envDryRun: string | undefined
  skipFlush: boolean
}

export function parseCliArgs(argv: string[] = process.argv.slice(2), env: NodeJS.ProcessEnv = process.env): CliConfig {
  const hasFlag = (f: string) => argv.includes(f)
  const isPlan = hasFlag('--plan')
  const explicitExecute = hasFlag('--execute')
  const explicitDryRun = hasFlag('--dry-run')
  const envDryRun = env.DRY_RUN
  const envAllowsLive = envDryRun === '0' || envDryRun?.toLowerCase() === 'false'
  const execute = !isPlan && !explicitDryRun && explicitExecute && envAllowsLive
  const mode: 'plan' | 'dry-run' | 'execute' = isPlan ? 'plan' : execute ? 'execute' : 'dry-run'

  return {
    mode,
    execute,
    explicitExecute,
    explicitDryRun,
    envDryRun,
    skipFlush: hasFlag('--skip-flush'),
  }
}

// ------------------------------------------------------------------- In-Memory Zero-Leak Vault Resolver
class ZeroLeakVaultResolver {
  private readonly vaultDir: string
  private readonly cache = new Map<string, Keypair>()
  private readonly missing = new Set<string>()
  private vaultIndex: Map<string, Array<{ secret_b64?: string; file?: string }>> | null = null

  constructor() {
    this.vaultDir = process.env.CLAIMS_VAULT_DIR || path.join(os.homedir(), 'claims_run_2026-11-24')
  }

  private ensureIndex(): Map<string, Array<{ secret_b64?: string; file?: string }>> {
    if (this.vaultIndex) return this.vaultIndex
    this.vaultIndex = new Map()
    if (!fs.existsSync(this.vaultDir)) return this.vaultIndex
    for (const fn of VAULT_FILENAMES) {
      const fp = path.join(this.vaultDir, fn)
      if (!fs.existsSync(fp)) continue
      try {
        const parsed = JSON.parse(fs.readFileSync(fp, 'utf8')) as {
          sol?: Record<string, { secret_b64?: string; file?: string }>
        }
        for (const [pub, rec] of Object.entries(parsed.sol ?? {})) {
          const list = this.vaultIndex.get(pub) ?? []
          list.push({ secret_b64: rec?.secret_b64, file: rec?.file })
          this.vaultIndex.set(pub, list)
        }
      } catch {
        /* ignore */
      }
    }
    return this.vaultIndex
  }

  resolve(pub: string): Keypair | null {
    const cached = this.cache.get(pub)
    if (cached) return cached
    if (this.missing.has(pub)) return null

    const recs = this.ensureIndex().get(pub) ?? []
    for (const rec of recs) {
      if (typeof rec.secret_b64 === 'string') {
        try {
          const raw = Buffer.from(rec.secret_b64, 'base64')
          const kp = raw.length === 64 ? Keypair.fromSecretKey(raw) : raw.length === 32 ? Keypair.fromSeed(raw) : null
          if (kp && kp.publicKey.toBase58() === pub) {
            this.cache.set(pub, kp)
            return kp
          }
        } catch {
          /* continue */
        }
      }
    }
    for (const rec of recs) {
      if (typeof rec.file !== 'string') continue
      const fullPath = path.isAbsolute(rec.file) ? rec.file : path.join(os.homedir(), rec.file)
      if (!fs.existsSync(fullPath)) continue
      try {
        const txt = fs.readFileSync(fullPath, 'utf8')
        try {
          const parsed = JSON.parse(txt)
          if (Array.isArray(parsed) && parsed.length === 64) {
            const kp = Keypair.fromSecretKey(Uint8Array.from(parsed))
            if (kp.publicKey.toBase58() === pub) {
              this.cache.set(pub, kp)
              return kp
            }
          }
        } catch {
          for (const m of txt.matchAll(/(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{85,90}(?![1-9A-HJ-NP-Za-km-z])/g)) {
            const b = decodeBase58(m[0]!)
            if (b && b.length === 64) {
              try {
                const kp = Keypair.fromSecretKey(b)
                if (kp.publicKey.toBase58() === pub) {
                  this.cache.set(pub, kp)
                  return kp
                }
              } catch {
                /* continue */
              }
            }
          }
        }
      } catch {
        /* continue */
      }
    }
    this.missing.add(pub)
    return null
  }
}

// ------------------------------------------------------------------- Helpers
function round(n: number, d = 6): number {
  const f = 10 ** d
  return Math.round(n * f) / f
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`
  const serialized = JSON.stringify(data, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2)
  fs.writeFileSync(tmp, serialized + '\n', 'utf8')
  fs.renameSync(tmp, filePath)
}

async function rawRpc<T>(method: string, params: unknown[]): Promise<T> {
  for (let attempt = 1; attempt <= 8; attempt++) {
    const res = await fetch(RPC_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    if (res.status === 429 || res.status >= 500) {
      await sleep(500 * attempt + Math.floor(Math.random() * 250))
      continue
    }
    const json = (await res.json()) as { result?: T; error?: { code: number; message: string } }
    if (json.error) {
      if (attempt < 8 && (json.error.code === 429 || json.error.code === -32005)) {
        await sleep(500 * attempt + Math.floor(Math.random() * 250))
        continue
      }
      throw new Error(`RPC ${method} error ${json.error.code}: ${json.error.message}`)
    }
    return json.result as T
  }
  throw new Error(`RPC ${method} failed after retries`)
}

async function getMultipleAccountsRetry(conn: Connection, pks: PublicKey[]) {
  if (pks.length === 0) return []
  const out: Array<Awaited<ReturnType<Connection['getAccountInfo']>>> = []
  for (let i = 0; i < pks.length; i += 100) {
    const chunk = pks.slice(i, i + 100)
    let fetched: Array<Awaited<ReturnType<Connection['getAccountInfo']>>> | null = null
    for (let attempt = 1; attempt <= 8; attempt++) {
      try {
        fetched = await conn.getMultipleAccountsInfo(chunk, 'confirmed')
        break
      } catch (e) {
        if (attempt === 8) throw e
        await sleep(450 * attempt + Math.floor(Math.random() * 250))
      }
    }
    if (fetched) out.push(...fetched)
  }
  return out
}

async function getBalanceRetry(conn: Connection, pk: PublicKey): Promise<number> {
  for (let attempt = 1; attempt <= 8; attempt++) {
    try {
      return await conn.getBalance(pk, 'confirmed')
    } catch (e) {
      if (attempt === 8) throw e
      await sleep(450 * attempt + Math.floor(Math.random() * 250))
    }
  }
  throw new Error(`getBalance failed for ${pk.toBase58().slice(0, 8)}`)
}

export interface PlannedV1Tx {
  label: string
  wallet: string
  signerKps: Keypair[]
  nonceCount: number
  expectedGrossLamports: number
  cuLimit: number
  ixs: TransactionInstruction[]
  closedTargetPks: PublicKey[]
}

export interface ExecutedV1Receipt {
  label: string
  wallet: string
  nonceCount: number
  dryRun: boolean
  status: 'SIM_OK' | 'CONFIRMED' | 'FAILED'
  txBytes: number
  cu: number
  sigVerify: true
  replaceRecentBlockhash: false
  expectedGrossSol: number
  simDelta331Lamports: number
  simDelta331Sol: number
  simDeltaWalletLamports: number
  targetsClosed: boolean
  sig: string | null
  error?: string
}

async function simulateAndMaybeExecuteV1Tx(args: {
  conn: Connection
  manager: Keypair
  plan: PlannedV1Tx
  execute: boolean
}): Promise<ExecutedV1Receipt> {
  const { conn, manager, plan, execute } = args
  const payerStr = manager.publicKey.toBase58()
  const uniqueSigners: Keypair[] = [manager]
  const seenSigner = new Set<string>([payerStr])
  for (const kp of plan.signerKps) {
    const k = kp.publicKey.toBase58()
    if (!seenSigner.has(k)) {
      seenSigner.add(k)
      uniqueSigners.push(kp)
    }
  }
  const nonPayerSigners = uniqueSigners.filter((k) => !k.publicKey.equals(manager.publicKey))
  const inspectTargets = plan.closedTargetPks.slice(0, 4)
  const inspectPks = [manager.publicKey, ...nonPayerSigners.map((k) => k.publicKey), ...inspectTargets]
  const inspectAddrs = inspectPks.map((p) => p.toBase58())

  let rawBytes!: Uint8Array
  let txBase64 = ''
  let lastValidBlockHeight = 0
  let simUnits = 0
  let simDelta331 = 0
  let targetsClosed = true

  for (let attempt = 0; attempt < 5; attempt++) {
    const bhResp = await rawRpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>(
      'getLatestBlockhash',
      [{ commitment: 'confirmed' }],
    )
    lastValidBlockHeight = bhResp.value.lastValidBlockHeight

    const compiled = buildV1Transaction({
      feePayer: manager.publicKey,
      recentBlockhash: bhResp.value.blockhash,
      instructions: plan.ixs,
      config: {
        priorityFeeLamports: DEFAULT_V1_PRIO_FEE_LAMPORTS,
        computeUnitLimit: plan.cuLimit,
        loadedAccountsDataSizeLimit: 67_108_864,
      },
      signers: uniqueSigners,
    })
    const wire = inspectV1TransactionWire(compiled.serializedTx)
    if (wire.version !== 1 || wire.feePayer !== payerStr) {
      throw new Error(`OPSEC VIOLATION [${plan.label}]: invalid v1 wire header or feePayer`)
    }
    if (compiled.txBytesLength > MAX_V1_BYTES || compiled.txBytesLength > V1_MAX_TX_BYTES) {
      throw new Error(`WIRE OVERFLOW [${plan.label}]: ${compiled.txBytesLength} B > ${MAX_V1_BYTES} B`)
    }
    for (let i = 0; i < compiled.signerPubkeys.length; i++) {
      if (!verifyV1Signature(compiled.messageBytes, compiled.signatures[i]!, new PublicKey(compiled.signerPubkeys[i]!))) {
        throw new Error(`LOCAL ED25519 VERIFY FAILED [${plan.label}] signer[${i}]`)
      }
    }

    rawBytes = compiled.serializedTx
    txBase64 = Buffer.from(rawBytes).toString('base64')

    const preBefore = await getMultipleAccountsRetry(conn, inspectPks.slice(0, 1 + nonPayerSigners.length))
    const preLams = preBefore.map((a) => a?.lamports ?? 0)

    const simResp = await rawRpc<{
      value: {
        err: unknown
        unitsConsumed?: number
        logs?: string[]
        accounts?: Array<{ lamports: number } | null>
      }
    }>('simulateTransaction', [
      txBase64,
      {
        encoding: 'base64',
        sigVerify: true,
        replaceRecentBlockhash: false,
        commitment: 'confirmed',
        accounts: { encoding: 'base64', addresses: inspectAddrs },
      },
    ])

    const preAfter = await getMultipleAccountsRetry(conn, inspectPks.slice(0, 1 + nonPayerSigners.length))
    const concurrentMoved = preAfter.some((a, i) => (a?.lamports ?? 0) !== preLams[i])

    const val = simResp.value
    simUnits = val.unitsConsumed ?? 0
    if (val.err !== null) {
      const errStr = JSON.stringify(val.err)
      log(`  [SIM FAIL] ${plan.label}: ${errStr} | logs=${(val.logs ?? []).slice(-6).join(' | ')}`)
      return {
        label: plan.label,
        wallet: plan.wallet,
        nonceCount: plan.nonceCount,
        dryRun: !execute,
        status: 'FAILED',
        txBytes: rawBytes.length,
        cu: simUnits,
        sigVerify: true,
        replaceRecentBlockhash: false,
        expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
        simDelta331Lamports: 0,
        simDelta331Sol: 0,
        simDeltaWalletLamports: 0,
        targetsClosed: false,
        sig: null,
        error: errStr,
      }
    }

    if (concurrentMoved) {
      if (attempt < 4) {
        log(`  [bracket retry] concurrent balance move during ${plan.label}; retrying...`)
        await sleep(500)
        continue
      }
      throw new Error(`CONCURRENT_BALANCE_MOVED on ${plan.label}`)
    }

    if (!Array.isArray(val.accounts) || val.accounts.length < inspectPks.length || !val.accounts[0]) {
      throw new Error(`SIM_POST_ACCOUNTS_MISSING on ${plan.label}`)
    }

    const postFpLam = val.accounts[0].lamports
    simDelta331 = postFpLam - preLams[0]!
    if (BigInt(postFpLam) < MIN_POST_331_LAMPORTS) {
      throw new Error(`FLOOR_BREACH on ${plan.label}: post331=${postFpLam / LAMPORTS_PER_SOL}`)
    }

    for (let i = 1; i < 1 + nonPayerSigners.length; i++) {
      const postW = val.accounts[i] ? val.accounts[i]!.lamports : 0
      const dW = postW - preLams[i]!
      if (dW !== 0) {
        throw new Error(
          `OPSEC INVARIANT FAILED on ${plan.label}: signer ${inspectAddrs[i]!.slice(0, 8)} delta=${dW} (expected 0)`,
        )
      }
    }

    targetsClosed = true
    for (let i = 1 + nonPayerSigners.length; i < inspectPks.length; i++) {
      if (val.accounts[i] && val.accounts[i]!.lamports > 0) targetsClosed = false
    }
    if (inspectTargets.length > 0 && !targetsClosed) {
      throw new Error(`TARGET_NOT_CLOSED on ${plan.label}`)
    }
    if (simDelta331 <= 0) {
      throw new Error(`PROFIT GATE FAILED on ${plan.label}: simDelta331=${simDelta331} <= 0`)
    }
    break
  }

  log(
    `  [SIM OK] ${plan.label}: v1 bytes=${rawBytes.length} cu=${simUnits} sigVerify=true ` +
      `delta331=+${round(simDelta331 / LAMPORTS_PER_SOL, 6)} SOL deltaSigners=0 closed=${targetsClosed}`,
  )

  if (!execute) {
    return {
      label: plan.label,
      wallet: plan.wallet,
      nonceCount: plan.nonceCount,
      dryRun: true,
      status: 'SIM_OK',
      txBytes: rawBytes.length,
      cu: simUnits,
      sigVerify: true,
      replaceRecentBlockhash: false,
      expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
      simDelta331Lamports: simDelta331,
      simDelta331Sol: round(simDelta331 / LAMPORTS_PER_SOL, 6),
      simDeltaWalletLamports: 0,
      targetsClosed,
      sig: null,
    }
  }

  const sig = await rawRpc<string>('sendTransaction', [
    txBase64,
    { encoding: 'base64', skipPreflight: true, maxRetries: 3 },
  ])
  log(`  [LIVE SENT] ${plan.label}: ${sig}`)
  const conf = await confirmByPolling(conn, sig, lastValidBlockHeight, 90_000, Buffer.from(rawBytes))
  if (conf.err) {
    const errStr = typeof conf.err === 'string' ? conf.err : JSON.stringify(conf.err)
    log(`  [LIVE FAILED] ${plan.label}: ${sig} err=${errStr}`)
    return {
      label: plan.label,
      wallet: plan.wallet,
      nonceCount: plan.nonceCount,
      dryRun: false,
      status: 'FAILED',
      txBytes: rawBytes.length,
      cu: simUnits,
      sigVerify: true,
      replaceRecentBlockhash: false,
      expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
      simDelta331Lamports: 0,
      simDelta331Sol: 0,
      simDeltaWalletLamports: 0,
      targetsClosed: false,
      sig,
      error: errStr,
    }
  }
  log(`  [LIVE CONFIRMED] ${plan.label}: ${sig} (+${round(simDelta331 / LAMPORTS_PER_SOL, 6)} SOL -> 331n!)`)

  accruePendingProceedsSplit({
    source: 'durable_nonces',
    grossLamports: BigInt(simDelta331),
    label: `${plan.label}:${sig.slice(0, 10)}`,
    dryRun: false,
  })

  return {
    label: plan.label,
    wallet: plan.wallet,
    nonceCount: plan.nonceCount,
    dryRun: false,
    status: 'CONFIRMED',
    txBytes: rawBytes.length,
    cu: simUnits,
    sigVerify: true,
    replaceRecentBlockhash: false,
    expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
    simDelta331Lamports: simDelta331,
    simDelta331Sol: round(simDelta331 / LAMPORTS_PER_SOL, 6),
    simDeltaWalletLamports: 0,
    targetsClosed,
    sig,
  }
}

// ------------------------------------------------------------------- Planner
async function planDurableNonces(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
): Promise<PlannedV1Tx[]> {
  const pks = GLOBAL_CLAIMABLE_NONCE_ACCOUNTS.map((s) => new PublicKey(s))
  const infos = await getMultipleAccountsRetry(conn, pks)
  const byAuth = new Map<string, Array<{ pk: PublicKey; lamports: number }>>()

  infos.forEach((acc, idx) => {
    const pk = pks[idx]!
    const pkStr = pk.toBase58()
    if (FORBIDDEN_NONCE_TARGET_PREFIXES.some((p) => pkStr.startsWith(p))) {
      throw new Error(`OPSEC BLOCKLIST VIOLATION: forbidden noncePubkey ${pkStr.slice(0, 8)}`)
    }
    if (!acc || acc.owner.toBase58() !== SYSTEM_PROG_STR || acc.data.length !== 80 || acc.lamports === 0) return
    if (acc.data.readUInt32LE(4) !== 1) return // Must be Initialized Durable Nonce
    const authStr = new PublicKey(acc.data.subarray(8, 40)).toBase58()
    if (authStr === pkStr) return // Never self-withdraw a wallet account
    if (!resolver.resolve(authStr)) return
    const list = byAuth.get(authStr) ?? []
    list.push({ pk, lamports: acc.lamports })
    byAuth.set(authStr, list)
  })

  const plans: PlannedV1Tx[] = []
  const sortedAuths = Array.from(byAuth.entries()).sort(
    (a, b) => b[1].reduce((s, x) => s + x.lamports, 0) - a[1].reduce((s, x) => s + x.lamports, 0),
  )

  const CHUNK = 40
  for (const [authStr, items] of sortedAuths) {
    const kp = resolver.resolve(authStr)!
    for (let i = 0; i < items.length; i += CHUNK) {
      const batch = items.slice(i, i + CHUNK)
      const gross = batch.reduce((s, x) => s + x.lamports, 0)
      if (gross <= 20_000) continue
      const batchNo = Math.floor(i / CHUNK) + 1
      plans.push({
        label: `nonces:${authStr.slice(0, 6)}#b${batchNo}(${batch.length}x)`,
        wallet: authStr,
        signerKps: [kp],
        nonceCount: batch.length,
        expectedGrossLamports: gross,
        cuLimit: 20_000 + batch.length * 1_500,
        ixs: batch.map((x) =>
          SystemProgram.nonceWithdraw({
            noncePubkey: x.pk,
            authorizedPubkey: kp.publicKey,
            toPubkey: manager.publicKey,
            lamports: x.lamports,
          }),
        ),
        closedTargetPks: batch.map((x) => x.pk),
      })
    }
  }
  return plans
}

// ------------------------------------------------------------------- Main
async function main() {
  const cli = parseCliArgs()
  const conn = createConnection()
  const manager = loadManagerKeypair()
  const resolver = new ZeroLeakVaultResolver()
  const start331Lam = await getBalanceRetry(conn, manager.publicKey)

  log(
    `[49_nonces] mode=${cli.mode.toUpperCase()} execute=${cli.execute} ` +
      `payer=${manager.publicKey.toBase58().slice(0, 8)} start331=${round(start331Lam / LAMPORTS_PER_SOL, 6)} SOL`,
  )

  const plans = await planDurableNonces(conn, manager, resolver)
  const totalNonces = plans.reduce((s, p) => s + p.nonceCount, 0)
  const totalExpectedSol = round(plans.reduce((s, p) => s + p.expectedGrossLamports, 0) / LAMPORTS_PER_SOL, 6)
  log(`[49_nonces] Planned ${plans.length} Solana v1 txs (${totalNonces} nonces) | expectedGross=${totalExpectedSol} SOL`)

  if (cli.mode === 'plan') {
    for (const p of plans) {
      log(`  [PLAN] ${p.label.padEnd(28)} +${round(p.expectedGrossLamports / LAMPORTS_PER_SOL, 6)} SOL`)
    }
    return
  }

  const receipts: ExecutedV1Receipt[] = []
  for (const plan of plans) {
    try {
      const r = await simulateAndMaybeExecuteV1Tx({ conn, manager, plan, execute: cli.execute })
      receipts.push(r)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      log(`  [ERROR] ${plan.label}: ${msg}`)
      receipts.push({
        label: plan.label,
        wallet: plan.wallet,
        nonceCount: plan.nonceCount,
        dryRun: !cli.execute,
        status: 'FAILED',
        txBytes: 0,
        cu: 0,
        sigVerify: true,
        replaceRecentBlockhash: false,
        expectedGrossSol: round(plan.expectedGrossLamports / LAMPORTS_PER_SOL, 6),
        simDelta331Lamports: 0,
        simDelta331Sol: 0,
        simDeltaWalletLamports: 0,
        targetsClosed: false,
        sig: null,
        error: msg,
      })
    }
  }

  const ok = receipts.filter((r) => r.status === 'SIM_OK' || r.status === 'CONFIRMED')
  const failed = receipts.filter((r) => r.status === 'FAILED')
  const totalNetLam = ok.reduce((s, r) => s + r.simDelta331Lamports, 0)
  const totalNetSol = round(totalNetLam / LAMPORTS_PER_SOL, 6)

  let flushSummary: unknown = null
  if (cli.execute && ok.length > 0 && !cli.skipFlush) {
    flushSummary = await flushCombinedProceedsSplits({
      conn,
      manager,
      floorSol: Number(MIN_POST_331_LAMPORTS) / LAMPORTS_PER_SOL,
      dryRun: false,
      label: 'durable_nonces:post-sweep',
    })
  }

  const end331Lam = await getBalanceRetry(conn, manager.publicKey)
  log(
    `[49_nonces] DONE mode=${cli.mode.toUpperCase()} ok=${ok.length}/${receipts.length} failed=${failed.length} ` +
      `nonces=${ok.reduce((s, r) => s + r.nonceCount, 0)} totalNet=${totalNetSol} SOL end331=${round(end331Lam / LAMPORTS_PER_SOL, 6)} SOL splitRecipient=${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 8)}`,
  )

  if (cli.execute) {
    writeJsonAtomic(NONCES_STATE_FILE, {
      schemaVersion: '1.0.0',
      executedAtUtc: new Date().toISOString(),
      payer: manager.publicKey.toBase58(),
      start331Sol: round(start331Lam / LAMPORTS_PER_SOL, 6),
      end331Sol: round(end331Lam / LAMPORTS_PER_SOL, 6),
      okCount: ok.length,
      failedCount: failed.length,
      noncesClosed: ok.reduce((s, r) => s + r.nonceCount, 0),
      totalNetSol,
      flushSummary,
      receipts,
    })
  }

  if (failed.length > 0) process.exitCode = 1
}

if (import.meta.main) {
  main().catch((e) => {
    log(`[49_nonces] FATAL: ${e instanceof Error ? e.message : String(e)}`)
    process.exit(1)
  })
}
