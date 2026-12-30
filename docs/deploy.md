# 生产部署

产品介绍见根 [`README.md`](../README.md)。安全与 Redis 见 [`security.md`](security.md)。改表见 [`database.md`](database.md) 与 [`backend/alembic/README.md`](../backend/alembic/README.md)。

## 上游数据仓

上游仓的浅克隆统一放在安装根 `data/repos/`。终末地和塔科夫（地图 SVG）仓通过「外部仓库更新」任务每天 03:50 同步默认分支。任务旁的 GitHub 图标打开对应仓库。游戏表、明日方舟站内 PNG 和地图 SVG 读取已同步的本地副本。缺仓时 API 返回统一提示并引导到「任务管理 → 任务配置」手动同步。

「任务管理 → 任务配置 → 森空岛 → 明日方舟」提供两个独立的资源同步任务。

- 「游戏数据同步」沿用 `arknights_repo_sync` 的配置和执行记录。克隆 `master` 到 `data/repos/arknights-game-data/`，提供国服图鉴、签到物品映射和卫戍协议游戏配置。每次成功同步都会校验图鉴，图鉴缺失、旧版首次校验或表内容更新时才入库。入库失败保留原图鉴，下次重试。上游为 [Kengxxiao/ArknightsGameData](https://github.com/Kengxxiao/ArknightsGameData)。
- 「图片资源同步」使用 `arknights_assets_repo_sync`。克隆 `main` 到 `data/repos/arknights-game-resource/`，可复用已有的正确克隆，更新站内 PNG。它只记录仓库同步结果。上游为 [yuanyan3060/ArknightsGameResource](https://github.com/yuanyan3060/ArknightsGameResource)。

两个任务各自开关、调整周期与超时、手动运行和查看日志。默认每 60 分钟检查对应分支的提交，发现变化才拉取并检出。各自默认超时 30 分钟，可配置为 1–1440 分钟。首次缺仓直接浅克隆并检出分支的完整工作树。手动运行会拉取并重新检出，即使提交未变。查询和拉取远端期间仍可读取上次成功检出的本地资源。

明日方舟「干员上线时间同步」默认每天 04:15（北京时间）同步 PRTS Wiki 的[干员上线时间一览](https://prts.wiki/w/干员上线时间一览)与[客户端版本](https://prts.wiki/w/客户端版本)，据此分别展示客户端版本、干员预告主题、首发寻访途径及主要获取方式。两页数据合并校验后作为一份快照保存；任一请求或校验失败都会保留旧快照。管理员可在「任务管理 → 任务配置 → 森空岛 → 明日方舟」开关、改时、手动运行和查看执行记录；首次启用或升级后可手动运行一次以更新资料。

同步逐仓记录提交号或错误。下载失败时保留原工作树。已开始的检出发生错误时，同步任务尝试恢复上次提交，恢复阶段最多 5 分钟。新安装可手动运行对应任务完成首次同步。网络或 Git 恢复后，可等待下一次调度或手动重试。

`data/repos/` 由 Git 忽略且不进备份，恢复安装后等待同步任务重新克隆。

## Linux LXC（推荐）

单副本源码部署。`install` / `run` **不**自动装 MariaDB。首次启动进入安装向导：可选 SQLite（`data/runtime/zhange.sqlite`）或填写外部 MariaDB 连接串。生产支持 MariaDB 11.4+（CI 为 11.8），SQLite 仅用于开发和轻量部署；连接串使用 MySQL 方言，不支持 MySQL 8.0。存量 LXC 若根上还有 `.env` 的 `DATABASE_URL`，启动会迁入 `config/database.json`，不会重跑选库；迁完可以删掉 `.env`。可选本机 Redis（限流 / 扫码 KV；不配则进程内降级）。塔科夫物品 dump 约 20MB，落库前会压到数 MB，外部库用默认 `max_allowed_packet`（16M）即可；本机 MariaDB 仍按 64M 配。

```bash
git clone https://github.com/739790797/zhange-stats.git /opt/zhange-stats
cd /opt/zhange-stats
sudo bash scripts/linux/install.sh   # 系统包、venv、当前 VERSION 的预构建 static、systemd 单元
sudo bash scripts/linux/run.sh       # 向导未完成时会打印安装令牌
# 浏览器打开站点（公开前放 HTTPS 反代，见下文）；向导填安装令牌、选库并创建管理员
# 之后重启：sudo bash scripts/linux/restart.sh
# 之后更新：sudo bash scripts/linux/update.sh
```

已有远程 MariaDB：向导填 `mysql+pymysql://` 连接串，或把连接写进 `config/database.json`（不要覆盖已有文件以外的手工 JSON）。本机 MariaDB 若仍需要，手工跑 `scripts/common/provision_mariadb.py`。

- **Python 3.11+**：Debian 12 自带 3.11，Ubuntu 24.04 自带 3.12。系统 `python3` 更旧时先装 `python3.11` 与 `python3.11-venv`，再 `sudo ZHANGE_PYTHON=python3.11 bash scripts/linux/install.sh`。已有的 `backend/.venv` 低于 3.11 时脚本会停下，删掉它后重跑 `install`。
- **前端 static**：`static/` 不入库。`install.sh` 发现 `static/index.html` 不存在时，下载当前 `VERSION` 对应 Release 的 `zhange-stats-<VERSION>-static.tar.gz`，校验 sha256 后放进 `static/`（不需要数据库）；有 systemd 单元时 `run.sh` / `restart.sh` 也会补一次。下载失败只告警、后端照常启动，但页面在补上 `static/` 之前打不开。补救：`sudo bash scripts/linux/update.sh --static-only --proxy <GitHub 代理前缀>` 重试；主干上的 `VERSION` 可能还没发版，可 `git fetch --tags` 后检出已发布的 tag 再 `install`；或本机 `cd frontend && npm ci && npm run build`，把 `frontend/dist/` 里的文件复制到 `static/`。
- **安装令牌**：向导要求填写 `data/runtime/setup-token` 的内容（0600，只在服务器上）。`run.sh` / `restart.sh` 在向导未完成时把它打印出来；读不到时 `sudo cat` 该文件。向导完成后令牌自动删除。
- **属主**：以 root 跑 `install` / `run` / `restart` / `update` 时，建 venv、pip、npm、站点配置同步和更新器都以服务用户 `zhange` 身份执行（`runuser`）。脚本退出时（失败也算）会把安装树里属主不对的文件改回 `zhange`，`data/mariadb/` 除外。

### systemd 单元与 `config/systemd.env`

`install.sh` / `update.sh` 把 `scripts/linux/zhange-stats.service` 写进 `/etc/systemd/system/`。单元自带 `APP_ENV=production`。进程环境变量优先于 `config/app.json`，所以管理端「运行环境」里的 `APP_ENV` 对这个单元只读。生产模式下会话 Cookie 带 `Secure`：除了向导创建管理员那一次，用纯 HTTP 打开站点保持不了登录。公开前须放 HTTPS 反代（见「反代与静态资源」）。只想在内网用 HTTP 试用时，在 `config/systemd.env` 写 `APP_ENV=development` 再重启。

**停机预算**：服务单元保留 `TimeoutStopSec=30`。进入 ASGI 停机钩子后以单调时钟计 24 秒，前 20 秒以内停止接单、通知定时任务退出、并行收尾受管子进程、轮询和浏览器，余下时间关闭 HTTP、Redis 和数据库。等待请求排空、解释器退出也占 systemd 的总时长；钩子有界不等于所有外部操作都能取消。定时仓库下载可取消；已经开始的原地检出和失败恢复不在中途主动打断，异常终止后须核验工作树。非协作任务超时记录告警，残留 `queued` / `running` 在下次启动标记中断，不自动重放。部署前在隔离 Linux 实例用合成长任务执行服务停止和重启，核查 `journalctl`、退出状态、无残留子进程、中断记录与新调度，不能以 Windows 耗时替代该演练。

进程级变量写在 `config/systemd.env`，每行一个 `KEY=VALUE`。单元用 `EnvironmentFile=-` 读取，文件不存在也照常启动，同名时覆盖单元里的默认值。改完执行 `sudo bash scripts/linux/restart.sh` 生效。

| 变量                  | 单元默认     | 说明                                                                                                                             |
| --------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `APP_ENV`             | `production` | 见上                                                                                                                             |
| `UVICORN_HOST`        | `127.0.0.1`  | 默认仅本机回环监听（供本机反代转发）；反代在另一台机器上或需局域网直连时在 `config/systemd.env` 改成 `0.0.0.0`（或内网绑定地址） |
| `UVICORN_PORT`        | `8000`       | 监听端口                                                                                                                         |
| `FORWARDED_ALLOW_IPS` | `127.0.0.1`  | uvicorn `--proxy-headers` 只采信这些地址发来的 `X-Forwarded-For` / `X-Forwarded-Proto`。反代在另一台机器上时写它的 IP            |

单元另带 `--ws-max-size 4194304`（WebSocket 帧上限 4 MiB）、`NoNewPrivileges=yes`、`PrivateTmp=yes`、`ProtectSystem=strict`、`ReadWritePaths=__REPO_ROOT__`、`ProtectKernelTunables=yes`、`ProtectKernelModules=yes`、`ProtectControlGroups=yes`、`LockPersonality=yes`、`RestrictSUIDSGID=yes`、`CapabilityBoundingSet=`、`UMask=0027`（新文件只给属主和同组读）、`LimitNOFILE=65536`。若将 `DATA_DIR`、`UPLOAD_DIR`、`STATIC_DIR` 或 SQLite 文件放在安装树 `__REPO_ROOT__` 之外，需通过 systemd drop-in 额外追加 `ReadWritePaths`。存量安装要用上新单元，跑一次 `sudo bash scripts/linux/install.sh` 或 `update.sh`。管理端一键更新改不到 `/etc` 下的单元。

## Windows 本机部署

公开生产仍推荐 Linux LXC（管理端一键更新、systemd）。Windows 用于开发机或单机自托管。需要 Python 3.11+、Node 22.12+（Vitest 5 / Vite 8）。首次 `run` 打开向导选 SQLite 或外部 MariaDB。本机 MariaDB 改为手工 `scripts/common/provision_mariadb.py`（便携包仍落到 `data/mariadb/`）。

```powershell
git clone https://github.com/739790797/zhange-stats.git
cd zhange-stats
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\win\install.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\win\run.ps1
```

脚本不区分生产/开发、也没有 `-Production`。要当生产跑，在管理端「运行环境」或 `config/app.json` 设 `APP_ENV=production` 后重启。`install` / `run` / `restart` / `update` 都会检查依赖：`requirements.txt` / `constraints.txt` 与上次安装相同（`backend\.venv\.zhange-req.stamp`）就跳过 pip，`backend\.venv` 低于 Python 3.11 时停下。`install.ps1` 也会尝试下载当前 `VERSION` 的预构建 static；`run.ps1` 走 Vite（:6131），用不到它，只有配置了 `STATIC_DIR` 时后端才托管 `static\`。要补 static 时执行 `update.ps1 -StaticOnly -Proxy <GitHub 代理前缀>`。`run.ps1` / `restart.ps1` 在向导未完成时打印安装令牌。

## 更新方式

生产日常可用管理端「系统更新」（仅管理员；默认 `APP_ENV=production`，可用 `ALLOW_IN_APP_UPDATE` 覆盖）。主机脚本与管理端走**同一套** GitHub Release：

1. 下载源码包 `zhange-stats-<VERSION>-source.tar.gz` 与预构建 `static`，逐个校验 sha256：以 Release 资产自带的 digest 为准，并与 `SHA256SUMS` 交叉核对；两者不一致、缺失校验值或缺少源码包资产就中止（不再静默回退未校验的 GitHub zipball）。对端掐流会自动重试并尝试续传。默认目标是版本号最高的正式 Release（不含草稿与预发布），资产按完整文件名匹配。
2. 解压到 `data/runtime/update-tmp`，static 先解到 `static.new`。`requirements.txt` / `constraints.txt` 与上次安装不同（对照 `backend/.venv/.zhange-req.stamp`）才 pip；pip 失败时代码不动，当前版本继续运行。
3. 先给当前白名单代码做快照，再整棵替换（**增 / 改 / 删** `backend/app`、`alembic`、`scripts` 等）；`frontend/` 按文件同步（保留 `node_modules` / `dist`）；不碰 `config/` / `data/` / `.venv`（存量 `.env` 也不覆盖）。落盘后以及随后启动会清根 `config.example/`、`deploy/`、空壳旧目录、未使用的 TexTeller ONNX；**不会**删根 `.env` 或可能不同的旧 `.secret_key`
4. **先跑 Alembic 迁移**；落盘或迁移失败都从快照回滚代码、**不重启**（避免迁移挂死 → 502），`static/` 也不动
5. 迁移成功后把 `static.new` 换成 `static/`（旧版留在 `static.prev`），写入 pip 戳。管理端 **`os.execv` 同 PID 换码**；主机 `update`（root）会把 `scripts/linux/zhange-stats.service` 写进 `/etc` 再 `restart`（有 systemd 则 `systemctl`，否则 6130/6131）。管理端更新碰不到 `/etc`，跨版本升级（尤其是 0.5.x 升到 0.6.0 引入 `UVICORN_HOST=127.0.0.1` 与 systemd 沙盒加固）后请按需核对 `config/systemd.env` 并另跑一次 `sudo bash scripts/linux/install.sh` 刷新单元

```bash
sudo bash scripts/linux/update.sh              # 升到最新 Release
sudo bash scripts/linux/update.sh --check      # 只看是否有新版本
sudo bash scripts/linux/update.sh --version v0.5.3
sudo bash scripts/linux/update.sh --force      # 已是该版本也重新落盘
sudo bash scripts/linux/update.sh --no-restart # 只落盘，稍后自己 restart
sudo bash scripts/linux/update.sh --static-only            # 只补当前 VERSION 的预构建 static（不改代码、不要数据库、不重启）
sudo bash scripts/linux/update.sh --proxy <GitHub 代理前缀> # 直连 GitHub 不通时
```

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\win\update.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\win\update.ps1 -Check
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\win\update.ps1 -Version v0.5.3
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\win\update.ps1 -Force
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\win\update.ps1 -StaticOnly
```

安装树须属服务用户（`zhange`）可写；勿用 root 手改代码属主。`update.sh` 以 `zhange` 身份跑更新器，结束时（失败或 `--no-restart` 也一样）把属主修回 `zhange`。应用内更新仅管理员。

下载被中断、或迁移半完成 / 历史 **Alembic 双 0056** 导致进程起不来、无法用管理端更新时，在主机安装树内跑 `update`（不要用 curl 管道拉外部脚本覆盖本机）。Git 工作树应急仍可用 `git pull` 后 `install` + `restart`；正式安装只吃上一成功 GitHub Release，`git pull` 主干可能含尚未过门的提交。

### 摸鱼云存档版本切换（`20261225_0145`）

切换前完成备份并暂停摸鱼写入，提示用户先保存或导出未同步进度、关闭旧标签页。数据库迁移、API、桥接脚本和前端应一并切换，不混跑新旧写入逻辑；升级后重新加载游戏。迁移保留现有存档，不推算旧版物理删除前的版本。新版清空后仍保留版本号，旧客户端未传版本不能重建或删除。回退前先停写并核验备份及版本兼容性；存在已重置记录时迁移会拒绝降级，不要删除标记行或直接恢复旧写接口。详见[存档协议](security.md#摸鱼合集)。

### 米游社签到身份切换（`20261225_0146`）

停止所有旧版进程及签到调度，先备份，再迁移并整体切换。旧日志没有可信账号键，保持 `NULL`，不猜测归属或用于当前账号的补奖、日历和调度。新版允许同一成员同一天不同账号存在相同角色键，旧版读写不兼容。降级遇到重复旧键会拒绝执行；不要删除或合并这些行强行通过。回退前先停写，在隔离副本检查冲突、备份可用性及新增记录的处理方案。

### 塔科夫战局身份切换（`20261225_0147`）

暂停导入并备份。迁移在改表前只读检查旧键一致性、同用户目标键冲突及字段长度；失败时只列出前 20 项行号，保留原记录并人工核对，不用真实日志推算缺失后缀。旧键按库内已有字段转换，已截断的历史不能自动补齐；长 ID 或目录再次导入会保留为独立记录。不要并行运行旧写端。回退须停写，确认降级预检通过且旧键可唯一表示所有记录，否则保留新版或在隔离环境验证迁移前备份。酒馆分页另增只读接口，回退时先切回使用原评论列表的前端。

### 塔科夫收集布局切换（`20261229_0148`）

暂停布局和勾选写入并备份，核对账号、模式、布局标记、摆放和勾选，保留浏览器草稿。先迁移并提供带版本的读取，再启用新版编辑器。旧页面可读，缺少版本或版本已过期的保存返回 409，需刷新核对。新版页面从旧服务读不到版本时会暂停保存。只有历史勾选的账号首次保存时，先列出将移除的勾选并由玩家确认。若旧端在此期间改动了移除清单，保留草稿并重新加载核对。不要混跑仍会无条件覆盖布局的旧服务。

回退前再次停写并核对冲突记录。只要存在非零版本，就保留该列和兼容读取，禁止将版本归零或删除标记来强行降级。未核清增量前不要恢复旧写入。

### 塔科夫任务进度切换（`20261229_0149`）

暂停手动编辑和日志同步，备份并按账号、模式核对边界行、任务状态、目标与取消记录。迁移为旧边界增加初值 0 的序号。先提供带版本的读取，再启用新版写入。旧页面可读，普通写入缺版本时收到 409，须刷新核对后重新操作。禁止混用仍接受无条件写入的旧服务。

回退时先停写，保留草稿和冲突记录，回切兼容读端。存在非零序号时禁止删列或归零，须在隔离库中验证备份并核账。

### 头像文件切换

固定头像路径与 `user_files.serial` 保持不变。确保 `UPLOAD_DIR/.transactions/` 可写，和 `avatars/` 在同一文件系统上，支持排他文件锁和原子重命名。只公开 `avatars/` 与 `articles/`，不能把整个上传根目录交给反代。路径锁在事务结束时释放，`.lock` 文件可以保留，不要在服务运行中删除。

文件切换在数据库最终提交前，普通失败由事务补偿；不承诺进程被强杀、断电、提交结果不明或磁盘故障时跨数据库与文件系统原子。异常退出、出现 `user file restore failed` 或遗留 `.bak` / `.tmp` 时，暂停头像写入，保留现场，对照同一时点备份、成员头像 URL、`user_files` 状态及大小和实际文件逐一核对；不得批量覆盖或删除未知副本。回退前同样停写核对，避免新旧版本同时写固定路径。

## 发版

对外可见的版本 = **质量门绿之后写上的 GitHub Release**。门红则 `publish-release` 不跑：不新建、不覆盖 tag，生产「检查更新」仍是上一成功版，**和没发一样**。

推送到 `main` 时，CI 先跑 `frontend-quality`、`backend-tests`（ruff + pytest）、`backend-migrate-mariadb`（MariaDB 上验证卫戍战报统计、两次 `run_migrations()`、`alembic check`、迁移测试）、`openapi-drift`；全部通过后才按根目录 `VERSION` 发 Release（tag `v{VERSION}`，建在本次提交上），上传三个资产：

- `zhange-stats-{VERSION}-static.tar.gz`：预构建前端，含 `licenses/fonts/` 下的字体许可证
- `zhange-stats-{VERSION}-source.tar.gz`：`git archive` 源码包，单一顶层目录 `zhange-stats-{VERSION}/`，含构建所需的设计系统源码
- `SHA256SUMS`：上面两个文件的 sha256，更新器与资产 digest 交叉核对

Release 发出后不再改动：tag `v{VERSION}` 已存在时（包括上次发到一半），`publish-release` 只留一条 notice「bump VERSION to release」然后跳过，不覆盖、不补传资产。

- 同一轮发版用同一个 `VERSION` 修到绿；绿之前不会建 tag。发出去以后再要发，就得改 `VERSION`。
- 发到一半失败（tag 已建、资产不全）：改 `VERSION` 重新发，不要手工补传资产或打 tag。
- 只有准备让生产看见新版本时才改 `VERSION`。
- 只在 `main` 上发版；在别的分支手动触发 workflow 只跑质量门。
- 不要在 CI 红时点管理端更新，也不要手工打 tag。
- workflow 默认只给只读 token，只有 `publish-release` 有 `contents: write`；第三方 action 钉 commit SHA，行尾注释是版本号，升级时一起改。

安装与一键更新吃的是 Release 源码包 + static，不是红掉的 `main` 提交。

## 部署形态

单 `app` 进程。APScheduler、签到/Steam 进程内锁、启动时 Alembic 迁移均非多实例安全。水平扩展前须另行解决调度选举、共享 `DATA_DIR`/`SECRET_KEY`、迁移单点，以及共享 `REDIS_URL`。**当前请保持单 `app` 副本**。

联机大厅房间 WebSocket（`raid_room_hub`）与三狗位置推送（`goon_tracker_hub`）均为**进程内广播**：多 `app` 副本时 REST 写与 WS 可能落在不同进程，房间事件或出没更新会丢。扩容前须改为 Redis pub/sub（或同类跨进程总线）；在此之前勿水平扩展联机大厅所在服务。

除 APScheduler 调度任务外，进程启动时还会拉起两个塔科夫后台守护轮询线程（停机时随 `_shutdown_background` 有界退出）：`online_players` 每 5 分钟采集 Steam 官方 `appid=3932890` 在线人数写入 `tarkov_online_player_samples` 并自动清理超过 7 天的历史样本；`trader_restock` 每 3 分钟带 `If-Modified-Since` 轮询 `json.tarkov.dev/{regular|pve}/traders` 并缓存于进程内内存。

自 `20261230_0150`（DEC-019）起，新装或迁移后不再自动向空 `tarkov_map_places` 表种入地名快照；如需导入，由管理员调用只读预览（`seed-preview`）并显式确认快照版本后导入对应空地图。

持久化目录：`config/`（站点设置，gitignore）。模板在 `scripts/config.example/`，每个 JSON 有 `_version`；`install` / `run` / `restart` / `update` 与启动会把模板里的新键补进已有文件，不覆盖用户值，也不会用模板新建 `database.json`。`data/runtime/`（含 `.secret_key` 与日志、SQLite 时的 `zhange.sqlite`）、`data/uploads/`、`data/models/`（TexTeller 权重）。更新白名单不会覆盖 `config/` 与 `data/`。存量安装第一次启动会把旧 `var/` 迁进这套布局，并把根 `.env` 与库内 `system_configs` 迁入 `config/`：只填仍是模板默认值的设置组，管理员改过的组原样保留，每个库只迁一次（标记 `system_configs.legacy_config_imported`）；迁完可删 `.env`。早年把扁平 `data/` 当 `DATA_DIR` 的安装也会在启动时迁进 `data/runtime/`。相对路径相对安装根，不要往 `backend/`、`frontend/` 写 data/uploads。

公式识别用 [TexTeller](https://github.com/OleehyO/TexTeller) 的 ONNX 权重，推理走 `onnxruntime`（主依赖），不必再装官方 `texteller`（torch）。权重可更新：启动时若本地没有会后台补齐；之后由任务配置「公式识别模型」对照镜像上的 `OleehyO/TexTeller` 定时同步。默认走 `https://hf-mirror.com`。

截图文字识别（钥匙箱、局前任务）已下线，不再依赖 torch / easyocr / rapidocr / opencv。升级时安装脚本与管理端更新会从老 venv 卸掉这些包，启动时删掉 `data/models/rapidocr`、`data/models/easyocr`、`data/models/ocr_REVISION`、`data/models/key_ocr_REVISION`、`data/cache/torch`、`data/cache/easyocr`、`data/cache/paddleocr` 与旧的 `config/ocr.json`（TexTeller 权重不动）。

健康检查：`GET /health` 返回 `status` / `database` / `scheduler` / `version`；未选库时 **HTTP 200** 且 `status=setup`、`database=unconfigured`。数据库不通时为 `degraded` 且 **HTTP 503**。数据库探测结果进程内缓存 1 秒，避免探针打满连接池。管理端「运行维护 → 运行环境」可改数据库 / Redis / `APP_ENV` / CORS，并探活当前进程的库与 Redis；公开引流前应在该页核对。SMTP 在「站点设置 → 邮箱设置」。

塔科夫工作台中间用 dump 枪图做底板，在图上点槽位换配件，默认不依赖本机 Chrome。`patchright` 钉死在 `requirements.txt` 里，仅当显式打开 `TARKOV_WORKBENCH_IMAGE_GEN=true` 时才会拉浏览器做出图代理。

### 明日方舟官网寻访归档

`arknights_gacha_sync` 默认启用。后台每分钟扫描到期角色，成功后默认间隔 60 分钟再次同步。管理员可通过「任务配置」调整同步间隔或停用任务。同步只覆盖已绑定森空岛且加入本站的明日方舟角色，与自动签到开关独立。每个寻访分类从最新十条开始翻页，读到上次完整同步的记录后额外检查一页。大批量补档分次续跑，官网限流时任务暂停请求 30 分钟。用户可在「抽卡分析」将当前角色加入待同步队列。

## 公开运营检查

对外宣传（例如 B 站）前核对这些项。应用不探测备案状态。

| 项                   | 期望                                                                                                                                                                                                                                                                       |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_ENV=production` | systemd 单元默认就是；弱管理员口令拒绝启动；关闭 Swagger；禁止 `ALLOW_EMAIL_CODE_LOG`；会话 Cookie 带 `Secure`，站点须走 HTTPS                                                                                                                                             |
| 安全头 / HSTS        | 反代（及应用中间件）有 `X-Content-Type-Options`、`Referrer-Policy`、`X-Frame-Options DENY`、`Permissions-Policy`；HTTPS 下 HSTS                                                                                                                                            |
| 最近一次成功备份     | `scripts/linux/backup.sh` 产出日期；演练 restore 的日期记在运维笔记即可                                                                                                                                                                                                    |
| `REDIS_URL`          | 生产应配置；否则限流与短时 KV 只在本进程内存，重启即丢                                                                                                                                                                                                                     |
| 客户端 IP            | 单元用 `--proxy-headers` + `FORWARDED_ALLOW_IPS=127.0.0.1`：本机反代时限流已按真实 IP 计，`TRUST_X_FORWARDED_FOR` 保持默认 `false`；反代在别的机器上时把它的 IP 写进 `config/systemd.env` 的 `FORWARDED_ALLOW_IPS`。直接暴露 uvicorn 时不要设 `TRUST_X_FORWARDED_FOR=true` |
| SMTP                 | 邮箱注册要能发出验证码；管理端「邮件」里 `configured`                                                                                                                                                                                                                      |
| 条款                 | 站内 `/legal/terms`、`/legal/privacy`；片尾写明非官方、非作弊                                                                                                                                                                                                              |
| ICP 备案             | 国内公开站点在管理端「安全设置」或 `ICP_BEIAN_NO` 填写备案号；留空则全站页脚不展示                                                                                                                                                                                         |
| 管理端核对           | 「运行维护 → 运行环境」：数据库 / Redis；生产未配 Redis 会标降级。SMTP 在邮箱设置                                                                                                                                                                                          |
| 规范对齐             | 安全头、备份、Cookie/CSRF、CSP 等见 [`hardening-roadmap.md`](hardening-roadmap.md)（已落地）                                                                                                                                                                               |

联机大厅为单进程内存 WebSocket，不要承诺可水平扩展。宣传口径走「队友协作勾任务 / 标点」，不要把截图同步说成实时雷达。请求次数限流默认开启（`config/app.json` 的 `RATE_LIMIT_ENABLED`，紧急时可在「运行环境」关闭），额度见 [`security.md`](security.md)；开了 `TRUST_X_FORWARDED_FOR` 时取 `X-Forwarded-For` 最右一跳。

## 反代与静态资源

推荐在 uvicorn 前面放 nginx / Caddy：gzip（或 brotli）压缩 JSON API 与 `text/html`、`text/css`、`application/javascript`；`/assets/`（Vite hashed 文件名）长缓存 `Cache-Control: public, max-age=31536000, immutable`；`index.html` 用 `no-cache`。应用进程也会给 `/assets` 加 immutable 头，无反代时仍可命中浏览器缓存。

示例（nginx）。`add_header` 在有 `location` 时不继承，每个会返回用户响应的 location 都要写：

```nginx
gzip on;
gzip_types text/plain text/css application/json application/javascript text/xml image/svg+xml;

# 安全头（1 期）；CSP 先 Report-Only（7 期）。HSTS 仅 HTTPS。
map $scheme $hsts_header {
    https "max-age=31536000; includeSubDomains";
    default "";
}

location /assets/ {
    alias /opt/zhange-stats/static/assets/;
    expires 1y;
    add_header Cache-Control "public, immutable";
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
    add_header X-Frame-Options "DENY" always;
    add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;
    add_header Strict-Transport-Security $hsts_header always;
    add_header Content-Security-Policy-Report-Only "default-src 'self'; script-src 'self' https://static.geetest.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self' ws: wss: https:; font-src 'self'; frame-src 'self' https://static.geetest.com https://gcaptcha4.geetest.com; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; report-uri /api/csp-report" always;
}

location / {
    # 应用默认请求体上限 8MB；酒馆单张配图可达 20MB，需另留 multipart 表单余量
    client_max_body_size 24m;
    proxy_pass http://127.0.0.1:8000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 360s;
    proxy_send_timeout 360s;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
    add_header X-Frame-Options "DENY" always;
    add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;
    add_header Strict-Transport-Security $hsts_header always;
    add_header Content-Security-Policy-Report-Only "default-src 'self'; script-src 'self' https://static.geetest.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self' ws: wss: https:; font-src 'self'; frame-src 'self' https://static.geetest.com https://gcaptcha4.geetest.com; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; report-uri /api/csp-report" always;
}
```

`/assets/` 的 `alias` 要 nginx 进程能读到安装树：`install.sh` 把安装根设为 `750`（属 `zhange`），单元 `UMask=0027`，nginx 的 `www-data` 默认进不去，会返回 403。二选一：`sudo usermod -aG zhange www-data` 后重启 nginx；或者删掉这个 `location`，让应用出 `/assets`（应用同样带 immutable 头）。反代与 uvicorn 不在同一台机器时，需在 `config/systemd.env` 同时配置 `UVICORN_HOST=0.0.0.0`（或内网监听地址，因单元默认只绑 `127.0.0.1`）以及反代 IP 到 `FORWARDED_ALLOW_IPS`，否则外部反代连不上或 `X-Forwarded-Proto` / `X-Forwarded-For` 不被采信。

应用进程也会发同一套头与 `X-Request-ID`（无反代时仍可用）。把 `CSP_ENFORCE=true` 后，应用改发 `Content-Security-Policy`；nginx 把上面的 `Report-Only` 换成 enforce 名。观察 `zhange.csp` 日志无误杀联机 WS / 地图 / KaTeX / 极验后再 enforce。策略须放行 `static.geetest.com` 脚本与 iframe，以及 `worker-src 'self' blob:`（地图等仍可能用 Worker）。

## 备份与恢复

对象：`config/`、`data/runtime/`（含 `.secret_key` 与 SQLite 时的 `zhange.sqlite`）、`data/uploads/`、`data/models/`，外加 `manifest.json`（备份时的 `VERSION`、库里的 Alembic 版本、代码的迁移 head）。MySQL/MariaDB 另打 `zhange.sql`（`mysqldump --single-transaction`，utf8mb4；密码只经 `MYSQL_PWD` 交给客户端，不进命令行）。SQLite 用在线备份 API 取一致副本，不直接拷正在写的库文件与 `-wal`；库文件配在 `data/` 之外时也会打进归档，恢复时写入所选目标路径。不打包：`data/runtime/` 下的 `update-tmp/`、`update.lock`、`setup-token`（以及旧布局遗留的 `tmp/`、`cache/`、`tarkov_pw_profile/`），`__pycache__`、下载到一半的权重 `*.part`，以及 `data/cache`、`data/tmp`、`data/run`、`data/mariadb`。若备份里还有 `.env` 会打包装上以便迁入；旧 tar 里的 `var/data`、`var/uploads` 恢复时会落到新布局。

备份与恢复的实际工作由 `scripts/common/backup_util.py` 完成（只用标准库，系统 Python 即可，不再依赖 `tar` 命令）。归档权限 `0600`，备份目录 `0700`。

- 备份：`sudo ./scripts/linux/backup.sh`（读 `config/database.json` 或环境变量 `DATABASE_URL`，默认写到本安装树 `data/backups/zhange-时间戳.tar.gz`，保留 14 天；以 root 运行时会自动切到 `zhange` 服务用户执行备份，避免 SQLite 产生 root 属主 `-wal`/`-shm`）。可用 `ZHANGE_BACKUP_DIR`、`ZHANGE_BACKUP_KEEP_DAYS` 覆盖。Windows：`scripts\win\backup.ps1`。未选库、引擎不支持、SQLite 文件缺失、为空或快照校验失败、MySQL 导出失败或导出文件为空时，完整备份以非零状态退出，不发布也不轮转。仅凭文件名和日期不能证明可恢复。
- 仅文件：显式设置 `ZHANGE_BACKUP_FILES_ONLY=1`（直接调用 Python 时为 `backup --files-only`）。仅打包 `data/uploads/` 和 `data/models/`，清单标记 `engine=files`，以 `files-zhange-` 前缀独立轮转。恢复只切换包中包含的这两棵树，不替换配置和运行目录；若操作范围包含目标 SQLite，直接拒绝。此包不能代替完整备份。
- 恢复：`sudo ZHANGE_RESTORE_CONFIRM=YES ZHANGE_RESTORE_ARCHIVE=/opt/zhange-stats/data/backups/zhange-时间戳.tar.gz ./scripts/linux/restore.sh`。顺序：安全解包 → `inspect` 只读预检清单、引擎、实际载荷、目标与版本 → 停应用 → `load-db --install-files` 复检并导库、替换目录 → 修属主 → 启动。预检失败不停止服务。SQLite 快照须独立可读且通过 `quick_check`；切换时保留旧目录、外置库及其日志文件，待新库通过读检才清理。切换或读检异常会尝试逆序回滚，失败时保留日志所指的暂存目录。停服后失败须人工核查再启动；文件回滚不能撤销 MySQL 已执行的导入或清库。Windows 同样设置这两个环境变量后执行 `scripts\win\restore.ps1`。
- 跨机与演练安全护栏：恢复默认优先使用外部 `DATABASE_URL` 或目标机现有的 `config/database.json`，且不会用归档内的 `config/database.json` 覆写目标机连接配置；当目标机尚未配置数据库、回退读取归档内指向**远端主机**的 `database.json` 时，会默认拒绝静默导库以防误覆写线上库（确需写回原远端库时显式设置 `ZHANGE_RESTORE_ALLOW_REMOTE_ARCHIVE_DB=YES`；确需用归档内数据库配置覆写本机时设 `ZHANGE_RESTORE_USE_ARCHIVE_DB_CONFIG=1`）。归档配置指向安装树外的 SQLite 时，须先用目标机配置或 `DATABASE_URL` 指定外置路径。跨版本回滚需先清目标库残留新表可设 `ZHANGE_RESTORE_CLEAN_DB=1`；演练仅恢复不自动拉起服务可设 `ZHANGE_RESTORE_NO_START=1`。
- 版本核对只告警、不拦：备份的 `VERSION` 与当前代码不同会提示；库的迁移版本在当前代码里找不到（备份比代码新）时，恢复后应用起不来，应先 `update` 到备份时的版本或更新的版本；库比代码旧则启动时自动迁移。没有 `manifest.json` 的旧备份仅跳过版本比对，不能跳过数据库检查。
- 旧包兼容：仅接受与目标引擎匹配的非空 `zhange.sql`，或在 `data/runtime/zhange.sqlite`、`var/data/zhange.sqlite`、目标库在安装树内的相对路径中唯一可确定的独立 SQLite 快照。多候选、混入另一引擎载荷、只有文件、清单损坏或未知格式一律拒绝，不把坏清单当成旧包。请先在隔离目录核实来源和内容，勿通过删除清单绕过校验。
- systemd timer 示例（每日 03:15）：

```ini
# /etc/systemd/system/zhange-backup.service
[Service]
Type=oneshot
User=zhange
ExecStart=/opt/zhange-stats/scripts/linux/backup.sh

# /etc/systemd/system/zhange-backup.timer
[Timer]
OnCalendar=*-*-* 03:15:00
Persistent=true
[Install]
WantedBy=timers.target
```

演练：在非生产机预先配置临时库（`config/database.json` 或 `DATABASE_URL`，可配合 `ZHANGE_RESTORE_NO_START=1`）执行 restore，核对配置与数据后启动并确认能登录；把成功日期记在运维笔记即可，不必把备份文件提交进仓库。

请求排障：响应头 `X-Request-ID` 与 journal / 平台日志同一编号。前端白屏会 `POST /api/client-errors`（需登录，限流），写入运行时日志。用户等待时间看管理端「用户等待」（`POST /api/client-rum`）。何时该打 logger 见 [`logging.md`](logging.md)。
