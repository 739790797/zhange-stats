# 数据库表结构

改表须新增 Alembic 迁移，并更新本文总览。细节以 `models/` + `alembic/versions/` 为准。迁移流程见 [`backend/alembic/README.md`](../backend/alembic/README.md)。引擎在安装向导选定：生产官方数据库为 **MariaDB 11.4+ / 11.8 LTS**（走 Alembic 迁移，不支持 MySQL 8.0）；SQLite（`data/runtime/zhange.sqlite`，首次 `create_all` + `stamp head`）仅用于本地开发与轻量部署。站点设置在安装根 `config/*.json`，不在这些表里。

```
users 1 ── 1 members ── * play_sessions / presence_segments
                      └── 0..1 skland_binds ── * skland_checkin_logs
                                         └── * skland_attendance_raws
                                         └── * endfield_attendance_raws
                                         └── * endfield_box_raws
                                         └── * arknights_box_snapshots
                                         └── * arknights_rogue_raws（历史缓存）
                      └── * arknights_stronghold_roles ── * arknights_stronghold_records
users ── * arknights_gacha_profiles ── * arknights_gacha_pulls / arknights_gacha_official_pulls / arknights_gacha_sync_states（用户私有抽卡历史与同步断点）
                      └── 0..1 taygedo_binds ── * taygedo_checkin_logs
                                         └── * taygedo_attendance_raws
                                         └── * exastris_box_raws
                      └── 0..1 exilium_binds ── * exilium_checkin_logs
                      └── 0..1 kujiequ_binds ── * kujiequ_checkin_logs
                                         └── * kujiequ_attendance_raws
                                         └── * kujiequ_ww_box_raws
                      └── 0..1 mihoyo_binds ── * mihoyo_checkin_logs
                                         └── * mihoyo_attendance_raws
                      └── * checkin_role_prefs（按平台/角色加入本站 + 自动签到）
system_configs · register_challenges · oauth_exchange_tickets · job_runs ── * job_run_logs · steam_apps · rum_samples
arknights_operators · arknights_catalog_meta · game_schedule_raws
arknights_stronghold_matches ── * arknights_stronghold_participants / arknights_stronghold_match_aliases / arknights_stronghold_records
arknights_stronghold_records ── * arknights_stronghold_view_bonds / arknights_stronghold_record_aliases
skland_binds ── * arknights_stronghold_sync_targets
arknights_stronghold_activities · arknights_stronghold_versions · arknights_stronghold_sync_control
tarkov_items_raws · tarkov_maps_raws · tarkov_tasks_raws · tarkov_traders_raws
tarkov_hideout_raws · tarkov_barters_raws · tarkov_crafts_raws
guide_raws · guide_token_translations · guide_token_translation_syncs
tarkov_ammo · tarkov_guns
tarkov_raid_rooms ── * tarkov_raid_room_members / tarkov_raid_room_task_claims / tarkov_raid_room_key_brings / tarkov_raid_room_objective_dones / tarkov_raid_room_marks
tarkov_map_places · tarkov_online_player_samples
tarkov_user_key_owns · tarkov_user_collection_owns · tarkov_user_collection_layouts · tarkov_user_collection_placements · tarkov_user_hideout_levels · tarkov_user_profiles · tarkov_user_task_dones · tarkov_user_task_starteds · tarkov_user_task_faileds · tarkov_user_task_objective_dones · tarkov_user_task_resets · tarkov_user_task_cleareds · tarkov_user_raid_logs · tarkov_user_raid_preps · tarkov_user_map_filters
users ── * user_files（用户附件登记；酒馆 `articles/`、头像 `avatars/`）
users ── * articles ── * article_comments
users ── * article_authors（酒馆作者白名单）
users ── * autochess_runs / autochess_snapshots（战鸽自走棋对局存档、排行榜与异步 PVP 镜像池）
autochess_runs ── * autochess_rounds（每局每回合的固定关卡）
articles * ── * article_categories / article_tags（链接表 article_category_links / article_tag_links）
articles ── * article_versions
```

