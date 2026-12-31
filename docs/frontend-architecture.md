# 前端 Feature-first 架构与目录约定

本文是 `frontend/src` 的权威目录归属规范。目录迁移只改变代码组织与导入路径，不改变用户可见行为、路由权限、请求语义或后端 API 契约。

## 目标结构

```text
frontend/src/
├── app/                         # 应用启动、路由组合、全局壳与应用级样式
│   ├── router/
│   ├── http/
│   ├── shell/
│   ├── styles/
│   ├── theme/
│   └── telemetry/               # 应用启动的遥测接线
├── features/
│   ├── auth/                    # 登录、注册、会话与初始化（`/` 与 `/app` 由 `app/router/HomeRedirect.tsx` 重定向至 `/tavern`）
│   ├── profile/                 # 个人资料、绑定与角色
│   ├── admin/                   # 管理页面、系统设置与运维
│   ├── daily/                   # 签到聚合与每日任务
│   ├── articles/                 # 酒馆文章与编辑
│   ├── autochess/               # 战鸽自走棋
│   ├── moyu/                    # 摸鱼合集（外部 Git 仓库网页游戏门户与播放器）
│   ├── legal/                   # 服务条款与隐私政策
│   ├── site/                    # 站点公开设置与备案信息
│   ├── platforms/
│   │   ├── shared/              # 平台域内可复用 UI、能力模型与流程
│   │   ├── steam/
│   │   ├── skland/              # 森空岛、明日方舟、终末地与干员信息
│   │   ├── exilium/
│   │   ├── kujiequ/
│   │   ├── mihoyo/
│   │   └── taygedo/
│   └── guides/
│       ├── shared/              # 攻略域内导航与共享页面部件
│       └── tarkov/
└── shared/
    ├── api/                     # HTTP transport、错误基础设施与生成契约
    │   └── generated/           # OpenAPI 生成物，禁止手工修改
    ├── ui/                      # 与产品域无关的基础 UI
    ├── hooks/                   # 通用 React hooks
    ├── lib/                     # 通用纯函数与基础工具
    ├── assets/                  # 通用资源
    ├── styles/                  # 跨 feature 设计 token/基础样式
    └── locales/                 # 应用共享本地化
```

feature 内只创建实际需要的 `pages/`、`components/`、`api/`、`hooks/`、`model/`、`assets/`、`data/`、`styles/` 等目录；不为对称而创建空目录。

## 归属规则

1. **先判断业务所有权，再考虑复用次数。** 页面、业务组件、状态、领域逻辑、资源、数据和业务 API 客户端归拥有该能力的 feature；不能因为多个地方 import 就自动放进 `shared/`。
2. **跨 feature 复用业务 API 时复用 owner 的导出，不复制请求实现。** 调用方通过 owner feature 的公开 API 模块复用；若逻辑确实是全产品无领域的基础设施，才提升到 `shared/`。
3. **`shared/` 不依赖 `features/`。** `shared/api` 只放无业务归属的 HTTP transport/通用请求错误基础设施和 OpenAPI 生成契约；登录登出、平台缓存、攻略参数、遥测采集等业务集成由 owner feature 或 `app/` 装配。
4. **域内共享仍留在域内。** 多个平台共用的绑定/兑换/平台导航组件放 `features/platforms/shared/`；多类攻略共用的导航/页面部件放 `features/guides/shared/`，而不是全局 `shared/ui/`。
5. **`app/` 负责装配，不承接业务实现。** `app/main.tsx` 负责初始化与 provider 装配；`app/router/` 组合 feature 页面、路由、权限门禁、错误边界和懒加载；全局壳与全局 reset 放 `app/`。具体页面仍归 feature。
6. **样式和资源跟随拥有者。** 全局 reset/应用壳样式放 `app/styles/`；通用设计 token 放 `shared/styles/`；页面/组件专属 CSS、图片、字体和 JSON 数据与对应 feature 并置。
7. **类型跟随契约所有者。** 领域 API/types 放 owner feature；后端 OpenAPI 契约只从 `shared/api/generated/` 导入。生成文件由 `npm run export:openapi && npm run gen:api` 更新，不手改生成类型。
8. **测试靠近实现。** 纯函数测试与被测模块同目录；组件测试放组件域内。文件搬迁后同步更新测试路径，不借迁移改变测试行为或扩大测试环境。

