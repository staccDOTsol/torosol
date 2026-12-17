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

## 2. Create Cloudflare R2 Bucket (`TOROSOL_MEDIA`, optional - D1 fallback works automatically)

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
  - `62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP` (`toro_protocol` v2 sBPFv3 program, live successor to legacy `toro-protocol`)

## 7. Allow Token Indexers (`Python-urllib` / Cloudflare Error 1010 Fix)

Live probes confirmed `torosol.fun` Cloudflare Zone Browser Integrity Check (`bic`) returns `HTTP 403` (`error code: 1010`) to `User-Agent: Python-urllib/*` before requests reach the Worker or Static Assets (`python-requests`, `Go-http-client`, `node-fetch`, and `Solscan-Bot` already receive `HTTP 200`).

Before updating on-chain Token-2022 metadata URI to `https://torosol.fun/toro.json`, deploy the Worker + Static Assets (`public/toro.json`, `public/toro-logo.png`, `public/_headers`) and add a Cloudflare Zone Configuration Rule (`http_config_settings`) setting `bic: false` on public metadata, image, Blink, and agent discovery routes:

```bash
curl -sS -X PUT \
  "https://api.cloudflare.com/client/v4/zones/${CF_ZONE_ID}/rulesets/phases/http_config_settings/entrypoint" \
  -H "Authorization: Bearer ${CF_API_TOKEN}" \
  -H "Content-Type: application/json" \
  --data '{
    "rules": [
      {
        "description": "Allow Python-urllib and token indexers on torosol.fun metadata, media, and discovery paths",
        "expression": "http.request.uri.path eq \"/toro.json\" or http.request.uri.path eq \"/toro-logo.png\" or starts_with(http.request.uri.path, \"/api/meta/\") or starts_with(http.request.uri.path, \"/api/img/\") or starts_with(http.request.uri.path, \"/api/media/\") or http.request.uri.path eq \"/actions.json\" or starts_with(http.request.uri.path, \"/.well-known/\") or http.request.uri.path eq \"/llms.txt\" or http.request.uri.path eq \"/llms-full.txt\" or http.request.uri.path eq \"/openapi.json\" or http.request.uri.path eq \"/mcp\"",
        "action": "set_config",
        "action_parameters": {
          "bic": false
        }
      }
    ]
  }'
```

(Note: if the zone already has `http_config_settings` rules, fetch the existing entrypoint first and append this rule instead of overwriting existing rules, or disable Browser Integrity Check via Dashboard -> Rules -> Configuration Rules.)

Verify BEFORE running `src/10_update_metadata.ts --uri https://torosol.fun/toro.json --execute`:

```bash
curl -i -A "Python-urllib/3.11" https://torosol.fun/toro.json
curl -i -A "Python-urllib/3.11" https://torosol.fun/toro-logo.png
curl -i -A "Python-urllib/3.11" https://torosol.fun/api/meta/0000000000000000000000000000000000000000000000000000000000000000
# Expected: HTTP 200 (application/json), HTTP 200 (image/png), and HTTP 404 JSON (never HTTP 403 error code 1010)
```