<!-- prettier-ignore -->
| 表 | 用途 |
| --- | --- |
| `users` | 账号、`role`（权限唯一来源）、邮箱验证；API 仍返回派生字段 `is_admin`。注销为 **anonymize**：保留 `id`，`anonymized_at` 非空，邮箱清空、用户名改为 `deleted_{id}`、显示名「已注销用户」、口令改为不可用哈希、`role` 降为 user；成员行与平台 bind CASCADE 删除。已发布酒馆文保留 `author_user_id`，草稿物理删。`token_version`（int，默认 0）写进 JWT 的 `ver`：改密 / 重置密码 / 降级 / 注销 / 退出所有设备时 +1，旧令牌随即失效 |
| `article_categories` | 战鸽酒馆文章分类；`slug` 唯一；`admin_only` 仅管理员能把文章标到该分类；`chip_color` 为文章卡片芯片色（`#RGB` / `#RRGGBB`，空则前端用默认蓝） |
| `article_tags` | 战鸽酒馆文章标签；`slug` 唯一 |
| `articles` | 酒馆文稿：`slug` 唯一、`body` / `body_format`（`markdown` / `html`）、`status`（`published` / `draft`）、`author_user_id` ON DELETE SET NULL。删除为物理删除（评论 / 版本 / 分类标签关联 CASCADE） |
| `user_files` | 用户附件登记：`serial` 唯一对外流水号（`UF`+零填充 `id`，不进公开 URL）、`namespace`（`articles` / `avatars`）、`rel_path` 相对 `UPLOAD_DIR` 唯一（酒馆 `articles/{yyyy}/{mm}/{uuid}.ext`；头像提交时覆盖 `avatars/{member_id}.jpg` 并复用原流水号）、`original_name` / `content_type` / `size_bytes`、`owner_user_id` 可空 ON DELETE SET NULL（盘上对不上成员的存量可无主；头像按文件名反查 `members`）、`visibility`（一期仅 `public`）、`status`（`stored` / `deleted`；删头像或注销标 deleted 并清盘）。正文/封面/头像 URL 仍嵌公开路径字符串；新上传走 `services/user_files`。启动时自动扫盘补行（幂等，不改已有 URL）；也可 `python -m app.services.user_files.backfill` |
| `article_authors` | 酒馆作者白名单；主键 `user_id` ON DELETE CASCADE。站点管理员不必入表即可发文；被勾选的普通用户可发文、编辑/删除自己的文章 |
| `article_versions` | 只记**已发布**正文快照；草稿保存不写版本。唯一 `(article_id, version_no)`；恢复某一版会写回正文，若当前仍是已发布再追加一条。`article_id` ON DELETE CASCADE，`created_by_user_id` ON DELETE SET NULL |
| `article_category_links` / `article_tag_links` | 文章与分类/标签多对多 |
| `article_comments` | 酒馆评论（一层回复 `parent_id`）；`user_id` 可空（游客评用 `guest_name`）；ON DELETE CASCADE 随文章 |
| `autochess_runs` | 战鸽自走棋单局主表（`sqlite_autoincrement=True`）：`run_id` 唯一幂等键、`user_id` FK `users.id` ON DELETE CASCADE、`game_version` 规则版本号（存量历史统一回填 `v0.1`，模型/新局默认 `v0.2`）、`status`（`active` / `finished` / `abandoned`）、`round_reached`、`hp_remaining`、`cleared`、`is_endless`、`score`（服务端权威核算）、`final_board_json` / `final_items_json` / `final_context_json`（结算快照供抄作业）、`revision`（可空的 32 位十六进制存档版本，随写入原子更新）、`active_state_json`（进行中自动续玩存档，结算或注销时清空）。索引 `(user_id, status)`、`(status, game_version, score, finished_at)` |
| `autochess_snapshots` | 战鸽自走棋异步 PVP 镜像池（`sqlite_autoincrement=True`）：记录各回合合法备战快照（`run_id` 仅为检索/去重键，故意不建 `autochess_runs` 外键以解耦镜像池与对局存档生命周期；`user_id` FK `users.id` ON DELETE CASCADE、`pool_version` 版本隔离字段、默认 `1`/V5 为 `2`、`round_num`、`power_rating`、`board_json`、`items_json`、`combat_context_json`、`defender_wins`、`defender_losses`）。索引 `(pool_version, round_num, power_rating)`、`(round_num, power_rating)`、`user_id`、`run_id` |
| `autochess_rounds` | 复合主键 `(run_id, round_num)`，`run_id` 引用 `autochess_runs.run_id`（ON DELETE CASCADE）。`seed` 和 `opponent_json` 固定开战对手（空值表示本地按种子生成 PVE），`published` 记录我方是否已入池，`winner` 记录该回合已计入的守门结果。无自增 ID。 |
| `moyu_game_saves` | 摸鱼合集云端游戏存档：`user_id` FK `users.id`（显式命名 `fk_moyu_game_saves_user_id`，ON DELETE CASCADE）、`game_id`、唯一约束 `uq_moyu_game_saves_user_game(user_id, game_id)`、`storage_json`（游戏的 `localStorage` 快照，由桥接脚本拦截并完全入库）、`indexeddb_json`（可空，供 `IndexedDB` 存档镜像入库）、`save_bytes`（序列化体积，单条上限 4 MiB）、`revision`（单调递增的乐观并发版本号）、`is_deleted`（重置后保留版本，清空两类快照）。注销账号时物理删除对应行 |
| `members` | 档案、站内头像/昵称、Steam 绑定（含 `steam_persona_name` / `steam_avatar_url`）、QQ 互联（`qq_openid` 等）；`user_id` ON DELETE CASCADE |
| `play_sessions` | 游戏中会话（热力）；索引含 `(member_id, started_at)` / `(member_id, ended_at)` / `(source, started_at)` / `last_seen_at`（复合最左前缀覆盖 member_id，无单列 member_id）；`member_id` ON DELETE CASCADE |
| `presence_segments` | 离线/在线/游戏中（日时间轴）；索引含 `(member_id, started_at)` / `(member_id, ended_at)`；`member_id` ON DELETE CASCADE |
| `skland_binds` | 森空岛凭证（加密）；`auto_checkin` 为各角色偏好派生摘要；`checkin_hour` / `checkin_minute` 仅作旧数据种子（调度与上次执行以 prefs / logs 为准） |
| `checkin_role_prefs` | 各平台按角色的「加入本站」(`included`) 与自动签到开关/北京时间（`platform`+`game_code`+`role_uid`）；签到页与调度仅处理 `included`；`enabled` 另控自动签到。设定时分是入队时间：之后 30 分钟内，今天还没有成功 action 的成员留在队列里，每分钟按 `member_id` 取出 ceil(排队人数 / 窗口剩余分钟)；超出窗口不再补签。不另建队列表。调度索引 `(platform, enabled, checkin_hour, checkin_minute)` |
| `skland_checkin_logs` | 森空岛角色签到记录（展示路径打开页始终回源后 upsert；`source`=`status` 查询 / `action` 真正执行，不驱动产品 UI；含 `awards_text` / `awards_json`；调度可按今日成功态跳过；超期由 `job_runs_prune` 清理） |
| `skland_attendance_raws` | 明日方舟签到日历 GET attendance 原始 JSON（按 member+uid 最新一份；跨月或 force / 签到后回源） |
| `game_schedule_raws` | 活动日历上游原始 JSON（按游戏 `arknights` / `endfield` 各一份；读库优先；定时 / force 回源；失败或空列表不覆盖。终末地在 game-schedule 空列表时回源 fz.wiki「活动」页） |
| `endfield_box_raws` | 终末地 card/detail 原始 JSON（按 role 最新一份） |
| `endfield_attendance_raws` | 终末地签到日历 GET attendance 原始 JSON（按 member+role 最新一份；跨月或 force / 签到后回源） |
| `arknights_operators` | 明日方舟干员图鉴（自开源 character_table 同步） |
| `arknights_catalog_meta` | 图鉴同步元数据（单行，含版本与同步时间） |
| `tarkov_*_raws`（图鉴） | 命名：`tarkov_{resource}_raws`。回源只打 json.tarkov.dev（PVP=`/regular/`，PVE=`/pve/`），**不**请求 `api.tarkov.dev` GraphQL。每个 json 文件一张表。列完全相同：`id` 自增主键、`mode_id`（1=PVP / 2=PVE）、`lang`（主文件 `''`，locale 为 `zh`；barters/crafts 只有主文件）、`source` / `raw_json` / `synced_at` / `note`。唯一 `(mode_id, lang)`。失败不覆盖该行。栏目直接读对应 raw（已移除 `tarkov_overlay_raws`）。ORM 里 `raw_json` 为延迟加载（只读 `source` / `synced_at` 等元数据时不拉整列，表结构不变）。UTF-8 超过 4MiB 的 `raw_json` 存 `gz1:`（gzip 后再 base64），避免单条 UPDATE 超过 MySQL 默认 16MiB 包上限；明文旧行仍可读，读取走 `decode_raw_json`。详见 [工程约定](engineering-guidelines.md) 中的塔科夫数据边界。 |
| `tarkov_items_raws` | json.tarkov.dev `/items` + `/items_zh`。弹药/枪械派生与目录列表的 `source` / `synced_at` / `note` 读当前模式主文件行 |
| `tarkov_maps_raws` | json.tarkov.dev `/maps` + `/maps_zh`（含 mobs；地图与 BOSS 共用） |
| `tarkov_tasks_raws` | json.tarkov.dev `/tasks` + `/tasks_zh` |
| `tarkov_traders_raws` | json.tarkov.dev `/traders` + `/traders_zh`。报价从 items raw 的 buyFromTrader 现场解析 |
| `tarkov_hideout_raws` | json.tarkov.dev `/hideout` + `/hideout_zh` |
| `tarkov_barters_raws` | json.tarkov.dev `/barters` |
| `tarkov_crafts_raws` | json.tarkov.dev `/crafts` |
| `guide_raws` | 图鉴上游原文。主键 `id`；`game` + `resource` 唯一；`source` 是文件地址；`raw_body` 为原文（超过 4MiB 存 `gz1:`，与塔科夫同一套压缩）；`content_fingerprint` 为原文 UTF-8 内容的 SHA-256；`synced_at` / `note`。哈希未变不刷新 `synced_at`；旧行的哈希在下一次成功同步时惰性补齐。失败不覆盖该行。上游文件可先存为 raw，再由纯解析逻辑读取；塔科夫因 PVP/PVE × 语言仍用 `tarkov_*_raws`，不并进这张表 |
| `guide_token_translations` | 图鉴令牌译文缓存，一行对应一个 `game` + `target_language` + `context`。保存原文、原文指纹、目标译文和翻译状态；上下文用 SHA-256 索引避免索引长文本 |
| `guide_token_translation_syncs` | `game` + `target_language` 的最后成功快照标记，保存配置范围指纹、源清单指纹、快照内容指纹、单元数与变更时间；即使快照为空也能区分“已成功同步”与“尚未同步” |
| `tarkov_ammo` | 弹药派生读模型（按 `mode_id` 分列；主键 `(mode_id, item_id)`；含 `ammo_type` / `projectile_count`（弹丸数，默认 1） / `icon_link` / 初速 / 精度·后坐·流血修正 / 曳光 / 碎弹率 / 跳弹率） |
| `tarkov_guns` | 枪械派生读模型（按 `mode_id` 分列；主键 `(mode_id, item_id)`；口径/射速/人机/后坐/`allowed_ammo` 等） |
| `tarkov_raid_rooms` | 联机大厅房间：登录用户 `POST /raid-rooms` 创建（`public_id` 为 8 位 hex，兼容仍在库里的旧公开桌 `1`…`5` / `pve-1`…`pve-5`）。`listed=1` 且无密码的房出现在大厅分页列表（当前顶栏 `game_mode`、仍有人在座）；私密房 `listed=0`，可以不设密码，大厅不列出，凭房间码加入。`password_hash` 可空（bcrypt）；公开房禁止带密码。公开或私密在创建时确定，之后不能改。API 只回 `has_password` / `listed`，不回哈希。加入有密码的桌须在 join 带明文；已在座者再 join 不用。**未入座者 GET 房间只看到标题 / 模式 / 人数 / 是否要密码**（`map_slug` 恒为空，不含各人查看图），不含人员名单、房主 id、认领、标点、钥匙、目标完成与进度；公开大厅条目带在座昵称，以及从进程内存读出的每人地图与相位（战局或匹配用日志相位里的图，否则用查看图；不入库）。房间 WebSocket 在线集合区分网页与桌面，任一端连着即在线。写操作须入座；房间 WS 须已入座。创建 / join / 大厅列表 / 房间详情 / 写操作均启用 `platform_limiter` 限流（见 `docs/security.md`「塔科夫联机」）。大厅列表按 listed+无密码+有人在座过滤，过期座位定向回收，不全表加载。最后一人离开、房主清空、或断线超过 2 分钟被收回座位后删行（含成员/画板/勾选/钥匙/目标完成/密码）。第一位加入者成为房主；房主离开则转给最早在座者。房主可移除成员。**模式在建房时定死**（没有改模式的接口：改模式要清画板，前端也从不调用）。房间不再绑定当前地图，`map_slug` 留列但恒为空。每人查看图只在房间 WebSocket 内存里，刷新后由本机再报；换自己的图不清画板。索引 `(listed, game_mode, created_at)` 供大厅分页；恒为空的 `map_slug` 上的旧索引已删。`host_user_id` 可空，ON DELETE SET NULL |
| `tarkov_raid_room_members` | 当前在座人员（展示名快照）；复合主键 `(room_id, user_id)`；离开或被房主移除则删行。`last_seen_at` 入座、WS 连接/断开与 WS ping 时刷新；HTTP 拉房间不算心跳。WebSocket 在线集合里的人不踢；不在线且 `last_seen_at` 超过 **2 分钟**则收回座位。`started_task_ids_json` 为入座后上传的「进行中」任务 id（已去掉完成项），`task_progress_at` 为空表示尚未上传。索引 `last_seen_at` 供过期座位定向回收（只扫「可能过期」的房间）。`room_id` / `user_id` ON DELETE CASCADE |
| `tarkov_raid_room_task_claims` | 房间任务勾选并集署名；复合主键 `(room_id, task_id, user_id)`。同一任务可多人勾选。ON DELETE CASCADE |
| `tarkov_user_key_owns` | 用户仓库钥匙拥有（账号级）；复合主键 `(user_id, item_id)`。钥匙分类速查勾选「我有」；准备总结按在座成员展示谁拥有。ON DELETE CASCADE |
| `tarkov_user_collection_owns` | 用户 3×4 收集勾选（按 `game_mode`=`pvp`/`pve` 分开）；复合主键 `(user_id, game_mode, item_id)`。个人中心「3×4收集」标记已获得的收集者道具；写入摆放账时按格子里的道具整表对齐。ON DELETE CASCADE |
| `tarkov_user_collection_layouts` | 用户 3×4 收集摆放过账号（按 `game_mode`=`pvp`/`pve` 分开）；复合主键 `(user_id, game_mode)`。清空也保留标记。GET 返回 `saved` 和 `revision`，PUT 以 `expected_revision` 条件递增版本并在同一事务替换摆放和勾选。ON DELETE CASCADE |
| `tarkov_user_collection_placements` | 用户 3×4 收集摆放（按 `game_mode`=`pvp`/`pve` 分开）；复合主键 `(user_id, game_mode, item_id)`。`col`/`row`/`rotated` 为格子坐标。与布局标记一起按版本保存。ON DELETE CASCADE |
| `tarkov_user_hideout_levels` | 用户藏身处模块等级（按 `game_mode`=`pvp`/`pve` 分开）；复合主键 `(user_id, game_mode, station_id)`。个人中心规划器升降级；缺行时仓库视为 1（蓝边 / EOD 视为 4）、其余 0。降级级联压低仍依赖该模块的设施；蓝边仓库不低于 4。ON DELETE CASCADE |
| `tarkov_user_profiles` | 用户个人资料（按 `game_mode`=`pvp`/`pve` 分开）；复合主键 `(user_id, game_mode)`。`pmc_faction`=`bear`/`usec`（可空字符串）、`game_edition`=`standard`/`eod`（白边/蓝边）、`player_level` 1–79、`trader_levels` 为 slug→好感 1–4 的 JSON（不含 `btr-driver`）；`20261230_0153` 新增 `account_id`（`VARCHAR(32)`，默认空串）、`prestige_level`（`INTEGER`，默认 `0`）、`prestige_source`（`VARCHAR(16)`，默认空串：`""`/`"manual"`/`"peer_log"`）、`prestige_observed_at`（可空 `DateTime(timezone=True)`）及复合索引 `ix_tarkov_user_profiles_mode_account(game_mode, account_id)`。蓝边保存时把藏身处仓库抬到 4 级。ON DELETE CASCADE |
| `tarkov_user_task_dones` | 用户任务完成勾选（按 `game_mode`=`pvp`/`pve` 分开）；复合主键 `(user_id, game_mode, task_id)`。个人中心任务树「已完成」，与 `tarkov_user_task_starteds` / `tarkov_user_task_faileds` / `tarkov_user_task_objective_dones` 组成账号进度账。浏览器任务线账在提交前收口：标完成会补前置；互斥组只留一个完成，其余进失败表；被挡住的任务从完成 / 进行中 / 失败拿掉；标进行中、失败或未开始会拿掉子孙的完成与进行中。服务端 `replace_*` 按提交的 id 覆盖，不另算任务线。同一任务若同时出现：完成优先于失败优先于进行中。ON DELETE CASCADE |
| `tarkov_user_task_starteds` | 用户任务进行中勾选（按 `game_mode`=`pvp`/`pve` 分开）；复合主键 `(user_id, game_mode, task_id)`。个人中心任务树「进行中」；换设备无游戏日志时仍从账号拉回。ON DELETE CASCADE |
| `tarkov_user_task_faileds` | 用户任务失败勾选（按 `game_mode`=`pvp`/`pve` 分开）；复合主键 `(user_id, game_mode, task_id)`。日志 type 11 且图鉴 `restartable` 不为真时写入。完成互斥任务时，同组里其余已完成项、以及仍在进行中的互斥邻居写入此表（浏览器任务线账算好再提交）。可重开任务失败仍记进行中，不进本表。ON DELETE CASCADE |
| `tarkov_user_task_objective_dones` | 用户任务小步骤勾选（按 `game_mode`=`pvp`/`pve` 分开）；复合主键 `(user_id, game_mode, task_id, objective_id)`。准备/房间勾选写入账号进度账；整任务进入已完成时按任务目录把该任务全部步骤勾上。取消整任务完成不自动取消小步骤。ON DELETE CASCADE |
| `tarkov_user_task_resets` | 任务账的日志回放边界（按 `game_mode` 分开）；主键 `(user_id, game_mode)`。`reset_at` 为回放下限（北京墙钟，精确到秒），早于它的游戏日志任务事件一律不写回，同步时**只增不减**（`POST …/task-dones/reset` 给更早的时刻回 409）。玩家点「取消归档」走 `POST …/task-dones/reset/release`（带 `expect_epoch`，对不上回 409），清掉下限、保留任务账。`pending_clear_at` 为玩家点「清空进度」（`POST …/task-dones/clear`）后、还没被带日志的同步定下来的时刻；有值时各端以空账为准。`profile_id` 记定下下限时当前模式的游戏 ProfileId，`reason`=`clear`（兑现清空；下限由这次同步给定，不抬到点击时刻）/`prestige`（玩家选定的启动断点）/`profile`（换了 ProfileId）。`epoch` 每次清空、推进下限或取消归档加 1；取消归档时按现有下限核对 `expect_epoch`。自 `20261229_0149` 起，`ledger_seq` 从 0 开始，普通写入在边界行锁内递增，即使账面内容回到原状也不能重放旧操作。完整任务账和序号共同生成 `ledger_revision`。批量写入（body）、单任务和小步骤写入（query）以及清空确认（query）须同时带 `expect_epoch` 和 `expect_revision`，缺失或过期回 409。下限晚于服务器时间 10 分钟以上回 400（时钟或时区错）。MariaDB 并发改同一边界的 1020 / 1213 也回 409。行不存在等于无下限。边界在服务端，重新登录或换浏览器仍读同一份。ON DELETE CASCADE |
| `tarkov_user_task_cleareds` | 手动从已完成改走的任务（按 `game_mode` 分开）；复合主键 `(user_id, game_mode, task_id)`，`cleared_at` 为改走时刻。日志里早于它的完成事件不得把该任务粘回去。`DELETE …/task-dones/{id}` 与整表批量写入拿掉完成时写入，再标回完成时删除。清空进度时整模式清掉；推进 `reset_at` 时只删不晚于新下限的（晚于下限的手动取消仍要挡住下限之后、取消之前的完成，前端按下限重放时同样认它们），且重放拿掉的旧完成不另记标记。ON DELETE CASCADE |
| `tarkov_user_raid_logs` | 用户从本机游戏日志导入的战局摘要（地图 / 编号 / 开结束时间等，不含日志原文）。唯一 `(user_id, dedupe_key)`；索引 `(user_id, started_at)`。`user_id` ON DELETE CASCADE |
| `tarkov_user_raid_preps` | 联机大厅单人准备落盘（按 `game_mode` + `map_slug`）；复合主键 `(user_id, game_mode, map_slug)`。`selected_json` / `objective_dones_json` / `key_brings_json` 为 JSON 列表。ON DELETE CASCADE |
| `tarkov_user_map_filters` | 用户地图筛选喜好（账号一份，不按 PVP/PVE 拆）；主键 `user_id` ON DELETE CASCADE。`prefs` 为 JSON（底图样式、筛选面板、楼层、撤离/出生点种类、危险与容器开关等），缺字段按网页默认值补齐后整份覆盖；`updated_at` 为最近保存。网页与 App 读写 `GET/PUT /api/guides/tarkov/map-filters` 同一份，须登录 |
| `tarkov_raid_room_key_brings` | 房间钥匙「我带了」声明；复合主键 `(room_id, item_id, user_id)`。同一把钥匙可多人署名（备份），准备总结里展示谁带了。ON DELETE CASCADE |
| `tarkov_raid_room_objective_dones` | 房间目标「我做完了」署名；复合主键 `(room_id, task_id, objective_id, user_id)`。删除线只对勾选者本人；准备总结是公共内容，最后一列列出已完成用户。ON DELETE CASCADE |
| `tarkov_raid_room_marks` | 房间画板（`kind`=`pin`/`line`/`stroke`/`text`，`map_slug` 为所属地图频道，地图 `x/z` + `floor`；`stroke` 另存 `points_json` 折线；`text` 的文案在 `label`，最长 40 字）。同一房间可同时有多张图的记号。索引 `(room_id, created_at)`。ON DELETE CASCADE |
| `tarkov_map_places` | 管理员维护的全站地图地名（`kind`=`point`/`box`）。`map_key` 为互动图 `normalizedName`（夜厂等变体归父图）。点用 `x/z`；框另存对角 `x2/z2`。`label_x`/`label_z` 为框的文字落点（空则用框中心）；点的文字就是 `x/z`。`floor` 空则看 `top`/`bottom` 高度带，都空则各层都显示。`source`（`20261230_0150`，DEC-020）记录来源：`unknown`（存量默认，不自动改写）/ `seed`（管理员经版本确认导入本地快照）/ `manual`（管理员新增、修改或手动批量导入）。索引 `(map_key, sort_order)`。展示只读本表，不再回退上游 labels。 |
| `tarkov_online_player_samples` | 塔科夫 Steam 全服实时在线人数轻量时序样本（模式无关；`appid=3932890`）：`id`、`sampled_at`（北京墙钟，索引 `ix_tarkov_online_player_samples_sampled_at`）、`player_count`。后台每 5 分钟采样一次并自动清理超过 7 天的过期样本。 |
| `arknights_box_snapshots` | 明日方舟盒子练度快照（按 member + uid 日更；`payload_json` LONGTEXT） |
| `arknights_rogue_raws` | 已退役的集成战略缓存。保留旧记录供签到和干员对比查找角色 UID。森空岛解绑时清除。 |
| `arknights_stronghold_roles` | 卫戍协议的站内角色历史，按 `(member_id, channel_id, uid)` 唯一。独立于当前森空岛绑定，解绑、换绑后保留。 |
| `arknights_stronghold_matches` | 单局聚合，以结束时间索引排序。新对局的 `scene_key` 由 `activityId` 和 `sceneId` 派生；旧派生键只在同活动内匹配。保留历史源键和对外随机 ID。按活动、版本和结束时间建立筛选索引。 |
| `arknights_stronghold_participants` | 旧版参与角色留档。当前日报以已导入的角色视角关联成员。 |
| `arknights_stronghold_match_aliases` | 对局合并后保留旧对局 ID，链接指向归并后的对局。 |
| `arknights_stronghold_records` | 每个角色的一份对局视角，`(match_id, role_id)` 唯一。旧角色源键用于关联历史记录，`snapshot_key` 跳过无变化的战报。保存版本、个人结果、回合、策略、阵容和详情，允许未知字段为空。 |
| `arknights_stronghold_view_bonds` | 角色战报的盟约条目，`(view_id, bond_id)` 主键。存激活状态、叠层值、归属口径和图标。 |
| `arknights_stronghold_record_aliases` | 留存因历史归并替换的个人战报 ID。 |
| `arknights_stronghold_versions` / `arknights_stronghold_activities` | 以活动和版本保存资源，`catalog_history` 按来源记录资料的适用时间和内容哈希。历史资料压缩文件在 `data/runtime/stronghold/catalogs/`，图片在 `data/runtime/stronghold/assets/`。以活动保存资源刷新时间。 |
| `arknights_stronghold_sync_targets` / `arknights_stronghold_sync_control` | 以当前绑定和渠道角色持久化同步队列、暂停与重试状态。站点控制行保存活动发现和全站退避时间。解绑级联删除队列，历史战绩独立保留。 |
| `taygedo_binds` | 塔吉多凭证（加密）；`auto_checkin` 为角色偏好派生摘要 |
| `taygedo_checkin_logs` | 塔吉多社区 APP / 异环 / 幻塔签到记录（`source` status/action；含 `awards_text` / `awards_json`） |
| `taygedo_attendance_raws` | 异环 / 幻塔签到日历（signin/state + sign/rewards）原始 JSON（按 member+game+role 最新一份；跨月或 force / 签到后回源） |
| `exastris_box_raws` | 异环 yh/characters 原始 JSON（按 member+role 最新一份；force / 首次回源） |
| `exilium_binds` | 追放社区凭证（加密）；`auto_checkin` 为角色偏好派生摘要 |
| `exilium_checkin_logs` | 追放社区签到记录（`source` status/action；含 `awards_text` / `awards_json`） |
| `kujiequ_binds` | 库街区凭证（加密）；`auto_checkin` 为角色偏好派生摘要 |
| `kujiequ_checkin_logs` | 库街区社区 / 鸣潮 / 战双签到记录（`source` status/action；含 `awards_text` / `awards_json`） |
| `mihoyo_binds` | 米游社 Cookie/Stoken（加密）；`auto_checkin` 为角色偏好派生摘要 |
| `mihoyo_checkin_logs` | 米游社社区 / 原神 / 崩坏3 / 星铁 / 绝区零等签到记录（`source` status/action；含 `awards_text` / `awards_json`；`account_key` 为稳定账号 UID 哈希，用于隔离换绑后的同日历史补奖；无法确认身份的结果不写入日志） |
| `mihoyo_attendance_raws` | 原神 / 崩坏3 / 星铁 / 绝区零 / 崩坏2 福利签到日历（info + home）原始 JSON（按 member+game+role 最新一份；跨月或 force / 签到后回源） |
| `kujiequ_attendance_raws` | 鸣潮 / 战双签到日历（initSignInV2 + queryRecordV2）原始 JSON（按 member+game+role 最新一份；跨月或 force / 签到后回源） |
| `kujiequ_ww_box_raws` | 鸣潮 roleBox（baseData + calabashData）组合原始 JSON（按 member+role 最新一份；force / 首次回源） |
| `job_runs` | 轮询 / 签到 / 同步等任务执行记录；默认保留 90 天，由定时任务 `job_runs_prune` 清理。该任务同时删除超过 14 天的 `rum_samples`。索引含 `(job_key, started_at)` |
| `job_run_logs` | 任务执行日志，按 `run_id` 关联 `job_runs` 并级联删除；按 `(run_id, id)` 游标读取。每次执行最多保留 10,000 行，由应用先过滤敏感字段与结构化上游响应 |
| `rum_samples` | 浏览器 RUM 原始样本：`kind`=`api`（接口转圈）/`img`（第三方图），`url_key` 已归并 id/瓦片，`duration_ms` 为用户侧等待。另存 `host`、`page_path`、`status_code`、`transfer_size`、`method`；不记用户 id。公开 `POST /api/client-rum` 写入；管理端「用户等待」按侧栏业务分类后聚合 p50/p95。保留约 14 天。索引 `(recorded_at)` / `(kind, recorded_at)` |
| `system_configs` | 非界面 KV（如北京时间口径标记 `time_storage`，见下文「时间与默认值」；旧配置一次性迁入标记 `legacy_config_imported`，删掉该行会在下次启动重跑迁入）。SMTP / 集成密钥 / 调度 / 备案号已迁到安装根 `config/*.json` |
| `register_challenges` | 邮箱验证码挑战；复合主键 `(email, purpose)`，`purpose`=`register` / `bind` / `reset` / `delete`（历史 `admin_stepup` 行可忽略）；`expires_at` 有索引；`attempts`（int，默认 0）为校验失败次数，到上限即删行，须重新发码 |
| `oauth_exchange_tickets` | QQ 登录一次性换票码（短 TTL；`access_token` Fernet 加密落库，避免 JWT 进回调 URL）；`expires_at` 有索引 |
| `steam_apps` | Steam AppID → 显示名 / 库封面图标 / 头图 / 国区价格缓存；`details_missed_at` / `icon_missed_at`（迁移 `20261010_0122`）记上次商店详情 / 库列表小图标回源查无的时间，重试窗口内不再回源。图标与商店卡片接口只解析站内游玩记录（`play_sessions` / `presence_segments`）或本表里已有的 AppID |
| `arknights_gacha_profiles` / `arknights_gacha_pulls` | 用户私有的明日方舟导入抽卡档案和归一化记录；按用户 + UID 隔离，记录按时间与位置去重；应用按北京时间写入档案时间，注销或删除档案时清理记录 |
| `arknights_gacha_official_pulls` / `arknights_gacha_sync_states` | 用户私有的官网寻访归档和断点。记录按档案 + 官网记录键唯一，状态按档案唯一 |

