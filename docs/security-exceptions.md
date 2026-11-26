# CivicEcho v2 依赖与安全验收

2026-11-26，仓库后端锁文件在 Linux Python 3.11 环境由 `pip-audit --no-deps` 扫描 57 个依赖，未检出已知漏洞。前端锁文件使用 npm 官方审计端点检查完整依赖树，返回 0 项漏洞。两项检查覆盖软件包公告。基础镜像与系统组件应纳入部署方的持续镜像扫描。

旧 Rasa、Duckling 和 Action Server 已退役，当前对话只经过 FastAPI Orchestrator。Alembic `0032` 删除遗留跟踪表。开发直接访问的后端绑定回环。生产网关拦截交互式 API 文档和监控路径，附件必须经 ClamAV 检查。

自助注册固定角色为市民，可由部署开关关闭。改密后旧令牌失效。工单权限、列表过滤和 CSV 导出遵循同一授权策略。AI 生成结果标记 `advisory_only=true`，状态和部门归属由有权限的人员操作。 [工程说明](../ENGINEERING.md)

本次生产 TLS 使用独立的本地 CA。公网证书签发、长期签名更新和容器镜像漏洞扫描由目标环境验证。 [生产演练](PRODUCTION_ACCEPTANCE.md)
