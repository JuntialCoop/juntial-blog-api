// Servidor MCP (Streamable HTTP, sin estado) con TODAS las funciones del admin.
import { Router } from 'express';
import express from 'express';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import * as svc from '../services/admin.js';
import { requireMcpAuth } from './oauth.js';

const ok = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const wrap = (fn) => async (args) => {
  try { return ok(await fn(args || {})); }
  catch (e) { return { isError: true, content: [{ type: 'text', text: `Error: ${e.message}` }] }; }
};

const listShape = {
  q: z.string().optional().describe('Texto a buscar'),
  page: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  filters: z.record(z.any()).optional().describe('Filtros por campo (ver blog_schema), p. ej. {"status":"pending"}')
};
const dataShape = z.record(z.any());

export function buildServer() {
  const s = new McpServer({ name: 'juntial-blog-admin', version: '1.0.0' });
  const tool = (name, description, inputSchema, fn) => s.registerTool(name, { description, inputSchema }, wrap(fn));

  tool('blog_schema', 'Describe los recursos del blog, sus campos, filtros y los tipos de bloque del artículo. Úsalo antes de crear o editar.', {}, () => svc.schemaInfo());
  tool('blog_stats', 'Estadísticas: artículos por estado, visitas, likes, comentarios pendientes, usuarios, suscriptores y top artículos.', {}, () => svc.stats());

  // CRUD genérico para cada recurso
  const labels = {
    articles: 'artículos', authors: 'autores', categories: 'categorías', comments: 'comentarios',
    users: 'usuarios (lectores con Google)', subscribers: 'suscriptores', media: 'archivos multimedia'
  };
  for (const [res, label] of Object.entries(labels)) {
    const fields = svc.RESOURCES[res].fields;
    tool(`${res}_list`, `Lista ${label}. Filtros: ${(svc.RESOURCES[res].filters || []).join(', ') || 'ninguno'}.`, listShape,
      ({ filters, ...a }) => svc.list(res, { ...a, ...(filters || {}) }));
    tool(`${res}_get`, `Obtiene uno de los ${label} por id${['articles', 'authors', 'categories'].includes(res) ? ' o slug' : ''}.`,
      { id: z.string() }, ({ id }) => svc.get(res, id));
    if (res !== 'users') {
      tool(`${res}_create`, `Crea ${label}. Campos: ${fields}`, { data: dataShape }, ({ data }) => svc.create(res, data));
    }
    tool(`${res}_update`, `Edita ${label} (solo los campos enviados). Campos: ${fields}`, { id: z.string(), data: dataShape },
      ({ id, data }) => svc.update(res, id, data));
    tool(`${res}_delete`, `Elimina ${label} por id${res === 'articles' ? ' (borra también sus comentarios y likes)' : ''}${res === 'comments' ? ' (borra también sus respuestas)' : ''}.`,
      { id: z.string() }, ({ id }) => svc.remove(res, id));
  }

  // Acciones específicas
  tool('articles_publish', 'Publica un artículo ahora o lo programa si publishAt es futura (ISO 8601).',
    { id: z.string(), publishAt: z.string().optional() }, ({ id, publishAt }) => svc.publishArticle(id, publishAt));
  tool('articles_unpublish', 'Pasa un artículo a borrador.', { id: z.string() }, ({ id }) => svc.unpublishArticle(id));
  tool('articles_duplicate', 'Duplica un artículo como borrador.', { id: z.string() }, ({ id }) => svc.duplicateArticle(id));
  tool('comments_approve', 'Aprueba un comentario.', { id: z.string() }, ({ id }) => svc.setCommentStatus(id, 'approved'));
  tool('comments_spam', 'Marca un comentario como spam.', { id: z.string() }, ({ id }) => svc.setCommentStatus(id, 'spam'));
  tool('comments_reject', 'Rechaza un comentario.', { id: z.string() }, ({ id }) => svc.setCommentStatus(id, 'rejected'));
  tool('comments_reply', 'Responde a un comentario como el equipo (queda aprobado).',
    { id: z.string(), text: z.string().min(1), authorName: z.string().optional() },
    ({ id, text, authorName }) => svc.replyComment(id, text, authorName));
  tool('comments_bulk', 'Acción en lote sobre comentarios: approved | spam | rejected | pending | delete.',
    { ids: z.array(z.string()).min(1), action: z.enum(['approved', 'spam', 'rejected', 'pending', 'delete']) },
    ({ ids, action }) => svc.bulkComments(ids, action));
  tool('users_ban', 'Bloquea a un usuario (no podrá comentar ni dar like).', { id: z.string() }, ({ id }) => svc.update('users', id, { banned: true }));
  tool('users_unban', 'Desbloquea a un usuario.', { id: z.string() }, ({ id }) => svc.update('users', id, { banned: false }));

  return s;
}

export const router = Router();

router.post('/mcp', requireMcpAuth, express.json({ limit: '10mb' }), async (req, res) => {
  const server = buildServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close(); server.close(); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    console.error('MCP error', e);
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Error interno' }, id: null });
  }
});

const notAllowed = (_req, res) => res.status(405).set('Allow', 'POST')
  .json({ jsonrpc: '2.0', error: { code: -32000, message: 'Método no permitido' }, id: null });
router.get('/mcp', requireMcpAuth, notAllowed);
router.delete('/mcp', requireMcpAuth, notAllowed);
