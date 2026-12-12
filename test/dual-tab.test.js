// 战线一 · 浏览器实测（Node 模拟双窗 + 真实 HTTP 服务）：
// 先复演旧版无协同的双单入库与陈稿反盖，再验证新版单单落地、因果收敛、队列归零与重载不丢。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MemStorage, dualWindowFactory, startTestServer } from './helpers/harness.js';
import {
  createSession,
  openTab,
  closeTab,
  reloadTab,
  setOnline,
  edit,
  reconnectAndFlush,
  viewOf,
  viewFromStorage,
  pendingCount,
  assertConverged,
} from '../src/client/lib/session.js';

let harness;
before(async () => {
  harness = await startTestServer();
});
after(async () => {
  await harness.shutdown();
});

function newSession(reportId) {
  const storage = new MemStorage();
  return createSession({
    reportId,
    api: harness.api,
    envFactory: dualWindowFactory(storage),
    storage,
  });
}

describe('旧版无协同缺陷复演', () => {
  test('两窗齐发整稿 → 服务端记下两份重影工单', async () => {
    const reportId = 'LEGACY-DOUBLE-1';
    const [a, b] = await Promise.all([
      harness.api.postLegacy(reportId, { disease: '口蹄疫', headCount: 12 }, 'P01'),
      harness.api.postLegacy(reportId, { disease: '口蹄疫', headCount: 12 }, 'P01'),
    ]);
    assert.equal(a.copies.length, 2);
    assert.notDeepEqual(a.copies, b.copies);
    const all = [...harness.world.reports.keys()].filter((id) => id.startsWith(reportId));
    assert.equal(all.length, 2, '双单确已入库');
  });

  test('右窗后补药械清单 → 反遭左窗陈稿顶掉（整稿覆盖）', async () => {
    const reportId = 'LEGACY-STALE-1';
    await harness.api.postLegacy(
      reportId,
      { longitude: 116.1, latitude: 48.2, disease: '炭疽', headCount: 5, vaccineBatch: 'ANTH-NEW-9', coolerCode: 'CB-07', disinfection: '过硫酸氢钾' },
      'P02',
    );
    // 左窗持有断网前的陈稿，复网后晚到一步整稿覆盖
    await harness.api.postLegacy(reportId, { longitude: 116.1, latitude: 48.2, disease: '炭疽', headCount: 5 }, 'P02');
    const snap = await harness.api.getReport(reportId);
    assert.equal(snap.state.vaccineBatch, undefined, '右窗后补的疫苗批号被陈稿顶掉');
    assert.equal(snap.state.disinfection, undefined, '消杀用药同样丢失');
  });
});

describe('竞态直投合流法', () => {
  test('断网双窗交替改写，复网并发上送只落一单且终态一致、队列归零', async () => {
    const t = { equal: assert.equal };
    const session = newSession('RACE-1');
    const left = openTab(session, '左窗');
    const right = openTab(session, '右窗');
    setOnline(left, false);
    setOnline(right, false);

    // 无网期间两窗交替改写左右字段
    edit(session, left, 'longitude', 116.31);
    edit(session, right, 'vaccineBatch', 'FMD-2026-11');
    edit(session, left, 'disease', '口蹄疫');
    edit(session, right, 'coolerCode', 'CB-07');
    edit(session, left, 'headCount', 18);
    edit(session, right, 'disinfection', '过硫酸氢钾');
    assert.equal(pendingCount(session), 6, '断网期间六笔变更全部压在端侧');

    const snaps = await reconnectAndFlush(session, 'race'); // 双窗并发直投
    assert.equal(snaps.filter(Boolean).length, 2, '两窗各自拿到同一定稿快照');
    const server = await harness.api.getReport('RACE-1');
    assert.equal(server.opCount, 6, '防重印记生效：六笔操作只入账一次，无重影');
    assertConverged(session, t);
  });

  test('多步穿插修订依 Lamport 因果前后收敛统一', async () => {
    const t = { equal: assert.equal };
    const session = newSession('RACE-2');
    const left = openTab(session, '左窗');
    const right = openTab(session, '右窗');
    setOnline(left, false);
    setOnline(right, false);

    // 同字段在两窗间来回穿插：最终值必须取时戳最大的一笔
    edit(session, left, 'headCount', 3);
    edit(session, right, 'headCount', 7);
    edit(session, left, 'headCount', 11);
    edit(session, right, 'disease', '布病');
    edit(session, left, 'disease', '羊痘');
    edit(session, right, 'headCount', 15);

    await reconnectAndFlush(session, 'race');
    const server = await harness.api.getReport('RACE-2');
    assert.equal(server.state.headCount, 15, '因果链末值胜出');
    assert.equal(server.state.disease, '羊痘');
    assertConverged(session, t);
  });
});

