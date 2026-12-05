// Erinnerungen per Push für die Haushalts-App (Cloudflare Pages Function)
// Nutzt dieselbe KV-Bindung wie sync.js: HAUSHALT_KV
//   GET  /api/push?vapid=1      -> öffentlicher Schlüssel (wird beim ersten Mal erzeugt)
//   POST /api/push              -> Gerät anmelden  {code, sub, origin, tz}
//   POST /api/push {test:id}    -> Testmitteilung an dieses Gerät schicken
//   DELETE /api/push {id}       -> Gerät abmelden
//   GET  /api/push?msg=<id>     -> Text für die Mitteilung (holt der Hintergrund-Dienst ab)

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

const b64u = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const subId = async (endpoint) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint)))]
    .slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');

async function vapidKeys(kv) {
  let keys = await kv.get('push:vapid', 'json');
  if (keys) return keys;
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const pub = b64u(await crypto.subtle.exportKey('raw', pair.publicKey));
  keys = { pub, jwk };
  await kv.put('push:vapid', JSON.stringify(keys));
  return keys;
}

async function sendPush(sub, keys, subject) {
  const enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = enc({ typ: 'JWT', alg: 'ES256' }) + '.' +
    enc({ aud: new URL(sub.endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject });
  const key = await crypto.subtle.importKey('jwk', { ...keys.jwk, key_ops: ['sign'] },
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(unsigned));
  return fetch(sub.endpoint, {
    method: 'POST',
    headers: { Authorization: `vapid t=${unsigned}.${b64u(sig)}, k=${keys.pub}`, TTL: '14400', Urgency: 'high' },
    body: '',
  });
}

// ---- Welche festen Aufgaben sind heute noch offen? ----
function localNow(tz) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { key: `${p.year}-${p.month}-${p.day}`, min: +p.hour * 60 + +p.minute };
}
const dayNum = (k) => { const [y, m, d] = k.split('-').map(Number); return Date.UTC(y, m - 1, d) / 864e5; };
function hits(t, key) {
  const f = t.fixed, n = dayNum(key);
  if (f.mode === 'd') { const k = n - dayNum(f.anchor); return k >= 0 && k % f.every === 0; }
  const wd = (new Date(n * 864e5).getUTCDay() + 6) % 7;
  if (!f.days.includes(wd)) return false;
  const w = Math.round((n - wd - dayNum(f.anchor)) / 7);
  return ((w % f.every) + f.every) % f.every === 0;
}
function openReminders(data, now) {
  const rooms = new Set((data.rooms || []).map((r) => r.id));
  return (data.tasks || []).filter((t) => {
    if (!t.fixed || !t.remind || t.paused || !rooms.has(t.roomId)) return false;
    if (!hits(t, now.key) || t.lastDone === now.key) return false;
    const [h, m] = t.remind.split(':').map(Number);
    return now.min >= h * 60 + m;
  });
}

export async function onRequest({ request, env }) {
  const kv = env.HAUSHALT_KV;
  if (!kv) return json({ error: 'nokv' }, 500);
  const url = new URL(request.url);

  if (request.method === 'GET' && url.searchParams.get('vapid')) {
    return json({ pub: (await vapidKeys(kv)).pub });
  }

  if (request.method === 'GET' && url.searchParams.get('msg')) {
    const rec = await kv.get('push:sub:' + url.searchParams.get('msg'), 'json');
    if (!rec) return json({ title: 'Haushalt', body: 'Schau mal in deine Haushalts-App.' });
    if (rec.testAt && Date.now() - rec.testAt < 5 * 60 * 1000)
      return json({ title: '🔔 Test', body: 'Die Erinnerungen funktionieren auf diesem Gerät!' });
    const stored = await kv.get('hh:' + rec.code, 'json');
    const list = stored ? openReminders(stored.data, localNow(rec.tz || 'Europe/Berlin')) : [];
    if (!list.length) return json({ title: 'Haushalt', body: 'Schau mal in deine Haushalts-App.' });
    return json({ title: list.length === 1 ? '📌 Noch offen' : `📌 ${list.length} Aufgaben noch offen`, body: list.map((t) => t.name).join(' · ') });
  }

  let body = {};
  try { body = await request.json(); } catch (e) { return json({ error: 'body' }, 400); }

  if (request.method === 'POST' && body.test) {
    const rec = await kv.get('push:sub:' + body.test, 'json');
    if (!rec) return json({ error: 'notfound' }, 404);
    rec.testAt = Date.now();
    await kv.put('push:sub:' + rec.id, JSON.stringify(rec));
    const r = await sendPush(rec.sub, await vapidKeys(kv), rec.origin);
    return json({ status: r.status }, r.ok ? 200 : 502);
  }

  if (request.method === 'POST') {
    const { code, sub, origin, tz } = body;
    if (typeof code !== 'string' || !sub || !sub.endpoint) return json({ error: 'body' }, 400);
    if (!(await kv.get('hh:' + code))) return json({ error: 'notfound' }, 404);
    const id = await subId(sub.endpoint);
    await kv.put('push:sub:' + id, JSON.stringify({ id, code, sub, origin, tz, created: Date.now() }));
    const idx = (await kv.get('push:index', 'json')) || [];
    if (!idx.includes(id)) { idx.push(id); await kv.put('push:index', JSON.stringify(idx)); }
    return json({ id });
  }

  if (request.method === 'DELETE') {
    if (!body.id) return json({ error: 'body' }, 400);
    await kv.delete('push:sub:' + body.id);
    const idx = ((await kv.get('push:index', 'json')) || []).filter((x) => x !== body.id);
    await kv.put('push:index', JSON.stringify(idx));
    return json({ ok: true });
  }

  return json({ error: 'method' }, 405);
}
