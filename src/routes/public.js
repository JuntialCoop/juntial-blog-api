// API pública del blog: la consume el front de juntial.es
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  Article, Author, Category, Comment, ArticleLike, CommentLike, Bookmark, Subscriber
} from '../models/index.js';
import { requireUser } from '../middleware/auth.js';
import { asyncH, HttpError, isId, escapeRegex, parseVideo } from '../utils/helpers.js';
import { recountArticle } from '../services/admin.js';

const router = Router();
const writeLimiter = rateLimit({ windowMs: 60e3, limit: 20 });

const visible = () => ({ status: 'published', publishedAt: { $lte: new Date() } });
const cardFields = 'title slug excerpt coverImage coverVideo blocks tags featured readingMinutes publishedAt likesCount commentsCount views author category';

// Miniatura de la tarjeta: portada (imagen o vídeo) o, si no hay, la primera imagen/vídeo del artículo
function cardMedia(a) {
  if (a.coverImage?.url) return { type: 'image', url: a.coverImage.url, alt: a.coverImage.alt || '' };
  const vid = (v) => {
    const p = v.url ? parseVideo(v.url) : null;
    return p && { type: 'video', url: v.url, provider: p.provider, videoId: p.id, poster: v.poster || '' };
  };
  if (a.coverVideo?.url) return vid(a.coverVideo);
  for (const b of a.blocks || []) {
    const d = b.data || {};
    if (b.type === 'image' && d.url) return { type: 'image', url: d.url, alt: d.alt || '' };
    if (b.type === 'gallery' && d.images?.[0]?.url) return { type: 'image', url: d.images[0].url, alt: d.images[0].alt || '' };
    if (b.type === 'video' && d.url) return vid(d);
  }
  return null;
}
const toCard = (a) => { const { blocks, ...rest } = a; return { ...rest, media: cardMedia(a) }; };

async function findVisible(slug) {
  const a = await Article.findOne({ slug: String(slug).toLowerCase(), ...visible() });
  if (!a) throw new HttpError(404, 'Artículo no encontrado');
  return a;
}

/* ----- Caché en memoria para lecturas públicas (se vacía con cualquier escritura) ----- */
const cache = new Map();
const TTL = 60e3;
export const clearPublicCache = () => cache.clear();
async function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.val;
  const val = await fn();
  cache.set(key, { val, exp: Date.now() + TTL });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return val;
}

async function listPosts({ q, category, tag, author, featured, page = 1, limit = 10, sort = 'recent' }) {
  const f = visible();
  if (q) f.$or = ['title', 'excerpt', 'tags'].map((k) => ({ [k]: { $regex: escapeRegex(q), $options: 'i' } }));
  if (tag) f.tags = String(tag).toLowerCase();
  if (featured === 'true' || featured === true) f.featured = true;
  if (category) { const c = await Category.findOne({ slug: category }).select('_id'); f.category = c?._id ?? null; }
  if (author) { const a = await Author.findOne({ slug: author }).select('_id'); f.author = a?._id ?? null; }
  const lim = Math.min(Number(limit) || 10, 50), pg = Math.max(Number(page) || 1, 1);
  const sortBy = sort === 'popular' ? { views: -1 } : sort === 'liked' ? { likesCount: -1 } : { publishedAt: -1 };
  const [items, total] = await Promise.all([
    Article.find(f).sort(sortBy).skip((pg - 1) * lim).limit(lim).select(cardFields)
      .populate('author', 'name slug avatar').populate('category', 'name slug color').lean(),
    Article.countDocuments(f)
  ]);
  return { items: items.map(toCard), total, page: pg, pages: Math.ceil(total / lim) || 1 };
}

async function categoriesWithCount() {
  const cats = await Category.find().sort({ order: 1, name: 1 }).lean();
  const counts = await Article.aggregate([{ $match: visible() }, { $group: { _id: '$category', n: { $sum: 1 } } }]);
  const map = Object.fromEntries(counts.map((c) => [String(c._id), c.n]));
  return cats.map((c) => ({ ...c, count: map[String(c._id)] || 0 }));
}

async function topTags() {
  const items = await Article.aggregate([{ $match: visible() }, { $unwind: '$tags' },
    { $group: { _id: '$tags', count: { $sum: 1 } } }, { $sort: { count: -1 } }, { $limit: 50 }]);
  return items.map((t) => ({ tag: t._id, count: t.count }));
}