迁移 `20260806_0026` 会一次性清空四平台 `*_checkin_logs` 并曾重置各 bind 的 `last_checkin_*`。`20260826_0066` 已删除 bind 上的 `last_checkin_*` 列（上次执行只信 `*_checkin_logs`）；`checkin_hour` / `checkin_minute` 仍作 prefs 种子保留。不可 `downgrade` 恢复 0026 清掉的数据。

已废弃表 `games` / `match_records` / `cs2_*` 由基线迁移 `20260731_0001` 删除，启动不再 DROP。基线只删列名与旧表完全一致、且没有别的表外键引用的；同一个库里别的应用的同名表（如另一个 `games`）原样保留，只打一条 WARNING。有 `users` 却没有 `alembic_version` 的 MySQL/MariaDB 库（Alembic 之前的旧库，或别的应用的表）启动时拒绝、不做任何改动，手工步骤见 [`backend/alembic/README.md`](../backend/alembic/README.md)「Alembic 之前的旧库」。旧版每次 MySQL 启动都跑的两项修补已搬进迁移 `20261010_0119`：`register_challenges` 改成 `(email, purpose)` 主键时复制行、不删表；`minecraft_server_profiles.public_*` 先写进 `system_configs` 的 `integrations` 再删列。该迁移还给 `create_all` 时代的 SQLite 库补 `arknights_operators` 的 `profession` / `rarity` 索引，并在 SQLite 上按各外键的 ON DELETE 清掉孤儿行（CASCADE 删行、SET NULL 置空）。每步先看现状再动，可重跑；`downgrade` 为空操作。

