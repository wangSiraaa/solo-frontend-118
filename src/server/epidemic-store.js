// 疫报服务端仓储：以只增操作流为唯一事实源，天然幂等、天然去重。
import { compareOps, reduceOps } from '../shared/protocol.js';

function openReport(world, id, pastureId) {
  let report = world.reports.get(id);
  if (!report) {
    report = {
      id,
      pastureId: pastureId || null,
      ops: [], // 全序操作流（落库即按 Lamport+id 排序归位）
      seenOpIds: new Set(), // 共用防重印记：跨窗、跨连接的同号操作只认第一笔
      version: 0,
      createdAt: new Date().toISOString(),
      allocations: [],
    };
    world.reports.set(id, report);
  }
  return report;
}

/**
 * 接收一批复网补报操作。
 * - 防重印记 op.id 去重：两窗齐发的同一操作，后到者只确认不重复入账；
 * - 按因果全序插入，任意穿插顺序收敛到同一条操作流；
 * - 返回最新版号与终态，供两窗校对画面。
 */
export function ingestOps(world, reportId, incoming, pastureId) {
  const report = openReport(world, reportId, pastureId);
  let added = 0;
  for (const op of incoming) {
    if (!op || typeof op.id !== 'string' || Number.isInteger(op.lamport) === false) {
      throw Object.assign(new Error('操作缺少 id 或 lamport 时戳'), { status: 400 });
    }
    if (report.seenOpIds.has(op.id)) continue; // 重影操作在此被吞掉
    report.seenOpIds.add(op.id);
    report.ops.push(op);
    added += 1;
  }
  if (added > 0) {
    report.ops.sort(compareOps);
    report.version += 1;
  }
  return snapshot(report);
}

export function getReport(world, reportId) {
  const report = world.reports.get(reportId);
  return report ? snapshot(report) : null;
}

export function snapshot(report) {
  return {
    id: report.id,
    pastureId: report.pastureId,
    version: report.version,
    state: reduceOps(report.ops),
    opCount: report.ops.length,
    allocations: report.allocations.map((a) => ({ ...a })),
  };
}
