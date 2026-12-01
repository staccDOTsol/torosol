# torosol.fun v2 Cloudflare D1, R2, Durable Object & Helius Webhook Deploy Manifest

This backend runs cleanly out of the box with **zero KV writes on reads** and graceful edge/memory fallback even before D1, R2, or Durable Object bindings are attached. Attaching D1 + R2 + Durable Objects enables durable multi-PoP OHLCV candles, decoded Anchor/CPI event history, immutable hosted token images/metadata, and WebSocket/SSE live fanout.

## 1. Create & Migrate Cloudflare D1 (`TORO_DB`)

```bash
cd torosol/web

# Create D1 database (capture returned database_id)
npx wrangler d1 create torosol-indexer

# Apply SQL schema remotely
npx wrangler d1 execute torosol-indexer --remote --file=./migrations/0001_toro_indexer.sql
```

## 2. Create Cloudflare R2 Bucket (`TOROSOL_MEDIA`, optional — D1 fallback works automatically)

```bash
npx wrangler r2 bucket create torosol-media
```

## 3. Configure Worker Secrets (Never commit to git)

```bash
npx wrangler secret put HELIUS_RPC_URL
npx wrangler secret put HELIUS_WEBHOOK_SECRET
npx wrangler secret put FLEET_INGEST_TOKEN
```

## 4. Wrangler Config Snippet (`wrangler.toml`)

Once D1 & R2 are created, uncomment/paste these bindings into `torosol/web/wrangler.toml` (replacing `<D1_DATABASE_ID>`):

```toml
[[d1_databases]]
binding = "TORO_DB"
database_name = "torosol-indexer"
database_id = "<D1_DATABASE_ID>"
migrations_dir = "migrations"

[[r2_buckets]]
binding = "TOROSOL_MEDIA"
bucket_name = "torosol-media"

[[durable_objects.bindings]]
name = "TORO_INDEXER_DO"
class_name = "ToroIndexerDO"

[[migrations]]
tag = "v1"
new_sqlite_classes = ["ToroIndexerDO"]

[triggers]
crons = ["*/1 * * * *"]
```

## 5. Equivalent Cloudflare REST API Worker Metadata Bindings

When uploading the Worker via Cloudflare REST API (`PUT /accounts/:account_id/workers/scripts/torosol`), include these entries in the `metadata.bindings` array (preserving `keep_bindings = ["secret_text"]`):

```json
[
  { "type": "d1", "name": "TORO_DB", "id": "<D1_DATABASE_ID>" },
  { "type": "r2_bucket", "name": "TOROSOL_MEDIA", "bucket_name": "torosol-media" },
  { "type": "durable_object_namespace", "name": "TORO_INDEXER_DO", "class_name": "ToroIndexerDO" }
]
```

And set `migrations` on first DO deploy:

```json
{
  "new_tag": "v1",
  "new_sqlite_classes": ["ToroIndexerDO"]
}
```

## 6. Register Helius Enhanced Webhook

Point Helius Enhanced Webhook (`transactionTypes: ["ANY"]`, `webhookType: "enhanced"`) to:
- **URL**: `https://torosol.fun/api/webhook/helius`
- **Auth Header**: `Authorization: Bearer <HELIUS_WEBHOOK_SECRET>`
- **Account Addresses**:
  - `Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt` (`toroSOL` T22 mint)
  - `3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp` (`toroSOL` StakePool)
  - `3m5V1UfeYiFUiMRQxvdZQv6kktUcSCHzbMa4HsVSt2Up` (`SOL/toroSOL` Flagship Whirlpool)
  - `toroWtvp7DNVwSBp3RiYf3g8yydrmRUgmmvfHkwBbqG` (`toro-protocol` Anchor v2 program)
