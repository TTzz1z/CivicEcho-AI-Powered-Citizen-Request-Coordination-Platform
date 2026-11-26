# CivicEcho v2 测试说明

隔离数据库完成迁移后运行后端回归。全量 pytest、浏览器写操作、容量和生产备份演练均使用专用数据库或 Compose 项目。演示库只用于演示种子、限定的真模型评测和界面检查。

## v2 实测门禁

| 验证 | 结果 |
| --- | --- |
| PostgreSQL 16 全量 pytest | **287 通过，0 失败，2 跳过**（2 项为可选种子/独立对象存储集成用例；隔离 PG16 全量 49.35s） |
| Alembic 空库升级和 `alembic check` | **`0033 (head)`**，无模型结构差异 |
| Ruff 0.8.6 | 全规则 `ruff check backend/app backend/tests backend/migrations backend/scripts` **0 errors** |
| Python 依赖 | Linux Python 3.11 下 `pip-audit --no-deps -r requirements.lock.txt` 未检出已知漏洞 |
| TypeScript 和 Vitest | `npm run lint:types` 通过，**29 文件 122 项通过** |
| npm 依赖 | 公共 npm 审计端点扫描完整依赖树，0 项漏洞 |
| 前端双构建 | `VITE_DEMO_MODE=false/true` 分别构建，入口 **172.58 kB**（远低于 450 kB），0 循环分包警告，`false` 产物零演示字样泄露 |
| 全量 Chromium | 真实业务和 v2 浏览器交互、生产入口、390px 与 320px 极端文本。详见 [浏览器验收](TEST_READY.md)。 |
| 主演示栈 | 5 项服务健康，`scripts/check-demo.ps1` 七项通过。18 条演示工单，3 个可读附件。 |

Ruff 全规则门禁与 CI 固定规则均已清零。Vitest 的 jsdom 环境会输出测试故意抛出的渲染异常和 CSS 支持提示。浏览器回归单独收集页面异常和意外 HTTP 错误。

## 复跑

后端在隔离环境准备 PostgreSQL 16、pgvector、pg_trgm 和 MinIO，对测试库执行 `alembic upgrade head`。测试库所需环境与 pytest 选项见 [容量基线](PERFORMANCE_BASELINE.md)。

```powershell
python -m pytest -q -rs
ruff check --select E9,F63,F7,F82 app tests scripts migrations
alembic check
pip-audit --no-deps -r requirements.lock.txt
```

前端从 `frontend` 目录执行。

```powershell
npm ci
npm run lint:types
npx vitest run
npm audit --registry=https://registry.npmjs.org
$env:VITE_DEMO_MODE = 'false'
npm run build
$env:VITE_DEMO_MODE = 'true'
npm run build
```

隔离浏览器套件使用 `scripts/run-e2e.ps1` 或 `scripts/run-e2e.sh`。参见 [执行参数与结果](TEST_READY.md)。CI 默认跑 Chromium Smoke。全量 Chromium 已独立本机执行，Firefox、WebKit 和远程 CI 运行不在本轮实测记录中。

- 真实供应方测试、拒答和质量指标见 [RAG 评测](RAG_EVALUATION.md)。
- 扫描、HTTPS 和损坏备份拦截见 [生产等价演练](PRODUCTION_ACCEPTANCE.md)。
- 接口 p95、索引计划与大文件边界见 [容量基线](PERFORMANCE_BASELINE.md)。
