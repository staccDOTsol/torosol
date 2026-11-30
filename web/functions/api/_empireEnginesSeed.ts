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
    note: 'Wave 11 Graph Bridge · 31-pool hub',
  },
]

export const EMPIRE_ENGINES_SEED: EmpireEnginesSeed = {
  updatedAt: '2026-11-30T18:12:00.000Z',
  totalJackpotHarvestedSol: 7.4493,
  totalJackpotPendingSol: 0,
  keeper: {
    version: 'v2.66',
    burnRatioPct: 60,
    redeemRatioPct: 40,
    activeToroRigs: 25,
    warChestFloorSol: 0.5,
    operatorSol: 2.93,
    bidirectionalMuleta: true,
    bandMode: 'wide-organic',
    reverseWavesSniped: 1,
  },
  meteoraDeadzone: {
    status: 'LIVE 24/7 · v1',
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
