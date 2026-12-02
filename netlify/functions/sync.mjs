// Cloud backup for the stair inspection app.
// Stores each staircase record as JSON and each photo as a JPEG in Netlify Blobs.
// The whole site sits behind Netlify password protection, which also gates this function.
import { getStore } from '@netlify/blobs';

const STORE = 'stair-inspect-v2';
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});
const ID_OK = /^[A-Za-z0-9_-]{3,80}$/;

export default async (req) => {
  const store = getStore({ name: STORE, consistency: 'strong' });
  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/api\/sync\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const [kind, id] = parts;

  try {
    if (req.method === 'GET' && kind === 'manifest') {
      const index = (await store.get('index/staircases', { type: 'json' })) || {};
      // Self-heal: if two devices raced on the index, fill gaps from each record's metadata.
      const { blobs: stairBlobs } = await store.list({ prefix: 'staircases/' });
      for (const b of stairBlobs) {
        const sid = b.key.slice('staircases/'.length);
        if (!index[sid]) {
          const meta = await store.getMetadata(b.key);
          if (meta && meta.metadata && meta.metadata.updatedAt) index[sid] = meta.metadata.updatedAt;
        }
      }
      const properties = (await store.get('index/properties', { type: 'json' })) || [];
      const { blobs } = await store.list({ prefix: 'photos/' });
      return json({ staircases: index, properties, photos: blobs.map(b => b.key.slice('photos/'.length)) });
    }

    if (!id || !ID_OK.test(id)) return json({ error: 'bad id' }, 400);

    if (kind === 'staircase') {
      if (req.method === 'GET') {
        const s = await store.get(`staircases/${id}`, { type: 'json' });
        return s ? json(s) : json({ error: 'not found' }, 404);
      }
      if (req.method === 'PUT') {
        const s = await req.json();
        if (s.id !== id || !Array.isArray(s.treads)) return json({ error: 'bad record' }, 400);
        const existing = await store.get(`staircases/${id}`, { type: 'json' });
        if (existing && (existing.updatedAt || '') > (s.updatedAt || '')) return json({ ok: true, kept: 'server-newer' });
        await store.setJSON(`staircases/${id}`, s, { metadata: { updatedAt: s.updatedAt } });
        // Index is small (id -> updatedAt). Writes are infrequent and per-record, so last-write-wins is acceptable.
        const index = (await store.get('index/staircases', { type: 'json' })) || {};
        index[id] = s.updatedAt;
        await store.setJSON('index/staircases', index);
        return json({ ok: true });
      }
    }

    if (kind === 'property' && req.method === 'PUT') {
      const p = await req.json();
      if (p.id !== id || !p.name) return json({ error: 'bad property' }, 400);
      const list = (await store.get('index/properties', { type: 'json' })) || [];
      const i = list.findIndex(x => x.id === id);
      if (i === -1) list.push(p);
      else if ((p.updatedAt || '') >= (list[i].updatedAt || '')) list[i] = p;
      await store.setJSON('index/properties', list);
      return json({ ok: true });
    }

    if (kind === 'photo') {
      if (req.method === 'GET') {
        const entry = await store.getWithMetadata(`photos/${id}`, { type: 'arrayBuffer' });
        if (entry === null) return json({ error: 'not found' }, 404);
        return new Response(entry.data, {
          headers: { 'content-type': 'image/jpeg', 'x-photo-meta': JSON.stringify(entry.metadata || {}), 'cache-control': 'private, max-age=31536000, immutable' },
        });
      }
      if (req.method === 'PUT') {
        const buf = await req.arrayBuffer();
        if (!buf.byteLength || buf.byteLength > 8 * 1024 * 1024) return json({ error: 'bad photo' }, 400);
        let metadata = {};
        try { metadata = JSON.parse(req.headers.get('x-photo-meta') || '{}'); } catch (e) { /* ignore */ }
        await store.set(`photos/${id}`, buf, { metadata });
        return json({ ok: true });
      }
    }

    return json({ error: 'not found' }, 404);
  } catch (err) {
    console.error('sync error', err);
    return json({ error: err.message }, 500);
  }
};

export const config = { path: '/api/sync/*' };