## SQLite 连接

应用引擎的每条连接都设 `foreign_keys=ON`（上表各外键的 ON DELETE CASCADE / SET NULL 在 SQLite 上同样生效）和 `busy_timeout=10000`；文件库另设 `journal_mode=WAL` 与 `synchronous=NORMAL`。文件系统不支持 WAL 时保持回滚日志与 `synchronous=FULL`，只打一条 WARNING。WAL 会在库旁生成 `zhange.sqlite-wal` / `zhange.sqlite-shm`，最近的提交可能只在 `-wal` 里：运行中不要单独拷贝、删除或替换这几个文件，备份走 `backup` 脚本（SQLite 在线备份 API）。Alembic 的迁移连接保持 `foreign_keys=OFF`：batch 模式重建表要 `DROP TABLE`，开着外键会把子表级联删掉。

`users` / `members` / `articles` / `arknights_stronghold_roles` / `autochess_runs` / `autochess_snapshots` 的自增 id 会出现在令牌、Cookie、URL、外键或镜像/快照键里。SQLite 新建库（`create_all`）这六张表用 `AUTOINCREMENT`（见 `backend/tests/test_sqlite_autoincrement.py`）：删掉当前最大 id 后，这个 id 也不会再发给新行。已有的 SQLite 库不重建、照常可用，仍是 rowid 规则：删掉当前最大 id 后，下一行可能拿到同一个 id（外键已开，子行随父行删掉，新行不会继承旧数据）。MariaDB 的 `AUTO_INCREMENT` 计数器（10.2.4 起持久化）本来就不回退。迁移里 batch 重建这些表时要带 `table_kwargs={"sqlite_autoincrement": True}`，否则重建出的表会丢掉 `AUTOINCREMENT`。

