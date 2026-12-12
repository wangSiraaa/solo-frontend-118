// 战线二 · 疫苗调配端实测：
// 版本递进另签、过期快照迟读拒发、落闸/触底拒签、邻场正常出苗，并回查首笔旧单只读封存。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/harness.js';
import { STOCK_FLOOR, VACCINE_CATALOG } from '../src/server/data.js';

let harness;
let world;
let api;

before(async () => {
  harness = await startTestServer();
  world = harness.world;
  api = harness.api;
});
after(async () => {
  await harness.shutdown();
});

// 直接向操作流补一批操作，模拟定稿疫报（测试侧的便捷造数入口）
const RUN_TAG = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
let seedSeq = 0;
async function publishVersion(reportId, pastureId, fields) {
  const snap = (await api.getReport(reportId)) || { opCount: 0 };
  const ops = Object.entries(fields).map(([field, value]) => {
    seedSeq += 1;
    return {
      id: `${reportId}:seed-${RUN_TAG}-${seedSeq}`,
      reportId,
      type: 'set',
      field,
      value,
      lamport: Date.now() + seedSeq, // 全局单调且跨进程不撞号
    };
  });
  return api.postOps(reportId, ops, pastureId);
}

describe('疫苗调配 · 版本递进与快照封存', () => {
  test('首版定稿签发调配单，回查单据完好如初且终身只读', async () => {
    const v1 = await publishVersion('ALLOC-1', 'P01', { disease: '口蹄疫', headCount: 20 });
    assert.equal(v1.version, 1);
    const { status, body: first } = await api.allocate('ALLOC-1', {
      expectedVersion: 1,
      vaccines: [{ code: 'FMD', doses: 10 }],
    });
    assert.equal(status, 201);
    assert.equal(first.sealed, true);
    assert.equal(first.version, 1);
    assert.equal(first.vaccines[0].code, 'FMD');

    // 回查首笔调配单：内容与签发瞬间分毫不差
    const orders = await api.allocations('ALLOC-1');
    assert.equal(orders.length, 1);
    assert.deepEqual(orders[0], first);
  });

  test('疫情改版升级后据新版另签新单，旧单保持只读封存', async () => {
    const v2 = await publishVersion('ALLOC-1', 'P01', { disease: '口蹄疫', headCount: 34 });
    assert.equal(v2.version, 2);
    const { status, body: second } = await api.allocate('ALLOC-1', {
      expectedVersion: 2,
      vaccines: [{ code: 'SHEEP', doses: 5 }],
    });
    assert.equal(status, 201);
    assert.equal(second.version, 2);
    assert.notEqual(second.id, (await api.allocations('ALLOC-1'))[0].id);

    const orders = await api.allocations('ALLOC-1');
    assert.equal(orders.length, 2, '两版各签一单');
    assert.equal(orders[0].sealed, true, '首笔旧单终身只读封存');
    assert.equal(orders[0].stateSnapshot.headCount, 20, '旧单封存首版快照');
    assert.equal(orders[1].stateSnapshot.headCount, 34, '新单锁定新版快照');
  });

  test('持过期版次迟读签单被拒（409 STALE_SNAPSHOT），旧单毫发无损', async () => {
    const before = await api.allocations('ALLOC-1');
    const res = await api.allocate('ALLOC-1', {
      expectedVersion: 1, // 当前已是 v2，故意拿 v1 快照来签
      vaccines: [{ code: 'BRU', doses: 2 }],
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'STALE_SNAPSHOT');
    assert.equal(res.body.currentVersion, 2);
    const after = await api.allocations('ALLOC-1');
    assert.deepEqual(after, before, '迟读拒发不产生任何新单、不动旧单');
  });
});

describe('疫苗调配 · 总闸与保底存量双战线', () => {
  test('旗县总闸闭合即刻拒发（403 GATE_CLOSED）', async () => {
    // P07 起属鄂温克族自治旗（EHK），定规总闸闭合
    const closedPasture = world.pastures.find((p) => p.bannerCode === 'EHK');
    const v = await publishVersion('ALLOC-GATE', closedPasture.id, { disease: '布病', headCount: 8 });
    const res = await api.allocate('ALLOC-GATE', {
      expectedVersion: v.version,
      vaccines: [{ code: 'BRU', doses: 4 }],
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'GATE_CLOSED');
  });

  test('冷链存量触及保底线下即整单拒签（409 STOCK_LOW），存量不被扣减', async () => {
    // 定规告急点：新右旗（XBY）炭疽苗仅 4 支、保底 6，本身已在线下，任何签单都拒
    const lowPasture = world.pastures.find((p) => p.bannerCode === 'XBY');
    const before = world.stock.XBY.ANTH;
    assert.ok(before < STOCK_FLOOR.ANTH, '前置定规：炭疽苗已击穿保底');
    const v = await publishVersion('ALLOC-LOW', lowPasture.id, { disease: '炭疽', headCount: 3 });
    const res = await api.allocate('ALLOC-LOW', {
      expectedVersion: v.version,
      vaccines: [{ code: 'ANTH', doses: 1 }],
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'STOCK_LOW');
    assert.deepEqual(res.body.shortages, ['ANTH']);
    assert.equal(world.stock.XBY.ANTH, before, '拒签不扣减任何存量');
  });

  test('旁侧总闸敞开且存量充裕的牧场如常签批，扣减后仍守保底', async () => {
    // 陈巴尔虎旗（CL）总闸敞开、苗库最充裕
    const goodPasture = world.pastures.find((p) => p.bannerCode === 'CL');
    const v = await publishVersion('ALLOC-OK', goodPasture.id, { disease: '羊痘', headCount: 12 });
    const before = world.stock.CL.SHEEP;
    const res = await api.allocate('ALLOC-OK', {
      expectedVersion: v.version,
      vaccines: [{ code: 'SHEEP', doses: 6 }],
    });
    assert.equal(res.status, 201);
    assert.equal(world.stock.CL.SHEEP, before - 6);
    assert.ok(world.stock.CL.SHEEP >= STOCK_FLOOR.SHEEP, '出库后仍在保底线上');
  });

  test('苗库目录与保底定规齐备', () => {
    assert.equal(VACCINE_CATALOG.length, 4);
    for (const v of VACCINE_CATALOG) assert.ok(STOCK_FLOOR[v.code] > 0);
  });
});
