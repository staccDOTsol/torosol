#!/usr/bin/env bun
/**
 * 48_global_t22_mint_surplus.ts — Global 22.74M Token-2022 Pre-SIMD-0194 Mint Surplus Reclaimer (#606)
 *
 * Recovers ~+0.385 SOL (~$27.35) of 100%-owned, zero-overlap SOL directly into 331n (feePayer)
 * using Solana Transaction `v1` (`0x81`, <= 3,950 B, zero ALT) with local Ed25519 signature verification:
 *
 *   - 418 newly discovered pre-SIMD-0194 Token-2022 mints across 5 owned authorities
 *     (`Czbmb7os` 199 = +0.2007 SOL; `89VB5Umv` 211 = +0.1754 SOL; `DDGbigvG` 5 = +0.0055 SOL;
 *      `2r5TXx47` 2 = +0.0025 SOL; `HtH9uiTP` 1 = +0.0011 SOL) uncovered by scanning all 22.74M
 *     global Solana Token-2022 mints on disk against all 30,705 signable vault keys.
 *   - Calls lossless Token-2022 `WithdrawExcessLamports [38](dest = 331n)` (`deltaAuth === 0`,
 *     zero metadata/supply/token mutation, safe even on nonce-hijacked `89VB5Umv`).
 *   - Packs up to 30 mints per Solana `v1` tx (18 txs total, <= 1,482 B, <= 62.2k CU).
 *
 * HARD FAIL-CLOSED GUARDRAILS:
 *   1. Default is strictly DRY_RUN=1. LIVE broadcast requires BOTH `DRY_RUN=0` AND `--execute`
 *      (and NO `--dry-run` / `--plan`). `--dry-run` or `DRY_RUN=1` ALWAYS overrides `--execute`.
 *   2. ZERO DRY-RUN STATE MUTATION: Never writes `state/global_t22_mint_surplus_state.json`,
 *      `state/proceeds_split_global_t22_surplus.json`, or any lockfile under DRY_RUN=1 / --plan.
 *   3. STRICT OPSEC:
 *      - Loads vault keypairs strictly IN-MEMORY; NEVER prints, logs, or persists secrets or local paths.
 *      - Always uses `feePayer = 331n`, verified on `v1` wire header + local Ed25519 check.
 *      - Simulates EVERY tx with `sigVerify: true, replaceRecentBlockhash: false` inside a tight
 *        `preBefore === preAfter` bracket (hard-aborts `CONCURRENT_BALANCE_MOVED` on final retry).
 *      - Strict `val.accounts` non-null checks, `deltaSigners === 0`, `post331 >= 0.25 SOL`,
 *        `confirmByPolling(..., lastValidBlockHeight, 90_000, Buffer.from(rawBytes))` + `conf.err` gate,
 *        exact bracket-verified `BigInt(simDelta331)` credited to `lib_proceeds_split.ts` v2 (`>= $1.10` Swig floor),
 *        and `BigInt`-safe `writeJsonAtomic`.
 *
 * Usage:
 *   DRY_RUN=1 bun run src/48_global_t22_mint_surplus.ts --plan
 *   DRY_RUN=1 bun run src/48_global_t22_mint_surplus.ts
 *   DRY_RUN=0 bun run src/48_global_t22_mint_surplus.ts --execute
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  TransactionInstruction,
} from '@solana/web3.js'
import { TOKEN_2022_PROGRAM_ID } from '@solana/spl-token'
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
export const GLOBAL_T22_STATE_FILE = path.join(STATE_DIR, 'global_t22_mint_surplus_state.json')
export const MAX_V1_BYTES = 3_950
export const MIN_POST_331_LAMPORTS = 250_000_000n // Keep 331n >= 0.25 SOL strictly
export const DEFAULT_V1_PRIO_FEE_LAMPORTS = Number(process.env.T22_SURPLUS_PRIO_FEE_LAMPORTS ?? '5000')

const T22_STR = TOKEN_2022_PROGRAM_ID.toBase58()
const rentExemptMin = (len: number) => (128 + len) * 5080

const VAULT_FILENAMES = [
  'local_vault.json',
  'gmail_vault.json',
  'gdrive_vault.json',
  'gdrive_ft_vault.json',
  'blindspot_vault.json',
  'local_p2_vault.json',
  'gmail_p2_vault.json',
] as const

// 418 live-verified pre-SIMD-0194 Token-2022 mints discovered across 22.74M global T22 mints x 30,705 signable keys
const GLOBAL_T22_EXCESS_MINTS: readonly string[] = [
  '12iU4Yp6CSCZzD8UqhoCNqPHod4amPsevTfnhYc1bfom',
  '22Ldt7t3atE3xTMUtAFaw7wbdHkAY2vcSCegB1rSsnhF',
  '24JcTqYG27U7ikTRdZCxXR8d1H6ZZFFTu2sCYnLkF3DM',
  '24XQmZC8CFps6X6Ryhpm7qmT6CnPaChabw12n12Dn47b',
  '24hjxrax3yGcDkDo8kZy7XobGegs35ohUB2ytLtHAWoh',
  '2664dS9n9KEBS6dBL3bw884wv1cgEJfezLASvDhypZAj',
  '266e5DZRYTevbTT6QfAuMxn7JyViUPwTdWGkf4czT2C8',
  '29rT7V4L7C5VLWrRxJWEkVCarycjRxbHMmCSLdCWCgF4',
  '2A4MVKWDsiC4DZNZb2DxmbWZzqtrmgGFPYQ1mBQyLQCZ',
  '2B6tWcUmp6cHjCZ71nmknR8geaCUfDGkyiZjJ38ja7xR',
  '2BrVPFEvXzS7JRXwwFgGjmhyWGfhKfSWxgsihhhmYY7Y',
  '2E8CzhBSHuBbUiqjGFrmvENHu4wZdymMJGuzo3Tgds1X',
  '2ErYqS2PorRsfvEwvHM7nAczvM7yvBRB8c9L4D48GRK3',
  '2HAo4u3wZWD5A6FtihZLjEBgsE5s74dsrZnGn9vK6Lo3',
  '2J1y1iU2DgTewfs9nidwtw4AAg9Ny5VxonJPC4gWoGaj',
  '2KLL4fCNBWh9zEJ7KtjdTg9M7nPTgVsmyGFq3qS1QYb7',
  '2L6TQwjMKNpXWkjz4sKrDfdvhFk4jx3PdPrnqLAXVxeC',
  '2LuxrvvfRLLTNuvEQh4SPZGZHAfHZx4oDciTPnswyZBe',
  '2PiEzB4PkNdMacHtGe74UemnKLXyJSLUW4pKwWMtQNUg',
  '2QMJ1TUMi8qB7iQ98PMmpEjvKaFkSeF2T61iCuxYh8ku',
  '2UTKgqADynsUBCNVGEh7xq8VGi4cusMswzpNaHLNuZhh',
  '2VM3HBf82BQnA6nzneUz74X5JrgJjx3crkjMndQrCxfK',
  '2Z6o8s3je5dSCoxsEDhjTKUhoB2Bmpc9dhkkFjg7mzWg',
  '2a1ChDv2uHU8z4FDmmY1fMkbyBAbEWUMoS32Qju3PHNJ',
  '2baa5mYD81EQhgeauSu9xn9786KUzzCPPyim5Jv1XFxa',
  '2h6yMERhvMwcmFoXPHWswK5xRu2ignrw7SHbsLNdoxsu',
  '2nQ2oWSj81Vk19jx8z9vxZNXRag1tYDehT6aJSot52u2',
  '2o2JRYHFhWXHqe64vyJdQpsVFKEU8PG2wH9UkRLFkxgi',
  '2tGF7YqWvsdvZh4ECWfGbs1eXKAgZvWKeVYkWpgyHjtq',
  '2xWA7oJTgRd9WdGxwLTdvUZTZHYuyKba2W12EJEMWToR',
  '39XU4T1HTvXPGMJompks5kEi1AsEAowr7k35HPBd3N36',
  '39bVezgeZrgUDm3VYeaDzyPtC5krGPcAAQ4TYTrv8cBL',
  '3ALVoJ7HNx87y8sFrJcv5ezcnRZijbcWDJmE5BbhAFZb',
  '3AbLUaWCoDWS3jSNNimnXGdVWW2Aqmh2JZH7SnQ1LS7T',
  '3EZqYvcmGUyVXmcrqmueQ4o5GxSN6uraT5ueGQcRkfMQ',
  '3LeNWNS9HFpb4TaGFwCVaCwFLbzsy8EF6ouUk21afMWB',
  '3N1vd4uVTbd6yspSxN6yoiSgavLEC9yegRkWWEBBDWrt',
  '3N7cQEFVAnPX117aB9G2yXX4ksbSZCrdYvai3FprZyXH',
  '3RPxiz26TaR7ZmZQvgNtN8yCxjJ8BKnfBkKtvH8KpoDE',
  '3Tt2nRiAy7kM7ydJAKUqEbAqBnnmHGiUM9CqSxgNdJrG',
  '3XECYgSHxVQV5B6PrFbaHtz1ryfMSVamd57YLtpYQzhi',
  '3dHxeu3SKVdTAVA2gop6PkJ9f8KgCRqEWwWjnJK6hHUR',
  '3iVV98FgxZ2Z2rxDinkNzsKaGeE95eX9jRe7pQiWUft8',
  '3kKkAE2Qmw3XUKj8LuJmMn9wsyruPWDApvp2Jkmi417t',
  '3pYDtTzfahZg4R3Q1E3QeX27EfkBhM3znRpHPdJb1yUx',
  '3tkyzT3Vw9GReYztGYkRE6JS157McioV3qCtCenWbQTp',
  '3uhiPPw9oTsf3wtPbvyCAG8YgF4bHi9AZarZF66ftKUf',
  '3vyu7AmCWe6CDrywPF15cRom3WnMx7ancAoEZAexXyyT',
  '3x9H6xMVozVTj3ggYLxrcJ3BP1X5CNmDAnbUrbWEfzh1',
  '42G6TwWTtB1vKW8HxqZ9dZGm8iNHv3qjxesz2Jhvp81D',
  '44S7mLv2h29p98A69qCVQCzrKZkF3c1oxGSjwj4vAVZ7',
  '46oMcH5ePtSR5jZAhTgPRRfB2qeE4pJVMWFUzuXfokHP',
  '4BrsP83WvTAeoF69Wbciei6vRVZsFUuGbrqfWMpEn41v',
  '4DNRfZNXCUhaTbFbDnNWAmccsmdvbTNjydvCKf5vqSjf',
  '4DXE9ehR9pKtFogagvxZTjBx9jPvmP4QMNasZky6RETE',
  '4Fthkx12WJMp8gJqHC2QGdaKQmMTKfiF23rR6kejYzCA',
  '4GGLJ6X6qmdj1rPM4D6hKR7znoMpDsRM7G4eGQac1Atk',
  '4GwSayDtgYJL13cQqoyhMF5KcPLoqKU5hAp8ByruQ1mj',
  '4KC9u1BtPCrdF7kYzZ2Hh748Z8suKAcfcjVdpugM7eL4',
  '4MxsRmcnvQ4Cw9oiqFaGyxHNfbQyLQPrbumBseeDoyTT',
  '4N2SS887CjZVvDAvvmdw9QQ77djirVNrTZM1JHgbeXyN',
  '4PNugo46KgKup7GvbdSMbHioHf1T5Tb5tmm6n5VQVd9i',
  '4RHTmmyNrT5GL1C6vXJ2cDfzKZtufMRt6WMyjAaWxhhv',
  '4RRQtfvDcGNHsQU4Q7NN9pmVgjGKdgWARVKje8vYRCpK',
  '4SDdsVPJzXbUptAeLL3tGN92f6tBgThokFSwDsX91sMi',
  '4ZEcpdcZXkMtACjx9SA4byGMhgXeiw2CGaa9W68Hqz3H',
  '4aPMmNQoqVZeam9HZjXhrKA376qsKCCdzVaVhSQK5HYZ',
  '4d5fFQRjqHc8LiX2HJXaKNULn5pyTrj5rG1yZu99ceYs',
  '4j9QgydRjuMGAQfQ1rrvjeLogSFnBZNgRMKXYrozu8ak',
  '4nUNGLcTufdLJdzoJmSEk3BdmKyQc9Hb82jh9SkMvyAA',
  '4yP9tuNzJLVSHzQrcLZ4dh5SL8gJASu52kBFYR1kJ2W2',
  '4ya1Lf8upQZMSoXB7TRxcQTfKyMGkLS3wiaBESbuyRSh',
  '4yu8STm3PoDyVQ9H7r8sqwTL32VWExo1H6RV1TWspkpT',
  '52wdyFKNBEoCzZUkcXVJvz1D3eHePrukHgH9yrAndrLv',
  '55jVexkLy5t9BQu1gkYgAmb1xVz5pt1x8udhzAS9HtEe',
  '55ukRy4z1MpaKPpaq7o9gPGA2LDwtuchgMqMVAh7KQxk',
  '561HTVqnFsuYWCT57yETA4EaonnMgj4BgG9ViLVETQYt',
  '57vMcx2h9qcYgTaVt4e92asLAcyrFFS9Bh7RWy1Mbhpm',
  '58gZ2AXKqyQVSdKJmGdeLJhXWDR1KXmcAJR8rvccp6em',
  '5D1HXf582fxMiiv3x3N4yLkm6GMaAiE924dWSQSxvyjZ',
  '5E8jdQWY44JFFtzF7iARazT1oRUJznDbYwPTL2zm3FXH',
  '5EtvdYYCiKL6w59UQJNzktsWsxuySxvt5FuMxfebY7ti',
  '5GVKXfaDSYMXaAbN4eg9gSnioKXgNnbj6cNXix5xUpUB',
  '5HB7ZooKs4qPPV59PJpKNuqDj9XvQRVyosEqN74fapDc',
  '5Jb4ZDyFg81tW655gPTCHq7SSWbE4wsUaRi2Rrry9yK7',
  '5L1YbmVnakdCXuYdTr4S5ZowwGcp93GwwUURjQSVAnxn',
  '5M3qrCZ4ujkTyTHmPSyiXRsbz2tjNzBw5ZF21kFddgte',
  '5UsDTghpwA26nfzW1k7XsJgTf38bNGzE7FdKxdy2omeE',
  '5YfdH1NNs5V8wJPgWxczpGxqoMh2zHRfR97scaSrptPP',
  '5cWDARG5QeDuq2UdhDbRW58LQwE76kQQpysS4iRCcr6M',
  '5cxYFYTEmx2mgr36wHcR9s7dYvZR7jd4JqfehZSQPXYx',
  '5dhN9fA6C1cndZXws1JbthzmSK4bPzEH3GEHQKfSs316',
  '5eKH4WeuGZPTBiM8Q3uZqotTLaebi39gNMDjvge49W17',
  '5fAnNx5WwSs53pTG7qhwnESxeEDz4gf9PiwbdwTATt48',
  '5gfCZLCnh9SpHcJzfzBWbb9riNpKGQ12YKPjzdTP3hS4',
  '5jSt2P9im97nu7EdtpV86skP5tdqvVE9J8QMQbHv7nM8',
  '5jkbZBTSb73xEYJF8ivRWQpeWwsEBjD4b2n5Fjc1G6dh',
  '5qffw4ccT9AdY6jMRzHWTzJS2WRUp76ywFq3xc5Cwvru',
  '5zDEZT99fEXcLnd2sxkkz8sd2F1AhwgsQz5o9N7H8jc5',
  '61sqVEGdnX748V7sZiZouVX1dXXX9uZfCcffVnXCuS5R',
  '637yaLYg689RCpoYkH2WpksR3L9qBE3Xi1XKTrwcfUxj',
  '63gYJQPm3i1SRXa9GaS5yMnE5hheXToZy4LbrcWq74LQ',
  '69Bi7mSfHWFDGn9efQg1dqF6pJxqEUhdeLtfShz4t1BD',
  '69yaLdmeqzGbxtjgELg4tmqX35pe6jBaSNH1zBmnyQuP',
  '6Az5kkj4wJ83oW1FjYMqwH3ykHiidEQGAHiQJSwQ4JvF',
  '6EgTVmjUBqL7uiP5mwRuXQxZkyyqE2M1z32ZGB7mRUzh',
  '6FGg16jBb4bwRiGYJFP6NYCUSXQPL8idD8tsgnKUq8wr',
  '6FKBM1D1ZNqRjdjcDcHtWPnrhxNKDP6jQxyPkdeSqr8G',
  '6J1yqJjwPadiBQvQdT92e2cJ2mAty9Eghetizie1qYMd',
  '6RXpNky9H9hnRgAHGR1hktqbb5a3HJg7chBvGQq1TG7p',
  '6TjZhHNHyZVGCxvzgGJ6fnj16wonwDRBD1SRnbPDyuEp',
  '6UsA4oux6eYSzsX6f1z6w3HWjgVfDry4z9biTJH6iQM3',
  '6UvnFop85CMEVJydHoHUHdZLtw9dFz9tp1znvyZc6Lo2',
  '6VWkMgXa9CKyoFVq4FZbd93Jj5YptqQJn5QDFjBz33Tg',
  '6Yp8pahsmM2GQp7ypXYk95yaY8PYQmqUiSsMbsAwKeCs',
  '6ZS2Zp4yK1XBcryLDcbR5P5eUFF4yeZhGjHcJ9uv31Ms',
  '6b2PKU99cLKQCccHRGjTryNKum3F6ZeSVZZ5y7TvusDg',
  '6f9P52ruxd2nQ2zWjPpC6kieSZhjdpTivJR96LkhippW',
  '6fKz57qbpn6y9WCbNpxvMDdBVLGSvnbb5Erx8sJ4kpgm',
  '6i67wkawhXDQYueisXpeRHUMyZrLQtjeLKfzhbcFXHDF',
  '6k8z49wbFFTQVkmbaFUioip5Yg71v9Nr675W8BBE1Yg1',
  '6mpgrZPWdNwpXMUapmzpSaP8WzqymZv6XFJddnNr39eS',
  '6p3qbqFxLiqus5Mn7TTYdtMxRNpYZpGBZy8YiwNLikpL',
  '6r6ZrQgKzWNeorDVKDuDHzuiExxuNSAaG8dxc7eFaQ4s',
  '6uZmJRddRo9beHkzUNHbi3zkJXVMJBS43zcBqPxFZETG',
  '6yEWhJmVNaf6r7zXJVgZAiehf3edRZRi1SdkzmLkY6fp',
  '6yoiVCjgvr33HsAKyt4uneNmXHLWTp99HH47yqAQ61Wr',
  '722PrdbMA1ca6QPfzSzX7QMUyUjp4TDZwV4snhNZTRoo',
  '72Zsc6kzub9u4hCBMjz4ZaGUEMQ46hd8LcAr7SAGLTYJ',
  '741r2YCuDeeDDDtJxnWRwVmfNJupgG1u6ytSmiYVZPSq',
  '74KAe1Sb5aJcCPsab83jPFZ8E2xEEaeQWt1izmo4giFL',
  '74Wfdi1KXwMvC4o6CAqjysmNyEoqkwuAxdvnJPiNgFUt',
  '77NfdF6dbDVPXuNhYohShcGXvR6hyyMRs2UpNT2pj3Py',
  '78jkeq4ZFUU8qpobGd6jd5z2WRxj71Q5DyB4PtjryNND',
  '7BZoxTLvZvvs8RQnGoSXxSEwKsoWV9xV9QJz9CsLgWRB',
  '7CDDjHJ4x7GiAq1gbq7MPzK36hx8TBpt2CwVQgkhg2Nc',
  '7CFCkhARDRaSERkBDCVHeQKVk7JYCGah7X6DTZD7YZLq',
  '7DDDYjJF2khnn5nTH961pVhyu3Pfi4Xp7FbVF7AX6wry',
  '7EKQjAFiLKmfMZG9bn7NtBGfvLRjeN9WURWc9AVrcZXZ',
  '7KThciEqTXbNLdcz8Vo5LTzKgtxfhy8XyZ6s8UkN7zW8',
  '7KnmJ8n27K8TjFdS4E4p2dkw4YSt3HWUtvfWLAMJSYXF',
  '7RFEbzHWTYfAKNi5whq29xEZcE4dRkm9ynr8q2rM19ip',
  '7UgQxX8UCw7C8ME42EcAWPUztFRFApFyeAQVid7hqRN3',
  '7Zz6thFGKkY6HP9Nb5hDTbfT8pZjPY85gT2TNdNgoBcr',
  '7covd5DdzTaZjDBuCV3GwVu9KG7dBdzErqGZT36sCo5g',
  '7d1w3NnLRA1KPVYH4dXLq6gUi2mLrui95GMjYUkCkbDW',
  '7dngAqUJr5X93cFwjnJfakzTwbbNv1B3wfibyPNdC7yD',
  '7f7Zmq7dEmFvweT32sUFAMy8Nuqvh3C8VaHoNatnLJoF',
  '7jRjfDbdPDXsCT84XYog9P3ngykG5d4G7eyASpk7RuFZ',
  '7p7qeYWHTzEqBkrE9Hacn8MqXeBgGckue4HiACqDw2nw',
  '7qKQrmPJ55B8U7db7rh8MpX6ewtK3YmPkzzKECjSaGp2',
  '7r4tK3UWWpWoiwvftaUPBAPuBwtZ26yrU5WoDoz6CaLv',
  '7szy5kBybnjFjJFKdk9ESTccUff9HN3kNaDonaishoX1',
  '81FHAwFLaxEZmoEenM5gBV1zJQUGTPFTtiSgSeYJCZCn',
  '84g4DFf8uhkWQbJCMsnA5eo14wPwRVVFwiRHnejLUknZ',
  '857NN2ouQ4nw2GmCzdH7KYh1qfC7Hd8R1ry94CoAVSyQ',
  '87tgHwBuc7W1aQA6azLCPd3Ga4VXfYzfkPx6aEY1GnLT',
  '8BStxG2APAkcFGjQpKeyyKBCKbvdRjgrum5sMrSRhgf7',
  '8Doq3G68MrBEqRoFbDeV23dQTT22UNQKidWpYDTijPJg',
  '8Fp61mbsE2LPa2FHyvpSWJUfLbuqAv7iK4hpj8hULBMB',
  '8GPSM7CSA4XQX5eyeQyRCjSgGK65bZBwE2jJo4rAT8n7',
  '8Gft8uAb4pKoe9pYMecSHKMaTPfBFBHTdehfgSWyj3kt',
  '8LHF6w6z39gcNRzeNn5PirkHRLk7vw8EHPU34PSjs8mQ',
  '8LyscSANiuTxCFEobci4YUR24LCqdDP56gjUjrbDZjVK',
  '8MwFmABsyxqyMuwDy3cephTzypJpiweZKPS9ZUysx6sd',
  '8NJkNngGPQP6Y2HLid8uvL3dr1kKRqF5ic3aZuxaDWPt',
  '8SExrL7Snkay9DV6B4X3WBeDZo2F8tHEQgGb4s9XSgHh',
  '8TJWQks9Y4bWaHzqr6Qyr5AKYsc3VdcPrD7gaWMU4CY6',
  '8VHJjhSebwkfyaCrZQJmc1ATQH3kHx8qVBERLeJgM79Q',
  '8VxbxZe73bR5k5V8WoZoozz6Vw2qxjCYr31vhTBvmm49',
  '8Y5U78R42utYfQJZ9UNdbCdWi6bLsKqMYDSFSCZoaqvh',
  '8dyicnCeHu5NXcwGRXBcZmG4fFvf6t5phZi3KevpP8L1',
  '8eHkiTVEnrTfQERtvw2pP2HMMgf4b1ZY5Ek1mPdN83VG',
  '8gKoTYKE1rWxuiwRTJsLyqXKHxYbBFKnbnCrLg6f5GgA',
  '8gqztA4zVYVr75V8akPY3AL5sK8dtH2bHvCqdY2cfMNX',
  '8jFomqY94MRpQfhZq8dhWFP7QkFTaLz85RZX83xic7Go',
  '8kGZMrMoVLDWhbJCLXCcL5CsMy5uYMUgcY8TMR1dWgpy',
  '8krbCSsot9Ns8bus9LGELzpZPDYhPGjWWLNAoNis9TBG',
  '8mQszLgupqFKsZAtAXHJ5waQ1PuPNbdttwJmgt6YoFXv',
  '8pEkVe9jbTUHTf1p9c4iiT6wSqhHeTmBD5EPMFNVgdqV',
  '8pfe79w9H5pkcRfD6jiLZ2GqoLbU1SpmEU6mtfsA4Hkg',
  '8q8SzcC8R8hZgdTew4YMuzDZZpS7Q2fDLbCcm6D89pnu',
  '8q9EA1Ceu2XfPhygE3h9sZAMZvyrJ9jKFcWyKxNQ5B8m',
  '8qe8qKHXYxStfBK6adyWSN7rYZL8Gqcc2xw6hzWM1asE',
  '8qvKvNkRwdHWC5H1JW5CtgPFB7Y22gE5a1D2bY2hqstq',
  '8sQPyCC9pjoSxh7Pf3eJ4M2ZjafJjwf7ANHxoE6AGqvX',
  '8trvGs3C82Ww8vEZVtpv3x42bdjU5UDamghinWkjzgHb',
  '8vBQUpJTrwdDmt7taKvRCkUUQ6Hq6AajJtDJQKuTfUdw',
  '9529RAspqE9XVhyWrDqmgHrpByUnWPRn8ppJM9AWar1V',
  '96w9QZKQrdb78TH3d8nYx819KP9FZkvM3LBFEiidrHkE',
  '97YhqNdMBfa4aTggyq2Z6FMDziekgvLecSDABVhsU7MQ',
  '99RKLs7GiZwmoEt76XX26gbcey3PAEhNGEoQRTmZruHF',
  '9BUFWv69DH9xFsh4v3bPs178JJ2qZK3Gt2QCBAyYR1ym',
  '9EVftq3RNYUde8tX4R16AmB6q2oydwwZeGWZXKTvyyrs',
  '9JH8xkDZBMozW3y4kt9ZFqF7czFGkxBYstijWnZtma1A',
  '9PGKZtEUTpCPA6rwyYG352tQ5SuCDkUnAfvqLVmJ2ou9',
  '9Q3pMoZdMnjKZHjXT9JVQ7AEGg6Q7EniphjvPEptcJB8',
  '9RuwoVzoiKsqLzJx1SEMdF8TZHT2ni8psYd97JyuJuHL',
  '9S8k1hMLyH8hnZupg3st1ZbtKn8rCazKc26urpZTPNRK',
  '9U9Boy3tJgbsveTUxKA9WrrbrQzDiKwFFyL3zEJm5MCg',
  '9bxPc8jVLBLMqZRiqhrMXc9MuEP9ctxD8HSoU1PLjyhS',
  '9fpCVQaNYA3UHVbgugZxzLtZsNhcMz1grhWhU6Njykbw',
  '9iDnB34aephErZAmSeNiyYo3ZjfV1rsDUkstj5yAqwY7',
  '9iH1UbkhqwAHRYfwKnQxtBiCK54Q4wMnj9Dy5WuK8d9C',
  '9kgEzVxeRra8dDyXfsyHBPhcn91VTJhueG59YYmmk6cr',
  '9n8932wSaCeWPU4MTyZSxtnKfPu7vbCKo2h8cbLu6eTp',
  '9n9WfktGBKHSoRYzJnRvT3yCqbzMihHDnH6wbHSzsxj',
  '9nFRQc7rrRs1XUc2UU3nQedxNcgHuQdVXE3VfMV9Hr1k',
  '9of47JFyiBD8Syf2tZsftffh6NUYN9ufhjwg38AhjCxE',
  '9tYDXFn2LEEKND9bwRSHMRjf7FDfUFXS43bSPL3WaDVY',
  '9uB38YrtX7UeZh3c2MTRWvcq5Ro8iEmuZyeV6LmNxdaj',
  '9w8CA1fGPGCPQ7kLjuYH5VLaPgW6umKN425MgR2SqBNp',
  '9z2swwsFji5WWR6YTSAsRvr5zHJQV27AVBA61r6cdZrr',
  'A1d6hjQLBEGQNk3kwdWdPR7Aj7j1HP1ShgnZ2DgaT23s',
  'A5nFvQkuMrULhGeRkUNQLLurvKgPbEJ7wbyKdr4QF3fJ',
  'A9TRVZZupSXmnupb1sLqA7ceX3wYX4hze7YexWMsveMx',
  'AA6QCUF7A2tXUkiwcnymcLesc3zuydpAQxtTCszCAoTk',
  'AK7CBQHzBy1M4AfdUMfFiccNFNvkaVFH6qPGon7NX6yu',
  'ALCFS2ubCt5ShushVEtbFQLAEzFcMeJ3afjevw9o2D9C',
  'AQM1fjRaofBeCBmGwag6g36LHFyXxGdPpdarvfckXzB9',
  'ARpt5k4gKSRCXnknsd9JBES6npiED2eaee6LNcrBFDqA',
  'ASofbzfnyHuZXYq1EpAchWA4bzSkuYHrx9HXocgUGbnV',
  'AU2uAQPmt2VFNgLWZURMC1avBxycCnrg72tGT6zohsPX',
  'AW4PtkTe9QPNNfmeKNcaveWVjCBF7k261KNbRpLrTKbp',
  'AXmv2jJm7v84DHt6eyJRmJTrj1QMdWg6AUkCo5tPYtzK',
  'Aa4CoYSjjpE4Hsufkv9ewthy7fQDoMEttLSoJFKQeGGX',
  'AbaduLdXkX7PzhgAgYx2LCzkSFgzWmHCJ5zkTRas1Gce',
  'AdUzMaj7r1WBQ4WG4MtkYLYqhURigE69Kmu8W1Pktw8U',
  'Ae7bxFJGn6UgrW9Wo9eoBFrmEEVR4DcsDkXF1pUCoAFr',
  'Af88dF3tQzuSSBAgH7aK9Z9DvDagf51UpqjYz3AwxiPB',
  'AibiH55jAM5JTmzbaTMQUiTnhcwgkUoJ5RX1HNxE3Pyk',
  'AjbJym5UCTBBPgqbDwVGJ3pTvaMtaB5ehqJpjpEkhufs',
  'Ak98sSXabYnzbhoxe1mGQGhaceUmD5U5CXfYK1H4Wb9L',
  'AodCUdkFDe5f5tFhKZDNEWhWq61AsNzcskyPCNFwvNhi',
  'AqrD1DiyitsqDxnBc9J3CyiQgp7z4YmGEWKkJHmKHWfD',
  'AsueoRgEtfg9TdcbJXZq6uGpmZXs4mr2XQ2k8x48vSpF',
  'AuBT423csc7FXBHWVZ3BTiUMGhNaZmKAUmk4GvEj9JoT',
  'AwrMDtcMKBtruzRWFB3oxbZR8YEgYYUfWKhfXNHq6xCX',
  'AxecJrgTPK7aPpBwamAet4vbnFaBz3PRzCtcTscNfs2n',
  'AyXs8Thf3YgKwFxPPh5v44XC7YHbZzc4V6vLCwh71orZ',
  'Azmotb12pyef5RbsDGPLKQjQg1dDTPeNYPxyHvsinRyX',
  'Azy3rcVZ9iWxNvMZAMZeChzS7g6eR9B9tBCNvhjEsqH6',
  'B3865s1UZvrRBfXXeN5rxXMbKsyz63zqmrdwbtKd3nH8',
  'BACVS8VVaGNNqw5yrkXs3uLnr1UetxZhAAGs2Mi6drLu',
  'BFNQSTPhMik6SMvoAMDwoBWNKXE15LKBxZ5yVaWquq13',
  'BNTX5SFQbAseJZsMLVJGNMUj7CZKmNxpEzdSpNNbjDkW',
  'BSGr9NuH9xktQdvEjLrNNaAWV8fcvmu7TvWN8nemkFdA',
  'BTvJPgEGmNhmNp5cjtzAjbK4qPERKaRr4KW7bHnwCX6n',
  'BgMnNgqd9FXcGBf2tzEhdvA9ZamaoA7LTPPFjTBSimBH',
  'Bihb9GY8UPZiJbhMdmcbo3JECr5RaBDECCdNvFJAnKhk',
  'BjfMUyR2kMS65RwPC6RwzNpUBaSxqRRSYoPay9EF78iz',
  'BqAJt94AJgKTa8cjg4QDLSbK7kTkixq3BVEikGHhvpq3',
  'BsnfQB5F8vyjT98NViey2FANZfdyhNrmWc6cKAJ6m4zC',
  'Bw1MG1qHtF7unC17k5APEBGBVQDws6PpuifRLsD9ZZhj',
  'BxQv1RQbPAoLV6onKnK8MjhspToXcWfCQJx5XjAJHaqv',
  'BzKYpZhk1NuCDD2by7SEG4ig7fkgkA1p4EtoGBNgPWd5',
  'C18khmyBj1Hkvzr7eoKjBuSivEJ7Na8q1bodx6AhCtQ3',
  'C62vtV9M4m4DAjhWvPntK7GtBUMzbURbi1iqfdxdqjEp',
  'C6EJimwowfCKbaC6rzdsmwzqjNPDnazuiGzLJ2xeUNdR',
  'C6MqK5kEhwCM8xRCYYrEnR14hcxba4zNVJw3kaE9mqsn',
  'C9ZZ2rwd16WitdDSVN3uADp1mXvEh3UcoRrswu7Ra6ug',
  'C9jMVhQmSUfdWGt83nBxLmjXR2Ei9h8SWJxER3U25joY',
  'CB71cZfiUsAfKb8P8cofosweJzdiDdhryvbHb87r6iBw',
  'CDmukG6dDBXamAdbkVMnXVVmYj9vjAp49jwydH5YTvx1',
  'CJ6BHLWJEzKjNcxnpgdwrLvwLC3fLDR6SNNGBPMmwH7k',
  'CM5tczzqS7vvHNP3Pon6FMb4Dfof5ThZuvKAcKA1BLDX',
  'CQbcwWEq53xWTNCSjeDwi4txrqhKj1HnHXYQondJcH8z',
  'CSyZhyFeHBQBMcxycUkefmLFq1ofKYiuoiKJwcpExYYA',
  'CT3bHjGXJBcYkSrJqkdMSuUTfYtGQoUozh3W6iWx3Xjx',
  'CVkLnUXCr7CB9xn7Jf7Gc4CYgJh1bHoWsM2TRn1R1zK4',
  'Ca3FA9j6J51QRUBNH7Y5KqQDDdypCBy2JPp3sAe1Vq1B',
  'CakQ5oms3aQCEi9oTuW6V4it4S64tHeoAzTZ5BFQdiYj',
  'CfijkCN4qsp1TpewtK9nHJQGNqSpm9Nmzh3ASsojynxM',
  'CgrMGwaNBAMtNHeegz21BVpmcn3wmfF3DviiQE12YsVg',
  'CiuMccNa9px21Ar7Lbe6YD8YPbA6BJmxvxZsrxdhRqZX',
  'CjMV99qLRUjScq5YwceG4rQfJnnU4VZknkGXnwcMKNXN',
  'CjPfFXdkcVQqjnV3v9sD5WCU6cUrvZ8vRK1fEWtPBxgC',
  'ComRrph4nDfXvHWXgQtPWsTQ6UhFuwdnVkzM6vNLcxPL',
  'CqwJVWHnEdnBkBgVgm67HVgwPcBLZr4htbvxwnCYTHuJ',
  'CuYTvdZ3m6jq5hQSCLZvEefu9M2JoMm146eaKLXxrAo7',
  'Cz3YgBEtDgsrraY7mwLGfujmiu8JaqQptS4TBsqgJqus',
  'D4GKF97j4xdbFYqniCq4p7zpfWfUtLVC5v3uzYbugvqQ',
  'D58K58gsoj4vZXBhR8Mkxp8ioAgjKFZirX4KajEhCZJF',
  'D6RrpG1sDkWqhAC7tSoELP5d6GzCNuAwYWm8mJNhJzPo',
  'D7VUG6GzHZnmMv94wCT4WvzrEoHJU13su8Tm2RfPqCND',
  'D9c4NvHAtdYPpg4podYCMVGTUdSFqSVvz78GBr2yztfR',
  'D9s4AFbpaSpBoBXmukmqsASue1NbEe9twwA9xEtwTvBM',
  'DAfBoQHQWcCauy39HWFitoiMRgv3g8TMCgjqYA2jk6z5',
  'DEqypRmjrHALo6A87JsmdpdfXv9XPjn94wCs47B8Qq4S',
  'DH3DZALwrZCzDMwQm29dEp21Pny45uCo6f4PSbf4Gf9U',
  'DHDguy83oqeWtBBB4NaGexKtwN6bXy2XJZv5XXk2EBa8',
  'DMzi3xwHJNjBWxbtDzyXG9AP5ZTQLktaBQi4bpL9YidB',
  'DNJGhuV4LjBaWeLFp5j7b1JMPnKCNJM6nxnJ1HxmbjYD',
  'DQU9X32csrJ6Sf3snePJvaHK7bQhMyijMJDBWztLVcTa',
  'DTL4HSMvzFUK5f8eLTERfe7BVCT7k7784MVgQ1NuegoK',
  'DTUCw2xpFCo8yKvHMjP7HqJmScwLSEdUZrBXUSz3CSpk',
  'DTijJ4rNxCyh1PkwvQX33WcZd4JcDbSxWwjZ8sFnKE29',
  'DWMGVscgf9foUk6eo3Zn37k6dXpu94uLU8FsuHqQbtg',
  'DWU8w9fwf1GsQSd9Cij5BwH9YFgykmPZUGMHnZ2uJZBH',
  'DX54d69wrx9EkN86GZVF87bLUAa6AcXkrVDf9fxQFQVE',
  'DZhSmBi3EV6GKwi7zc2D41kstCBeyj3frt49suLHNTiq',
  'DhScLrDfcVGFLZsJjYW6HvegpyV6cUC42zhPMNdH5yEv',
  'DkZAijUwiaLL8R32rKPjysA6M7Lurrv5BNDNLuTy7oQu',
  'DmYVXGjEQtmhNG2XGiaR4AmifzNoxa46UdSUDa9RjDEM',
  'DmfTvSQG3Wg4PK94DEdQRQSs2bXavtUvAuuoCviguB4W',
  'DmvuoQmV2AyhTS1Dwmo1c4fLqnnU8jHUf2dBLHvHmTQ7',
  'DnCsw6o3UcRdkVjnDtTzMgsWHbBb8j5vwsz6AGbuEEBS',
  'Do5X8HmiqUJymzYcS2xUemcsGdXnVATfeubMmEYVM6ib',
  'Duj3EBGaNFrMDABNisBdHFZAgtnSAPUfiUSZNrHb5WMe',
  'DvabnEwRFsZuSCsdFRqXMbtzN3LMFSAQvPhudfC292YG',
  'Dw88avaasgxT5QHKHGYkEshTRDL25Vr73St4xYu4h7xE',
  'DzEDViX2chpXAa5hgMEBqandQ9n8kBn4J72vBX6h792o',
  'E3pEi1giyRsYhsT4jcE8WQ8Fb2XwJwf1GWe8EcSzA3io',
  'E6epZxVGizskWn92ZiMucSeNkk8tFjuu5NNPaTEXYAqc',
  'E96nU7ZLXf3NEHFUqmzNgcSr31DnVrYEHfxqo46EomoB',
  'E9PUfFtqyYDcMj9fNdUY5UdGz7GNuRcxEjjHiu4jHcC8',
  'EDBqgABGWNRESuUYHCs8RNuhuoVAFSD8EBYpb9dhcVY1',
  'EEqUnuFDudEVDageX13yHbSy3vd9GzDJenFqABQqCqts',
  'EF7hzJGR3tv9C8rQUZ16qN5TTiQSUYEw1xuwdGffRUia',
  'EFXGjpyuKPm2JZSirAooFrpUYc3Cen5JfixatRrLonLj',
  'EGHvJwasrspiktrEq3u8qMb2bZFWCwnW6bQAgtNkZS96',
  'EHZmytFAusJq1yhhC4FRaoDEUpYuirD7VYhP2Kwx3zkG',
  'EJTRn7seBcN2wivaZs6BLLAX4Q6bQbks9LauxBtMvvbr',
  'ENpYAYZLVr5y5TPkSSmcBuPHFtvyfHAAaCAALB5bLAkB',
  'EP5od8e4kSP977hMiNrvXZEdj7nwGCwkuTkpCC2gREz3',
  'ERHLpfKskBriFCyrT3KVyirp6qXTKzDzPpP3ixdZA6kD',
  'EXG267Jyvh6FCWZZ5vmbNeg2W5PccCLi7YKNzVjA2EpZ',
  'EbsxZqcUMrMHjujLnQHXUCfkSkHDWypsw7yimgHRxbV2',
  'EbtEq4dMPxW7WNH4PpVDDw9bceW3NqMj1hp8AV7ZNDTP',
  'EeGcsGALmNViML3FwStWYtrJFcxwr4RXmEf5dQhJk6iJ',
  'Ef8Wybs6eBAKqTyja8Ae9YsREid4TB5s8vsjhT7pzQpw',
  'EnJRGJtgEY8mxjArdDzbmzPsVYMggYrk6ULAogGsLAr3',
  'EsVhN7CyDK5q7n3kD53mYLhcHnx7r1KKyRaTrbrdrhU4',
  'EzND3pUr1ej7uUGv2MqJDGSrDGZWbnQ4CEKinGkKT7uZ',
  'EzgoTypjtL3hGpjxDhZa6o4FRSKSrbhfvFUTLpwuPKZT',
  'F4RusxWRLWpKXs2LpWu7otaZdZmqWwXcsU6qfTwY1tme',
  'F6qN5k5ZXHvDE3R82t9wQLtd1L8Z3PbMfV4VGM3ynVhm',
  'F8F4NGVnnxA8ReAFMV1xfBrqo5vvdEkyEiKztKK1oR2p',
  'F9kfxEaJoi3kJ8otCaCY4G7jLibEg1Tgq2ioyjV1sWz3',
  'FAfv1mGCaRnr6xr1gDesumHDLU4qX5Wnc9vRe3Ywp8TH',
  'FBtZzxTpCQ2GzFd52keRXJSFLytk3mGkLQBLjQheGeRR',
  'FFyNFzZGCQPrZiPKoxyebYpkKDut9j2kcLgRmC8wxX88',
  'FJohWTYiZHJbHpQMMTxHjiqAx6SB4okiYr9F2XBmxD1G',
  'FKDQNLtJ5sBqUDoA1BLZxGqmnRz43fAARAhBCfDFhak4',
  'FLG2utdpTREPD8wBpGs6JyuCv3fhsaBVXksZBv9rVN8z',
  'FN2Bmq1NCHj3a7sZazDLBcBaQVzEGNYATkbtYaDKqzsV',
  'FQmJGadj9Yd8z2C6XKnHYi2JwJE4fqLzu4neXkgFypiH',
  'FSJEG3TX3bbhuHWMVgKc77xZt4MGtZadzQajm9DhiK2a',
  'FWgCZc8qaLVxuN5mTSgfZkR4KkaimMb43wX5grKJ68aG',
  'FaYmmLp119iyvbu4nSTjPuQ9yNAa51xTTGUXtJtHmSft',
  'Fb7djn2qvZkjiVGxEQoyzCAmEibgv2nA3v3HYWbdvRC8',
  'FeGdyqhq8qMRXnbrvaYEzbZc9cFmrj6cFLZdZ3tQqGxH',
  'FePtrF9YeYu2PT66tx7gALGq5t367YgNU4VvkvyXdmUV',
  'FfkQZ95oeHPnQ9WPhj8wiiP6ELdqpFf72fDCCtuHcyHZ',
  'FkmfW3FKLN26iGVE8kTtXPFcpxgA1voGiQRgHGaJFFFj',
  'FpNSdeMKEzUZrHk2hdvfjwNTEcWt2QXVGCEpNJwxMjEG',
  'Fr2ymP5u1fZyYEvfYbLtPSXYQmrwg5wYoQTEAL6auFUb',
  'FwNnU8UuYmMGtfFzRHinHrkYu41NTULU354TpNNk8Swt',
  'FxS4ggg9E3aAccQXwaEqU6kX9Nd6MNYUmRRrbD8FXhyg',
  'FyhcJFpS3XDKwLEbKeSZF8iuVBjaJute4hYDekoN3d2i',
  'G4BoN6gKKNFCZeZCGx5Sxi4N6GDG7hiGEwsNt51Hm9xu',
  'GDoL6tqrinWjvMtRSUxFRD1VWz7jgzCz6Ynr3YjU6Npv',
  'GFy3zuM9NAu8nnNBkUeigMAXiGDRi2QiS2uVjEbmnqVg',
  'GGwMBHaXcpTtorTtrXuzfrgiNPTocNpba9rapjFu4ytd',
  'GH1UH2ZpYEPYYCk16qucUshEGnhMZqDszkFr9dUFguCb',
  'GK6xTmVTdBMH5wmaBuvM4NmSPRWnLJM5rUPNwSNrN1As',
  'GMCoTs4hUcHPr5zMG37tQYXvPmP4knPYJW37UFf3meJ8',
  'GMmpWNb5LUJHLs4PU6KZa4tnqkd7wiA5cvkCfAy7YXP6',
  'GPGTfpqjbVi2e9X3DdnVZEFDxFEhhCdxwNcMtMkSivEK',
  'GVQdU3rs3zNDEq4YAzXSr8jzgEwgXJJX1787HtQQiDxy',
  'Ghk9WdUuCDSv82m4FfchSyFobkXYEtJmKxjpvBUmy3gN',
  'GiLCeo3TEXRgUiFrmXUmf4DeiDa2BnTuA9pMszdxkVGh',
  'GnX9QoPF1BcWPeXxM8g2P7sB5LRZD62YwzrMDABZgdzL',
  'GqEnZnDQVA5BFZ3ijhSzfY6SQTYYNnFaUK2qnx92b5xv',
  'Grg4C9zSFFv1NPJkR3XapTjcTCMp99S8aoXzH7P7g4M3',
  'GuUdfQ7sZMQqisBjd48LvagG9MZxx2rd4Sw5DNqsw3Wb',
  'GxWfThx4VuJyQDTxYjw649wopTURfhfXhCgvgKSH4oKS',
  'GzsRSvH62ZLpEWFdaeDQ7dNEzrf2428Q6kN6ffuLWAV3',
  'H1eEY33Hr6FNYxPMqfCqVGUNZjre6GDgDgv7wGfanfzF',
  'H1hk8bxRACVA5B1fZ3pyJvpYDHQ63CeubnjTCjJruzjF',
  'H4dhRjtftoMeBWAqUJ55yFEgYEQhsgmCfxTCuVTTgviR',
  'H5zemoW9mxk7WNuphRTJ8hSbhigAox6ncHzttrTWes4F',
  'H6t7Rj97WRuxLHWYvrVqQEPrwNxwtwy4sBL9WojmNT8B',
  'HD1jcRbhuHCGD9jxay9kMJuEizdNgBMde5JK8FTWnhGj',
  'HEcZZ8qiEyD32qZmTQLWbFY9pi6GpoRnfoJDYNVGD2d4',
  'HJ2agGVPgXkZMGm1RRmyAqteYPURUwo1i9Mvpah1xrqq',
  'HJuebwbxpS11gEDiJes7rtnevxfvrmEEo1QJpB273jmv',
  'HKVk5CExdy3w79nwnybFEZfMSZDe2e9jmQrzao8ZiZiJ',
  'HKehubW8PC9JfaFydLuobpPFuRdcaBJ56eP1AeLRHRRE',
  'HKgqN3AxzM5wBYYYbiqe2acKMGuLGjafmve5bN6dXh5c',
  'HQXsJRfTQNM9okBKNssaVqNLVnxBLRr1pK6vYotqer5p',
  'HjfV1KRqmCWcaoWVHjaxxXGjBkmm7TGuLZaE6BLgSy1Z',
  'HkE1X2GfG4MFZ3eogMRAMz54wrCoNwgFh3fSaHq8TJu',
  'Hofw7XAAPA3tHjbjnHMzqLfBBmqeHi3478PCjW8NAvGg',
  'HqMmRSXJqc73CUPPHamnNaAETFg8f7h24rWM7Uj3bdTF',
  'Hqox1dxfmN3epJjvRagRwxrgKZx64RY5Aszv2C1BAU3C',
  'HuHpbHAJpqHL3wWPxjuofVxGSqYx9asZtMsS2HFYhXTd',
  'HvRvLyMnyqQgbrP7t7T4Bpho5KpCVnjxGVfRx15XW2mB',
  'HvVAzmin8qFu99zq5yWkjPDGZ4y7d1PDvBSpGJfYytE1',
  'Hwx3c3QKdsvBPyrRa9pC7PmokhQKthxDeBwKJDfetQBn',
  'Hxf73L8uwVtKXQrVH7iL2DqD7EVkRxUXmZjwrjPtotp2',
  'HzT72r1m4zrXXPp55MMWVYMWFwrDm8tFdoo2Z6NdYpD7',
  'J6NW3xnS6wj92LKjmMonCWLSiM5APwKqpRVJ61rot9Lt',
  'J7ADiPCZhC6qW9BoFHtPBHEXdB2CwFgb2L3y5bBErMJv',
  'JB1fMmHncZ47sJxN6RYH8NVDNuvCwcc6mrhE8GtrbnKe',
  'JBJt9qqiJkBeZved6qK8uSP4nE3PXMfsMqH3SzgQW6ZZ',
  'KVA38VW1p3egZ5zeBxF8oFkCr8cm9yNLf1eFDDvpCEN',
  'NJYZAyoiPkDcPxzQ9kXATFifxFhvzJZaPjZqrEk5MxB',
  'SopzVCszsSdUjwvzH9c3rouMtgH3iAYFtrCZf9pqUQz',
  'WRu2CrJ7KDFTBDUeB2Abwa9VUeMQRb3bUTbYr4Gb7SK',
  'YcfJnSZL5bWE5npbNFrueEbBFe2GVn6WVVUnUQ1ViTs',
  'ZMuV2zBDQFMhLCaXiax1hZFYFbhp2B8PLGMSKUR66de',
  'Zi8XTSpVeydtFNk5yxxj5cDeGFCfQf4SdojYmKLMW1J',
  'bY7J6jgvAFmHqJRs37zPRGvyT5B1rXTGPVbuibpoA8c',
  'dbuVWQaeenXZo1gRK8zC8Mm9PdyFHpcstWueTYgAnPB',
  'fPFDPqrFACAayTYtwNCS77wMXYPn6qqNtgkPQ1eMKLD',
  'tygrKSmpB3Vm4vGm1avMTmxjwvn7rYnqD7epFYeXCFN',
  'v6x3a6qsSHbNbeMyWuJr8EoYcC7U3WAbTaSYKq3xy5f',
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
  mintCount: number
  expectedGrossLamports: number
  cuLimit: number
  ixs: TransactionInstruction[]
}

export interface ExecutedV1Receipt {
  label: string
  wallet: string
  mintCount: number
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
  const inspectPks = [manager.publicKey, ...nonPayerSigners.map((k) => k.publicKey)]
  const inspectAddrs = inspectPks.map((p) => p.toBase58())

  let rawBytes!: Uint8Array
  let txBase64 = ''
  let lastValidBlockHeight = 0
  let simUnits = 0
  let simDelta331 = 0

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

    const preBefore = await getMultipleAccountsRetry(conn, inspectPks)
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

    const preAfter = await getMultipleAccountsRetry(conn, inspectPks)
    const concurrentMoved = preAfter.some((a, i) => (a?.lamports ?? 0) !== preLams[i])

    const val = simResp.value
    simUnits = val.unitsConsumed ?? 0
    if (val.err !== null) {
      const errStr = JSON.stringify(val.err)
      log(`  [SIM FAIL] ${plan.label}: ${errStr} | logs=${(val.logs ?? []).slice(-6).join(' | ')}`)
      return {
        label: plan.label,
        wallet: plan.wallet,
        mintCount: plan.mintCount,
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

    for (let i = 1; i < inspectPks.length; i++) {
      const postW = val.accounts[i] ? val.accounts[i]!.lamports : 0
      const dW = postW - preLams[i]!
      if (dW !== 0) {
        throw new Error(
          `OPSEC INVARIANT FAILED on ${plan.label}: signer ${inspectAddrs[i]!.slice(0, 8)} delta=${dW} (expected 0)`,
        )
      }
    }

    if (simDelta331 <= 0) {
      throw new Error(`PROFIT GATE FAILED on ${plan.label}: simDelta331=${simDelta331} <= 0`)
    }
    break
  }

  log(
    `  [SIM OK] ${plan.label}: v1 bytes=${rawBytes.length} cu=${simUnits} sigVerify=true ` +
      `delta331=+${round(simDelta331 / LAMPORTS_PER_SOL, 6)} SOL deltaSigners=0`,
  )

  if (!execute) {
    return {
      label: plan.label,
      wallet: plan.wallet,
      mintCount: plan.mintCount,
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
      mintCount: plan.mintCount,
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
      sig,
      error: errStr,
    }
  }
  log(`  [LIVE CONFIRMED] ${plan.label}: ${sig} (+${round(simDelta331 / LAMPORTS_PER_SOL, 6)} SOL -> 331n!)`)

  accruePendingProceedsSplit({
    source: 'global_t22_surplus',
    grossLamports: BigInt(simDelta331),
    label: `${plan.label}:${sig.slice(0, 10)}`,
    dryRun: false,
  })

  return {
    label: plan.label,
    wallet: plan.wallet,
    mintCount: plan.mintCount,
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
    sig,
  }
}

// ------------------------------------------------------------------- Planner
async function planGlobalT22Mints(
  conn: Connection,
  manager: Keypair,
  resolver: ZeroLeakVaultResolver,
): Promise<PlannedV1Tx[]> {
  const pks = GLOBAL_T22_EXCESS_MINTS.map((s) => new PublicKey(s))
  const infos = await getMultipleAccountsRetry(conn, pks)
  const byAuth = new Map<string, Array<{ pk: PublicKey; excess: number }>>()

  infos.forEach((acc, idx) => {
    if (!acc || acc.owner.toBase58() !== T22_STR || acc.data.length < 82) return
    const excess = acc.lamports - rentExemptMin(acc.data.length)
    if (excess <= 15_000) return
    if (acc.data.readUInt32LE(0) !== 1) return
    const authStr = new PublicKey(acc.data.subarray(4, 36)).toBase58()
    if (!resolver.resolve(authStr)) return
    const list = byAuth.get(authStr) ?? []
    list.push({ pk: pks[idx]!, excess })
    byAuth.set(authStr, list)
  })

  const plans: PlannedV1Tx[] = []
  const sortedAuths = Array.from(byAuth.entries()).sort(
    (a, b) => b[1].reduce((s, x) => s + x.excess, 0) - a[1].reduce((s, x) => s + x.excess, 0),
  )

  const CHUNK = 30
  for (const [authStr, items] of sortedAuths) {
    const kp = resolver.resolve(authStr)!
    for (let i = 0; i < items.length; i += CHUNK) {
      const batch = items.slice(i, i + CHUNK)
      const gross = batch.reduce((s, x) => s + x.excess, 0)
      if (gross <= 20_000) continue
      const batchNo = Math.floor(i / CHUNK) + 1
      plans.push({
        label: `t22-global:${authStr.slice(0, 6)}#b${batchNo}(${batch.length}x)`,
        wallet: authStr,
        signerKps: [kp],
        mintCount: batch.length,
        expectedGrossLamports: gross,
        cuLimit: 30_000 + batch.length * 4_500,
        ixs: batch.map(
          (x) =>
            new TransactionInstruction({
              programId: TOKEN_2022_PROGRAM_ID,
              keys: [
                { pubkey: x.pk, isSigner: false, isWritable: true },
                { pubkey: manager.publicKey, isSigner: false, isWritable: true },
                { pubkey: kp.publicKey, isSigner: true, isWritable: false },
              ],
              data: Buffer.from([38]),
            }),
        ),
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
    `[48_global_t22] mode=${cli.mode.toUpperCase()} execute=${cli.execute} ` +
      `payer=${manager.publicKey.toBase58().slice(0, 8)} start331=${round(start331Lam / LAMPORTS_PER_SOL, 6)} SOL`,
  )

  const plans = await planGlobalT22Mints(conn, manager, resolver)
  const totalMints = plans.reduce((s, p) => s + p.mintCount, 0)
  const totalExpectedSol = round(plans.reduce((s, p) => s + p.expectedGrossLamports, 0) / LAMPORTS_PER_SOL, 6)
  log(`[48_global_t22] Planned ${plans.length} Solana v1 txs (${totalMints} mints) | expectedGross=${totalExpectedSol} SOL`)

  if (cli.mode === 'plan') {
    for (const p of plans) {
      log(`  [PLAN] ${p.label.padEnd(32)} +${round(p.expectedGrossLamports / LAMPORTS_PER_SOL, 6)} SOL`)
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
        mintCount: plan.mintCount,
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
      label: 'global_t22_surplus:post-sweep',
    })
  }

  const end331Lam = await getBalanceRetry(conn, manager.publicKey)
  log(
    `[48_global_t22] DONE mode=${cli.mode.toUpperCase()} ok=${ok.length}/${receipts.length} failed=${failed.length} ` +
      `mints=${ok.reduce((s, r) => s + r.mintCount, 0)} totalNet=${totalNetSol} SOL end331=${round(end331Lam / LAMPORTS_PER_SOL, 6)} SOL splitRecipient=${PROCEEDS_SPLIT_RECIPIENT_STR.slice(0, 8)}`,
  )

  if (cli.execute) {
    writeJsonAtomic(GLOBAL_T22_STATE_FILE, {
      schemaVersion: '1.0.0',
      executedAtUtc: new Date().toISOString(),
      payer: manager.publicKey.toBase58(),
      start331Sol: round(start331Lam / LAMPORTS_PER_SOL, 6),
      end331Sol: round(end331Lam / LAMPORTS_PER_SOL, 6),
      okCount: ok.length,
      failedCount: failed.length,
      mintsSwept: ok.reduce((s, r) => s + r.mintCount, 0),
      totalNetSol,
      flushSummary,
      receipts,
    })
  }

  if (failed.length > 0) process.exitCode = 1
}

if (import.meta.main) {
  main().catch((e) => {
    log(`[48_global_t22] FATAL: ${e instanceof Error ? e.message : String(e)}`)
    process.exit(1)
  })
}
