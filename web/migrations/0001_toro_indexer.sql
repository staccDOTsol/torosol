-- torosol.fun v2 Zero-KV-Cap On-Chain Facts Indexer & Hosted Metadata Schema
-- Target: Cloudflare D1 (SQLite) & SQLite-backed Durable Object (`ToroIndexerDO`)
-- Zero KV writes on reads or indexing; 100% real mainnet on-chain facts.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS candles (
  mint TEXT NOT NULL,
  tf TEXT NOT NULL CHECK (tf IN ('1m', '5m', '15m', '1h', '4h', '1d')),
  bucket_ts INTEGER NOT NULL,
  open REAL NOT NULL,
  high REAL NOT NULL,
  low REAL NOT NULL,
  close REAL NOT NULL,
  nav_floor REAL NOT NULL,
  vol_sol REAL NOT NULL DEFAULT 0,
  vol_usd REAL NOT NULL DEFAULT 0,
  burns_count INTEGER NOT NULL DEFAULT 0,
  swaps_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (mint, tf, bucket_ts)
);

CREATE INDEX IF NOT EXISTS idx_candles_mint_tf_ts
  ON candles (mint, tf, bucket_ts DESC);

CREATE TABLE IF NOT EXISTS protocol_events (
  sig TEXT NOT NULL,
  ix_index INTEGER NOT NULL,
  slot INTEGER NOT NULL,
  block_time INTEGER NOT NULL,
  kind TEXT NOT NULL,
  decode_source TEXT NOT NULL DEFAULT 'tx_parse',
  mint TEXT NOT NULL,
  symbol TEXT NOT NULL DEFAULT 'toroSOL',
  actor TEXT NOT NULL,
  amount_in REAL NOT NULL DEFAULT 0,
  amount_out REAL NOT NULL DEFAULT 0,
  toro_burned REAL NOT NULL DEFAULT 0,
  nav_after REAL NOT NULL DEFAULT 0,
  fee_bps REAL NOT NULL DEFAULT 0,
  label TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  raw_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (sig, ix_index)
);

CREATE INDEX IF NOT EXISTS idx_protocol_events_mint_time
  ON protocol_events (mint, block_time DESC, slot DESC);

CREATE INDEX IF NOT EXISTS idx_protocol_events_kind_time
  ON protocol_events (kind, block_time DESC, slot DESC);

CREATE INDEX IF NOT EXISTS idx_protocol_events_time
  ON protocol_events (block_time DESC, slot DESC);

CREATE TABLE IF NOT EXISTS launched_assets (
  mint TEXT PRIMARY KEY,
  symbol TEXT NOT NULL DEFAULT 'ASSET',
  name TEXT NOT NULL DEFAULT 'Launched Asset',
  kind TEXT NOT NULL CHECK (kind IN ('TOROSOL', 'LAUNCHED_LST', 'WRAPPED_SPL_T22')),
  underlying_mint TEXT NOT NULL,
  torosol_pool TEXT NOT NULL,
  aggro_preset TEXT NOT NULL CHECK (aggro_preset IN ('Chill', 'Balanced', 'MostAggro')),
  fee_mode TEXT NOT NULL CHECK (fee_mode IN ('CreatorSet', 'AutoTwap', 'Hybrid')),
  current_fee_bps REAL NOT NULL DEFAULT 200,
  nav_floor REAL NOT NULL DEFAULT 1.0,
  spot_price REAL NOT NULL DEFAULT 1.0,
  tvl_sol REAL NOT NULL DEFAULT 0,
  vol_24h_usd REAL NOT NULL DEFAULT 0,
  total_burned REAL NOT NULL DEFAULT 0,
  total_torosol_burned REAL NOT NULL DEFAULT 0,
  creator TEXT NOT NULL,
  created_slot INTEGER NOT NULL DEFAULT 0,
  image_url TEXT NOT NULL DEFAULT '',
  metadata_url TEXT NOT NULL DEFAULT '',
  live_on_chain INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_launched_assets_kind_tvl
  ON launched_assets (kind, tvl_sol DESC);

CREATE TABLE IF NOT EXISTS hosted_media (
  hash TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  data BLOB NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS hosted_metadata (
  hash TEXT PRIMARY KEY,
  image_hash TEXT NOT NULL,
  mint TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  symbol TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'lst',
  aggro_preset TEXT NOT NULL DEFAULT 'MostAggro',
  raw_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_hosted_metadata_mint
  ON hosted_metadata (mint);

CREATE TABLE IF NOT EXISTS indexer_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Seed canonical live mainnet toroSOL asset (always kept up-to-date on-chain)
INSERT OR IGNORE INTO launched_assets (
  mint,
  symbol,
  name,
  kind,
  underlying_mint,
  torosol_pool,
  aggro_preset,
  fee_mode,
  current_fee_bps,
  nav_floor,
  spot_price,
  tvl_sol,
  vol_24h_usd,
  total_burned,
  total_torosol_burned,
  creator,
  created_slot,
  image_url,
  metadata_url,
  live_on_chain,
  updated_at
) VALUES (
  'Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt',
  'toroSOL',
  'toroSOL',
  'TOROSOL',
  'So11111111111111111111111111111111111111112',
  '3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up',
  'MostAggro',
  'AutoTwap',
  200,
  2.04162,
  2.08882,
  19.77,
  0,
  1.62,
  1.62,
  '331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth',
  0,
  'https://torosol.fun/og-torosol.png',
  '',
  1,
  '2026-11-30T22:45:00.000Z'
);
