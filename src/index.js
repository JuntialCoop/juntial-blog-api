import express from 'express';
import mongoose from 'mongoose';
import session from 'express-session';
import MongoStore from 'connect-mongo';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { config } from './config.js';
import { loadUser } from './middleware/auth.js';
import authRoutes from './routes/auth.js';
import publicRoutes, { blogSitemap, clearPublicCache } from './routes/public.js';
import adminRoutes from './routes/admin.js';
import { router as oauthRouter } from './mcp/oauth.js';
import { router as mcpRouter } from './mcp/server.js';
import { publishDueScheduled } from './services/admin.js';
import { serveFile } from './services/storage.js';
import { imageHandler } from './services/imageProxy.js';

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' }, contentSecurityPolicy: false }));
app.use(morgan(config.isProd ? 'combined' : 'dev'));

// MCP + OAuth (CORS abierto: lo llama Claude, no el navegador del blog)
app.use(['/.well-known', '/oauth', '/mcp'], cors({ origin: true, exposedHeaders: ['WWW-Authenticate', 'Mcp-Session-Id'] }));
app.use(oauthRouter, mcpRouter);

// Archivos subidos
app.use('/uploads', express.static(config.uploadDir, { maxAge: '30d', immutable: true }));
app.get('/uploads/:name', serveFile);
// Imágenes optimizadas (redimensionadas, WebP y cacheadas en MongoDB)
app.get('/media/img', cors({ origin: true }), imageHandler);
app.head('/uploads/:name', serveFile);

// API del blog: CORS solo para el front de juntial.es, con cookies
const blogCors = cors({ origin: config.corsOrigins, credentials: true });
app.use('/api', blogCors, express.json({ limit: '5mb' }));
app.use('/api', session({
  name: 'jblog.sid',
  secret: config.sessionSecret,
  resave: false,
  saveUninitialized: false,
  rolling: true, // cada visita renueva la cookie → la sesión dura hasta que el usuario salga
  store: MongoStore.create({ mongoUrl: config.mongoUri, collectionName: 'sessions', ttl: 365 * 24 * 3600 }),
  cookie: {
    httpOnly: true,
    secure: config.isProd,
    sameSite: config.isProd ? 'none' : 'lax',
    domain: config.cookieDomain,
    maxAge: 365 * 24 * 3600 * 1000
  }
}), loadUser);

app.get('/sitemap-blog.xml', cors({ origin: true }), blogSitemap);
// Cualquier escritura (admin, likes, comentarios) invalida la caché pública
app.use('/api', (req, _res, next) => { if (req.method !== 'GET') clearPublicCache(); next(); });
app.get('/api/health', (_req, res) => res.json({ ok: true, db: ['desconectada', 'conectada', 'conectando', 'desconectando'][mongoose.connection.readyState] }));
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api', publicRoutes);

app.use((_req, res) => res.status(404).json({ error: 'No encontrado' }));
app.use((err, _req, res, _next) => {
  const status = err.status || (err.name === 'ValidationError' || err.name === 'CastError' ? 400 : err.code === 11000 ? 409 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Error interno' : err.message });
});

setInterval(() => publishDueScheduled().catch(console.error), 60e3);

app.listen(config.port, () => {
  console.log(`API en ${config.baseUrl}  ·  MCP en ${config.baseUrl}/mcp  ·  puerto ${config.port}`);
});

// Conexión a MongoDB sin bloquear el arranque (si falla, /api/health lo dice y reintenta)
mongoose.set('bufferTimeoutMS', 15000);
const connectDb = () => mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 10000 })
  .then(() => console.log('MongoDB conectado'))
  .catch((e) => { console.error('Error conectando a MongoDB:', e.message); setTimeout(connectDb, 15000); });
connectDb();

process.on('unhandledRejection', (e) => console.error('unhandledRejection', e));
