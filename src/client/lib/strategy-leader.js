// 独主串行出队法：两窗经 localStorage 选主，由单一主窗顺次送出全部变更。
// 网络交互最省、后台零争抢；主窗卡壳或关闭时，备窗等锁租约过期后接棒。
import { loadOutbox, removeConfirmed } from './storage.js';

const LOCK_PREFIX = 'epi:leader:';
const LOCK_TTL_MS = 4_000;

function lockKey(reportId) {
  return LOCK_PREFIX + reportId;
}

function readLock(storage, reportId) {
  try {
    return JSON.parse(storage.getItem(lockKey(reportId)) || 'null');
  } catch {
    return null;
  }
}

/** 尝试抢主：无锁或租约过期即可接任，返回是否成为主窗。 */
export function tryBecomeLeader(env, reportId) {
  const now = Date.now();
  const lock = readLock(env.storage, reportId);
  if (lock && lock.holder !== env.tabId && now - lock.at < LOCK_TTL_MS) return false;
  env.storage.setItem(lockKey(reportId), JSON.stringify({ holder: env.tabId, at: now }));
  return true;
}

export function renewLeadership(env, reportId) {
  env.storage.setItem(lockKey(reportId), JSON.stringify({ holder: env.tabId, at: Date.now() }));
}

export function releaseLeadership(env, reportId) {
  const lock = readLock(env.storage, reportId);
  if (lock && lock.holder === env.tabId) env.storage.removeItem(lockKey(reportId));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 主窗串行出队：一批一笔请求顺次投递，直到共享积压队列清空。
 * 非主窗原地等待，租约过期后尝试接棒，保证主窗卡壳也能收敛。
 */
export async function flushLeader(env, reportId, api) {
  let guard = 0;
  for (;;) {
    guard += 1;
    if (guard > 200) throw new Error('串行出队轮次异常，疑似主窗抖动');
    if (!tryBecomeLeader(env, reportId)) {
      if (loadOutbox(env.storage, reportId).length === 0) return null; // 主窗已清空
      await sleep(Math.min(LOCK_TTL_MS / 2, 150));
      continue;
    }
    renewLeadership(env, reportId);
    const batch = loadOutbox(env.storage, reportId);
    if (batch.length === 0) {
      releaseLeadership(env, reportId);
      return null;
    }
    // 顺次送出：每次只发一批，确认后再出队下一批
    const snap = await api.postOps(reportId, batch);
    removeConfirmed(
      env,
      reportId,
      batch.map((op) => op.id),
    );
    env.onSnapshot?.(snap);
    env.channel.postMessage({ kind: 'server-snapshot', reportId, snap });
    if (loadOutbox(env.storage, reportId).length === 0) {
      releaseLeadership(env, reportId);
      return snap;
    }
  }
}
