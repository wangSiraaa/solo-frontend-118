// 竞态直投合流法：双窗复网即刻并发上送，不选主、无迟滞，首条入账最快。
// 服务端凭共用防重印记（op.id）去重、按 Lamport 全序归并，双发请求只落一单。
import { loadOutbox, removeConfirmed } from './storage.js';

/**
 * 两窗各自抓取当前积压并并发直投；重叠批次由后端去重吞掉。
 * 收到响应后只剔除服务端已确认的操作，残留者下一轮继续，终局队列归零。
 */
export async function flushRace(env, reportId, api) {
  const batch = loadOutbox(env.storage, reportId);
  if (batch.length === 0) return null;
  const snap = await api.postOps(reportId, batch);
  removeConfirmed(
    env,
    reportId,
    batch.map((op) => op.id),
  );
  env.onSnapshot?.(snap);
  env.channel.postMessage({ kind: 'server-snapshot', reportId, snap });

  // 并发窗口期内可能有新操作落盘，或同批确认被另一窗抢先处理；有界兜转直至共享队列归零
  let latest = snap;
  let guard = 0;
  while (loadOutbox(env.storage, reportId).length > 0) {
    guard += 1;
    if (guard > 200) throw new Error('竞态出队轮次异常');
    const rest = loadOutbox(env.storage, reportId);
    latest = await api.postOps(reportId, rest);
    removeConfirmed(
      env,
      reportId,
      rest.map((op) => op.id),
    );
    env.onSnapshot?.(latest);
    env.channel.postMessage({ kind: 'server-snapshot', reportId, snap: latest });
  }
  return latest;
}
