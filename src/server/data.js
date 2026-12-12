// 牧户名录与冷链苗库的定规现算：进程每次拉起都从固定种子重新推导，不落盘、不打包数据文件。

// 固定种子的确定性伪随机（mulberry32），同种子同序列，保证三旗县数据每次启动分毫不差。
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const BANNERS = Object.freeze([
  { code: 'XBY', name: '新巴尔虎右旗' },
  { code: 'EHK', name: '鄂温克族自治旗' },
  { code: 'CL', name: '陈巴尔虎旗' },
]);

const SURNAMES = ['阿', '巴', '策', '道', '恩', '嘎', '哈', '吉', '康', '拉'];
const GIVEN = ['木尔', '巴特尔', '其其格', '苏荣', '腾格里', '娜仁', '布和', '托亚'];

// 冷链苗库定规：四种常用苗剂，保底存量按旗县序号分档。
export const VACCINE_CATALOG = Object.freeze([
  { code: 'FMD', name: '口蹄疫灭活疫苗', base: 40 },
  { code: 'BRU', name: '布鲁氏菌活疫苗', base: 30 },
  { code: 'SHEEP', name: '羊痘弱毒疫苗', base: 25 },
  { code: 'ANTH', name: '炭疽芽孢疫苗', base: 20 },
]);

// 定规：各苗剂的冷链保底存量，低于该值即视为存量告急。
export const STOCK_FLOOR = Object.freeze({ FMD: 12, BRU: 10, SHEEP: 8, ANTH: 6 });

const PASTURES_PER_BANNER = 6;
const HOUSEHOLDS_PER_PASTURE = 3;

/**
 * 按定规现算整套世界：
 * - 草场编号 Pxx、经纬在呼伦贝尔坐标盒内按序号网格落位；
 * - 牧户名录每草场三户，姓名由种子序列推导；
 * - 旗县总闸定规闭合一个（鄂温克旗 EHK），其余敞开；
 * - 冷链苗库按旗县序号分档现算，且定规制造一处存量告急（新右旗 ANTH）。
 */
export function buildWorld() {
  const rng = mulberry32(0x5f3759df);
  const banners = BANNERS.map((b) => ({ ...b, gateOpen: b.code !== 'EHK' }));
  const pastures = [];
  const households = [];
  const stock = {};

  let pastureSeq = 0;
  banners.forEach((banner, bi) => {
    for (let p = 0; p < PASTURES_PER_BANNER; p += 1) {
      pastureSeq += 1;
      const id = `P${String(pastureSeq).padStart(2, '0')}`;
      const longitude = 115.5 + pastureSeq * 0.62;
      const latitude = 47.8 + (p % 3) * 0.47 + bi * 0.31;
      pastures.push({
        id,
        name: `${banner.name}第${p + 1}草场`,
        bannerCode: banner.code,
        longitude: Number(longitude.toFixed(4)),
        latitude: Number(latitude.toFixed(4)),
      });
      for (let h = 0; h < HOUSEHOLDS_PER_PASTURE; h += 1) {
        const surname = SURNAMES[Math.floor(rng() * SURNAMES.length)];
        const given = GIVEN[Math.floor(rng() * GIVEN.length)];
        households.push({
          id: `${id}-H${h + 1}`,
          pastureId: id,
          owner: `${surname}${given}`,
          headOfCattle: 60 + Math.floor(rng() * 240),
        });
      }
    }
  });

  banners.forEach((banner, bi) => {
    stock[banner.code] = {};
    for (const v of VACCINE_CATALOG) {
      let qty = v.base + bi * 8;
      // 定规告急点：新右旗（bi=0）炭疽苗压到保底线下
      if (banner.code === 'XBY' && v.code === 'ANTH') qty = STOCK_FLOOR.ANTH - 2;
      stock[banner.code][v.code] = qty;
    }
  });

  return {
    banners,
    pastures,
    households,
    stock,
    reports: new Map(),
    allocations: [],
  };
}

/** 当日牧场巡诊简报：首屏进站只展示这些摘要字段，离线填报面板与合流逻辑一律按需再取。 */
export function briefing(world) {
  return world.pastures.map((p) => {
    const homes = world.households.filter((h) => h.pastureId === p.id);
    const banner = world.banners.find((b) => b.code === p.bannerCode);
    return {
      pastureId: p.id,
      name: p.name,
      banner: banner.name,
      gateOpen: banner.gateOpen,
      householdCount: homes.length,
      cattleTotal: homes.reduce((sum, h) => sum + h.headOfCattle, 0),
    };
  });
}
