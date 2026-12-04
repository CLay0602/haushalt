// Gemeinsamer Speicher für die Haushalts-App (Cloudflare Pages Function)
// Benötigt eine KV-Bindung mit dem Variablennamen HAUSHALT_KV.

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

const validCode = (c) => typeof c === 'string' && /^[a-z0-9-]{10,64}$/.test(c);

export async function onRequest({ request, env }) {
  const kv = env.HAUSHALT_KV;
  if (!kv) return json({ error: 'nokv' }, 500);

  if (request.method === 'GET') {
    const code = new URL(request.url).searchParams.get('code') || '';
    if (!validCode(code)) return json({ error: 'code' }, 400);
    const stored = await kv.get('hh:' + code, 'json');
    if (!stored) return json({ error: 'notfound' }, 404);
    return json(stored);
  }

  if (request.method === 'PUT') {
    let body;
    try { body = await request.json(); } catch (e) { return json({ error: 'body' }, 400); }
    const { code, data, rev, create } = body || {};
    if (!validCode(code) || !data || typeof data !== 'object') return json({ error: 'code' }, 400);

    const current = await kv.get('hh:' + code, 'json');
    if (!current && !create) return json({ error: 'notfound' }, 404);
    if (current && create) return json({ error: 'exists' }, 409);
    if (current && current.rev !== rev) return json({ error: 'conflict' }, 409);

    const next = { rev: (current ? current.rev : 0) + 1, at: Date.now(), data };
    await kv.put('hh:' + code, JSON.stringify(next));
    return json({ rev: next.rev });
  }

  return json({ error: 'method' }, 405);
}
