// Servidor HTTP de Peritus: Next.js + WebSocket en /ws para ver los documentos en tiempo real. Reemplaza `next start`.
//   Producción:  npm run build && npm start -- -p 3002
const { createServer } = require('node:http');
const { parse } = require('node:url');
const crypto = require('node:crypto');
const next = require('next');
const { loadEnvConfig } = require('@next/env');
const { WebSocketServer } = require('ws');
const { Pool } = require('pg');
const { escucharCambios } = require('./realtime-documentos');

const dev = process.env.NODE_ENV !== 'production';
loadEnvConfig(__dirname, dev);

/** Mismas opciones que `next start`: -p/--port y -H/--hostname. */
function opcion(corta, larga) {
  const i = process.argv.findIndex((a) => a === corta || a === larga);
  return i === -1 ? undefined : process.argv[i + 1];
}
const port = Number(opcion('-p', '--port') || process.env.PORT || 3000);
const hostname = opcion('-H', '--hostname');
const JWT_SECRET = process.env.JWT_SECRET || '';

function cookie(cabecera, nombre) {
  for (const parte of (cabecera || '').split(';')) {
    const i = parte.indexOf('=');
    if (i !== -1 && parte.slice(0, i).trim() === nombre) return decodeURIComponent(parte.slice(i + 1).trim());
  }
  return null;
}

/** Sesión firmada (HS256) y vigente, igual que la que comprueba la aplicación. */
function sesion(token) {
  try {
    const [h, p, firma] = token.split('.');
    if (!JWT_SECRET || JSON.parse(Buffer.from(h, 'base64url').toString()).alg !== 'HS256') return null;
    const esperada = Buffer.from(crypto.createHmac('sha256', JWT_SECRET).update(`${h}.${p}`).digest('base64url'));
    const recibida = Buffer.from(firma);
    if (esperada.length !== recibida.length || !crypto.timingSafeEqual(esperada, recibida)) return null;
    const datos = JSON.parse(Buffer.from(p, 'base64url').toString());
    return datos.exp && Date.now() / 1000 >= datos.exp ? null : datos;
  } catch {
    return null;
  }
}

const app = next({ dev, port, ...(hostname ? { hostname } : {}) });
const handle = app.getRequestHandler();

app.prepare().then(() => {
  const upgradeNext = app.getUpgradeHandler();
  const server = createServer((req, res) => handle(req, res, parse(req.url, true)));
  const conexiones = new Set();
  const enviar = (ws, data) => {
    try {
      if (ws.readyState === 1) ws.send(JSON.stringify({ channel: 'documentos', event: 'documentos', data }));
    } catch {}
  };

  // La base se comparte con CNP: cada perito recibe solo los avisos de los casos que tiene asignados.
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, idleTimeoutMillis: 30_000 });
  pool.on('error', (err) => console.error('[tiempo real]', err.message));
  escucharCambios({
    connectionString: process.env.DATABASE_URL,
    canal: 'cnp_documentos',
    alCambiar: async (c) => {
      if (!c.caso || conexiones.size === 0) return;
      const r = await pool.query(
        'SELECT r.id FROM cases c JOIN registro_peritus r ON r.user_id = c.assigned_expert_id WHERE c.id = $1',
        [c.caso],
      );
      const peritos = new Set(r.rows.map((x) => x.id));
      for (const ws of conexiones) if (peritos.has(ws.usuario)) enviar(ws, { caseId: c.caso });
    },
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  server.on('upgrade', (req, socket, head) => {
    if (parse(req.url || '').pathname !== '/ws') return upgradeNext(req, socket, head);
    const datos = sesion(cookie(req.headers.cookie, 'crm-token') || '');
    if (!datos || datos.role !== 'cliente') {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.usuario = datos.sub;
      ws.vence = datos.exp ? datos.exp * 1000 : Infinity;
      ws.vivo = true;
      conexiones.add(ws);
      ws.on('pong', () => { ws.vivo = true; });
      ws.on('close', () => conexiones.delete(ws));
      ws.on('error', () => conexiones.delete(ws));
    });
  });

  // Descarta conexiones muertas o con la sesión vencida.
  setInterval(() => {
    for (const ws of conexiones) {
      if (!ws.vivo || Date.now() >= ws.vence) {
        ws.terminate();
        conexiones.delete(ws);
        continue;
      }
      ws.vivo = false;
      try { ws.ping(); } catch {}
    }
  }, 30_000).unref();

  server.listen(port, hostname, () => console.log(`> Listo en el puerto ${port} — WebSocket en /ws`));
});
