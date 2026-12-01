-- Migration 0002: Hot-path covering indexes eliminating full-table D1 scans (#971)
CREATE INDEX IF NOT EXISTS idx_protocol_events_actor_time
  ON protocol_events (actor, block_time DESC);

CREATE INDEX IF NOT EXISTS idx_protocol_events_mint_kind_time
  ON protocol_events (mint, kind, block_time DESC);
