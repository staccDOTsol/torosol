export const manifest = {
  cluster: 'mainnet-beta',
  architecture: 'sBPFv3',
  programs: {
    vaults: 'HirHjxmZgxUyigcAPQQVwhu2Q1JxSAtxPcjhHfUKdBkM',
    venue: '34xEGh8xQdeovFrvP4owSYFsSFWRXyPbfeRe23qHWsbT',
    binary: '9ThRixp46TwtAhjxn2apyojMogQr3vvXUCBCsNrhFSgC',
    kernel: 'GWgQadxuMpB5J488acr45a2G4AiKiwhTuD1J1WZayq1v',
    toroProtocolV2: '62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP',
  },
  programStatus: {
    vaults: 'live_sbfv3', venue: 'live_sbfv3', binary: 'live_sbfv3', kernel: 'live_sbfv3', toroProtocolV2: 'live_sbfv3',
  },
  links: {
    blender: 'https://torosol.fun/blender/', torosol: 'https://torosol.fun/', games: 'https://torosol.fun/api/x402/games',
    starswar: 'https://starswar.holosol.xyz/', surebets: 'https://surebets.fun/',
  },
};
export const manifestPath = '/.well-known/blender-programs.json';

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Blender Suite · live on Solana</title>
<style>
@import url('https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=JetBrains+Mono:wght@600;800&display=swap');
*{box-sizing:border-box}body{margin:0;background:#070809;color:#f3f5ef;font-family:'Space Grotesk',system-ui,sans-serif;background-image:radial-gradient(700px 320px at 10% -10%,rgba(92,225,230,.12),transparent 60%)}
.w{max-width:960px;margin:0 auto;padding:18px 18px 60px}.top{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:18px}
.brand{font-weight:700;font-size:18px;text-decoration:none;color:#f3f5ef}.brand b{color:#c8ff3d}
.nav{display:flex;gap:6px}.nav a{font-size:12px;font-weight:600;color:#9aa39a;text-decoration:none;border:1px solid #1c2128;background:#0d0f12;border-radius:9px;padding:7px 11px}.nav a:hover{color:#fff}
.hero{background:linear-gradient(135deg,rgba(200,255,61,.1),rgba(92,225,230,.06) 55%,transparent);border:1px solid #2a313a;border-radius:16px;padding:22px;margin-bottom:14px}
.live{display:inline-flex;align-items:center;gap:6px;font-size:10px;font-weight:800;letter-spacing:.08em;color:#3ce08a}.dot{width:6px;height:6px;border-radius:50%;background:#3ce08a;box-shadow:0 0 8px #3ce08a}
h1{font-size:clamp(32px,5vw,54px);letter-spacing:-.05em;line-height:1.02;margin:10px 0 8px}h1 em{font-style:normal;color:#c8ff3d}
.sub{color:#9aa39a;font-size:14px;margin:0 0 16px}.cta{display:inline-flex;align-items:center;gap:8px;background:#c8ff3d;color:#070809;font-weight:800;font-size:16px;text-decoration:none;border-radius:11px;padding:13px 22px}
.grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px;margin-top:14px}@media(max-width:760px){.grid{grid-template-columns:repeat(2,1fr)}}
.prog{display:block;background:#0d0f12;border:1px solid #1c2128;border-radius:12px;padding:11px;text-decoration:none;color:#f3f5ef}.prog:hover{border-color:#3b4654}
.prog small{display:block;font-size:9px;letter-spacing:.1em;text-transform:uppercase;color:#3ce08a;font-weight:800}.prog b{display:block;font-size:13px;margin:5px 0 3px}.prog code{font-family:'JetBrains Mono',monospace;font-size:10px;color:#8b9389}
.more{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px}.more a{font-size:12px;font-weight:600;color:#9aa39a;text-decoration:none;border:1px solid #1c2128;border-radius:9px;padding:7px 11px;background:#0d0f12}.more a:hover{color:#fff}
.foot{margin-top:16px;font-size:11px;color:#6f7a70;font-family:'JetBrains Mono',monospace}
</style></head><body><div class="w">
<header class="top"><a class="brand" href="/">blender <b>suite</b></a><nav class="nav"><a href="/">toroSOL</a><a href="/fleet">Fleet</a><a href="/wrap">Create coin</a></nav></header>
<section class="hero"><span class="live"><i class="dot"></i>4/4 sBPFv3 LIVE ON MAINNET</span><h1>Blender suite.<br/><em>live on Solana.</em></h1>
<p class="sub">All five programs live. One click to launch a coin or inspect the fleet.</p>
<a class="cta" href="/wrap">+ Create coin →</a>
<div class="grid">
<a class="prog" href="https://solscan.io/account/HirHjxmZgxUyigcAPQQVwhu2Q1JxSAtxPcjhHfUKdBkM" target="_blank" rel="noreferrer"><small>LIVE</small><b>Vaults</b><code>HirHjxmZ…</code></a>
<a class="prog" href="https://solscan.io/account/34xEGh8xQdeovFrvP4owSYFsSFWRXyPbfeRe23qHWsbT" target="_blank" rel="noreferrer"><small>LIVE</small><b>Venue</b><code>34xEGh8x…</code></a>
<a class="prog" href="https://solscan.io/account/9ThRixp46TwtAhjxn2apyojMogQr3vvXUCBCsNrhFSgC" target="_blank" rel="noreferrer"><small>LIVE</small><b>Binary</b><code>9ThRixp4…</code></a>
<a class="prog" href="https://solscan.io/account/GWgQadxuMpB5J488acr45a2G4AiKiwhTuD1J1WZayq1v" target="_blank" rel="noreferrer"><small>LIVE</small><b>Kernel</b><code>GWgQadxu…</code></a>
<a class="prog" href="https://solscan.io/account/62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP" target="_blank" rel="noreferrer"><small>LIVE</small><b>toro v2</b><code>62sN5ruW…</code></a>
</div></section>
<div class="more"><a href="/fleet">Fleet map →</a><a href="/">toroSOL floor →</a><a href="https://starswar.holosol.xyz/" target="_blank" rel="noreferrer">Stars War ↗</a><a href="https://surebets.fun/" target="_blank" rel="noreferrer">Surebets ↗</a></div>
<div class="foot">real mainnet · 0 demo · torosol.fun/blender</div></div></body></html>`;

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.hostname !== 'torosol.fun' || !['GET', 'HEAD'].includes(request.method)) return fetch(request);
    if (url.pathname === manifestPath) {
      return new Response(request.method === 'GET' ? JSON.stringify(manifest, null, 2) + '\n' : null, {
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300', 'Access-Control-Allow-Origin': '*' },
      });
    }
    if (url.pathname === '/blender' || url.pathname === '/blender/' || url.pathname === '/blender/index.html') {
      return new Response(request.method === 'HEAD' ? null : PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
    }
    return fetch(request);
  },
};
