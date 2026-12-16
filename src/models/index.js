import mongoose from 'mongoose';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;
const opts = { timestamps: true, toJSON: { virtuals: true }, toObject: { virtuals: true } };

/* ---------- Bloques del artículo ----------
 * El cuerpo es una lista ordenada de bloques. Tipos:
 *  paragraph {html} · heading {text, level 2|3|4} · quote {text, cite}
 *  list {items[], ordered} · code {code, language} · image {url, alt, caption}
 *  gallery {images:[{url,alt,caption}]} · video {provider youtube|vimeo|file, url, caption, poster}
 *  audio {url, caption} · embed {url, html, caption} · file {url, name}
 *  cta {text, buttonText, buttonUrl} · callout {text, tone info|warning|success}
 *  divider {} · table {rows:[[..]], header:boolean}
 */
export const BLOCK_TYPES = ['paragraph', 'heading', 'quote', 'list', 'code', 'image', 'gallery', 'video',
  'audio', 'embed', 'file', 'cta', 'callout', 'divider', 'table'];

const BlockSchema = new Schema({
  type: { type: String, enum: BLOCK_TYPES, required: true },
  data: { type: Schema.Types.Mixed, default: {} }
}, { _id: true });

const ArticleSchema = new Schema({
  title: { type: String, required: true, trim: true, maxlength: 200 },
  slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
  excerpt: { type: String, default: '', maxlength: 500 },
  coverImage: { url: String, alt: String },
  coverVideo: { provider: String, url: String, embedUrl: String, poster: String }, // opcional: portada en vídeo
  blocks: { type: [BlockSchema], default: [] },
  contentHtml: { type: String, default: '' }, // alternativa a blocks si el front usa un editor HTML
  author: { type: ObjectId, ref: 'Author' },
  category: { type: ObjectId, ref: 'Category' },
  tags: { type: [String], default: [], index: true },
  status: { type: String, enum: ['draft', 'scheduled', 'published', 'archived'], default: 'draft', index: true },
  publishedAt: { type: Date, index: true },
  featured: { type: Boolean, default: false },
  readingMinutes: { type: Number, default: 1 },
  settings: {
    allowLikes: { type: Boolean, default: true },
    allowComments: { type: Boolean, default: true },
    moderateComments: { type: Boolean, default: true }
  },
  seo: { title: String, description: String, ogImage: String, canonical: String, noindex: { type: Boolean, default: false } },
  likesCount: { type: Number, default: 0 },
  commentsCount: { type: Number, default: 0 },
  views: { type: Number, default: 0 }
}, opts);
ArticleSchema.index({ title: 'text', excerpt: 'text', tags: 'text' });

const AuthorSchema = new Schema({
  name: { type: String, required: true, trim: true },
  slug: { type: String, required: true, unique: true, lowercase: true },
  email: String,
  role: String,
  bio: String,
  avatar: String,
  social: { linkedin: String, x: String, github: String, web: String }
}, opts);

const CategorySchema = new Schema({
  name: { type: String, required: true, trim: true },
  slug: { type: String, required: true, unique: true, lowercase: true },
  description: String,
  color: String,
  order: { type: Number, default: 0 }
}, opts);

// Lectores que entran con Google para comentar y dar like
const UserSchema = new Schema({
  googleId: { type: String, required: true, unique: true },
  email: { type: String, index: true },
  name: String,
  avatar: String,
  banned: { type: Boolean, default: false },
  lastLoginAt: Date
}, opts);

const CommentSchema = new Schema({
  article: { type: ObjectId, ref: 'Article', required: true, index: true },
  user: { type: ObjectId, ref: 'User' },
  parent: { type: ObjectId, ref: 'Comment', default: null },
  isAdmin: { type: Boolean, default: false }, // respuesta del equipo
  authorName: String, // para respuestas del admin
  text: { type: String, required: true, maxlength: 5000 },
  status: { type: String, enum: ['pending', 'approved', 'spam', 'rejected'], default: 'pending', index: true },
  likesCount: { type: Number, default: 0 },
  reports: { type: Number, default: 0 },
  editedAt: Date
}, opts);

const ArticleLikeSchema = new Schema({
  article: { type: ObjectId, ref: 'Article', required: true },
  user: { type: ObjectId, ref: 'User', required: true }
}, { timestamps: true });
ArticleLikeSchema.index({ article: 1, user: 1 }, { unique: true });

const CommentLikeSchema = new Schema({
  comment: { type: ObjectId, ref: 'Comment', required: true },
  user: { type: ObjectId, ref: 'User', required: true }
}, { timestamps: true });
CommentLikeSchema.index({ comment: 1, user: 1 }, { unique: true });

const BookmarkSchema = new Schema({
  article: { type: ObjectId, ref: 'Article', required: true },
  user: { type: ObjectId, ref: 'User', required: true }
}, { timestamps: true });
BookmarkSchema.index({ article: 1, user: 1 }, { unique: true });

const SubscriberSchema = new Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  status: { type: String, enum: ['active', 'unsubscribed'], default: 'active' },
  source: String
}, opts);

const MediaSchema = new Schema({
  url: { type: String, required: true },
  kind: { type: String, enum: ['image', 'video', 'audio', 'file'], default: 'image' },
  filename: String,
  mime: String,
  size: Number,
  alt: String,
  caption: String,
  storage: { type: String, enum: ['local', 'gridfs', 'external'], default: 'external' }
}, opts);

/* ---------- OAuth del MCP ---------- */
const OAuthClientSchema = new Schema({
  clientId: { type: String, unique: true },
  clientSecret: String,
  clientName: String,
  redirectUris: [String]
}, { timestamps: true });

const OAuthCodeSchema = new Schema({
  codeHash: { type: String, unique: true },
  clientId: String,
  redirectUri: String,
  codeChallenge: String,
  scope: String,
  resource: String,
  expiresAt: { type: Date, index: { expires: 0 } }
});

const OAuthTokenSchema = new Schema({
  tokenHash: { type: String, unique: true },
  type: { type: String, enum: ['access', 'refresh'] },
  clientId: String,
  scope: String,
  expiresAt: { type: Date, index: { expires: 0 } }
});

export const Article = model('Article', ArticleSchema);
export const Author = model('Author', AuthorSchema);
export const Category = model('Category', CategorySchema);
export const User = model('User', UserSchema);
export const Comment = model('Comment', CommentSchema);
export const ArticleLike = model('ArticleLike', ArticleLikeSchema);
export const CommentLike = model('CommentLike', CommentLikeSchema);
export const Bookmark = model('Bookmark', BookmarkSchema);
export const Subscriber = model('Subscriber', SubscriberSchema);
export const Media = model('Media', MediaSchema);
export const OAuthClient = model('OAuthClient', OAuthClientSchema);
export const OAuthCode = model('OAuthCode', OAuthCodeSchema);
export const OAuthToken = model('OAuthToken', OAuthTokenSchema);