## 导入方向

```text
app  ──可组合──> features/* ──可依赖基础设施──> shared/*
                         └──可通过公开 API 复用其他 feature 的 owner 导出
shared ──禁止──> features/* 或 app/*
```

依赖方向固定为 `app → features → shared`：feature 不得依赖 `app/`，`shared/` 不得依赖 `features/` 或 `app/`。feature 之间仅通过明确的公开边界复用（例如 `profile` 提供的角色选择 API、`admin` 拥有的集成配置 API）；避免导入其他 feature 的私有页面/组件内部实现。若多个同域 feature 需要 UI 或业务流程，优先放到该域的 `shared/` 子目录。app/router 通过组合或依赖注入向 feature 壳装配权限与错误边界，不由 feature 反向导入路由实现。

## 本项目边界示例

- `authStore` 属于 `features/auth/model/`；资料补全和角色成员选择属于 `features/profile/`。
- Arknights、Endfield、operator info 与 Skland API 同属 `features/platforms/skland/`。明日方舟的战术主题以 `ArknightsTabPanel` 为边界。卫戍协议用 `pane=protocol`，`view=mine` 打开自己的战报，`report` 指向单局战报，`member` 按社区成员筛选。
- Tarkov 的页面、组件、逻辑、地图 JSON 和 API 客户端归 `features/guides/tarkov/`；主题令牌、字体入口和基础样式由 [`frontend/design-system/`](../frontend/design-system/README.md) 提供。
- 通用 HTTP transport 与 CSRF 基础工具位于 `shared/api/`；请求层不直接导入 auth、platform 或 guide feature。应用启动时由 app 装配各 owner 的拦截器/请求集成，保持既有行为。
- `features/site/` 拥有公开站点设置展示与 ICP 备案链接；管理端设置通过该 owner 的 API 复用，不复制客户端。

## 桌面端多分辨率布局与组件规范

本项目定位为**纯桌面 Web 应用**，彻底不适配手机端、平板竖屏及触屏交互。新页面、重构或视觉调整一律遵守以下权威标准：

### 视口支持矩阵

| 档位                                         | 目标视口                                                                                                                           | 支持策略                                                                                                                                                                                               |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **一等支持（主设计、主排版与视觉验收基准）** | 1080P 横屏（`1920×1080`）、2K 横屏（`2560×1440`）                                                                                  | 所有页面以此两档为核心排版基准，保证信息密度、可读行宽与视觉层次；2K 屏不得把表单或正文拉成超长单行。                                                                                                  |
| **自然兼容兜底**                             | 宽度 `≥ 960px` 的桌面窗口（典型：`1080×1920` 竖放 1080P 副屏、`1440×2560` 竖放 2K 副屏、`960×1080` 桌面半屏、1080P 125% 系统缩放） | 保证功能可用、无内容重叠、无关键按钮遮挡、无整页意外横向滚动条，但不为其开发第二套移动端 UI。注意主站侧栏 `Sider` 展开占 `220px`（`1080×1920` 下内容区约 `812–860px`），用户也可一键收起侧栏获得全宽。 |
| **强横屏沉浸页例外**                         | 如战鸽自走棋舰桥（最低建议桌面视口 `1280×720`）                                                                                    | 明确声明桌面最低建议宽度，不做竖屏重排。                                                                                                                                                               |
| **彻底放弃（严禁引入）**                     | `< 900px` 手机/平板竖屏（`360/375/390/480/576/640/720/768` 等）与触屏/移动浏览器兼容                                               | 禁止编写手机断点、触屏替代 Hover 分支、软键盘 hack 或移动端顶栏汉堡菜单。                                                                                                                              |

