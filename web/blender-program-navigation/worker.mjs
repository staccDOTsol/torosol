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
    vaults: 'live_sbfv3',
    venue: 'live_sbfv3',
    binary: 'live_sbfv3',
    kernel: 'live_sbfv3',
    toroProtocolV2: 'live_sbfv3',
  },
  legacyArchivedPrograms: {
    vaultsV1: '8gyrzcYivmXj4itFgTTbXbdnusVUQRQ6AyqhQvqo8XXQ',
    binaryV1: '55U6wiXKCSjh8YzN1hmcaag2cEmRKW7NXGVpC15dKwen',
    venueV1: '9ENg28pf5XrzQb9syLZyb9VWmUT4widnNyR3aaCN43k7',
    kernelV1: '2kCbCB4G2DZ4k6fCYTbVPAdAkDizsNgKrpAbQ7B356Xf',
  },
  links: {
    blender: 'https://torosol.fun/blender/',
    torosol: 'https://torosol.fun/',
    games: 'https://torosol.fun/api/x402/games',
    starswar: 'https://starswar.holosol.xyz/',
    surebets: 'https://surebets.fun/',
  },
};

export const manifestPath = '/.well-known/blender-programs.json';

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.hostname !== 'torosol.fun' || !['GET', 'HEAD'].includes(request.method)) {
      return fetch(request);
    }
    if (url.pathname === manifestPath) {
      return new Response(request.method === 'GET' ? JSON.stringify(manifest, null, 2) + '\n' : null, {
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=300',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }
    // Pass /blender/* straight through without injecting legacy retired-program banners or button blockers
    return fetch(request);
  },
};
