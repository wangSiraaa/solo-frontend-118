// 战线三 · 瘦身拆包侧实测：
// 1) 冷启首包（进站 HTML/CSS/入口 JS）严控 126 KB，合流逻辑只在展开面板时按需拉取；
// 2) 连跑八趟双窗断续复网并清理，堆内存涨势压住 11 MB；
// 3) 复网合流接口九十分位响应控于 40 ms 下。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { MemStorage, dualWindowFactory, startTestServer } from './helpers/harness.js';
import {
  createSession,
  openTab,
  setOnline,
  edit,
  reconnectAndFlush,
  pendingCount,
} from '../src/client/lib/session.js';

const CLIENT_DIR = join(import.meta.dirname, '..', 'src', 'client');
const COLD_LIMIT_KB = 126;
const MEM_LIMIT_MB = 11;
const P95_LIMIT_MS = 40;
const ROUNDS = 8;

let harness;
before(async () => {
  harness = await startTestServer();
});
after(async () => {
  await harness.shutdown();
});

describe('冷启首包瘦身与按需拆包', () => {
  test('进站仅载简报壳，首包总字节 ≤ 126 KB', async () => {
    const coldFiles = ['index.html', 'styles.css', 'app.js'];
    let total = 0;
    for (const rel of coldFiles) {
      const buf = await readFile(join(CLIENT_DIR, rel));
      total += buf.length;
    }
    const kb = total / 1024;
    assert.ok(kb <= COLD_LIMIT_KB, `冷启首包 ${kb.toFixed(2)} KB 超过 ${COLD_LIMIT_KB} KB 红线`);

    // 合流逻辑不在首包引用链内：app.js 仅以动态 import() 按需拉取
    const entry = await readFile(join(CLIENT_DIR, 'app.js'), 'utf8');
    assert.ok(!entry.includes("from './lib/session.js'"), '静态入口不得静态打包合流编排');
    assert.ok(entry.includes("import('./lib/bootstrap.js')"), '离线面板须动态 import 按需加载');
  });

  test('懒加载合流分包独立存在且不含进站简报逻辑', async () => {
    const lazy = [
      'lib/bootstrap.js',
      'lib/session.js',
      'lib/strategy-leader.js',
      'lib/strategy-race.js',
      'lib/storage.js',
    ];
    for (const rel of lazy) {
      const s = await stat(join(CLIENT_DIR, rel));
      assert.ok(s.size > 0, `${rel} 应作为独立懒加载分包存在`);
    }
    const sessionSrc = await readFile(join(CLIENT_DIR, 'lib/session.js'), 'utf8');
    assert.ok(!sessionSrc.includes('briefing'), '合流分包不背首屏简报负担');
  });
});

describe('八趟双窗断续复网：清理、内存与响应分位', () => {
  test('八轮断网填报→复网合流→队列清零，堆涨 ≤ 11 MB 且 P95 ≤ 40 ms', async () => {
    if (typeof global.gc !== 'function') {
      throw new Error('须以 --expose-gc 运行本测试（npm test 已配置）');
    }
    const timings = [];
    global.gc();
    const heapStart = process.memoryUsage().heapUsed;

    for (let round = 0; round < ROUNDS; round += 1) {
      const reportId = `SLIM-R${round}`;
      const storage = new MemStorage();
      const session = createSession({
        reportId,
        api: harness.api,
        envFactory: dualWindowFactory(storage, `slim-round-${round}`),
        storage,
      });
      const left = openTab(session, '左窗');
      const right = openTab(session, '右窗');
      setOnline(left, false);
      setOnline(right, false);

      // 两窗交替填报，左右字段穿插
      for (let i = 0; i < 6; i += 1) {
        const tab = i % 2 === 0 ? left : right;
        edit(session, tab, i % 2 === 0 ? 'headCount' : 'vaccineBatch', i % 2 === 0 ? i + 1 : `B-${round}-${i}`);
      }
      assert.equal(pendingCount(session), 6);

      // 复网合流并计时（真实 HTTP 往返）
      const t0 = performance.now();
      await reconnectAndFlush(session, 'race');
      timings.push(performance.now() - t0);

      assert.equal(pendingCount(session), 0, `第 ${round + 1} 轮合流落幕队列归零`);
      const snap = await harness.api.getReport(reportId);
      assert.equal(snap.opCount, 6, '单单落地无重影');

      // 清理：关窗、弃置会话与存储，频道全部注销
      for (const tab of [...session.tabs]) tab.env.channel.close();
      session.tabs.length = 0;
      storage.map.clear();
    }

    global.gc();
    const heapGrowthMb = (process.memoryUsage().heapUsed - heapStart) / 1024 / 1024;
    const sorted = [...timings].sort((a, b) => a - b);
    const p95 = sorted[Math.ceil(0.95 * sorted.length) - 1];

    assert.ok(
      heapGrowthMb <= MEM_LIMIT_MB,
      `八轮后堆内存涨势 ${heapGrowthMb.toFixed(2)} MB 超过 ${MEM_LIMIT_MB} MB`,
    );
    assert.ok(p95 <= P95_LIMIT_MS, `合流 P95 ${p95.toFixed(2)} ms 超过 ${P95_LIMIT_MS} ms`);

    // 断言信息同时落一份实测数值，便于人工复盘
    console.log(
      `[瘦身实测] 堆涨=${heapGrowthMb.toFixed(2)} MB（限 ${MEM_LIMIT_MB}），` +
        `P95=${p95.toFixed(2)} ms（限 ${P95_LIMIT_MS}），轮次=${ROUNDS}`,
    );
  });
});
