// Servicio admin compartido por la API REST (/api/admin) y el servidor MCP.
// Todo lo que puede hacer el administrador pasa por aquí.
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  Article, Author, Category, User, Comment, ArticleLike, CommentLike, Bookmark, Subscriber, Media, BLOCK_TYPES
} from '../models/index.js';
import { uniqueSlug, readingMinutes, HttpError, isId, escapeRegex, parseVideo } from '../utils/helpers.js';
import { config } from '../config.js';
import { deleteFile } from './storage.js';

/* ---------- Registro de recursos ---------- */
export const RESOURCES = {
  articles: {
    model: Article, search: ['title', 'excerpt', 'slug'], populate: ['author', 'category'],
    filters: ['status', 'category', 'author', 'featured', 'tags'],
    fields: 'title*, slug, excerpt, coverImage{url,alt}, coverVideo{provider,url}, blocks[{type,data}], contentHtml, author(id), category(id), tags[], status(draft|scheduled|published|archived), publishedAt, featured, settings{allowLikes,allowComments,moderateComments}, seo{title,description,ogImage,canonical,noindex}'
  },
  authors: { model: Author, search: ['name', 'email', 'slug'], fields: 'name*, slug, email, role, bio, avatar, social{linkedin,x,github,web}' },
  categories: { model: Category, search: ['name', 'slug'], sort: { order: 1, name: 1 }, fields: 'name*, slug, description, color, order' },
  comments: {
    model: Comment, search: ['text', 'authorName'], filters: ['status', 'article', 'user', 'parent', 'isAdmin'],
    populate: [{ path: 'user', select: 'name email avatar banned' }, { path: 'article', select: 'title slug' }],
    fields: 'article(id)*, text*, status(pending|approved|spam|rejected), parent(id), isAdmin, authorName, user(id)'
  },
  users: { model: User, search: ['name', 'email'], filters: ['banned'], fields: 'name, email, avatar, banned (los usuarios se crean al entrar con Google)' },
  subscribers: { model: Subscriber, search: ['email'], filters: ['status'], fields: 'email*, status(active|unsubscribed), source' },
  media: { model: Media, search: ['filename', 'alt', 'caption', 'url'], filters: ['kind'], fields: 'url*, kind(image|video|audio|file), filename, mime, size, alt, caption' }
};

export function getResource(name) {
  const r = RESOURCES[name];
  if (!r) throw new HttpError(404, `Recurso desconocido: ${name}. Válidos: ${Object.keys(RESOURCES).join(', ')}`);
  return r;
}

/* ---------- Validación de artículos ---------- */
function normalizeArticle(data) {
  if (data.blocks) {
    if (!Array.isArray(data.blocks)) throw new HttpError(400, 'blocks debe ser una lista');
    data.blocks = data.blocks.map((b, i) => {
      if (!b || !BLOCK_TYPES.includes(b.type)) throw new HttpError(400, `Bloque ${i}: tipo inválido (${b && b.type}). Válidos: ${BLOCK_TYPES.join(', ')}`);
      const d = { ...(b.data || {}) };
      if (b.type === 'video' && d.url && !d.embedUrl) {
        const v = parseVideo(d.url);
        if (!v) throw new HttpError(400, `Bloque ${i}: URL de vídeo inválida`);
        Object.assign(d, { provider: d.provider || v.provider, videoId: v.id, embedUrl: v.embedUrl });
      }
      return { type: b.type, data: d };
    });
  }
  if (data.coverVideo?.url) {
    const v = parseVideo(data.coverVideo.url);
    if (v) data.coverVideo = { ...data.coverVideo, provider: v.provider, embedUrl: v.embedUrl };
  }
  if (data.tags) data.tags = [...new Set(data.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean))];
  if (data.status === 'published' && !data.publishedAt) data.publishedAt = new Date();
  for (const ref of ['author', 'category']) {
    if (data[ref] === '' ) data[ref] = null;
    if (data[ref] && !isId(data[ref])) throw new HttpError(400, `${ref} debe ser un id válido`);
  }
  return data;
}

async function beforeSave(name, data, id) {
  const { model } = RESOURCES[name];
  delete data._id; delete data.id; delete data.createdAt; delete data.updatedAt;
  if (name === 'articles') {
    normalizeArticle(data);
    // contadores: solo los calcula el sistema
    delete data.likesCount; delete data.commentsCount;
  }
  if (['articles', 'authors', 'categories'].includes(name)) {
    const base = data.slug || data.title || data.name;
    if (base && (data.slug || !id)) data.slug = await uniqueSlug(model, base, id);
  }
  if (name === 'comments' && data.text) data.text = String(data.text).trim();
  if (name === 'comments' && data.text !== undefined && id) data.editedAt = new Date();
  return data;
}

