// 双窗会话编排：填报、断网持久化、复网合流、终态校对，全部跑在可注入的浏览器环境上，
// 真实浏览器与 Node 实测共用这一份逻辑（无 DOM 依赖）。
import { nextLamport, reduceOps } from '../../shared/protocol.js';
import { appendOp, loadOutbox } from './storage.js';
import { flushLeader } from './strategy-leader.js';
import { flushRace } from './strategy-race.js';

const STRATEGIES = { leader: flushLeader, race: flushRace };

let tabSeq = 0;

/** 打开一扇窗（页签）：自动接管共享仓内的既有积压与跨窗广播。 */
export function openTab(session, name) {
  tabSeq += 1;
  const env = session.envFactory(`tab-${tabSeq}`);
  const tab = {
    id: env.tabId,
    name: name || env.tabId,
    env,
    online: true,
    lastSnap: null,
    closed: false,
  };
  // 本窗亲自投递成功时直接回填快照（频道不回投发信者自身）
  env.onSnapshot = (snap) => {
    if (!tab.closed) tab.lastSnap = snap;
  };
  // 他窗确认/投递时同步本窗画面
  env.channel.onMessage((msg) => {
    if (tab.closed || msg.reportId !== session.reportId) return;
    if (msg.kind === 'server-snapshot') tab.lastSnap = msg.snap;
  });
  session.tabs.push(tab);
  return tab;
}

/** 关窗：模拟页签被关停；共享仓里的未送达变更仍由另一窗牢靠持有。 */
export function closeTab(session, tab) {
  tab.closed = true;
  tab.env.channel.close();
  session.tabs = session.tabs.filter((t) => t !== tab);
}

/** 重载：页面内存清空但 localStorage 与跨窗仓保留，重新开窗即恢复待发队列。 */
export function reloadTab(session, tab) {
  const name = tab.name;
  closeTab(session, tab);
  return openTab(session, name);
}

export function setOnline(tab, online) {
  tab.online = online;
}

/** 填报一步：生成带因果时戳的操作，先落共享仓（断网也牢靠），在线且无积压时才直投。 */
export function edit(session, tab, field, value) {
  const { reportId, storage } = session;
  const lamport = nextLamport(storage, reportId);
  const op = {
    id: `${reportId}:${lamport}:${tab.id}`,
    reportId,
    type: 'set',
    field,
    value,
    lamport,
    origin: tab.id,
  };
  appendOp(tab.env, reportId, op);
  return op;
}

/** 本窗视角的当前画面：服务端定稿快照叠加本地未送达操作。 */
export function viewOf(session, tab) {
  const queued = loadOutbox(session.storage, session.reportId);
  const base = tab.lastSnap?.state || {};
  return { ...base, ...reduceOps(queued) };
}

/** 共享仓视角：任意窗重载后都能从同一份待发队列恢复画面。 */
export function viewFromStorage(session) {
  return reduceOps(loadOutbox(session.storage, session.reportId));
}

export function pendingCount(session) {
  return loadOutbox(session.storage, session.reportId).length;
}

/**
 * 复网合流：按所选策略（leader 独主串行 / race 竞态直投）发起补报。
 * 断网窗的请求会在网络层被扣留，恢复后才真正到达服务端。
 */
export async function reconnectAndFlush(session, strategy = 'race') {
  const flush = STRATEGIES[strategy];
  if (!flush) throw new Error(`未知合流策略：${strategy}`);
  for (const tab of session.tabs) tab.online = true;
  const results = await Promise.allSettled(
    session.tabs.map((tab) => flush(tab.env, session.reportId, session.apiFor(tab))),
  );
  const failure = results.find((r) => r.status === 'rejected');
  if (failure) throw failure.reason;
  return results.map((r) => r.value);
}

/** 合流落幕校对：两窗终态画面、入库终态与待发队列归零三项必须分毫不差。 */
export function assertConverged(session, t) {
  const serverSnap = session.api.getCachedSnapshot(session.reportId);
  const views = session.tabs.map((tab) => JSON.stringify(viewOf(session, tab)));
  t.equal(new Set(views).size, 1, '两扇窗终态画面必须一致');
  t.equal(
    JSON.stringify(viewOf(session, session.tabs[0])),
    JSON.stringify(serverSnap.state),
    '窗内画面与入库内容分毫不差',
  );
  t.equal(pendingCount(session), 0, '合流落幕时端侧积压队列必须归零');
}

/** 组装一套双窗协作会话；envFactory 由浏览器实测或 Node 模拟环境注入。 */
export function createSession({ reportId, api, envFactory, storage }) {
  const session = {
    reportId,
    api,
    envFactory,
    storage,
    tabs: [],
    // 每扇窗可绑定独立的网络网关；缺省回落到会话级 api（浏览器 fetch 走全局联网态）
    apiFor: (tab) => (typeof api.bind === 'function' ? api.bind(tab) : api),
  };
  return session;
}
