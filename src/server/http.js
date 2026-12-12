// HTTP 路由：疫报操作流合流、疫苗调配、首屏简报，以及旧版无协同接口（仅用于复演双单与陈稿反盖）。
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { briefing, VACCINE_CATALOG, STOCK_FLOOR } from './data.js';
import { getReport, ingestOps } from './epidemic-store.js';
import { issueAllocation, listAllocations } from './allocation.js';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const CLIENT_DIR = join(ROOT, 'src', 'client');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_048_576) throw Object.assign(new Error('请求体过大'), { status: 413 });
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function send(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(body);
}

function serveStatic(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const filePath = normalize(join(CLIENT_DIR, rel));
  if (!filePath.startsWith(CLIENT_DIR)) {
    res.writeHead(403);
    return res.end('forbidden');
  }
  readFile(filePath)
    .then((buf) => {
      res.writeHead(200, { 'content-type': MIME[extname(filePath)] || 'application/octet-stream' });
      res.end(buf);
    })
    .catch(() => {
      res.writeHead(404);
      res.end('not found');
    });
}

/** 旧版接口：整稿覆盖、无防重印记、无版本控制——专门复演双单入库与陈稿反盖。 */
function legacyRouter(world, req, res, body) {
  if (req.method === 'POST' && /^\/api\/legacy\/reports\/[^/]+$/.test(req.url)) {
    const id = req.url.split('/').pop();
    const existing = world.reports.get(id);
    if (!existing) {
      // 两窗齐发各投各的整稿，服务端不做协同 → 记下两份重影工单
      const ghostA = ingestOps(world, id, [], body.pastureId);
      const ghostB = ingestOps(world, `${id}-ghost`, [], body.pastureId);
      return send(res, 200, { copies: [ghostA.id, ghostB.id], note: '旧版无防重：双单已入库' });
    }
    // 后到整稿直接覆盖既有终态 → 右窗后补的药械清单反遭左窗陈稿顶掉
    existing.ops = [];
    existing.seenOpIds = new Set();
    const stamp = existing.version + 1;
    for (const [field, value] of Object.entries(body.fields || {})) {
      existing.ops.push({
        id: `legacy-${id}-${field}-${stamp}`,
        reportId: id,
        type: 'set',
        field,
        value,
        lamport: stamp,
      });
      existing.seenOpIds.add(existing.ops[existing.ops.length - 1].id);
    }
    existing.version = stamp;
    return send(res, 200, getReport(world, id));
  }
  send(res, 404, { error: 'not found' });
}

export function createHandler(world) {
  return function handler(req, res) {
    const url = new URL(req.url, 'http://local');
    const { pathname } = url;

    if (pathname.startsWith('/api/legacy/')) {
      return readBody(req)
        .then((body) => legacyRouter(world, req, res, body))
        .catch((err) => send(res, err.status || 500, { error: err.message }));
    }

    if (req.method === 'GET' && pathname === '/api/briefing') {
      return send(res, 200, { date: new Date().toISOString().slice(0, 10), items: briefing(world) });
    }
    if (req.method === 'GET' && pathname === '/api/vaccines') {
      return send(res, 200, { catalog: VACCINE_CATALOG, floors: STOCK_FLOOR, stock: world.stock });
    }

    const opsMatch = pathname.match(/^\/api\/reports\/([^/]+)\/ops$/);
    if (req.method === 'POST' && opsMatch) {
      return readBody(req)
        .then((body) => send(res, 200, ingestOps(world, opsMatch[1], body.ops || [], body.pastureId)))
        .catch((err) => send(res, err.status || 500, { error: err.message }));
    }
    const reportMatch = pathname.match(/^\/api\/reports\/([^/]+)$/);
    if (req.method === 'GET' && reportMatch) {
      const report = getReport(world, reportMatch[1]);
      return report ? send(res, 200, report) : send(res, 404, { error: '疫报不存在' });
    }

    const allocMatch = pathname.match(/^\/api\/reports\/([^/]+)\/allocations$/);
    if (req.method === 'POST' && allocMatch) {
      return readBody(req)
        .then((body) => send(res, 201, issueAllocation(world, allocMatch[1], body)))
        .catch((err) =>
          send(res, err.status || 500, {
            error: err.message,
            code: err.code,
            currentVersion: err.currentVersion,
            shortages: err.shortages,
          }),
        );
    }
    if (req.method === 'GET' && allocMatch) {
      const orders = listAllocations(world, allocMatch[1]);
      return orders ? send(res, 200, orders) : send(res, 404, { error: '疫报不存在' });
    }

    if (req.method === 'GET') return serveStatic(res, pathname);
    send(res, 404, { error: 'not found' });
  };
}
