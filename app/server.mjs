import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const root = new URL('.', import.meta.url).pathname;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const port = Number(process.env.PORT ?? 4174);
const { DEMO_PASSWORD, DEMO_SESSION, DEMO_API_TOKEN, DEMO_API_KEY } = process.env;

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};
const readBody = async (req) => {
  let data = '';
  for await (const chunk of req) data += chunk;
  return JSON.parse(data || '{}');
};

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'POST' && url.pathname === '/api/login') {
    const { email, password } = await readBody(req);
    if (password !== DEMO_PASSWORD) return json(res, 401, { error: 'wrong email or password' });
    return json(res, 200, { email, accessToken: DEMO_API_TOKEN }, {
      'set-cookie': `session=${DEMO_SESSION}; HttpOnly; Path=/; SameSite=Lax`,
    });
  }
  if (url.pathname === '/api/me') {
    const cookieOk = (req.headers.cookie ?? '').includes(`session=${DEMO_SESSION}`);
    const tokenOk = req.headers.authorization === `Bearer ${DEMO_API_TOKEN}`;
    if (!cookieOk || !tokenOk) return json(res, 401, { error: 'not signed in' });
    return json(res, 200, { name: 'Demo User', plan: 'Team', apiKey: DEMO_API_KEY });
  }
  const path = normalize(url.pathname).replace(/^\/+/, '') || 'index.html';
  try {
    const body = await readFile(join(root, path));
    res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
}).listen(port, () => console.log(`app on http://localhost:${port}`));
