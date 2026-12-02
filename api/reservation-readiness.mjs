const expected = 'owner:extl2s-projects:project:lp:environment:production';
export default {
  async fetch(request) {
    const candidate = process.env.VERCEL_OIDC_TOKEN || request.headers.get('x-vercel-oidc-token');
    let available = false;
    try {
      const claims = JSON.parse(Buffer.from(candidate.split('.')[1], 'base64url').toString('utf8'));
      available = claims.sub === expected && claims.exp > Date.now() / 1000;
    } catch {}
    if (!available) return Response.json({ available, connected: false }, { headers: { 'Cache-Control': 'no-store' } });
    let connected = false;
    try {
      const state = await fetch('https://ge-ginza-reservation-api.tsuzaka-kens-9295.chatgpt.site/claims', {
        cache: 'no-store', redirect: 'error',
        headers: { Authorization: 'Bearer ' + candidate },
        signal: AbortSignal.timeout(12000),
      });
      connected = state.ok && Array.isArray(await state.json());
    } catch {}
    return Response.json({ available, connected }, { headers: { 'Cache-Control': 'no-store' } });
  },
};