// Todo lo que necesita la portada del blog en UNA petición
router.get('/blog-home', asyncH(async (req, res) => {
  const { q = '', cat = '', tag = '', page = 1, limit = 8 } = req.query;
  const data = await cached(`home|${q}|${cat}|${tag}|${page}|${limit}`, async () => {
    const [categories, tags, popular, featured, list] = await Promise.all([
      cached('cats', categoriesWithCount), cached('tags', topTags),
      cached('popular', () => listPosts({ sort: 'popular', limit: 4 })),
      cached('featured', () => listPosts({ featured: true, limit: 1 })),
      listPosts({ q, category: cat, tag, page, limit })
    ]);
    return { categories, tags: tags.slice(0, 16), popular: popular.items, featured: featured.items[0] || null, list };
  });
  res.set('Cache-Control', 'public, max-age=30').json(data);
}));

/* ----- Listados ----- */
router.get('/posts', asyncH(async (req, res) => {
  res.json(await cached('posts|' + JSON.stringify(req.query), () => listPosts(req.query)));
}));

router.get('/posts/:slug', asyncH(async (req, res) => {
  const a = await Article.findOneAndUpdate(
    { slug: req.params.slug.toLowerCase(), ...visible() }, { $inc: { views: 1 } }, { new: true }
  ).populate('author', 'name slug avatar bio role social').populate('category', 'name slug color').lean();
  if (!a) throw new HttpError(404, 'Artículo no encontrado');
  let me = null;
  if (req.user) {
    const [liked, saved] = await Promise.all([
      ArticleLike.exists({ article: a._id, user: req.user._id }), Bookmark.exists({ article: a._id, user: req.user._id })
    ]);
    me = { liked: !!liked, saved: !!saved };
  }
  res.json({ article: a, me });
}));

router.get('/posts/:slug/related', asyncH(async (req, res) => {
  const a = await findVisible(req.params.slug);
  const items = await Article.find({ ...visible(), _id: { $ne: a._id }, $or: [{ category: a.category }, { tags: { $in: a.tags } }] })
    .sort({ publishedAt: -1 }).limit(3).select(cardFields).populate('category', 'name slug color').lean();
  res.json({ items: items.map(toCard) });
}));

router.get('/categories', asyncH(async (_req, res) => res.json({ items: await cached('cats', categoriesWithCount) })));

router.get('/tags', asyncH(async (_req, res) => res.json({ items: await cached('tags', topTags) })));

router.get('/authors/:slug', asyncH(async (req, res) => {
  const author = await Author.findOne({ slug: req.params.slug }).select('-email').lean();
  if (!author) throw new HttpError(404, 'Autor no encontrado');
  const items = await Article.find({ ...visible(), author: author._id }).sort({ publishedAt: -1 }).select(cardFields).lean();
  res.json({ author, items: items.map(toCard) });
}));

/* ----- Likes y guardados (requieren login con Google) ----- */
router.post('/posts/:slug/like', requireUser, writeLimiter, asyncH(async (req, res) => {
  const a = await findVisible(req.params.slug);
  if (!a.settings?.allowLikes) throw new HttpError(403, 'Likes desactivados en este artículo');
  const existing = await ArticleLike.findOneAndDelete({ article: a._id, user: req.user._id });
  if (!existing) await ArticleLike.create({ article: a._id, user: req.user._id });
  await recountArticle(a._id);
  const fresh = await Article.findById(a._id).select('likesCount');
  res.json({ liked: !existing, likesCount: fresh.likesCount });
}));

router.post('/posts/:slug/bookmark', requireUser, writeLimiter, asyncH(async (req, res) => {
  const a = await findVisible(req.params.slug);
  const existing = await Bookmark.findOneAndDelete({ article: a._id, user: req.user._id });
  if (!existing) await Bookmark.create({ article: a._id, user: req.user._id });
  res.json({ saved: !existing });
}));

router.get('/me/bookmarks', requireUser, asyncH(async (req, res) => {
  const ids = await Bookmark.find({ user: req.user._id }).sort({ createdAt: -1 }).distinct('article');
  const items = await Article.find({ _id: { $in: ids }, ...visible() }).select(cardFields).lean();
  res.json({ items: items.map(toCard) });
}));

/* ----- Comentarios ----- */
router.get('/posts/:slug/comments', asyncH(async (req, res) => {
  const a = await findVisible(req.params.slug);
  const or = [{ status: 'approved' }];
  if (req.user) or.push({ user: req.user._id, status: 'pending' }); // el autor ve los suyos pendientes
  const comments = await Comment.find({ article: a._id, $or: or }).sort({ createdAt: 1 })
    .populate('user', 'name avatar').lean();
  let likedSet = new Set();
  if (req.user) {
    const liked = await CommentLike.find({ user: req.user._id, comment: { $in: comments.map((c) => c._id) } }).distinct('comment');
    likedSet = new Set(liked.map(String));
  }
  const items = comments.map((c) => ({
    id: c._id, parent: c.parent, text: c.text, status: c.status, createdAt: c.createdAt, editedAt: c.editedAt,
    likesCount: c.likesCount, isAdmin: c.isAdmin,
    author: c.isAdmin ? { name: c.authorName || 'Equipo Juntial', isTeam: true } : { name: c.user?.name, avatar: c.user?.avatar },
    mine: !!(req.user && c.user && String(c.user._id) === String(req.user._id)),
    liked: likedSet.has(String(c._id))
  }));
  res.json({ items, total: a.commentsCount, allowComments: a.settings?.allowComments !== false });
}));

