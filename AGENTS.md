# 战鸽数据 · Agent 入口

战鸽数据（Zhange Stats）提供 Steam 游玩统计、圈子成员、多平台签到与游戏数据功能。技术栈：FastAPI、SQLAlchemy、MySQL/SQLite、APScheduler、React、Ant Design、TanStack Query。

## 开始任何任务

1. 阅读 [`docs/agent-guide.md`](docs/agent-guide.md)，按任务分析、验收与验证流程执行。
2. 阅读 [`docs/engineering-guidelines.md`](docs/engineering-guidelines.md) 及相关领域文档；`docs/` 是项目规范的权威来源。
3. 先检查 `git status` 和目标文件现状，保留与当前任务无关的已有改动，不回滚、不覆盖。
4. 需要时使用 [`docs/agent-skills.md`](docs/agent-skills.md) 索引中的项目专用技能。

## 权威文档

- [`docs/README.md`](docs/README.md)：完整文档索引。
- [`docs/develop.md`](docs/develop.md)、[`docs/deploy.md`](docs/deploy.md)：开发、CI 与部署/发版。
- [`docs/database.md`](docs/database.md)、[`backend/alembic/README.md`](backend/alembic/README.md)：数据库与迁移。
- [`docs/security.md`](docs/security.md)、[`docs/logging.md`](docs/logging.md)：安全与运行日志。
- [`docs/directory-layout.md`](docs/directory-layout.md)、[`docs/frontend-architecture.md`](docs/frontend-architecture.md)、[`data/README.md`](data/README.md)：代码分包、前端归属规则、运行时目录与上游资源仓。
- [`frontend/src/shared/api/generated/README.md`](frontend/src/shared/api/generated/README.md)：OpenAPI 客户端生成流程。

## 全局约束

- FastAPI 契约变更要同步生成并提交前端 OpenAPI 类型；数据库结构变更要有 Alembic migration，并更新 `docs/database.md`。
- 盒子/旁路 raw 默认读库；签到展示状态打开页必须回源。业务规则见 [`docs/engineering-guidelines.md`](docs/engineering-guidelines.md)。
- 上游仓只由统一同步流程维护；测试使用本地 fixture，不访问真实网络或执行 Git。
- 凡涉及需要实际浏览器验证的 UI 渲染、布局或前端交互检查（单元测试之外），统一在后台使用无头 Playwright 对本地开发服务执行，优先复用已运行服务，不得向仓库提交测试账号或新增 Playwright 依赖；流程与边界见 [`docs/agent-skills.md`](docs/agent-skills.md)。
- 仅支持桌面 Web：以 1080P（`1920×1080`）与 2K（`2560×1440`）横屏为一等基准，通过 CSS 内生自适应与组件级 `@container` 自然兼容 `≥ 960px` 的竖放副屏与桌面分屏；禁止再引入移动端/触屏适配、`Grid.useBreakpoint()`、`isMobile`、`<= 768px` 手机断点或 AntD `xs/sm` 栅格（详见 [`docs/frontend-architecture.md`](docs/frontend-architecture.md)）。
- 遵守安全、部署、日志和目录布局文档；不要自行发明与其冲突的约定。

## 高频命令

```bash
# frontend/
npm ci
npm run lint && npm run test && npm run build
npm run export:openapi && npm run gen:api  # 后端 API 契约变化后

# backend/，先激活项目 .venv
python -m pytest -q
ruff check .
alembic revision --autogenerate -m "描述"
alembic upgrade head
```

完整开发环境和质量门见 [`docs/develop.md`](docs/develop.md)；按任务选择测试范围，不要把部分通过报告为全绿。