### 4 类页面容器壳档位

沿用并规范 `frontend/src/app/styles/index.css` 中的 `.app-page-shell`：

1. **阅读页**（`.app-page-shell--reading` / 酒馆正文、法律页）：`max-width: 740–840px` 居中，保证 1080P 与 2K 下的舒适行宽。
2. **表单 / 设置页**（`.app-page-shell--form` / 绑定与设置表单）：`max-width: 960–1080px` 居中，防止 2K 屏将表单拉得过宽，同时在竖放副屏下自然铺满。
3. **数据看板 / 列表页**（`.app-page-shell--wide` 或默认流式宽容器：签到、每日、方舟/卫戍、管理运维、图鉴列表）：流式宽容器 + 自动列数网格 + 宽表格容器内横向滚动。
4. **全幅画布 / 沉浸工作台**（`canvasLayout` / `.app-page-shell--flush`：塔科夫地图与战局准备、战鸽自走棋舰桥、摸鱼播放器）：`100%` 视口弹性分栏；强横屏沉浸页按需声明最低桌面建议宽度。

### 组件内生自适应 4 条铁律

优先使用 CSS 布局原语，最大限度减少手写视口 `@media`：

1. **卡片/项网格自动算列**：优先使用 `grid-template-columns: repeat(auto-fill, minmax(<min>, 1fr))`（或 `auto-fit` 配合 `minmax(min(<min>, 100%), 1fr)`），不按屏幕宽度手写多档固定列数断点。
2. **工具栏与筛选区自然折行**：默认 `flex-wrap: wrap` + 合理 `gap`，禁止写死过宽单行导致副屏或分屏溢出。
3. **主从双栏与局部折行用组件级 `@container`**：在具备明确满宽（如 `width: 100%` / 块级拉伸，避免 `fit-content` 塌缩）且不包裹未 Portal 的 `position: fixed` 后代的容器上声明 `container-type: inline-size`，按组件自身宽度决策折行——天然适配横屏、竖放副屏以及主站侧栏展开/收起切换，避免散落页面级视口 `@media`。
4. **防撑破底线**：Flex/Grid 子项标配 `min-width: 0` 并配合合理截断或换行；宽数据表使用 `scroll={{ x: "max-content" }}` 或容器内横向滚动，严禁撑出整页横向滚动条。

### 明确禁止项

- 禁止引入 `Grid.useBreakpoint()`、`isMobile`、移动端顶栏汉堡菜单或窄屏底部滑出抽屉。
- 禁止引入触屏专属交互分支（`@media (pointer: coarse)`、`pointerType === "touch"` 点击替代 Hover、软键盘 `inputMode="none"` hack、`touchmove` 监听）。
- 禁止在 Ant Design `<Col>` / `<Descriptions>` 中使用 `xs` / `sm` 手机栅格属性；统一使用固定桌面列宽或内生 CSS Grid。
- 禁止新增 `<= 768px` 的视口 `@media (max-width: ...)` 断点。
- **例外保留**：桌面无障碍与打印（`@media (prefers-reduced-motion: ...)`、`@media print`）、键盘可达性（`skip-to-main`、`:focus-visible`、可折叠侧栏 `inert` 与焦点管理）、桌面功能抽屉（如自走棋舰桥呼出主站导航、卫戍协议筛选抽屉、自走棋规则抽屉），以及桌面鼠标拖拽/绘图/地图平移所需的 Pointer Events 与 `touch-action: none`。

## 目录迁移约束

- 迁移期间允许临时兼容 facade，最终必须删除；生产代码、测试、脚本、CI 和文档不得继续引用已清理的旧层路径。
- 迁移是文件归属与导入路径调整；不得借机拆分大型页面、改视觉/文案、调整 route path/权限/懒加载或改变请求与缓存语义。
- 每批迁移后运行 `npm run lint`、全量/受影响 Vitest 测试和 `npm run build`；收尾核对 OpenAPI drift、旧路径引用、文档链接与 `git diff --check`。部分通过不得报告为全绿。