router.post('/posts/:slug/comments', requireUser, writeLimiter, asyncH(async (req, res) => {
  const a = await findVisible(req.params.slug);
  if (a.settings?.allowComments === false) throw new HttpError(403, 'Comentarios cerrados');
  const text = String(req.body?.text || '').trim();
  if (text.length < 2 || text.length > 5000) throw new HttpError(400, 'El comentario debe tener entre 2 y 5000 caracteres');
  let parent = null;
  if (req.body?.parent) {
    if (!isId(req.body.parent) || !(await Comment.exists({ _id: req.body.parent, article: a._id }))) throw new HttpError(400, 'parent inválido');
    parent = req.body.parent;
  }
  const c = await Comment.create({
    article: a._id, user: req.user._id, parent, text,
    status: a.settings?.moderateComments === false ? 'approved' : 'pending'
  });
  await recountArticle(a._id);
  res.status(201).json({ comment: { id: c._id, status: c.status, text: c.text, parent: c.parent, createdAt: c.createdAt } });
}));

router.patch('/comments/:id', requireUser, asyncH(async (req, res) => {
  const c = await Comment.findOne({ _id: req.params.id, user: req.user._id });
  if (!c) throw new HttpError(404, 'Comentario no encontrado');
  const text = String(req.body?.text || '').trim();
  if (text.length < 2 || text.length > 5000) throw new HttpError(400, 'Texto inválido');
  c.text = text; c.editedAt = new Date();
  await c.save();
  res.json({ ok: true });
}));

router.delete('/comments/:id', requireUser, asyncH(async (req, res) => {
  const c = await Comment.findOneAndDelete({ _id: req.params.id, user: req.user._id });
  if (!c) throw new HttpError(404, 'Comentario no encontrado');
  await Comment.updateMany({ parent: c._id }, { parent: c.parent });
  await CommentLike.deleteMany({ comment: c._id });
  await recountArticle(c.article);
  res.json({ ok: true });
}));

router.post('/comments/:id/like', requireUser, writeLimiter, asyncH(async (req, res) => {
  if (!isId(req.params.id)) throw new HttpError(400, 'id inválido');
  const c = await Comment.findOne({ _id: req.params.id, status: 'approved' });
  if (!c) throw new HttpError(404, 'Comentario no encontrado');
  const existing = await CommentLike.findOneAndDelete({ comment: c._id, user: req.user._id });
  if (!existing) await CommentLike.create({ comment: c._id, user: req.user._id });
  c.likesCount = await CommentLike.countDocuments({ comment: c._id });
  await c.save();
  res.json({ liked: !existing, likesCount: c.likesCount });
}));

router.post('/comments/:id/report', requireUser, writeLimiter, asyncH(async (req, res) => {
  if (!isId(req.params.id)) throw new HttpError(400, 'id inválido');
  await Comment.updateOne({ _id: req.params.id }, { $inc: { reports: 1 } });
  res.json({ ok: true });
}));

/* ----- Newsletter ----- */
router.post('/subscribe', writeLimiter, asyncH(async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Email inválido');
  await Subscriber.updateOne({ email }, { $set: { status: 'active', source: req.body?.source || 'blog' } }, { upsert: true });
  res.json({ ok: true });
}));

router.post('/unsubscribe', writeLimiter, asyncH(async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  await Subscriber.updateOne({ email }, { status: 'unsubscribed' });
  res.json({ ok: true });
}));

/* ----- Sitemap de artículos (se enlaza desde https://juntial.es/robots.txt) ----- */
export async function blogSitemap(_req, res, next) {
  try {
    const site = (process.env.SITE_URL || 'https://juntial.es').replace(/\/$/, '');
    const posts = await Article.find(visible()).sort({ publishedAt: -1 }).select('slug publishedAt updatedAt').lean();
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
      `  <url><loc>${site}/blog</loc><changefreq>daily</changefreq><priority>0.8</priority></url>\n` +
      posts.map((p) => `  <url><loc>${site}/blog/${encodeURIComponent(p.slug)}</loc><lastmod>${new Date(p.updatedAt || p.publishedAt).toISOString()}</lastmod><changefreq>monthly</changefreq><priority>0.7</priority></url>`).join('\n') +
      `\n</urlset>\n`;
    res.set({ 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' }).send(xml);
  } catch (e) { next(e); }
}

export default router;
