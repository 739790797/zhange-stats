# 运行时目录（本文件入库，其余内容不入库）

应用运行时、模型、缓存、本地开发进程文件一律写在安装根 `data/`，**不要**写进 `backend/` 或 `frontend/`。
`frontend/src/features/guides/tarkov/data/` 是源码资源（如塔科夫地图 JSON），不是本目录。

启动时 `migrate_runtime_layout` 会把旧的 `var/`（以及曾经当 `DATA_DIR` 用的扁平 `data/`）拆进下表，并清根 `config.example/`、空壳旧目录、未使用的 TexTeller ONNX。不要再出现 `data/data`。根 `.env` 与可能不同的旧 `.secret_key` 不自动删。

| 子目录     | 用途                                                                                                                                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runtime/` | `DATA_DIR`：`.secret_key`、应用 JSONL 日志、更新锁 / `update-tmp`（下载校验与解包）、安装令牌 `setup-token`（向导完成即删）、SQLite 时的 `zhange.sqlite`                                                              |
| `uploads/` | `UPLOAD_DIR`：站内头像 `avatars/`、酒馆配图/附件 `articles/`                                                                                                                                                          |
| `models/`  | 下载权重：TexTeller（公式识别）。截图识别下线后，旧的 RapidOCR / EasyOCR 权重与 `ocr_REVISION` / `key_ocr_REVISION` 启动时自动删除                                                                                    |
| `repos/`   | 上游仓的浅克隆，包括 EndfieldData、明日方舟游戏表和图片、Tarkov SVG 地图、摸鱼合集外部游戏仓（`moyu-*`）。任务管理可按仓同步，周期和超时见[部署文档](../docs/deploy.md#上游数据仓)。此目录由 Git 忽略，备份排除 |
| `run/`     | `run` / `restart` 的 pid 与 stdout（Windows 与无 systemd 的 Linux）                                                                                                                                                   |
| `backups/` | `backup` 默认输出目录                                                                                                                                                                                                 |
| `mariadb/` | Windows 便携 MariaDB（发行包 `dist/`、数据目录 `data/`、`provision.json`）                                                                                                                                            |
| `cache/`   | pytest / Vite / pip / Hugging Face 缓存、`PYTHONPYCACHEPREFIX`、工作台 Playwright profile。启动时会把家目录里**战鸽能认出来的**权重拷进来（TexTeller 仓库）；不搬整个 `~/.cache/huggingface`                          |
| `tmp/`     | 备份 / 恢复暂存、进程 tempfile（`TMPDIR`）                                                                                                                                                                            |

明日方舟从 `repos/arknights-game-data/zh_CN/gamedata/excel/` 读取国服游戏表，从 `repos/arknights-game-resource/` 下的 `avatar/`、`portrait/`、`item/`、`skill/`、`enemy/`、`skin/` 读取 PNG。两个目录都检出各自分支的完整工作树，现有图片仓的正确克隆可直接复用。

备份（`scripts/common/backup_util.py`）打包 `manifest.json`（版本、库引擎、Alembic 版本）、库（MySQL/MariaDB 为 `zhange.sql`；SQLite 用在线备份 API 拷一致副本）、`config/`、根 `.env`（若有）与 `runtime/`、`uploads/`、`models/`。`runtime/` 下跳过 `update-tmp/`、`update.lock`、`setup-token`、`tmp/`、`cache/`、`tarkov_pw_profile/`，`uploads/` 下跳过 `.transactions/`，`models/` 跳过下载中的 `*.part`，全程跳过 `__pycache__` 与符号链接；不打包 `cache/`、`repos/`、`run/`、`tmp/`、`mariadb/`、`backups/`。

卫戍协议的 `runtime/stronghold/` 随站点备份保存。`catalogs/` 存放按内容哈希去重的 gzip 历史配置，`source-archives/` 可保存有来源与摘要的基准配置，`assets/` 存放图片。恢复时配套使用同次备份的数据库与文件。

`frontend/src/shared/api/generated/` 是提交进仓库的 OpenAPI 契约，不是缓存。
