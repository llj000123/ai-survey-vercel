# AI 使用与实际需求调查平台

匿名问卷、管理后台、数据可视化、CSV / Excel 导出。Node.js 服务，数据持久化在 WorkBuddy Cloud。

## 本地运行

```bash
npm install
SURVEY_WB_ENDPOINT=你的WorkBuddyCloud地址 \
SURVEY_WB_KEY=你的WorkBuddyCloudKey \
PORT=3000 node server.js
```

- 公开问卷：`http://localhost:3000/`
- 管理后台：`http://localhost:3000/manage-9qk4x2m7`

## 环境变量

| 变量 | 说明 |
| --- | --- |
| `SURVEY_WB_ENDPOINT` | WorkBuddy Cloud 服务地址 |
| `SURVEY_WB_KEY` | WorkBuddy Cloud publishable key |
| `PORT` | 监听端口（托管平台自动注入） |
| `NODE_ENV` | `production` |

未配置 WorkBuddy Cloud 时退化为本地 `data/` 文件存储（仅适合本地测试）。

## 部署到 Render（免费 Web Service）

1. 在 Render 新建 Web Service，连接本仓库。
2. Runtime 选 Node，Build Command：`npm install --omit=dev`，Start Command：`npm start`。
3. 在 Environment 中填入上表的 `SURVEY_WB_ENDPOINT`、`SURVEY_WB_KEY`、`NODE_ENV=production`。
4. 免费实例 15 分钟无访问会休眠，再次访问需等待约 1 分钟唤醒（数据在云端不会丢）。

## 测试

```bash
npm test
```

## 目录

- `server.js` 服务入口与 API
- `lib/` 题库、逻辑、统计、存储
- `public/` 问卷前端
- `admin/` 管理后台、可视化、导出页面
- `tests/` 单元测试