## 时间与默认值

业务时间一律存北京墙钟（naive `DATETIME`，见 `app.core.timeutil`）。时间列默认值由 Python 写入：`default=now_naive`，更新时间另有 `onupdate=now_naive`。SQLite 的 `CURRENT_TIMESTAMP` 是 UTC，不能依赖库端默认；库端 `CURRENT_TIMESTAMP` 默认只保留在迁移里本来就有的列上（MySQL 会话时区固定 `+08:00`）。手写 SQL 插入须自己给时间。SQLite 旧库在此之前靠库端默认写入的 `created_at` / `joined_at` / `synced_at` 等是 UTC，未回填。迁移给 NOT NULL 列加的常量默认（`'0'`、`''` 等）只为回填旧行；模型已有 Python 默认时，`alembic check` 不把这类库端默认算作漂移，除非它和模型的常量默认矛盾（`app.core.migrate.compare_server_default`）。`checkin_role_prefs.included` 和 `skland_binds` / `taygedo_binds` / `exilium_binds` / `kujiequ_binds` 的 `auto_checkin` 都是要用户主动打开的开关，模型默认 false；当初加列时为保留存量行行为给的库端 `DEFAULT 1` 由迁移 `20261010_0121` 改成 `0`（只改默认，存量值不动），手写 SQL 漏写这些列时不会被默认打开。SQLite 库这几列没有库端默认，漏写直接因 NOT NULL 报错。

