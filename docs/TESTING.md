# CivicEcho v2 测试说明

隔离数据库完成迁移后运行后端回归。全量 pytest、浏览器写操作、容量和生产备份演练均使用专用数据库或 Compose 项目。演示库只用于演示种子、限定的真模型评测和界面检查。

默认 Chromium 冒烟覆盖主办改派、部门时限统计下钻、政策生效交接、共同处置、柳溪巷两轮治理和政策 PDF 原文预览。Windows 本机使用已安装的 Chrome 时，可在运行 `scripts/run-e2e.ps1 -Suite smoke` 前设置 `$env:E2E_CHROMIUM_CHANNEL='chrome'`。四角色场景与权限边界见[后端工作流](BACKEND_WORKFLOW.md)。

## 2026-12-02 专项治理概览

独立 PostgreSQL 和对象存储加载了合成知识题库及业务数据，pytest **331/331**，Alembic `0039` 无模型差异，Ruff 通过。数据库用例验证复查时间的等号边界、超过一页的数据和部门访问范围。前端类型检查通过，Vitest **150/150**，隔离 Chromium **81/81**。正式构建和演示构建均能从进度数字进入同一统计口径的专项台账。[浏览器验收](TEST_READY.md)

## 本地回归（2026-11-30）

- 隔离 PostgreSQL 与对象存储环境中，全量 pytest **330 项通过，0 跳过**。Ruff 通过，Alembic 为 `0039 (head)`，模型无漂移。
- TypeScript 类型检查通过，Vitest 共 32 个测试文件，**148 项通过**。登录页更新后的演示和生产构建入口 JavaScript 分别为 174,386 和 174,392 字节，未出现循环分包警告。
- Chromium 使用本机 Chrome 在隔离 Compose 栈执行，**80/80 项通过**。默认冒烟子集另行复跑，**17/17 项通过**。两次均无失败或跳过，冒烟已包含在全量用例中。[浏览器验收明细](TEST_READY.md)
- 市民、坐席、部门和管理员用四个独立浏览器会话核对同一合成案例。另从管理员页面重新投递一条已用尽重试次数的站内通知，Worker 完成投递，重复请求后收件箱仍只有一条。两项演练都在隔离栈完成。

此前的政策质量回放覆盖 20 道市民角色题，全部执行，检索命中及引用正确均为 20/20，按题平均引用精度为 0.76，事实关键词覆盖为 6/20，抽取式模板一致性为 20/20。该轮没有人工忠实度评分。本次升级通过新旧政策交接的浏览器回归核对引用版本与材料内容。[20 题政策核对包](../backend/evaluation/policy_review_20.md)

## 0033 版本的历史验收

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

隔离浏览器套件使用 `scripts/run-e2e.ps1` 或 `scripts/run-e2e.sh`。CI 默认跑 Chromium 冒烟。本轮记录来自本机 Chrome，Firefox、WebKit 和远程 CI 并未执行。[执行参数与结果](TEST_READY.md)

- 真实供应方测试、拒答和质量指标见 [RAG 评测](RAG_EVALUATION.md)。
- 扫描、HTTPS 和损坏备份拦截见 [生产等价演练](PRODUCTION_ACCEPTANCE.md)。
- 接口 p95、索引计划与大文件边界见 [容量基线](PERFORMANCE_BASELINE.md)。
