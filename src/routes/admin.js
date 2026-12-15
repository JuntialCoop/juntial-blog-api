// API de administración: todos los permisos sobre todos los registros.
import { Router } from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';
import { Media } from '../models/index.js';
import { requireAdmin, signAdminToken } from '../middleware/auth.js';
import { asyncH, HttpError, safeEqual } from '../utils/helpers.js';
import * as svc from '../services/admin.js';
import { saveFile } from '../services/storage.js';

const router = Router();

/* ----- Login admin ----- */
router.post('/login', rateLimit({ windowMs: 15 * 60e3, limit: 10 }), (req, res, next) => {
  const { password } = req.body || {};
  if (!password || !safeEqual(password, config.adminPassword)) return next(new HttpError(401, 'Contraseña incorrecta'));
  res.json({ token: signAdminToken(), expiresIn: config.adminTokenTtl });
});

router.use(requireAdmin);

router.get('/me', (_req, res) => res.json({ role: 'admin' }));
router.get('/stats', asyncH(async (_req, res) => res.json(await svc.stats())));
router.get('/schema', (_req, res) => res.json(svc.schemaInfo()));

/* ----- Subida de archivos (imágenes, vídeos, audio, PDF…) → MongoDB GridFS ----- */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jblog-'));
const upload = multer({
  storage: multer.diskStorage({
    destination: tmpDir,
    filename: (_req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${path.extname(file.originalname).toLowerCase()}`)
  }),
  limits: { fileSize: config.maxUploadMb * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = /^(image|video|audio)\//.test(file.mimetype) || ['application/pdf', 'application/zip'].includes(file.mimetype);
    cb(ok ? null : new HttpError(400, `Tipo no permitido: ${file.mimetype}`), ok);
  }
});
const kindOf = (mime) => (mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : 'file');

router.post('/media/upload', upload.array('files', 20), asyncH(async (req, res) => {
  if (!req.files?.length) throw new HttpError(400, 'Envía archivos en el campo "files"');
  for (const f of req.files) await saveFile(f.path, f.filename, f.mimetype);
  const items = await Media.insertMany(req.files.map((f) => ({
    url: `${config.baseUrl}/uploads/${f.filename}`, filename: f.filename, mime: f.mimetype, size: f.size,
    kind: kindOf(f.mimetype), storage: 'gridfs', alt: req.body.alt, caption: req.body.caption
  })));
  res.status(201).json({ items });
}));

/* ----- Acciones específicas ----- */
router.post('/articles/:id/publish', asyncH(async (req, res) => res.json(await svc.publishArticle(req.params.id, req.body?.publishAt))));
router.post('/articles/:id/unpublish', asyncH(async (req, res) => res.json(await svc.unpublishArticle(req.params.id))));
router.post('/articles/:id/duplicate', asyncH(async (req, res) => res.status(201).json(await svc.duplicateArticle(req.params.id))));
router.post('/comments/:id/approve', asyncH(async (req, res) => res.json(await svc.setCommentStatus(req.params.id, 'approved'))));
router.post('/comments/:id/spam', asyncH(async (req, res) => res.json(await svc.setCommentStatus(req.params.id, 'spam'))));
router.post('/comments/:id/reject', asyncH(async (req, res) => res.json(await svc.setCommentStatus(req.params.id, 'rejected'))));
router.post('/comments/:id/reply', asyncH(async (req, res) => res.status(201).json(await svc.replyComment(req.params.id, req.body?.text, req.body?.authorName))));
router.post('/comments/bulk', asyncH(async (req, res) => res.json(await svc.bulkComments(req.body?.ids, req.body?.action))));
router.post('/users/:id/ban', asyncH(async (req, res) => res.json(await svc.update('users', req.params.id, { banned: true }))));
router.post('/users/:id/unban', asyncH(async (req, res) => res.json(await svc.update('users', req.params.id, { banned: false }))));

/* ----- CRUD genérico: articles, authors, categories, comments, users, subscribers, media ----- */
router.get('/:resource', asyncH(async (req, res) => res.json(await svc.list(req.params.resource, req.query))));
router.get('/:resource/:id', asyncH(async (req, res) => res.json(await svc.get(req.params.resource, req.params.id))));
router.post('/:resource', asyncH(async (req, res) => res.status(201).json(await svc.create(req.params.resource, req.body))));
router.patch('/:resource/:id', asyncH(async (req, res) => res.json(await svc.update(req.params.resource, req.params.id, req.body))));
router.put('/:resource/:id', asyncH(async (req, res) => res.json(await svc.update(req.params.resource, req.params.id, req.body))));
router.delete('/:resource/:id', asyncH(async (req, res) => res.json(await svc.remove(req.params.resource, req.params.id))));

export default router;
