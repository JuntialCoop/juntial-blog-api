# juntial-blog-api

Backend del blog de juntial.es: Express + MongoDB.

- **API pública** para el front (artículos, categorías, etiquetas, autores, likes, guardados, comentarios, newsletter).
- **Login con Google** para los lectores. La sesión dura hasta que el usuario sale (cookie `rolling` de 1 año guardada en Mongo).
- **API admin** con todos los permisos sobre todos los registros.
- **Servidor MCP** (`/mcp`) con las mismas funciones del admin para Claude, protegido con OAuth: al conectar, Claude abre una pantalla donde se escribe la `MCP_ACCESS_KEY` del `.env`.

## Arranque

```bash
cp .env.example .env   # rellena los valores
npm install
npm start              # o npm run dev
```

Node 18.18+ y MongoDB 6+ (Atlas sirve). Detrás de un proxy HTTPS (Hostinger, Nginx, Vercel no: necesita proceso persistente).

## Artículo: contenido

`blocks` es una lista ordenada `{type, data}`:

| type | data |
|---|---|
| paragraph | `{html}` |
| heading | `{text, level: 2\|3\|4}` |
| quote | `{text, cite}` |
| list | `{items: [], ordered}` |
| code | `{code, language}` |
| image | `{url, alt, caption}` |
| gallery | `{images: [{url, alt, caption}]}` |
| video | `{url, caption, poster}`: YouTube, Vimeo o mp4. El backend añade `provider`, `videoId` y `embedUrl` |
| audio | `{url, caption}` |
| embed | `{url, html, caption}` |
| file | `{url, name}` |
| cta | `{text, buttonText, buttonUrl}` |
| callout | `{text, tone: info\|warning\|success}` |
| divider | `{}` |
| table | `{rows: [[...]], header}` |

Además: `coverImage`, `coverVideo`, `contentHtml` (si prefieres un editor HTML), `tags`, `featured`, `status` (draft/scheduled/published/archived), `publishedAt` (los programados se publican solos), `settings` (allowLikes, allowComments, moderateComments), `seo`, y los contadores `likesCount`, `commentsCount`, `views`, `readingMinutes` (los calcula el sistema).

## API pública (`/api`) — el front usa `credentials: 'include'`

| Método | Ruta | |
|---|---|---|
| GET | `/posts?q&category&tag&author&featured&sort=recent\|popular\|liked&page&limit` | Listado |
| GET | `/posts/:slug` | Artículo (+1 visita) y `me: {liked, saved}` si hay sesión |
| GET | `/posts/:slug/related` | 3 relacionados |
| GET | `/categories`, `/tags`, `/authors/:slug` | |
| POST | `/posts/:slug/like` | Alterna like (login) |
| POST | `/posts/:slug/bookmark` · GET `/me/bookmarks` | Guardados (login) |
| GET | `/posts/:slug/comments` | Comentarios aprobados (+ los míos pendientes) |
| POST | `/posts/:slug/comments` `{text, parent?}` | Comentar (login). Queda `pending` si el artículo modera |
| PATCH/DELETE | `/comments/:id` | Editar/borrar el propio |
| POST | `/comments/:id/like`, `/comments/:id/report` | |
| POST | `/subscribe` `{email}` · `/unsubscribe` | Newsletter |
| POST | `/auth/google` `{credential}` | Login con el ID token de Google Identity Services |
| GET | `/auth/me` · POST `/auth/logout` | |

## API admin (`/api/admin`)

1. `POST /api/admin/login {password}` → `{token}`.
2. Envía `Authorization: Bearer <token>` (o `x-api-key: ADMIN_API_KEY`).

Recursos: `articles, authors, categories, comments, users, subscribers, media`

- `GET /:resource?q&page&limit&<filtro>` · `GET /:resource/:id` (artículos, autores y categorías también por slug)
- `POST /:resource` · `PATCH /:resource/:id` · `DELETE /:resource/:id`
- Artículos: `POST /articles/:id/publish {publishAt?}`, `/unpublish`, `/duplicate`
- Comentarios: `/comments/:id/approve|spam|reject`, `/comments/:id/reply {text}`, `POST /comments/bulk {ids, action}`
- Usuarios: `/users/:id/ban`, `/unban`
- `POST /media/upload` (multipart, campo `files`, hasta 20): imágenes, vídeo, audio, PDF
- `GET /stats` · `GET /schema`

Borrar un artículo borra también sus comentarios, likes y guardados. Borrar un comentario borra sus respuestas. Borrar un usuario borra su actividad.

## MCP para Claude

URL del conector: `https://api.juntial.es/mcp`

En Claude: Ajustes → Conectores → Añadir conector personalizado → pega la URL. Claude se registra solo, abre la pantalla "juntial.blog · Admin", escribes la `MCP_ACCESS_KEY` y queda conectado. El token dura `MCP_TOKEN_TTL_DAYS` y se renueva solo. Si cambias la clave del `.env`, las conexiones ya autorizadas siguen activas hasta que caduquen; para cortarlas al momento, vacía la colección `oauthtokens`.

46 herramientas: `blog_schema`, `blog_stats`, y para cada recurso `_list/_get/_create/_update/_delete`, más `articles_publish/unpublish/duplicate`, `comments_approve/spam/reject/reply/bulk`, `users_ban/unban`.

## Google login en el front

```html
<script src="https://accounts.google.com/gsi/client" async></script>
```
```js
google.accounts.id.initialize({ client_id: GOOGLE_CLIENT_ID, callback: async ({ credential }) => {
  await fetch(API + '/api/auth/google', { method: 'POST', credentials: 'include',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential }) });
}});
```
En Google Cloud, añade `https://juntial.es` a "Orígenes de JavaScript autorizados".