/* ---------- CRUD genérico ---------- */
export async function list(name, { q, page = 1, limit = 20, sort, ...rest } = {}) {
  const r = getResource(name);
  const filter = {};
  if (q) filter.$or = r.search.map((f) => ({ [f]: { $regex: escapeRegex(q), $options: 'i' } }));
  for (const f of r.filters || []) {
    if (rest[f] === undefined || rest[f] === '') continue;
    let v = rest[f];
    if (v === 'true') v = true; if (v === 'false') v = false;
    if (v === 'null') v = null;
    filter[f] = v;
  }
  limit = Math.min(Math.max(Number(limit) || 20, 1), 200);
  page = Math.max(Number(page) || 1, 1);
  let query = r.model.find(filter).sort(sort || r.sort || { createdAt: -1 }).skip((page - 1) * limit).limit(limit);
  if (name === 'articles') query = query.select('-blocks -contentHtml');
  for (const p of r.populate || []) query = query.populate(p);
  const [items, total] = await Promise.all([query.lean({ virtuals: true }), r.model.countDocuments(filter)]);
  return { items, total, page, pages: Math.ceil(total / limit) || 1, limit };
}

export async function get(name, idOrSlug) {
  const r = getResource(name);
  const q = isId(idOrSlug) ? { _id: idOrSlug } : { slug: String(idOrSlug).toLowerCase() };
  let query = r.model.findOne(q);
  for (const p of r.populate || []) query = query.populate(p);
  const doc = await query.lean({ virtuals: true });
  if (!doc) throw new HttpError(404, `${name}: no encontrado (${idOrSlug})`);
  return doc;
}

export async function create(name, data = {}) {
  const r = getResource(name);
  if (name === 'users') throw new HttpError(400, 'Los usuarios se crean al iniciar sesión con Google');
  data = await beforeSave(name, { ...data });
  if (name === 'articles') data.readingMinutes = readingMinutes(data);
  if (name === 'comments') {
    if (!isId(data.article) || !(await Article.exists({ _id: data.article }))) throw new HttpError(400, 'article inválido');
    data.isAdmin = data.isAdmin ?? true;
    data.status = data.status || 'approved';
  }
  const doc = await r.model.create(data);
  if (name === 'comments') await recountArticle(doc.article);
  return get(name, doc._id);
}

export async function update(name, id, data = {}) {
  const r = getResource(name);
  if (!isId(id)) throw new HttpError(400, 'id inválido');
  const prev = await r.model.findById(id);
  if (!prev) throw new HttpError(404, `${name}: no encontrado (${id})`);
  data = await beforeSave(name, { ...data }, id);
  if (name === 'articles' && (data.blocks || data.contentHtml !== undefined)) {
    data.readingMinutes = readingMinutes({ blocks: data.blocks ?? prev.blocks, contentHtml: data.contentHtml ?? prev.contentHtml });
  }
  if (name === 'articles' && data.status === 'published' && prev.publishedAt && !('publishedAt' in data)) delete data.publishedAt;
  await r.model.updateOne({ _id: id }, { $set: data }, { runValidators: true });
  if (name === 'comments') await recountArticle(prev.article);
  return get(name, id);
}

export async function remove(name, id) {
  const r = getResource(name);
  if (!isId(id)) throw new HttpError(400, 'id inválido');
  const doc = await r.model.findById(id);
  if (!doc) throw new HttpError(404, `${name}: no encontrado (${id})`);

  if (name === 'articles') {
    const commentIds = await Comment.find({ article: id }).distinct('_id');
    await Promise.all([
      Comment.deleteMany({ article: id }), ArticleLike.deleteMany({ article: id }),
      Bookmark.deleteMany({ article: id }), CommentLike.deleteMany({ comment: { $in: commentIds } })
    ]);
  }
  if (name === 'comments') {
    // borra también las respuestas (todo el hilo)
    const ids = [doc._id];
    for (let i = 0; i < ids.length; i++) ids.push(...(await Comment.find({ parent: ids[i] }).distinct('_id')));
    await Comment.deleteMany({ _id: { $in: ids } });
    await CommentLike.deleteMany({ comment: { $in: ids } });
    await recountArticle(doc.article);
    return { deleted: ids.length };
  }
  if (name === 'users') {
    const likes = await ArticleLike.find({ user: id }).distinct('article');
    const comments = await Comment.find({ user: id }).distinct('article');
    await Promise.all([ArticleLike.deleteMany({ user: id }), CommentLike.deleteMany({ user: id }),
      Bookmark.deleteMany({ user: id }), Comment.deleteMany({ user: id })]);
    for (const a of new Set([...likes, ...comments].map(String))) await recountArticle(a);
  }
  if (name === 'authors') await Article.updateMany({ author: id }, { $unset: { author: 1 } });
  if (name === 'categories') await Article.updateMany({ category: id }, { $unset: { category: 1 } });
  if (name === 'media' && doc.storage === 'local' && doc.filename) {
    await fs.unlink(path.join(config.uploadDir, doc.filename)).catch(() => {});
  }
  if (name === 'media' && doc.storage === 'gridfs' && doc.filename) await deleteFile(doc.filename).catch(() => {});
  await doc.deleteOne();
  return { deleted: 1 };
}

