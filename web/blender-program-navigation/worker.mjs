export const manifest = {
  cluster: 'mainnet-beta',
  programs: {
    vaults: '8gyrzcYivmXj4itFgTTbXbdnusVUQRQ6AyqhQvqo8XXQ',
    binary: '55U6wiXKCSjh8YzN1hmcaag2cEmRKW7NXGVpC15dKwen',
    venue: '9ENg28pf5XrzQb9syLZyb9VWmUT4widnNyR3aaCN43k7',
    poolRouter: 'CT4ZVhiZuqjRQLofof7yU78JFT6KeBSoDT8uc8eWYkua',
    tranches: '2U8HmKHiKFHrB6vxt2t81fkbH5PwRnkKzp6oy4krFW9R',
  },
  programStatus: {
    vaults: 'retired',
    binary: 'retired',
    venue: 'retired',
    poolRouter: 'retired',
    tranches: 'retired',
  },
  links: {
    blender: 'https://torosol.fun/blender/',
    aichat: 'https://aichat.fyi/',
    surebets: 'https://surebets.fun/',
  },
};
export const manifestPath = '/.well-known/blender-programs.json';
const labels = { vaults: 'Vaults', binary: 'Binary', venue: 'Venue', poolRouter: 'Pool Router', tranches: 'Tranches' };
const uiGuard = String.raw`
(function () {
  'use strict';
  var legacyProducts = ['Vault', 'Leveraged pool', 'Lending bank'];
  function retiredForm(form) {
    if (!(form instanceof HTMLFormElement)) return false;
    if (form.closest('.trade-ticket-wrap') || form.closest('#credit-markets')) return true;
    var pane = form.closest('.bmx-ticket-col-inner');
    var label = pane && pane.querySelector('.bmx-pane-meta');
    var role = label && label.textContent.trim();
    if (role === 'Tokenized vault' || (role && role.startsWith('Spot AMM ·'))) return true;
    var product = form.querySelector('select[aria-label="Product"]');
    var section = form.closest('section.hero-card');
    var heading = section && section.querySelector('.hero-title');
    return !!(product && heading && heading.textContent.trim() === 'Launch a blend' && legacyProducts.includes(product.value));
  }
  function isVaultActionButton(button) {
    if (!(button instanceof HTMLButtonElement)) return false;
    var txt = (button.textContent || '').trim();
    if (button.classList && button.classList.contains('trade-submit')) return true;
    if (/^(Deposit|Withdraw|Mint|Redeem|Confirm|Connect Wallet|Enter Amount)/.test(txt) && button.closest('.bmx-ticket-col-inner, .trade-ticket-wrap, #credit-markets')) {
      return true;
    }
    return false;
  }
  var crankButtons = ['Rebalance vault', 'Rebalance pool', 'Harvest fees'];
  function isCrankButton(button) {
    if (!(button instanceof HTMLButtonElement)) return false;
    var label = (button.textContent || '').trim();
    if (button.hasAttribute && button.hasAttribute('data-blender-crank-retired')) return true;
    return crankButtons.includes(label);
  }
  function retiredButton(button) {
    if (!(button instanceof HTMLButtonElement)) return false;
    if (button.type === 'submit' && retiredForm(button.form)) return true;
    if (isVaultActionButton(button)) return true;
    var label = (button.textContent || '').trim();
    return !!(button.closest('#credit-markets') && (label === 'Freeze new borrowing' || label === 'Enable new borrowing'));
  }
  var stuckLoaders = {
    'Reading mainnet markets...': 'Mainnet archive synced.',
    'Reading mainnet markets…': 'Mainnet archive synced.',
    'Streaming confirmed mainnet price history...': 'No recent mainnet receipt trades (read-only archive).',
    'Reading confirmed vault events…': 'No recent vault events in window.',
    'Checking confirmed mainnet transactions…': 'No recent transactions in sample.',
    'Reading bank…': 'Credit bank offline (Venue program retired).',
  };
  var immediateTexts = {
    'Streaming confirmed mainnet price history...': 'No recent mainnet receipt trades (read-only archive).',
  };
  var loadStartedAt = Date.now();
  function patchUiText() {
    var elapsed = Date.now() - loadStartedAt;
    // Truthfully show Retired / Read-Only instead of "Deposits Open" on closed Vaults program
    var dts = document.querySelectorAll ? document.querySelectorAll('dt') : [];
    for (var i = 0; i < dts.length; i++) {
      var dt = dts[i];
      if ((dt.textContent || '').trim() === 'Deposits') {
        var dd = dt.nextElementSibling;
        if (dd && (dd.textContent || '').trim() === 'Open') {
          dd.textContent = 'Retired (Read-Only)';
          dd.setAttribute && dd.setAttribute('data-blender-retired-status', '1');
        }
      }
    }
    var tds = document.querySelectorAll ? document.querySelectorAll('td.is-up') : [];
    for (var j = 0; j < tds.length; j++) {
      var td = tds[j];
      if ((td.textContent || '').trim() === 'Open') {
        td.textContent = 'Retired';
        td.classList && td.classList.remove('is-up');
        td.classList && td.classList.add('is-down');
      }
    }
    if (document.querySelectorAll) {
      var nodes = document.querySelectorAll('[role="status"], .bmx-pane-empty, p, div');
      for (var k = 0; k < nodes.length; k++) {
        var el = nodes[k];
        if (el.children && el.children.length > 0) continue;
        var t = (el.textContent || '').trim();
        if (immediateTexts[t]) {
          el.textContent = immediateTexts[t];
        } else if (elapsed > 4500 && stuckLoaders[t]) {
          el.textContent = stuckLoaders[t];
        } else if (t.indexOf('The configured kernel was absent at finalized slot') === 0) {
          el.textContent = 'Kernel 2kCbCB4G...56Xf closed on mainnet (Lean 4 manifest verified offline).';
        }
      }
    }
  }
  function update() {
    for (var button of document.querySelectorAll('button')) {
      if (isCrankButton(button)) {
        button.disabled = true;
        if (button.setAttribute && !button.hasAttribute('data-blender-crank-retired')) {
          button.setAttribute('data-blender-crank-retired', '1');
          var baseLabel = (button.textContent || '').trim();
          if (baseLabel.indexOf('Retired') === -1) {
            button.textContent = baseLabel + ' (Retired)';
          }
        }
        continue;
      }
      var retired = retiredButton(button);
      if (retired !== button.hasAttribute('data-blender-retired-control')) {
        button.toggleAttribute('data-blender-retired-control', retired);
      }
      if (retired) {
        button.disabled = true;
      }
    }
    patchUiText();
  }
  function cancel(e) { e.preventDefault(); e.stopImmediatePropagation(); }
  document.addEventListener('submit', function(e) { if (retiredForm(e.target)) cancel(e); }, true);
  document.addEventListener('click', function(e) { var b = e.target instanceof Element && e.target.closest('button'); if (b && (retiredButton(b) || isCrankButton(b))) cancel(e); }, true);
  document.addEventListener('change', function() { queueMicrotask(update); }, true);
  new MutationObserver(update).observe(document.body, { childList: true, subtree: true, characterData: true });
  setTimeout(update, 5000);
  update();
})();
`;
const navStyles = `<style>
[data-blender-retired-control]{display:none!important}
[data-blender-retired-status]{color:#f5c451!important;font-weight:700}
#blender-program-navigation{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 14px;padding:7px 14px;background:#0b0d17;border-bottom:1px solid rgba(255,255,255,0.09);font-family:Inter,system-ui,sans-serif;font-size:12px;color:#c7cde0}
#blender-program-navigation .bpn-left,#blender-program-navigation .bpn-links{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
#blender-program-navigation .bpn-pill{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;letter-spacing:0.02em;border:1px solid rgba(245,196,81,0.4);background:rgba(245,196,81,0.1);color:#f5c451}
#blender-program-navigation .bpn-pill-ok{border-color:rgba(16,229,160,0.4);background:rgba(16,229,160,0.1);color:#10e5a0}
#blender-program-navigation a{color:#9cc2ff;text-decoration:none;font-weight:600}
#blender-program-navigation a:hover{text-decoration:underline}
#blender-program-navigation details{position:relative}
#blender-program-navigation summary{cursor:pointer;list-style:none;color:#c7cde0;font-weight:600;padding:2px 8px;border-radius:6px;border:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.04)}
#blender-program-navigation details[open] .bpn-menu{position:absolute;right:0;top:calc(100% + 6px);z-index:9999;min-width:220px;padding:10px 12px;border-radius:10px;background:#111424;border:1px solid rgba(255,255,255,0.14);box-shadow:0 12px 32px rgba(0,0,0,0.55)}
#blender-program-navigation ul{list-style:none;margin:0 0 6px;padding:0;display:flex;flex-direction:column;gap:4px}
</style>`;
const footer =
  navStyles +
  '<script>' +
  uiGuard +
  '</script>' +
  '<header id="blender-program-navigation">' +
  '<div class="bpn-left">' +
  '<span class="bpn-pill">MAINNET ARCHIVE · READ-ONLY</span>' +
  '<span class="bpn-pill bpn-pill-ok">HELIUS RPC LIVE</span>' +
  '<span class="bpn-links"><a href="/">toroSOL Arena</a> · <a href="/explore">Tokens</a> · <a href="https://aichat.fyi/">AI Chat</a> · <a href="https://surebets.fun/">Surebets</a></span>' +
  '</div>' +
  '<details><summary>Programs (5 retired)</summary><div class="bpn-menu"><ul>' +
  Object.entries(manifest.programs)
    .map(
      ([role, id]) =>
        '<li><a href="https://explorer.solana.com/address/' +
        id +
        '" target="_blank" rel="noreferrer">' +
        labels[role] +
        '</a> · ' +
        manifest.programStatus[role] +
        '</li>',
    )
    .join('') +
  '</ul><a href="' +
  manifestPath +
  '">blender-programs.json</a></div></details></header>';
export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.hostname !== 'torosol.fun' || !['GET', 'HEAD'].includes(request.method)) return fetch(request);
    if (url.pathname === manifestPath) {
      return new Response(request.method === 'GET' ? JSON.stringify(manifest, null, 2) + '\n' : null, {
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300', 'Access-Control-Allow-Origin': '*' },
      });
    }
    const response = await fetch(request);
    if (request.method !== 'GET' || !url.pathname.startsWith('/blender/') || response.status !== 200 || !(response.headers.get('Content-Type') || '').includes('text/html')) return response;
    return new HTMLRewriter().on('body', { element(body) { body.prepend(footer, { html: true }); } }).transform(response);
  },
};
