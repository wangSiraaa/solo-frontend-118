// 端侧持久化层：未送达变更写入 localStorage（断网、刷新、关窗都不丢），
// 两扇窗共享同一仓键，任意一窗都能接棒继续投递。

export function outboxKey(reportId) {
  return `epi:outbox:${reportId}`;
}

export function loadOutbox(storage, reportId) {
  try {
    const raw = storage.getItem(outboxKey(reportId));
    return raw ? JSON.parse(raw) : [];
  } catch {
    return []; // 残损数据不阻断巡诊填报
  }
}

export function saveOutbox(storage, reportId, ops) {
  if (ops.length === 0) storage.removeItem(outboxKey(reportId));
  else storage.setItem(outboxKey(reportId), JSON.stringify(ops));
}

/** 追加本地操作并向其他窗广播，始终先落盘再返回。 */
export function appendOp(env, reportId, op) {
  const ops = loadOutbox(env.storage, reportId);
  ops.push(op);
  saveOutbox(env.storage, reportId, ops);
  env.channel.postMessage({ kind: 'outbox-appended', reportId, opId: op.id });
  return ops;
}

/** 投递成功后按防重印记剔除已确认操作；合流落幕时队列归零。 */
export function removeConfirmed(env, reportId, opIds) {
  const confirmed = new Set(opIds);
  const remaining = loadOutbox(env.storage, reportId).filter((op) => !confirmed.has(op.id));
  saveOutbox(env.storage, reportId, remaining);
  env.channel.postMessage({ kind: 'outbox-confirmed', reportId, opIds: [...confirmed] });
  return remaining;
}
