// 疫苗调配服务：承接定稿疫报，独立查验旗县防疫放行总闸与冷链保底存量。
// 同一疫情改版后据新版另签新单；旧单一经签发即终身只读封存，快照迟读一律拒发。
import { reduceOps } from '../shared/protocol.js';
import { STOCK_FLOOR } from './data.js';

function findPasture(world, pastureId) {
  return world.pastures.find((p) => p.id === pastureId);
}

/**
 * 依据疫报的某一版次签发调配单。
 * @param expectedVersion 调用方持有的快照版次；与当前定稿版次不一致即判过期迟读（409）。
 */
export function issueAllocation(world, reportId, payload) {
  const report = world.reports.get(reportId);
  if (!report) throw Object.assign(new Error('疫报不存在，无法调配'), { status: 404 });

  const expectedVersion = Number.parseInt(payload.expectedVersion, 10);
  if (Number.isInteger(expectedVersion) === false) {
    throw Object.assign(new Error('缺少 expectedVersion 版次声明'), { status: 400 });
  }
  // 过期快照迟读检验：改版后拿旧版来签，一律拒绝，旧单保持只读封存。
  if (expectedVersion !== report.version) {
    throw Object.assign(
      new Error(`快照版次 ${expectedVersion} 已过期，当前定稿版次 ${report.version}`),
      { status: 409, code: 'STALE_SNAPSHOT', currentVersion: report.version },
    );
  }

  const pasture = findPasture(world, report.pastureId);
  if (!pasture) throw Object.assign(new Error('疫报未绑定草场编号'), { status: 400 });
  const banner = world.banners.find((b) => b.code === pasture.bannerCode);

  // 战线一：旗县防疫放行总闸，闭合即刻拒发。
  if (!banner.gateOpen) {
    throw Object.assign(new Error(`${banner.name}防疫总闸闭合，调配拒发`), {
      status: 403,
      code: 'GATE_CLOSED',
    });
  }

  const combos = payload.vaccines;
  if (!Array.isArray(combos) || combos.length === 0) {
    throw Object.assign(new Error('苗剂组合不能为空'), { status: 400 });
  }

  // 战线二：冷链保底存量，任一苗剂告急即整单拒发（不做部分出库）。
  const shortages = combos
    .filter((c) => {
      const qty = world.stock[banner.code]?.[c.code];
      const need = Number(c.doses) || 0;
      return qty === undefined || qty - need < STOCK_FLOOR[c.code];
    })
    .map((c) => c.code);
  if (shortages.length > 0) {
    throw Object.assign(
      new Error(`${banner.name}冷链存量告急（触保底）：${shortages.join(', ')}`),
      { status: 409, code: 'STOCK_LOW', shortages },
    );
  }

  // 两关皆过：扣减保底线上的存量并签单，快照封存当时版次与苗库数量。
  const issued = combos.map((c) => {
    world.stock[banner.code][c.code] -= Number(c.doses);
    return {
      code: c.code,
      doses: Number(c.doses),
      remaining: world.stock[banner.code][c.code],
    };
  });

  const order = {
    id: `A${String(world.allocations.length + 1).padStart(4, '0')}`,
    reportId,
    pastureId: pasture.id,
    bannerCode: banner.code,
    version: report.version, // 封存签发瞬间的定稿版次
    vaccines: issued,
    stateSnapshot: reduceOps(report.ops), // 封存签发瞬间的定稿终态（现算，不持可变引用）
    issuedAt: new Date().toISOString(),
    sealed: true, // 终身只读：无任何后续改写入口
  };
  world.allocations.push(order);
  report.allocations.push(order);
  return order;
}

export function listAllocations(world, reportId) {
  const report = world.reports.get(reportId);
  return report ? report.allocations.map((a) => ({ ...a })) : null;
}
