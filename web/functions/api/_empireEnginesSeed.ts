// Sanitized read-only mainnet receipt seed for Autonomous Empire Engines (Wave 11-12).
// Pure zero-dependency TypeScript for Cloudflare Workers (0 KV writes, 0 secrets, 0 local paths).
// Live /api/fleet merges on-chain RPC state (331 SOL, NAV, live pool L>0) & autoDials on top of this seed.

export interface EmpireReceiptLinkSeed {
  label: string
  amount: string
  detail: string
  signature?: string
  pool?: string
  badge?: string
}

export interface DropInFactoryRigSeed {
  id: string
  pair: string
  pool: string
  feeBps: number
  kind: 'toro_bridge' | 'shid_pair'
  status: 'live' | 'pruned' | 'standby'
  activeOnChain?: boolean
  note?: string
}

export interface EmpireEnginesSeed {
  updatedAt: string
  totalJackpotHarvestedSol: number
  totalJackpotPendingSol: number
  keeper: {
    version: string
    burnRatioPct: number
    redeemRatioPct: number
    activeToroRigs: number
    warChestFloorSol: number
    operatorSol: number
    bidirectionalMuleta: boolean
    bandMode: string
    reverseWavesSniped: number
  }
  meteoraDeadzone: {
    status: string
    daemonName: string
    txVersion: string
    pools: Array<{ pool: string; pair: string; feeAbsorptionPct: number; spreadBps?: number }>
    ticks: number
    deadzoneHits: number
    liveConfirmed: number
    totalNetProfitLamports: number
    recentSig?: string
  }
  harvesterAndJackpots: {
    splitLabel: string
    burnToNavTotalSol: number
    burnToNavPendingSol: number
    burnToNavTotalBps: number
    altDeactivated: number
    altClosed: number
    altTargetCount: number
    altTargetSol: number
    receipts: EmpireReceiptLinkSeed[]
  }
  dropInFactory: {
    hotLoadIntervalSec: number
    sunkRentUsd: number
    dormantReactivateUsd: number
    pruneHours: number
    soloLpPct: number
    protoRakePct: number
    liveCount: number
    prunedCount: number
    rigs: DropInFactoryRigSeed[]
  }
  unbrickAndDislocation: {
    unbrickedPool: string
    unbrickedPair: string
    unbrickedTvlUsd: number
    unbrickedMintCount: number
    banditPoolCount: number
    lstDislocationPool: string
    lstDislocationTxBytes: number
    lstDislocationCu: number
    lstDislocationProfitLamports: number
    lstDislocationSig?: string
  }
}