/* ---------- Acciones específicas ---------- */
export async function recountArticle(articleId) {
  const [likes, comments] = await Promise.all([
    ArticleLike.countDocuments({ article: articleId }),
    Comment.countDocuments({ article: articleId, status: 'approved' })
  ]);
  await Article.updateOne({ _id: articleId }, { likesCount: likes, commentsCount: comments });
}

export const setCommentStatus = (id, status) => update('comments', id, { status });

export async function replyComment(id, text, authorName = 'Equipo Juntial') {
  const parent = await Comment.findById(id);
  if (!parent) throw new HttpError(404, 'Comentario no encontrado');
  return create('comments', { article: parent.article, parent: parent._id, text, isAdmin: true, authorName, status: 'approved' });
}

export async function publishArticle(id, publishAt) {
  const when = publishAt ? new Date(publishAt) : new Date();
  if (isNaN(when)) throw new HttpError(400, 'publishAt inválido');
  const status = when > new Date() ? 'scheduled' : 'published';
  return update('articles', id, { status, publishedAt: when });
}

export const unpublishArticle = (id) => update('articles', id, { status: 'draft' });

export async function duplicateArticle(id) {
  const a = await Article.findById(id).lean();
  if (!a) throw new HttpError(404, 'Artículo no encontrado');
  const { _id, slug, createdAt, updatedAt, publishedAt, likesCount, commentsCount, views, id: _v, ...rest } = a;
  return create('articles', { ...rest, title: `${a.title} (copia)`, status: 'draft' });
}

export async function bulkComments(ids, action) {
  if (!Array.isArray(ids) || !ids.length) throw new HttpError(400, 'ids vacío');
  if (action === 'delete') { let n = 0; for (const id of ids) n += (await remove('comments', id)).deleted; return { deleted: n }; }
  if (!['approved', 'spam', 'rejected', 'pending'].includes(action)) throw new HttpError(400, 'acción inválida');
  const arts = await Comment.find({ _id: { $in: ids } }).distinct('article');
  const r = await Comment.updateMany({ _id: { $in: ids } }, { status: action });
  for (const a of arts) await recountArticle(a);
  return { updated: r.modifiedCount };
}

export async function stats() {
  const since = new Date(Date.now() - 30 * 864e5);
  const [byStatus, totals, pendingComments, users, subscribers, top, recentLikes, recentComments] = await Promise.all([
    Article.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    Article.aggregate([{ $group: { _id: null, views: { $sum: '$views' }, likes: { $sum: '$likesCount' }, comments: { $sum: '$commentsCount' } } }]),
    Comment.countDocuments({ status: 'pending' }),
    User.countDocuments(),
    Subscriber.countDocuments({ status: 'active' }),
    Article.find({ status: 'published' }).sort({ views: -1 }).limit(5).select('title slug views likesCount commentsCount').lean(),
    ArticleLike.countDocuments({ createdAt: { $gte: since } }),
    Comment.countDocuments({ createdAt: { $gte: since } })
  ]);
  return {
    articles: Object.fromEntries(byStatus.map((s) => [s._id, s.n])),
    totals: totals[0] ? { views: totals[0].views, likes: totals[0].likes, comments: totals[0].comments } : { views: 0, likes: 0, comments: 0 },
    last30Days: { likes: recentLikes, comments: recentComments },
    pendingComments, users, activeSubscribers: subscribers, topArticles: top
  };
}

export function schemaInfo() {
  return {
    resources: Object.fromEntries(Object.entries(RESOURCES).map(([k, v]) => [k, { fields: v.fields, filters: v.filters || [], search: v.search }])),
    blockTypes: {
      paragraph: '{html}', heading: '{text, level:2|3|4}', quote: '{text, cite}', list: '{items:[], ordered}',
      code: '{code, language}', image: '{url, alt, caption}', gallery: '{images:[{url,alt,caption}]}',
      video: '{url (YouTube/Vimeo/mp4), caption, poster}', audio: '{url, caption}', embed: '{url, html, caption}',
      file: '{url, name}', cta: '{text, buttonText, buttonUrl}', callout: '{text, tone:info|warning|success}',
      divider: '{}', table: '{rows:[[...]], header:boolean}'
    }
  };
}

// Publica automáticamente los programados cuya fecha ya llegó
export async function publishDueScheduled() {
  return Article.updateMany({ status: 'scheduled', publishedAt: { $lte: new Date() } }, { status: 'published' });
}
