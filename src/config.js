import 'dotenv/config';

function required(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Falta la variable de entorno ${name} (mira .env.example)`);
  return v;
}

const isProd = process.env.NODE_ENV === 'production';

export const config = {
  isProd,
  port: Number(process.env.PORT || 4000),
  // URL pública del backend, sin barra final (p. ej. https://api.juntial.es)
  baseUrl: (process.env.BASE_URL || `http://localhost:${process.env.PORT || 4000}`).replace(/\/$/, ''),
  mongoUri: required('MONGODB_URI'),
  corsOrigins: (process.env.CORS_ORIGINS || 'http://localhost:3000')
    .split(',').map((s) => s.trim()).filter(Boolean),

  sessionSecret: required('SESSION_SECRET'),
  cookieDomain: process.env.COOKIE_DOMAIN || undefined, // p. ej. .juntial.es

  googleClientId: required('GOOGLE_CLIENT_ID'),

  adminPassword: required('ADMIN_PASSWORD'),
  adminApiKey: process.env.ADMIN_API_KEY || '',
  jwtSecret: required('JWT_SECRET'),
  adminTokenTtl: process.env.ADMIN_TOKEN_TTL || '7d',

  mcpAccessKey: required('MCP_ACCESS_KEY'),
  mcpTokenTtlDays: Number(process.env.MCP_TOKEN_TTL_DAYS || 30),

  uploadDir: process.env.UPLOAD_DIR || 'uploads',
  maxUploadMb: Number(process.env.MAX_UPLOAD_MB || 200)
};