`system_configs` 的 `time_storage` 记本库时间口径：`beijing_v1` 为北京墙钟；`utc_pending` 为 UTC 时代的旧数据，等下次启动平移。迁移时写入，已有值不动：从 `20260801_0006` 及以前（北京墙钟改造前）的修订出发的升级，由 `alembic/env.py` 挂的 `on_version_apply` 钩子（`UtcEraUpgradeMarker`）在升级途中、与修订号同一事务写 `utc_pending`，命令行直接 `alembic upgrade` 也一样；其余库由 `run_migrations` 在升级后写 `beijing_v1`（空库从 base 建起会途经 0001–0006，仍算新库）。启动时（仅 MySQL/MariaDB）遇到 `utc_pending`，或没有标记且修订仍在上述范围，把 `presence_segments` / `play_sessions` / `job_runs` / `steam_apps` / `register_challenges` 的时间列 +8 小时，并在同一事务里改成 `beijing_v1`。SQLite 支持晚于这次改造，从不平移。

## 连接池

MySQL/MariaDB 每个进程一个连接池：`DB_POOL_SIZE`（默认 15）+ `DB_MAX_OVERFLOW`（默认 10），借不到连接时等 `DB_POOL_TIMEOUT`（默认 10 秒）后报错。三者只读环境变量，不在 `config/*.json` 里。`pool_recycle=3600` 短于 MariaDB 默认 `wait_timeout`（28800 秒），并开 `pool_pre_ping`。会同时借连接的线程：同步路由与依赖跑在 AnyIO 线程池（默认 40），APScheduler 线程池 10，WebSocket 经 `asyncio.to_thread` 走默认执行器（`min(32, CPU 数 + 4)`）。会话都是短借短还，平时 25 条够用；日志出现 `QueuePool limit ... reached` 时再加大 `DB_MAX_OVERFLOW`，并保证「进程数 ×（`DB_POOL_SIZE` + `DB_MAX_OVERFLOW`）」低于库的 `max_connections`（MariaDB 默认 151）。SQLite 用 SQLAlchemy 默认池；写入串行，等锁最多 `busy_timeout` 10 秒。

