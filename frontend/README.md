# 倾听助手前端

React 18 + TypeScript + Vite + Ant Design 6 单页应用。使用 React Router 角色路由、TanStack Query 服务端状态、Axios 错误转换、ECharts 运营图表、Vitest 组件测试和 Playwright E2E。

```powershell
npm ci
npm run dev       # http://localhost:5173
npm run build
npm test
npm run test:e2e  # 需先启动 Compose；真实账号用 E2E_PASSWORD 注入
```

部署镜像采用多阶段构建。Nginx 负责 SPA 路由与 `/api` 转发，为通知、对话和知识问答的 SSE 路径关闭缓冲。生产构建设置 `VITE_DEMO_MODE=false`。测试与演示环境通过专用运行脚本隔离。 [测试说明](../docs/TESTING.md)
