// 实测基座：在 Node 里复现双窗浏览器环境（共享 localStorage + BroadcastChannel），
// 并对真实 HTTP 服务发起请求；每扇窗可独立断网/复网，断网请求被扣留、操作留在积压队列。
import { createServer } from 'node:http';
import { buildWorld } from '../../src/server/data.js';
import { createHandler } from '../../src/server/http.js';

export class MemStorage {
  constructor() {
    this.map = new Map();
  }
  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }
  setItem(key, value) {
    this.map.set(key, String(value));
  }
  removeItem(key) {
    this.map.delete(key);
  }
}

// BroadcastChannel 的进程内替身：同名频道互通，close 后不再收信，投递走异步宏任务。
const channelRegistry = new Map();
export class LocalChannel {
  constructor(name) {
    this.name = name;
    this.closed = false;
    this.listeners = new Set();
    if (!channelRegistry.has(name)) channelRegistry.set(name, new Set());
    channelRegistry.get(name).add(this);
  }
  postMessage(msg) {
    for (const peer of channelRegistry.get(this.name) || []) {
      if (peer === this || peer.closed) continue;
      const target = peer;
      setImmediate(() => {
        if (!target.closed) for (const fn of target.listeners) fn(msg);
      });
    }
  }
  onMessage(fn) {
    this.listeners.add(fn);
  }
  close() {
    this.closed = true;
    this.listeners.clear();
    channelRegistry.get(this.name)?.delete(this);
  }
}

// 可断网的 API：bind 到某扇窗后，该窗离线时 postOps 直接抛错（请求根本没出端）。
export class TestApi {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cache = new Map();
  }
  bind(tab) {
    return {
      postOps: async (reportId, ops) => {
        if (!tab.online) throw Object.assign(new Error('断网：请求扣留端侧'), { code: 'OFFLINE' });
        const snap = await this.postOps(reportId, ops);
        return snap;
      },
    };
  }
  async postOps(reportId, ops, pastureId) {
    const res = await fetch(`${this.baseUrl}/api/reports/${reportId}/ops`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ops, pastureId }),
    });
    if (!res.ok) throw new Error(`补报失败 ${res.status}`);
    const snap = await res.json();
    this.cache.set(reportId, snap);
    return snap;
  }
  async getReport(reportId) {
    const res = await fetch(`${this.baseUrl}/api/reports/${reportId}`);
    if (!res.ok) return null;
    const snap = await res.json();
    this.cache.set(reportId, snap);
    return snap;
  }
  getCachedSnapshot(reportId) {
    return this.cache.get(reportId) || null;
  }
  async postLegacy(reportId, fields, pastureId) {
    const res = await fetch(`${this.baseUrl}/api/legacy/reports/${reportId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fields, pastureId }),
    });
    return res.json();
  }
  async allocate(reportId, payload) {
    const res = await fetch(`${this.baseUrl}/api/reports/${reportId}/allocations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return { status: res.status, body: await res.json() };
  }
  async allocations(reportId) {
    const res = await fetch(`${this.baseUrl}/api/reports/${reportId}/allocations`);
    return res.json();
  }
  async vaccines() {
    const res = await fetch(`${this.baseUrl}/api/vaccines`);
    return res.json();
  }
  async briefing() {
    const res = await fetch(`${this.baseUrl}/api/briefing`);
    return res.json();
  }
}

export async function startTestServer() {
  const world = buildWorld();
  const server = createServer(createHandler(world));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    world,
    baseUrl,
    api: new TestApi(baseUrl),
    shutdown: () => new Promise((resolve) => server.close(resolve)),
  };
}

// 双窗环境工厂：两窗共用同一 localStorage 仓，各自持有独立频道与在线状态。
export function dualWindowFactory(storage, channelName = 'grassland-vet-test') {
  return (tabId) => ({
    tabId,
    storage,
    channel: new LocalChannel(channelName),
  });
}