export const DROPIN_FACTORY_RIGS_SEED: DropInFactoryRigSeed[] = [
  {
    id: 'dropin-hype-torosol',
    pair: 'HYPE / toroSOL',
    pool: 'FrBUDUUWnPE1RBq57SifgxqGnN1rNpBDu2zQsaBvMKYg',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Tier-1 Drop-In · 25% proto rake',
  },
  {
    id: 'dropin-weth-torosol',
    pair: 'WETH / toroSOL',
    pool: '2oCcTmhR1a3XvtNaNoMk8QJXwyzoNfpZSnks8viKQfG9',
    feeBps: 25,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Tier-1 Drop-In · 25% proto rake',
  },
  {
    id: 'dropin-jup-torosol',
    pair: 'JUP / toroSOL',
    pool: '8oTGbivm4YitjtUBPip8z6DX68JCtBGigy5xLnA8Rq3C',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Tier-1 Drop-In · 25% proto rake',
  },
  {
    id: 'dropin-bonk-torosol',
    pair: 'BONK / toroSOL',
    pool: 'CoLKiDQNvdVLELYSW4Cyt4L62TzWZVTGqK1VUuwP2Ykn',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Tier-1 Drop-In · 25% proto rake',
  },
  {
    id: 'dropin-cards-torosol',
    pair: 'CARDS / toroSOL',
    pool: 'GHqif3iYrrCospeATqUWsS76J8xVQMbh2SU4Fk8cWCz1',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Tier-1 Drop-In · 25% proto rake',
  },
  {
    id: 'dropin-wbtc-torosol',
    pair: 'WBTC / toroSOL',
    pool: '53djc522xmmR26GeKKcEgbXc5W54x1xrzCWFaNDEpbKb',
    feeBps: 25,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Tier-1B Blue-Chip · 25% proto rake',
  },
  {
    id: 'dropin-griffain-torosol',
    pair: 'GRIFFAIN / toroSOL',
    pool: 'CPzqRFWEodgJB7e4bAFB1E8gJnqyCVi4r9D1AaJjXSLP',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Tier-1B Blue-Chip · 25% proto rake',
  },
  {
    id: 'dropin-pengu-torosol',
    pair: 'PENGU / toroSOL',
    pool: 'MSV26Hm4BWYJKS5xU2XuA17cqkn9ozNyxPpADMae3mr',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Tier-1B Blue-Chip · 25% proto rake',
  },
  {
    id: 'dropin-met-torosol',
    pair: 'MET / toroSOL',
    pool: '8mQ1Akx3M3z1Yz68P4ExkJG8gTH8xeUhdQ7EN2XWGizT',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Tier-2 Drop-In · 25% proto rake',
  },
  {
    id: 'dropin-ray-torosol',
    pair: 'RAY / toroSOL',
    pool: 'D7a9FVL9Ay9mypvpMoEdtKkGwwU4LF4SpG565JZ4dYm9',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Tier-2 Drop-In · 25% proto rake',
  },
  {
    id: 'dropin-trump-torosol',
    pair: 'TRUMP / toroSOL',
    pool: '5eCxuxh6XWBZAJYCRJWJi8HtDuFtz7QPdzUShu3L7PUM',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Tier-2 Drop-In · 25% proto rake',
  },
  {
    id: 'dropin-kmno-torosol',
    pair: 'KMNO / toroSOL',
    pool: 'A3uCSM18ZusjGoUUbFeLr4nXhAJiXEAmDn1t3Fu6yTEc',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Tier-2 Drop-In · 25% proto rake',
  },
  {
    id: 'dropin-orca-torosol',
    pair: 'ORCA / toroSOL',
    pool: 'Eh3GfrRZVgMmPs1iGsEAw3PrqzCL6Uqc3SdamDECpBBc',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Tier-2 Drop-In · 25% proto rake',
  },
  {
    id: 'dropin-wif-torosol',
    pair: '$WIF / toroSOL',
    pool: '23HYbmfneiC9GNaYmxPksKhoGD9GVnwGoJaLXLF9Jmgv',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Tier-2 Drop-In · 25% proto rake',
  },
  {
    id: 'dropin-cbbtc-torosol',
    pair: 'cbBTC / toroSOL',
    pool: 'FhiZUz7AaQc6mfMe2Y1j5EKS63AdpzM947ZcpiSFMxDG',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Tier-3 Blue-Chip · 25% proto rake',
  },
  {
    id: 'dropin-jlp-torosol',
    pair: 'JLP / toroSOL',
    pool: 'BgAUpiWwxynjh2hDoyt9Spv2qtNxhcje6HYNyUietTRA',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Tier-3 Perps LP · 25% proto rake',
  },
  {
    id: 'dropin-jupsol-torosol',
    pair: 'JupSOL / toroSOL',
    pool: '4Gg5NEF7LuZvW6Kxv8SVRjq5NnDdxKP8MThezMs4k3Z8',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Tier-3 Sanctum LST · 25% proto rake',
  },
  {
    id: 'dropin-fartcoin-torosol',
    pair: 'FARTCOIN / toroSOL',
    pool: '3VXNcpJqDFhZXFi7iiGvdgcuK2ZzDCAA9ZSrf59raEzA',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Tier-3 High-Vol · 25% proto rake',
  },
  {
    id: 'dropin-mew-torosol',
    pair: 'MEW / toroSOL',
    pool: '3YYVUUWfQM5HstpN6rZhDp1Fcj5wpqEMt99YuFdSJoKp',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Tier-3 Meme Bridge · 25% proto rake',
  },
  {
    id: 'dropin-torosol-pyth',
    pair: 'toroSOL / PYTH',
    pool: 'G5cFDZQP3cZ3TBAvnxNF2SnAzGDf91u2xktMCB7QBBQr',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Tier-3 Oracle Blue-Chip · 25% proto rake',
  },
  {
    id: 'dropin-act-torosol',
    pair: 'ACT / toroSOL',
    pool: 'CMGpB5amTRcC85b5KoWfLF7nYnBLFCoAnyjUaUBTfLem',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'R2 High-Vol · 25% proto rake',
  },
  {
    id: 'dropin-useless-torosol',
    pair: 'USELESS / toroSOL',
    pool: 'GBfxpy6Hxd85um3NRrDcUH18abWKitTuJ4LyZNLhddQh',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'R2 High-Vol · 25% proto rake',
  },
  {
    id: 'dropin-hsol-torosol',
    pair: 'hSOL / toroSOL',
    pool: 'ArDJX6mtywep7Ca6E2PYGeLWtrJSRenf8cDbbFvB31Vx',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'R2 Helius LST · 25% proto rake',
  },
  {
    id: 'dropin-bome-torosol',
    pair: 'BOME / toroSOL',
    pool: '7q8YMaPFED7PjfnFoG4M9AKHvsXb2bTJBxxwnFnfYwYk',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'R2 High-Vol · 25% proto rake',
  },
  {
    id: 'dropin-me-torosol',
    pair: 'ME / toroSOL',
    pool: 'Hw4CUobF5W6NYzbcwgguZMZNz8mepwhtXzDkTLePi22H',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'R2 Blue-Chip · 25% proto rake',
  },
  {
    id: 'dropin-cloud-torosol',
    pair: 'CLOUD / toroSOL',
    pool: '33AeTjXhHrZ4jG49CNnRu6pnSrY2GKmy4576ZLYd9baT',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'R2 Sanctum Hub · 25% proto rake',
  },
  {
    id: 'dropin-popcat-torosol',
    pair: 'POPCAT / toroSOL',
    pool: '84XzvLxoE8DD6qLTpKxVJx14FhmitSbWdesmEPX3KRDc',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'R3 Meme Blue-Chip · 25% proto rake',
  },
  {
    id: 'dropin-goat-torosol',
    pair: 'GOAT / toroSOL',
    pool: '4T1qDdRbbGv7RpSXRiJNJeuMuWSZNGuWVG635baqSrb6',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'R3 AI Meme · 25% proto rake',
  },
  {
    id: 'dropin-pnut-torosol',
    pair: 'PNUT / toroSOL',
    pool: '6twFxrtE2NCQLLLuBY4EtQVzBbsbdf5UocU27Eq2oAiX',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'R3 High-Vol · 25% proto rake',
  },
  {
    id: 'dropin-torosol-spx',
    pair: 'toroSOL / SPX',
    pool: 'CivhraXZ7GBQWA3kCGBgHAA473x54jzskWgocKQW2PV2',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'R3 High-Vol · 25% proto rake',
  },
  {
    id: 'dropin-hnt-torosol',
    pair: 'HNT / toroSOL',
    pool: '6fpVK9z7oFAnf2p8AUx5a7Y8nbreLmxBKJjF5HtEYjrA',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'R3 DePIN Blue-Chip · 25% proto rake',
  },
  {
    id: 'dropin-bsol-torosol',
    pair: 'bSOL / toroSOL',
    pool: '6h4VubRt8qJzLyYyw65893nErK5smS2w4Tp6u6MRkBN7',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'R3 SolBlaze LST · 25% proto rake',
  },
  {
    id: 'dropin-swarms-torosol',
    pair: 'SWARMS / toroSOL',
    pool: '89jmDoBUvKMxDRLLkEWHPA6q72fKmaF5LmZtMYgF5Hnr',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'R4 High-Vol AI Hub · 25% proto rake',
  },
  {
    id: 'dropin-arc-torosol',
    pair: 'ARC / toroSOL',
    pool: 'DVgxodvGpU2YzE6qGDCtgXBPxnx5zQzNWig7fp57vbSg',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'R4 AI Blue-Chip · 25% proto rake',
  },
  {
    id: 'dropin-zerebro-torosol',
    pair: 'ZEREBRO / toroSOL',
    pool: 'FUVkVB8yJkiNkK4i8gzawEKFVivW81hFQeJ1x3F3tVX',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'R4 AI Hub · 25% proto rake',
  },
  {
    id: 'dropin-zbcn-torosol',
    pair: 'ZBCN / toroSOL',
    pool: '8Jh38Z4r2ZdBGcGSa5x56GzgJc2Wgbnva2t2RBgUfbVK',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'R4 Zebec DeFi Hub · 25% proto rake',
  },
  {
    id: 'dropin-moodeng-torosol',
    pair: 'MOODENG / toroSOL',
    pool: 'BgxKsgK6HUrXJ2yTVGW4nU9vqgFcxHtbfwDfcLvNQQEn',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'R4 Meme Blue-Chip · 25% proto rake',
  },
  {
    id: 'dropin-pippin-torosol',
    pair: 'pippin / toroSOL',
    pool: 'J3pu5nkJpw3v7rQvErV5gQuurkt69MGf8Y7mmpkndAtV',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'R5 PumpSwap Graph Bridge · 25% proto rake',
  },
  {
    id: 'dropin-ava-torosol',
    pair: 'AVA / toroSOL',
    pool: '9HNZs7XTfdScbD2gSK6UuTLbafHvhTCr33JRhc2y7PD3',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'R5 AI Graph Bridge · 25% proto rake',
  },
  {
    id: 'dropin-ore-torosol',
    pair: 'ORE / toroSOL',
    pool: 'Vc86AV7jHnkA9kG8vMc2R66BHZ46YYHvfzRFFcsAPZp',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'R5 PoW Mining Bridge · 25% proto rake',
  },
  {
    id: 'dropin-liqeng-buckingham',
    pair: 'LIQENG / BUCKINGHAM',
    pool: 'EzNLiuxQV11kdcoNYGXMSikqDQmuKCBR6keor94sp6YM',
    feeBps: 20,
    kind: 'shid_pair',
    status: 'live',
    note: '0% T22 triple-capture bridge',
  },
  {
    id: 'bridge-buckingham-torosol',
    pair: 'BUCKINGHAM / toroSOL',
    pool: 'FvxCdprwg4X3NwDJdFs9uUUVnLgFoiFPjnBWcbUpxz8X',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Wave 11 Graph Bridge · PumpSwap hub',
  },
  {
    id: 'bridge-liqeng-torosol',
    pair: 'LIQENG / toroSOL',
    pool: 'FtPsvqKxcgsdJcvVFTSafuZZVD2hVRLA26gTrX5SmsE2',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Wave 11 Graph Bridge · PumpSwap hub',
  },
  {
    id: 'bridge-token-torosol',
    pair: 'TOKEN / toroSOL',
    pool: '5YDXHw9FJwjMK1hp9q7bCMYmMbFF9n4P1PXhwApHv6Lb',
    feeBps: 30,
    kind: 'toro_bridge',
    status: 'live',
    note: 'Wave 11 Graph Bridge · 51-rig hub',
  },
]

