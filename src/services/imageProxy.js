// Optimizador de imágenes: /media/img?u=<url>&w=<ancho>
// Descarga la imagen una sola vez (WorkDrive, subidas propias…), la redimensiona,
// la pasa a WebP y la guarda en MongoDB. Las siguientes visitas salen de la caché.
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { config } from '../config.js';

const WIDTHS = [320, 480, 640, 800, 1200, 1600];
const MAX_BYTES = 25 * 1024 * 1024;
// Solo se optimizan imágenes de estos orígenes (evita usar la API como proxy abierto)
const ALLOWED = [/(^|\.)zohopublic\.(eu|com|in|com\.au)$/i, /(^|\.)zoho\.(eu|com)$/i, /(^|\.)juntial\.es$/i, /(^|\.)ytimg\.com$/i, /(^|\.)googleusercontent\.com$/i];
const allowed = (u) => {
  try {
    const x = new URL(u);
    if (x.protocol !== 'https:' && !u.startsWith(config.baseUrl)) return false;
    return u.startsWith(config.baseUrl) || ALLOWED.some((re) => re.test(x.hostname));
  } catch { return false; }
};

let bucket;
const getBucket = () => (bucket ||= new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'imgcache' }));
const pending = new Map(); // evita procesar la misma imagen dos veces a la vez
// Caché en memoria de las imágenes más vistas (hasta ~60 MB) para no ir a MongoDB en cada visita
const mem = new Map(); let memBytes = 0; const MEM_MAX = 60 * 1024 * 1024;
const memGet = (k) => { const v = mem.get(k); if (v) { mem.delete(k); mem.set(k, v); } return v; };
const memSet = (k, buf) => {
  if (buf.length > 4 * 1024 * 1024) return;
  mem.set(k, buf); memBytes += buf.length;
  while (memBytes > MEM_MAX) { const [ok, ov] = mem.entries().next().value; mem.delete(ok); memBytes -= ov.length; }
};

async function download(url) {
  // Las subidas propias se leen directamente de GridFS
  let current = url;
  for (let hop = 0; hop < 6; hop++) {
    if (!allowed(current)) throw new Error('Origen no permitido');
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 20000);
    const r = await fetch(current, { redirect: 'manual', signal: ctrl.signal, headers: { 'User-Agent': 'JuntialBlog/1.0' } });
    clearTimeout(t);
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      current = new URL(r.headers.get('location'), current).toString();
      continue;
    }
    if (!r.ok) throw new Error(`Origen respondió ${r.status}`);
    const len = Number(r.headers.get('content-length') || 0);
    if (len > MAX_BYTES) throw new Error('Imagen demasiado grande');
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error('Imagen demasiado grande');
    return buf;
  }
  throw new Error('Demasiadas redirecciones');
}

async function build(url, w, key) {
  const src = await download(url);
  const out = await sharp(src, { failOn: 'none' }).rotate().resize({ width: w, withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
  await new Promise((ok, ko) => {
    const up = getBucket().openUploadStream(key, { contentType: 'image/webp', metadata: { url, w } });
    up.on('error', ko).on('finish', ok).end(out);
  });
  return out;
}

export async function imageHandler(req, res) {
  const url = String(req.query.u || '');
  let w = Number(req.query.w) || 800;
  w = WIDTHS.reduce((a, b) => (Math.abs(b - w) < Math.abs(a - w) ? b : a));
  if (!allowed(url)) return res.status(400).json({ error: 'URL no permitida' });
  const key = crypto.createHash('sha256').update(`${url}|${w}`).digest('hex') + '.webp';
  res.set({ 'Cache-Control': 'public, max-age=31536000, immutable', 'Cross-Origin-Resource-Policy': 'cross-origin', Vary: 'Accept' });
  try {
    const inMem = memGet(key);
    if (inMem) return res.type('image/webp').send(inMem);
    if (!pending.has(key)) {
      pending.set(key, (async () => {
        const [hit] = await getBucket().find({ filename: key }).limit(1).toArray();
        if (hit) {
          const chunks = [];
          for await (const c of getBucket().openDownloadStream(hit._id)) chunks.push(c);
          return Buffer.concat(chunks);
        }
        return build(url, w, key);
      })().then((b) => { memSet(key, b); return b; }).finally(() => pending.delete(key)));
    }
    const buf = await pending.get(key);
    res.type('image/webp').send(buf);
  } catch (e) {
    // Si no se puede optimizar, se manda al original para que la imagen no desaparezca
    res.set('Cache-Control', 'no-store').redirect(302, url);
    console.warn('imageProxy', url, e.message);
  }
}

