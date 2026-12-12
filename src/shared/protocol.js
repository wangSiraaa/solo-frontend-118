// 疫报操作协议与因果归约：端侧与服务端共用同一份口径，避免两边收敛结果漂移。
// 一笔疫报的全部修订被建模为只增不改的操作流（op log），每个操作携带 Lamport 时戳。

// 左窗（草场经纬 / 疑似疫种 / 发病头数）与右窗（疫苗批号 / 保温箱码 / 消杀用药）的全部字段
export const FIELDS = Object.freeze([
  'longitude',
  'latitude',
  'disease',
  'headCount',
  'vaccineBatch',
  'coolerCode',
  'disinfection',
]);

/**
 * 操作的全序比较：先按 Lamport 时戳，再按操作 id 兜底决胜。
 * 任意两端对同一操作流都能得到唯一且一致的先后次序。
 */
export function compareOps(a, b) {
  if (a.lamport !== b.lamport) return a.lamport - b.lamport;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/** 按全序折叠操作流，得到疫报终态；同字段后序覆盖前序。 */
export function reduceOps(ops) {
  const state = {};
  for (const op of [...ops].sort(compareOps)) {
    if (op.type === 'set') state[op.field] = op.value;
  }
  return state;
}

/** 生成下一个 Lamport 时戳：先观察端侧共享积压队列里的最大时戳，再严格 +1。 */
export function nextLamport(storage, reportId) {
  const clockKey = `epi:clock:${reportId}`;
  const outboxKey = `epi:outbox:${reportId}`;
  let outMax = 0;
  try {
    const queued = JSON.parse(storage.getItem(outboxKey) || '[]');
    for (const op of queued) if (op.lamport > outMax) outMax = op.lamport;
  } catch {
    /* 残损队列按空队列处理 */
  }
  const local = Number.parseInt(storage.getItem(clockKey) || '0', 10) || 0;
  const next = Math.max(local, outMax) + 1;
  storage.setItem(clockKey, String(next));
  return next;
}