export const EMPIRE_ENGINES_SEED: EmpireEnginesSeed = {
  updatedAt: '2026-11-30T22:48:00.000Z',
  totalJackpotHarvestedSol: 23.2125,
  totalJackpotPendingSol: 0,
  keeper: {
    version: 'v2.73',
    burnRatioPct: 60,
    redeemRatioPct: 40,
    activeToroRigs: 51,
    warChestFloorSol: 0.85,
    operatorSol: 0.9929,
    bidirectionalMuleta: true,
    bandMode: 'wide-organic',
    reverseWavesSniped: 42,
  },
  meteoraDeadzone: {
    status: 'LIVE 24/7 · v1.2',
    daemonName: 'com.stacc.torosol.deadzone',
    txVersion: 'v1 (0x81, <=4 KB)',
    pools: [
      {
        pool: '8Pnv6wtWLc2ChUQpCvUUqHpJTJCbAdaufDfwzdA7bXNj',
        pair: 'USDC / SOL',
        feeAbsorptionPct: 80,
        spreadBps: 3.2,
      },
      {
        pool: 'GMHYkP8imvLHb4BmH68rpoj8stbpJ7JXPEUaBeaAUUHJ',
        pair: 'USDT / SOL',
        feeAbsorptionPct: 79.9,
        spreadBps: 11.4,
      },
    ],
    ticks: 246,
    deadzoneHits: 168,
    liveConfirmed: 4,
    totalNetProfitLamports: 228_867,
    recentSig: 'LWgdeic9xJZzsbiBPzUyThkhz2EyM1GE5N4WMeV5wtfLVKQt8bKwXzRQVkiB3hWDg7eWQxXRL9w7kGEDV4LF88v',
  },
  harvesterAndJackpots: {
    splitLabel: '70% SOL / 30% BURN-TO-NAV',
    burnToNavTotalSol: 2.2116,
    burnToNavPendingSol: 0.0257,
    burnToNavTotalBps: 2878.2,
    altDeactivated: 1754,
    altClosed: 1754,
    altTargetCount: 1754,
    altTargetSol: 2.2567,
    receipts: [
      {
        label: '4-Round Atomic v1 JAR Cascade (src/32)',
        amount: '+4.943 SOL (+$350.42)',
        detail: '1,994 B Solana Tx v1 · 0-delta BYH OPSEC · +0.444 SOL cascade alpha over naive swap',
        signature: '4cYavLLzHqg9yc1UrG6uoNb2BHgMAf8LdmmGc57YFXp6s4jPVa5kJ42DRr5DAN2R8rTRkPJUy2DmRVZQXqfwgJGD',
        badge: 'v1 · 247k x ROI',
      },
      {
        label: '1,754-ALT Rent Reclaimer (src/33)',
        amount: '+2.256 SOL (+$160.31)',
        detail: '1,754/1,754 ALTs closed live (177/177 txs, 0 failures, 1,218x gas ROI, 0 remaining)',
        signature: '4MYgWxRQqYJioLSuCjtAT54e3qxd9DqW2pcsaYzVvnDkbbV8ju3VhXMKkJRb98i3PrC2pMg9vVBYC1GvCB45CEnj',
        badge: '100% CLOSED',
      },
      {
        label: 'Beat #5 70/30 Fleet-to-Floor Burn-to-NAV',
        amount: '+2,878 bps NAV burned',
        detail: '3 live burns (2.2116 SOL, 0 supply drift, +27.9% single-tx jump 1.416 -> 1.811 NAV!)',
        signature: '2hh5Lt7SoaiRwQDNg6BxNxChicMQ44v3oAwVQvy97DqKbVHPQGGu5C1nRcEgE9qAWMnfi6jkdi3fsxJ6RCsYsuJY',
        badge: '0 DRIFT · 383k x',
      },
      {
        label: '6-Venue Adversarial-Safe v1 Harvester (src/26)',
        amount: '+$13.96 (+0.182 SOL + $1.05)',
        detail: '6/6 safe lanes confirmed live · 1/1 hijacked attacker nonce/ATA trap auto-blocked ($0 lost)',
        signature: '1zSedu9hJ9Hgrju3xjexcMWzgKEw1dSubSZKR9fBXBeV46hv4RhyQy7i6fSLxeDrXjg47T1TTnPRcWLsLTC3yzw',
        badge: 'OPSEC GUARD',
      },
      {
        label: 'Clean Rent, Vote & Stake Dust Sweep (src/34)',
        amount: '+0.067 SOL (+$4.78)',
        detail: '6/6 lanes confirmed (SPL/T22 ATAs + EOAs + Vote close + Stake withdraw) · 1,118x gas ROI',
        signature: '4LQ5dGet18mUXQSMsA78PHtGXJscPDoAGyFtFN6kBbJ71KVaJvbEqX1hQeKBXBPsiDyqnswcS6NNjKeyEhi9qL1x',
        badge: '6/6 LIVE',
      },
    ],
  },
  dropInFactory: {
    hotLoadIntervalSec: 60,
    sunkRentUsd: 0.79,
    dormantReactivateUsd: 0,
    pruneHours: 72,
    soloLpPct: 100,
    protoRakePct: 25,
    liveCount: DROPIN_FACTORY_RIGS_SEED.length,
    prunedCount: 0,
    rigs: DROPIN_FACTORY_RIGS_SEED,
  },
  unbrickAndDislocation: {
    unbrickedPool: 'BD1NZPQ7ezLK3FKnxcaPDkrqsy3CSQbQs4SA8ogAnrWb',
    unbrickedPair: 'DZVfZHdt / USDC',
    unbrickedTvlUsd: 59.95,
    unbrickedMintCount: 2,
    banditPoolCount: 10,
    lstDislocationPool: 'cmjPwV9UZ2NetwqzLybsmQkNMCMUktnNnEP3t4YQaNU',
    lstDislocationTxBytes: 1920,
    lstDislocationCu: 289_360,
    lstDislocationProfitLamports: 160_399,
    lstDislocationSig: '2XtHhunUzYrNF1X6YCaZEY7UVxitaTCYMsxiJC5hB3Hmh3ug1jYTBbJ8ZM7wPtSmkXkRvmLjeuMWKztnm8dYs6ZP',
  },
}
