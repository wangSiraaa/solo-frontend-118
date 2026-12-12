// 单机拉起入口：定规现算整套世界，零外部依赖，监听本机端口。
import { createServer } from 'node:http';
import { buildWorld } from './data.js';
import { createHandler } from './http.js';

const port = Number(process.env.PORT) || 8080;
const world = buildWorld(); // 每次启动现算，进程退出即净，无运行残件落盘
const server = createServer(createHandler(world));

server.listen(port, () => {
  console.log(`草原兽医巡诊界面：http://127.0.0.1:${port}/`);
  console.log(`现算数据：${world.banners.length} 旗县 / ${world.pastures.length} 草场 / ${world.households.length} 牧户`);
});

export { server, world };
