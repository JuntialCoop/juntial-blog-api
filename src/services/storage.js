// Archivos subidos guardados en MongoDB (GridFS): sobreviven a los redespliegues de Hostinger.
import fs from 'node:fs';
import mongoose from 'mongoose';

let bucket;
const getBucket = () => {
  if (!bucket) bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'uploads' });
  return bucket;
};

// Sube un archivo temporal de multer a GridFS y lo borra del disco
export function saveFile(tmpPath, filename, contentType) {
  return new Promise((resolve, reject) => {
    const up = getBucket().openUploadStream(filename, { contentType, metadata: { contentType } });
    fs.createReadStream(tmpPath).on('error', reject).pipe(up)
      .on('error', reject)
      .on('finish', () => { fs.unlink(tmpPath, () => {}); resolve(up.id); });
  });
}

export async function deleteFile(filename) {
  const files = await getBucket().find({ filename }).toArray();
  for (const f of files) await getBucket().delete(f._id);
}

// GET /uploads/:name con soporte de Range (necesario para avanzar/retroceder en vídeos)
export async function serveFile(req, res, next) {
  try {
    const name = req.params.name;
    const [file] = await getBucket().find({ filename: name }).limit(1).toArray();
    if (!file) return next();
    const type = file.contentType || file.metadata?.contentType || 'application/octet-stream';
    const size = file.length;
    res.set({
      'Content-Type': type,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=2592000, immutable',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    });
    const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
    if (range) {
      let start = range[1] === '' ? size - Number(range[2]) : Number(range[1]);
      let end = range[1] !== '' && range[2] !== '' ? Number(range[2]) : size - 1;
      if (isNaN(start) || start < 0 || start >= size || end < start) {
        return res.status(416).set('Content-Range', `bytes */${size}`).end();
      }
      end = Math.min(end, size - 1);
      res.status(206).set({ 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
      if (req.method === 'HEAD') return res.end();
      return getBucket().openDownloadStream(file._id, { start, end: end + 1 }).on('error', next).pipe(res);
    }
    res.set('Content-Length', size);
    if (req.method === 'HEAD') return res.end();
    getBucket().openDownloadStream(file._id).on('error', next).pipe(res);
  } catch (e) { next(e); }
}
