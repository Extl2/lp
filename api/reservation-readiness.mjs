const expected = 'owner:extl2s-projects:project:lp:environment:production';
export default {
  fetch(request) {
    const candidate = process.env.VERCEL_OIDC_TOKEN || request.headers.get('x-vercel-oidc-token');
    let available = false;
    try {
      const claims = JSON.parse(Buffer.from(candidate.split('.')[1], 'base64url').toString('utf8'));
      available = claims.sub === expected && claims.exp > Date.now() / 1000;
    } catch {}
    return Response.json({ available }, { headers: { 'Cache-Control': 'no-store' } });
  },
};