## 模型与建表规范

模型静态规范由 `backend/tests/test_schema_conventions.py` 在单测中强制检查：

- **统一注册入口**：所有 `backend/app/models/*.py` 模块必须在 `backend/app/models/__init__.py` 导入；应用入口、Alembic 与脚本统一通过 `import app.models` 注册元数据，避免新增表漏挂 `Base.metadata`。
- **显式命名约束**：新建外键须显式传入 `name="fk_..."`，新建唯一约束须显式定义 `UniqueConstraint(..., name="uq_...")`，普通索引以 `ix_...` 命名（唯一索引可用 `uq_...` 或 `ix_...`），便于 SQLite batch 重建与 MariaDB 精准改表；存量历史未命名约束保留在测试白名单中只减不增。
- **外键前导索引与冗余索引**：每条外键列（或复合外键有序前缀）必须有主键、唯一约束或二级索引覆盖最左前缀；禁止新增已被主键、唯一约束或更宽索引最左前缀严格覆盖的冗余二级索引。
- **列类型一致**：时间列统一使用 `DateTime(timezone=True)`（配合 `now_naive` 存北京墙钟）；新增结构化 `*_json` 列统一使用 `app.core.sqltypes.PortableJSON`，仅超 64KB 或含 `gz1:` 压缩的上游大载荷使用 `LongText`（历史存量 `Text` JSON 列不再新增）。
- **新域表收敛原则**：新增非塔科夫上游原文统一复用 `guide_raws` + `GuideRawPipeline`，不按游戏/页面再建单表；若接入第 6 个及以上多平台签到，禁止继续复制 `*_binds` / `*_checkin_logs` / `*_attendance_raws` / `*_box_raws` 多件套，须收敛到通用平台表 + `CheckinPlatformAdapter`；低频轻量用户配置优先挂入已有偏好模型或结构化 JSON 列，不单独拆表。
- **成员/用户删除与匿名化策略**：所有引用 `members.id` 的外键须声明 `ondelete="CASCADE"`；因账号注销保留 `users.id` 仅匿名化 PII，所有引用 `users.id` 的表必须在 `app.services.account_anonymize` 清洗或在 `tests/test_schema_conventions.py` 的保留策略表中明确声明（只审核，不遗漏）。
- **SQLAlchemy 2.0 查询规范**：`backend/app/` 与受版本追踪的 `backend/local_dev/` 种子模块已全面清零遗留 `Session.query()` 调用，禁止新增或回退到 `Session.query()`；统一使用 `select()` / `sa.update()` / `sa.delete()` 配合 `db.scalars()` / `db.scalar()` / `db.execute()`（有序或非唯一单行查询须显式带 `.limit(1)`），由 `backend/tests/test_query_conventions.py` 强制零容忍校验。
- **启动迁移与并发锁**：默认 `RUN_MIGRATIONS_ON_STARTUP=true` 下 `run_migrations()` 持跨进程/库锁执行，多 Worker 部署可设 `RUN_MIGRATIONS_ON_STARTUP=false` 并先跑 `python -m app.cli migrate`（详见 [`backend/alembic/README.md`](../backend/alembic/README.md)）。

## 明日方舟抽卡分析迁移

迁移 `20261201_0135` 新增 `arknights_gacha_profiles` 与 `arknights_gacha_pulls`。档案按 `(user_id, uid)` 隔离；记录用 `(profile_id, gacha_ts, position)` 去重并按抽卡时间索引。仅保存解析后的角色 UID、卡池、干员名称/可选图鉴 ID、星级与新获得标记，不保留小黑盒原始 JSON 或分享链接。删除抽卡历史或注销账号时清理对应抽卡记录。

迁移 `20261201_0136` 保留既有导入记录，并新增 `arknights_gacha_official_pulls` 和 `arknights_gacha_sync_states`。官网记录键由毫秒时间戳、位置、卡池 ID 与干员 ID 组成。每页与对应的分类游标在同一事务提交。小黑盒历史与官网同秒、同池且整批干员及星级唯一匹配时在统计中合并。删除历史会暂停该档案的官网同步，用户可在抽卡分析页恢复。注销账号清理档案、两种来源的记录和同步状态。

## 卫戍协议迁移

卫戍迁移 `20261124_0132` 将角色归属从绑定迁到站内成员，补齐对局与角色战报的关联，保留已同步的视角和对局 ID，并移除分享表。日报按北京时间的结束日期从对局、角色视角及盟约实时计算。`20261124_0133` 增加唯一 `scene_key`、版本资源快照和同步队列，支持从部分已执行的 DDL 继续升级。旧行的 `scene_key` 初始为空，因为原库未保存明文 `sceneId`。相同角色源记录再次同步时补录或归并，并保留旧对局与个人战报的访问链接。`20261130_0134` 为版本资源表新增可空的 `catalog_history`，既有配置随下次成功刷新建立历史索引。

## 近期清理与索引迁移（20261204）