describe('端侧牢靠性（重载/关停不丢）', () => {
  test('中途重载左窗，未送达变更仍在共享仓且重载后画面可恢复', () => {
    const session = newSession('DURABLE-1');
    const left = openTab(session, '左窗');
    const right = openTab(session, '右窗');
    setOnline(left, false);
    setOnline(right, false);

    edit(session, left, 'longitude', 117.0);
    edit(session, right, 'vaccineBatch', 'BRU-2026-3');
    const reloaded = reloadTab(session, left); // 手滑刷新：内存清空、共享仓保留
    assert.equal(pendingCount(session), 2, '重载不丢待发变更');
    assert.equal(viewFromStorage(session).longitude, 117.0);
    assert.equal(viewOf(session, reloaded).vaccineBatch, 'BRU-2026-3', '重载窗从共享仓恢复完整画面');
  });

  test('关停其中一扇窗，另一窗独立完成复网合流并清零队列', async () => {
    const t = { equal: assert.equal };
    const session = newSession('DURABLE-2');
    const left = openTab(session, '左窗');
    const right = openTab(session, '右窗');
    setOnline(left, false);
    setOnline(right, false);
    edit(session, left, 'disease', '口蹄疫');
    edit(session, right, 'coolerCode', 'CB-09');
    closeTab(session, right); // 右窗骤然关闭
    assert.equal(pendingCount(session), 2, '右窗关停不影响共享积压');

    setOnline(left, true);
    await reconnectAndFlush(session, 'race'); // 仅左窗接棒
    assert.equal(pendingCount(session), 0);
    const server = await harness.api.getReport('DURABLE-2');
    assert.equal(server.state.coolerCode, 'CB-09', '右窗遗留在共享仓的变更照样送达');
    assertConverged(session, t);
  });
});

describe('独主串行出队法', () => {
  test('单一主窗顺次送出全部变更，后台零争抢、终局一单', async () => {
    const t = { equal: assert.equal };
    const session = newSession('LEADER-1');
    const left = openTab(session, '左窗');
    const right = openTab(session, '右窗');
    setOnline(left, false);
    setOnline(right, false);
    edit(session, left, 'longitude', 115.9);
    edit(session, right, 'disinfection', '生石灰');
    edit(session, left, 'headCount', 9);

    const snaps = await reconnectAndFlush(session, 'leader');
    const nonNull = snaps.filter(Boolean);
    assert.equal(nonNull.length, 1, '仅主窗回传定稿，备窗空手等待');
    const server = await harness.api.getReport('LEADER-1');
    assert.equal(server.opCount, 3);
    assertConverged(session, t);
  });

  test('主窗卡壳关闭后，备窗待租约过期接棒收敛', async () => {
    const t = { equal: assert.equal };
    const session = newSession('LEADER-2');
    const left = openTab(session, '左窗');
    const right = openTab(session, '右窗');
    setOnline(left, false);
    setOnline(right, false);
    edit(session, left, 'disease', '炭疽');
    edit(session, right, 'vaccineBatch', 'ANTH-2026-1');
    assert.equal(pendingCount(session), 2);

    // 复网当口主窗（左窗）骤然关闭，备窗独立接棒
    closeTab(session, left);
    setOnline(right, true);
    await reconnectAndFlush(session, 'leader');
    const server = await harness.api.getReport('LEADER-2');
    assert.equal(server.opCount, 2, '接棒后主窗遗留操作一并送达');
    assertConverged(session, t);
  });
});
