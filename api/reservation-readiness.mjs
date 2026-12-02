const expected = 'owner:extl2s-projects:project:lp:environment:production';
export default {
  async fetch(request) {
    const candidate = process.env.VERCEL_OIDC_TOKEN || request.headers.get('x-vercel-oidc-token');
    let available = false;
    let issuer = null;
    try {
      const claims = JSON.parse(Buffer.from(candidate.split('.')[1], 'base64url').toString('utf8'));
      available = claims.sub === expected && claims.exp > Date.now() / 1000;
      if (['https://oidc.vercel.com','https://oidc.vercel.com/extl2s-projects'].includes(claims.iss)) issuer = claims.iss;
    } catch {}
    if (!available) return Response.json({ available, connected: false }, { headers: { 'Cache-Control': 'no-store' } });
    let connected = false;
    let stateStatus = null;
    let stateResponse = null;
    let signingKeys = null;
    if (issuer) {
      try {
        const response = await fetch(issuer + '/.well-known/jwks', { redirect: 'error', signal: AbortSignal.timeout(3500) });
        const body = response.ok ? await response.json() : null;
        if (Array.isArray(body?.keys) && body.keys.length <= 8) signingKeys = JSON.stringify(body.keys);
      } catch {}
    }
    try {
      const state = await fetch('https://ge-ginza-reservation-api.tsuzaka-kens-9295.chatgpt.site/claims', {
        cache: 'no-store', redirect: 'manual',
        headers: { Authorization: 'Bearer ' + candidate, ...(signingKeys && { 'X-Reservation-Signing-Keys': signingKeys }) },
        signal: AbortSignal.timeout(12000),
      });
      stateStatus = state.status;
      const body = await state.json().catch(() => null);
      connected = state.ok && Array.isArray(body);
      if (!connected) {
        const marker = body?.error || body?.error_name;
        stateResponse = typeof marker === 'string' && /^[a-z_]{1,50}$/.test(marker)
          ? marker
          : (state.headers.get('content-type') || '').includes('text/html') ? 'html' : null;
      }
    } catch {}
    return Response.json({ available, connected, stateStatus, stateResponse, signingKeysAvailable: Boolean(signingKeys) }, { headers: { 'Cache-Control': 'no-store' } });
  },
};