- **生产支持矩阵**：官方生产数据库仅支持 **MariaDB 11.4+ / 11.8 LTS**（CI 在 `mariadb:11.8` 上执行空库双遍迁移、`alembic check` 与全量卫戍协议迁移用例）；不支持 MySQL 8.0。SQLite 仅作开发/轻部署，经 `create_all + stamp head` 初始化后沿用同一套新迁移。
- `20261204_0137`：彻底移除已下线的 Minecraft 模块，幂等删除 `minecraft_server_profiles`、`minecraft_perf_samples`、`minecraft_perf_rollups`、`minecraft_presence_segments` 四张表。
- `20261204_0138`：为 8 个缺少前导索引的外键列补齐索引（加速 `ON DELETE CASCADE / SET NULL`），并移除 13 个已被现有唯一约束最左前缀严格覆盖的冗余二级索引。
- `20261208_0139`：新增战鸽自走棋表 `autochess_runs` 与 `autochess_snapshots`（含 `sqlite_autoincrement=True`、外键索引与排行榜/匹配复合索引）。
- `20261214_0140`：新增 `autochess_rounds` 及镜像、终局两列可空战斗上下文，既有存档和排名无需重建或回填。
- `20261214_0141`：`autochess_runs` 新增可空 `revision`。旧档保持 NULL，首次带版本写入后，保存、开战及结算均校验上次确认版本；与表示镜像入池的 `autochess_rounds.published` 无关。
- `20261215_0142`：`autochess_snapshots` 新增 `pool_version`（非空整型、模型默认 `1`、库端回填默认 `'1'`）及复合索引 `ix_autochess_snapshots_pool_round_power(pool_version, round_num, power_rating)`，用于隔离 V5 路线分支地图与历史 V4 回合制的异步 PVP 镜像池。
- `20261218_0143`：`autochess_runs` 新增 `game_version`（存量行回填 `v0.1`，之后改非空与库端默认 `'v0.2'`）并重建排行榜复合索引 `(status, game_version, score, finished_at)`；因 `v0.2` 数值与机制调整，清空 `autochess_snapshots` 镜像池并将遗留 `v0.1` 进行中存档置为 `abandoned`（保留已完成历史对局供按版本查看排行榜与抄作业）。
- `20261221_0144`：新增 `moyu_game_saves` 云端游戏存档表（显式 `fk_moyu_game_saves_user_id`、`uq_moyu_game_saves_user_game`），用于按用户与游戏隔离持久化摸鱼合集进度。
- `20261225_0145`：`moyu_game_saves` 增加非空布尔列 `is_deleted`，旧行回填 `0`，已有版本和正文不变。重置在原行清空 `storage_json` 为 `{}`、`indexeddb_json` 为 SQL NULL、`save_bytes` 为 0，标记已删除并递增 `revision`；重建沿用该行，递增版本并解除标记。存在重置标记时拒绝降级到无法识别该状态的旧版。
- `20261225_0146`：米游社今日日志增加稳定账号 UID 哈希 `account_key`，唯一键按成员、日期、角色与账号身份隔离，旧行保留 `NULL`，不按当前凭证回填；补奖、日历提示、任务页与调度须限定当前身份，完整执行历史仍保留。降级遇到旧唯一键冲突时拒绝合并。
- `20261225_0147`：`tarkov_user_raid_logs` 按输入契约扩列（目录 256、战局 ID 64、地图 ID 和时间各 64、地点 128、地图标签 64、模式各 32）。`dedupe_key` 为紧凑 UTF-8 JSON 数组的 SHA-256 十六进制摘要：有 ID 用 `v2:` + `[目录, ID]`；有 `started_at` 用 `v2:` + `[目录, 开始时间, 地图 ID, 是否中止]`；两者皆空（弱身份）用 `v2w:` + `[目录, "", 地图 ID, 是否中止, 结束时间]`。保留 `(user_id, dedupe_key)` 唯一约束。升级按已保存字段重算，不恢复被截断信息；预检冲突（含 MariaDB 降级大小写不敏感重键）或降级可能截断时拒绝操作。
- `20261229_0148` 为 `tarkov_user_collection_layouts` 增加非空整数 `revision`，旧行初始为 0。已有摆放但无标记时仍视为已保存，只有勾选时不创建布局。升级不重排摆放或清理勾选。仅当无标记且无摆放时，GET 在有旧勾选时返回 `legacy_item_ids`。首次保存会移除勾选时须由玩家确认，PUT 携带 `confirmed_remove_item_ids`。在同一事务锁定勾选后，实际移除项与确认清单不符则返回 409。空标记和无标记的旧摆放都不适用首次确认。首次条件保存同样要求版本 0，之后每次成功保存递增一次。已有非零版本时拒绝降级。
- `20261229_0149`：为 `tarkov_user_task_resets` 新增非空 `BIGINT` 列 `ledger_seq`（初值 `0`）。普通任务写入在边界行锁内递增该序号，与完整任务账共同构成 `ledger_revision`；即使内容回到原状也阻止重放旧操作。存在非零 `ledger_seq` 时拒绝降级。
- `20261230_0150`（DEC-020）：为 `tarkov_map_places` 新增非空列 `source VARCHAR(16) DEFAULT 'unknown'`（`unknown` / `seed` / `manual`）。存量行保持 `unknown` 不自动改写；`downgrade()` 使用 `batch_alter_table` 仅删该列。启动/迁移流程不再对空 `tarkov_map_places` 表自动种入快照（DEC-019），仅保留管理员只读预览（`GET /api/guides/tarkov/maps/places/seed-preview`）与显式确认快照版本且目标图仍为空时的受保护导入（`POST /api/guides/tarkov/maps/{map_key}/places/seed`）。
- `20261230_0151`：新增轻量时序表 `tarkov_online_player_samples`（`id`、`sampled_at`、`player_count` 及索引 `ix_tarkov_online_player_samples_sampled_at`），兼容 SQLite 与 MariaDB 11.4+/11.8，用于存储逃离塔科夫 Steam 实时在线人数样本并自动清理超过 7 天的过期记录。
- `20261230_0152`：幂等删除已下线的 `tarkov_overlay_raws` 表（塔科夫图鉴与声望均以 `json.tarkov.dev` `/regular/` 与 `/pve/` dump 为唯一权威源）；`downgrade()` 可重建空表结构及 `uq_tarkov_overlay_raws_mode_lang`。
- `20261230_0153`：为 `tarkov_user_profiles` 新增 `account_id`（`VARCHAR(32)`，默认空串）、`prestige_level`（`INTEGER`，默认 `0`）、`prestige_source`（`VARCHAR(16)`，默认空串：`""`/`"manual"`/`"peer_log"`）、`prestige_observed_at`（可空 `DateTime(timezone=True)`）与复合索引 `ix_tarkov_user_profiles_mode_account(game_mode, account_id)`；均使用 `batch_alter_table` 幂等增删，兼容 SQLite 与 MariaDB 11.4+/11.8，账号注销随 `TarkovUserProfile` 整行清理。
- `20261230_0154`：为 `tarkov_ammo` 新增非空整型列 `projectile_count`（模型默认 `1`，库端回填默认 `'1'`），记录霰弹/鹿弹等弹丸数；使用 `batch_alter_table` 幂等增删，兼容 SQLite 与 MariaDB 11.4+/11.8。

## 历史塔科夫迁移支持与预检策略（RF-039 / RF-040）

- **有损降级警告**：历史迁移 `20260901_0090`（`downgrade` 会按 `map_key='streets-of-tarkov'` 整图删除）、`20260907_0099`（`downgrade` 会删除所有上游快照对应地图的全部行并移除 `top`/`bottom` 列）与 `20260907_0100`（`upgrade` 缺少「小黄楼」时会整图重建 `streets-of-tarkov`，`downgrade` 为空操作）均为**有损且不可逆**操作，严禁依赖 `alembic downgrade` 恢复地图地名数据，只能从**事前备份**恢复。
- **支持升级与只读预检**：已发布历史迁移（`<= 20261229_0149`）保持冻结不改写。`app.core.migrate.inspect_tarkov_schema_preflight(engine)` 提供只读、无副作用的结构预检，可识别 `0069`/`0077`/`0088` 中断重跑导致的缺失索引、`0080`/`0083` 在 SQLite 上不受原地升级支持的旧表结构（含 MySQL 专有 `MODIFY COLUMN` / `ALTER COLUMN`），以及 `0099`/`0150` 缺失列，并返回结构化发现与恢复/导出建议。遇到旧 SQLite 跨越 `0080`/`0083` 的场景时，须备份后导出用户进度表并重建最新 `head` 库，不得强制执行原地 `upgrade`；生产修复仅支持 **MariaDB 11.4+ / 11.8 LTS**。
