# 安全与运行注意

产品介绍见根 [`README.md`](../README.md)。部署形态与 Redis 多实例约束见 [`deploy.md`](deploy.md)「部署形态」。

- 登录以邮箱为主，也支持 QQ 登录一键开号（回调只带一次性 `ticket`，前端再换会话 Cookie）；无邮箱时可稍后完善。ticket 2 分钟内有效，换票用带条件的 `DELETE ... WHERE code=? AND expires_at>=now` 抢占，同一张并发来换只有删到那一行的请求拿到会话
- 默认 JWT 有效期 **24 小时**（管理端「安全」可调，写入 `config/auth.json`），最长 **30 天**：配置写得更长也按 30 天签发。到期需重新登录，没有 refresh token
- 签发的 JWT：`sub` 为 **user_id**（数字字符串），另带 `username`、`ver` 与签发时刻 `iat`。签名密钥是 `SECRET_KEY` 的 HKDF 子密钥（`key_derivation.PURPOSE_JWT`）。`iat` 早于该账号 `users.created_at` 5 秒以上的令牌按未登录处理：SQLite 旧库（建表时没有 AUTOINCREMENT）删掉最新的用户后，会把同一个 id 发给下一个注册的人，已删账号手里没过期的令牌不能顶到新账号上（5 秒容多实例时钟差与 MySQL 秒级取整）。不带 `iat` 的令牌一律不认，包括升级前直接用 `SECRET_KEY` 签、不带 `ver` 的：升级到这一版后每人重新登录一次
- 会话撤销：`ver` 须等于 `users.token_version`，否则按未登录处理。改密、找回重置、管理员改口令、降为普通用户（含「只留一名管理员」自动降级）、注销账号、`POST /api/auth/logout-all`（退出所有设备）都会把 `token_version` 加 1，该账号已签发的令牌全部失效。自己改密时当前浏览器随响应换发新 Cookie，不掉线
- 浏览器会话：登录 / 注册 / QQ 换票 / 关联已有账号 / 安装向导 `Set-Cookie` `zhange_access`（HttpOnly、`SameSite=Lax`、`Path=/`）。这些接口与改密、改用户名换发的令牌都只进 Cookie，响应体不回 JWT（只有 `ok` / `message` 或用户信息）。`Secure`：请求是 HTTPS（含反代首段 `X-Forwarded-Proto: https`）一律带；`APP_ENV=production` 下 HTTP 也带，只有安装向导建管理员那次响应例外（否则纯 HTTP 内网装完即掉线）。前端 **不** 把 JWT 写入 localStorage，axios **不** 塞 `Authorization`。可变方法须带 `X-CSRF-Token`（与可读 Cookie `zhange_csrf` Double Submit）；可选登录的公开接口带着会话 Cookie 发可变请求同样校验，对不上就 403，不会悄悄降成访客。脚本 / OpenAPI 仍可用 `Authorization: Bearer`（此时免 CSRF）。`POST /api/auth/logout` 清 Cookie。QQ 回调仍只带 ticket
- OAuth 回跳：QQ 登录、QQ 绑定、Steam 绑定的回跳前端只在白名单里选：`PUBLIC_FRONTEND_URL`、后端同源地址、`CORS_ORIGINS`，以及当前生效的 CORS 正则（非生产默认放行本机 Vite 任意端口，生产只认显式 `CORS_ORIGIN_REGEX`）。`Origin` / `Referer` 只用来在白名单内挑一项；回调时按本次请求重算，state 里记的地址不在白名单就退回默认站点
- QQ 授权绑定浏览器：发起时写 HttpOnly Cookie `zhange_qq_nonce`（`Path=/api/auth/qq`、`SameSite=Lax`、15 分钟），state 只存其 SHA-256，并用 HKDF 子密钥 `PURPOSE_OAUTH_STATE` 签名。回调对不上（换了浏览器、清了 Cookie、授权链接被转发）就带 `reason=browser_mismatch` 跳回，成败都清掉该 Cookie。QQ 回调地址须与用户浏览的站点同主机才带得上这个 Cookie（同域部署天然满足；开发时别混用 `localhost` 与 `127.0.0.1`）
- Steam 绑定（OpenID 2.0）：发起时同样写 HttpOnly Cookie `zhange_steam_nonce`（`Path=/api/profile/steam/openid`、15 分钟），state 只存其 SHA-256 并带一次性 `jti`，用同一把 `PURPOSE_OAUTH_STATE` 子密钥签名（`purpose` 不同，QQ 的 state 在这里不认）。回调依次核对：state 签名与有效期 → 本浏览器 nonce → state 没用过（短时 KV 登记 `jti`，同一 state 只认一次）→ `openid.mode=id_res`、`openid.ns` 与 `openid.op_endpoint` 是 Steam 官方 → `openid.return_to` 与本次回调地址（含 state）逐字相同 → `openid.signed` 至少覆盖 `op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle` → `claimed_id` 等于 `identity` 且是 `steamcommunity.com/openid/id/<17 位>` → `response_nonce` 的时间戳在前后 5 分钟内且没用过（短时 KV 单次登记，先占再去 Steam 校验）→ 最后把断言原样交给 Steam `check_authentication`（POST，403/405 改 GET），只认应答里的 `is_valid:true`。别的「用 Steam 登录」站点拿到的断言、或配上自己 state 的断言，在这里换不成绑定
- OAuth 回跳参数：QQ 登录 `qq_login=ok|error`、QQ 绑定 `qq_bind=ok|error`、Steam 绑定 `steam_bind=ok|error`；失败另带固定码 `reason`，前端按码出文案。URL 里不放 QQ / Steam 返回或异常的任何原文，原文只进服务端日志（同类故障 `log_until_change` 去重，异常 `logger.exception`）。QQ 登录成功另带一次性 `ticket`，账号没邮箱时再带 `need_complete=1`。码表：

  | `reason`                              | 含义                                                                | 出现在              |
  | ------------------------------------- | ------------------------------------------------------------------- | ------------------- |
  | `cancelled`                           | 用户在 QQ / Steam 页取消授权                                        | 全部                |
  | `state_invalid`                       | state 缺失、签名不对、过期，或（Steam）已用过                       | 全部                |
  | `browser_mismatch`                    | 回调不在发起的那个浏览器（nonce Cookie 对不上）                     | 全部                |
  | `upstream_error`                      | QQ / Steam 接口报错或连不上                                         | 全部                |
  | `server_error`                        | 服务端异常                                                          | 全部                |
  | `missing_code`                        | QQ 回调没带 `code`                                                  | QQ 登录、QQ 绑定    |
  | `account_create_failed`               | QQ 一键开号生成不了唯一用户名                                       | QQ 登录             |
  | `user_not_found` / `member_not_found` | 发起绑定的账号 / 目标成员已不存在                                   | QQ 绑定、Steam 绑定 |
  | `forbidden`                           | 非管理员给别的成员绑定                                              | QQ 绑定、Steam 绑定 |
  | `already_bound`                       | 该 QQ / Steam 已绑在别的成员上                                      | QQ 绑定、Steam 绑定 |
  | `bind_failed`                         | 其他绑定校验失败                                                    | QQ 绑定、Steam 绑定 |
  | `verify_failed`                       | Steam 断言不合格（`return_to`、签名字段、`claimed_id`、`is_valid`） | Steam 绑定          |
  | `expired` / `replayed`                | Steam `response_nonce` 超出前后 5 分钟 / 已用过                     | Steam 绑定          |
  | `steam_private` / `steam_not_found`   | Steam 资料未公开 / 解析不到该账号                                   | Steam 绑定          |
  | `feature_disabled`                    | Steam 功能已关闭                                                    | Steam 绑定          |

- 口令：直接用 `bcrypt` 库（不经 passlib），只取前 72 字节，与旧 passlib 哈希互认。注册 / 改密 / 重置 / 管理员设口令都按原样存（不去首尾空白），不能含空字符。旧版改密 / 重置会去掉首尾空白再存，所以登录与「当前密码」先按原样比，不中再试去空白后的值
- 设口令时（注册、改密、找回重置、绑定邮箱顺带设的口令、管理员建号 / 改口令、安装向导）超过 72 字节（UTF-8，字母数字符号各 1 字节、汉字约 3 字节）直接 400「密码过长：最多 72 字节…」，不静默截断。接口层另有长度上限：口令输入 256 字符、登录账号 128 字符；注册 / 找回 / 绑定邮箱的口令校验排在核销验证码之前，口令不合格不浪费验证码。`ALLOW_ENV_ADMIN_SEED` 播种时 `ADMIN_PASSWORD` 先去首尾空白再校验、再存，`.env` 里常带的尾随换行不会变成登录框打不出来的口令
- 显示名不收 `<` `>`（安装向导、个人资料、管理员建号 / 改资料回 400「显示名不能包含 < 或 >」）；QQ 昵称写库前去掉这两个字符。显示名会进 Leaflet tooltip 等按 innerHTML 渲染的地方，前端转义之外后端再挡一层。存量显示名不自动改
- 生产 CORS：同域部署一般不必放行；若跨源，用 `CORS_ORIGIN_REGEX` 收紧，不要沿用开发用 localhost 正则

- 管理员登录即可改配置、系统更新、删用户；**不再**要求邮箱步进验证码。管理员会话被盗即等于能改配置。继续靠 HttpOnly Cookie、CSRF、生产 `Secure`、短 JWT。注册 / 绑定邮箱 / 找回 / 注销账号的**用户侧**验证码保留。生产仍禁止 `ALLOW_EMAIL_CODE_LOG`。用户侧验证码是 6 位数字，有效期取「邮箱设置」但最长 30 分钟（设置接口只收 1–30，`config/email.json` 里写得更大也按 30 分钟算，邮件里写的就是封顶后的值）；同一码输错 5 次即作废，须重新获取（重发会清零计数，`register_challenges.attempts`）。发码与校验的次数见下方「账号相关限流」
- 邮箱是否注册不外泄：注册发码 / 重发 / 找回发码 / 绑定邮箱发码先判断邮件发不发得出去（发不出去对任何地址都同样 503），再查库。已注册邮箱申请注册、没有可找回账号的邮箱申请找回、已被别的账号占用的邮箱申请绑定，照样记一条验证码，只是收到的是不带验证码的提醒信；接口响应（状态码、文案、`delivery`）与正常邮箱逐字相同，`delivery` 不再出现 `skipped`。注册 / 验证邮箱 / 重置 / 绑定邮箱先核销验证码再看账号：码不对一律「验证码错误」，「邮箱已被注册」「重置失败，请检查邮箱与验证码」「该邮箱已被其他账号使用」只有拿到码的人才看得到；验证邮箱遇到没有账号的邮箱回通用错误，并把码留给注册用。登录与关联已有账号在账号不存在时也对固定的哑哈希跑一次 bcrypt，耗时与输错口令一样
- 账号安全提醒：QQ 临时号合并进已有账号、或在个人中心绑定 QQ 成功后，给该账号已验证的邮箱发一封提醒（放 `BackgroundTasks` 尽力而为，不阻塞、不改变接口结果；站点没配邮件就跳过，发送异常只记 WARNING，不带收件人与异常原文）。关联已有账号前先拒掉带着任何平台绑定（含米游社）或 Steam 的临时号，免得合并时把这些绑定悄悄删掉
- 成员资料：`GET /api/members/{id}/profile` 登录即可看，但只有本人和管理员拿全量。其他登录用户只拿显示名 / 昵称、头像、加入时间、各平台与 QQ 是否已绑、Steam 昵称与头像；登录名、邮箱、`user_id`、SteamID、QQ 昵称与头像、各平台手机号掩码与自动签到开关一律为空
- 注销账号：个人中心邮箱验证码；**anonymize** 保留 `users.id`（联机房间历史外键不炸），清空邮箱/口令/显示名，解绑平台与头像（`user_files` 标 `deleted` 并清盘），删酒馆草稿、该用户的明日方舟抽卡档案与记录，以及全部 `tarkov_user_*` 表里的行（任务进度、钥匙、收集、资料、地图筛选、藏身处、战局摘要、raid-prep；新增此类表须加进 `PERSONAL_TARKOV_MODELS`，有测试兜底）。联机房间的成员 / 标点 / 钥匙行留作房间历史，但入座时抄下的显示名（`tarkov_raid_room_members.display_name`、`tarkov_raid_rooms.host_display_name`）换成「已注销用户」。同时 `token_version` 加 1，所有设备立即登出。注销或降级管理员时先锁住管理员行、改完再复核，并发操作也至少留一名管理员。管理员代删同一套 service，写 `job_runs`
- 平台凭证 Fernet 加密存库。QQ 回调不要把 JWT 放进 URL
- 凭证密钥：新密文用 `SECRET_KEY` 的 HKDF 子密钥（`key_derivation.PURPOSE_FERNET`），旧版 `sha256(SECRET_KEY)` 密文仍能解，前缀都是 `enc:v1:`。解不开（`SECRET_KEY` 换过或密文坏了）按空凭证处理，并在故障状态变化时打一条 WARNING，不打密文内容。管理端「集成密钥」「邮箱设置」的密钥只写：响应里恒为空串，另给 `*_set`（长 token 再给末 4 位 `*_hint`，口令不给）；保存时留空保留原值，`clear_<字段>: true` 才清空
- 请求 ID：中间件生成或转发 `X-Request-ID`，写入日志上下文并回写响应头。何时打 logger 见 [`logging.md`](logging.md)
- CSP：默认 `Content-Security-Policy-Report-Only`（`report-uri /api/csp-report`）；`CSP_ENFORCE=true` 后 enforce。`/api/csp-report` 公开：请求体 ≤64KB（超限 413）；不逐条打日志，按「指令 + 被拦来源（只留 scheme://host）」进程内计数，首条立即、之后至多每分钟一条 WARNING 汇总（前 10 项 + 其余条数），不记完整 URL 与 query。`/uploads/*` 不论 `CSP_ENFORCE` 都带强制 `Content-Security-Policy: default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox`：上传文件即使被当成顶层文档打开也跑不了脚本，`<img>` 引用与浏览器的图片 / PDF / 纯文本查看不受影响；响应自带强制 CSP 时中间件不再叠站点策略（Report-Only 也不叠）
- 浏览器 RUM：`POST /api/client-rum` 公开（访客可报，便于统计攻略页），不校验 CSRF（`sendBeacon` 带不了自定义头），不落用户 id。限流 60 批/IP/10 分钟，每批最多 80 条，请求体 ≤256KB，一批一条批量 INSERT；URL 归并后去掉 query。管理端 `GET /api/settings/rum` 需管理员，接口按侧栏业务分类。样本 14 天后由 `job_runs_prune` 删除
- 请求体上限：`BodyLimitMiddleware`（栈最内层，在 SetupRequired 之后）对 `/api/*` 默认 8MB；上传接口按各自业务上限另留 1MB 表单余量（头像 5MB、酒馆配图 20MB / 附件 10MB、公式识别 2MB），`/api/client-errors` 64KB。`Content-Length` 超限直接 413，不读 body；无长度的分块请求边读边数，超限即 413。反代 `client_max_body_size` 需覆盖最大上传及表单余量（至少 21MB）
- 安装向导：未配库，或库里没有管理员且从未完成过初始化时，服务在 `DATA_DIR`（默认 `data/runtime/`）写一次性令牌文件 `setup-token`（启动或首次打开向导时生成，权限 600），日志只用 WARNING 打文件路径，不打令牌。`POST /api/setup/database`、`POST /api/setup/admin` 须带请求头 `X-Setup-Token`（该文件内容），缺失或不对回 403；`GET /api/setup/status` 的 `token_required` 告诉前端要不要填。建好首位管理员即删令牌文件，并在进程内补跑库就绪后的启动步骤（调度等），不必重启。已有管理员或写过完成标记（`system_configs` 的 `setup_completed`）一律 409。连库失败只回「无法连接数据库，请检查主机、端口、库名与账号密码」，驱动原文去掉口令后只进服务端日志。连上了但所选库有 `users` 却没有 `alembic_version`（Alembic 之前的旧库，或别的应用在用的库）回 409 带修复说明；建表或迁移失败回 500「建表或迁移失败，已撤回这次数据库选择；详情见服务日志」。这两种情况都撤回刚写的 `config/database.json`（原来没有就删掉，原来有就原样放回），下次启动不会去连那个库，向导可以换库重试；同一时刻只处理一次选库提交
- 完成过初始化后管理员全没了（例如手工改库）：向导不再开放，启动打 WARNING。恢复二选一：在库里删掉 `system_configs` 中 `key='setup_completed'` 的行后重启，再走向导（令牌文件路径见日志）；或临时设进程环境变量 `ALLOW_ENV_ADMIN_SEED=true` 与 `ADMIN_*` 重启播种管理员（同名用户已存在则只提为管理员、不改口令），恢复后去掉
- 生产环境：Linux systemd 模板（`scripts/linux/zhange-stats.service`）默认仅监听 `UVICORN_HOST=127.0.0.1` 并启用 `ProtectSystem=strict`、`PrivateTmp=yes`、`RestrictSUIDSGID=yes` 等沙箱加固；可在 `config/systemd.env`、管理端「运行环境」或 `config/app.json` 中设置 `APP_ENV=production`（Windows 脚本默认 `development`，不会自动代写生产标记）。`APP_ENV=production` 下管理员弱口令默认**拒绝启动**（对库内管理员做常见弱口令探测）。本地 `development` 仅 WARNING；可在管理端「安全设置」覆盖。在「运行环境」保存 `APP_ENV=production` 前，服务端按生产口径先跑同样两项启动体检（`ALLOW_EMAIL_CODE_LOG`、管理员弱口令，弱口令是否拒绝按「安全设置」与 `REJECT_WEAK_ADMIN_PASSWORD`，都没设时按生产默认拒绝）；会让重启失败就 400「生产环境启动体检未通过（保存后重启会拒绝启动）：…」列出原因，什么都不写
- 运行环境（`APP_ENV`、`REDIS_URL`、CORS、`CSP_ENFORCE`、`TRUST_X_FORWARDED_FOR`、`RATE_LIMIT_ENABLED`、`DATABASE_URL`）：进程环境变量优先于 `config/*.json`。由环境变量设定的项在管理端「运行环境」只读（`GET /api/settings/runtime-env` 的 `env_locked` 列出字段名），`PUT` 改这些值回 409（原样带回不算改），须在服务器上改环境变量后重启。`redis_url` 只回 `scheme://主机:端口/库号`，账号口令与查询串都不回（redis-py 也从查询串读 `password=`），是否配置、是否带口令看 `redis_url_set` / `redis_password_set`。保存时留空保留原值，`clear_redis_url: true` 才清空；回传的脱敏地址主机、端口与已存的一致（且没带账号口令或查询串）就沿用已存的账号口令与查询串，换了主机或端口按提交的原样存，已存口令不跟去别的服务器。「测试 Redis」同样只在主机端口一致时补上已存口令
- 限流与短时 KV（扫码会话、森空岛 cred 缓存、塔科夫联机 join/大厅）：生产建议在运行环境设 `REDIS_URL`；本地无 Redis 时进程内降级。多 `app` 实例须共享同一 Redis。滑动窗口限流受 `RATE_LIMIT_ENABLED` 控制（默认开，超限 429；只在排障或压测时临时关）。默认**不**信任 `X-Forwarded-For`（防伪造绕过）；置于受信反代后可在运行环境打开 `TRUST_X_FORWARDED_FOR`，此时取该头**最右一段**（紧邻反代看到的对端），客户端自己塞进去的前几段不算数
- 账号相关限流（`auth_limiter`，窗口都是 10 分钟）：登录 20/IP（账号维度只走下方失败退避，别人乱输锁不住本人）；QQ 登录发起 20/IP，换票 30/IP；QQ 绑定发起 20/IP、10/账号；注册发码与注销发码共用 10/IP、5/邮箱（注销另限 5/账号），重发、找回发码同样 10/IP、5/邮箱；绑定邮箱发码 10/IP、5/账号、5/邮箱；注册 10/IP、10/邮箱；邮箱验证 20/IP、10/邮箱；重置口令 10/IP、10/邮箱；绑定邮箱 20/IP、10/账号、10/邮箱；关联已有账号 20/IP、10/账号（校验目标口令另与登录共用失败退避）；注销 10/IP、10/账号；改密、改用户名各 10/账号
- 登录失败退避（不受 `RATE_LIMIT_ENABLED` 影响）：按「登录框填的账号 + 客户端 IP」计（邮箱、用户名各算各的，不分大小写），同一账号同一 IP 连错 4 次后，每再错一次锁 1、2、4、8 分钟…封顶 15 分钟；锁定期内直接 429，不再校验口令。别人从别的 IP 乱输锁不住本人。账号维度只设高得多的上限（换 IP 撞库）：各 IP 累计错满 50 次（中间没停过 1 小时），整号锁 5 分钟、计数重来。关联已有账号校验目标口令与登录共用这两套计数。登录成功只清本 IP 的计数；找回重置（证明了邮箱归属）连账号维度一起清。最后一次输错 1 小时后自动归零。计数在短时 KV（Redis `INCR`+`EXPIRE`，进程内加锁递增，并发失败一次不漏），键是账号与 IP 的哈希
- Redis 客户端：连接与读写超时 2s，`health_check_interval` 30s，超时重试一次；连不上时调用方回落进程内，30s 后再试连（不会因一次失败永久降级），等锁超过 0.5s 也先回落，不卡请求线程。故障只在状态变化时打一条 WARNING（URL 里的口令脱敏），恢复后打 INFO
- 本地无 SMTP 时需设 `ALLOW_EMAIL_CODE_LOG=true` 才能用日志收验证码；`APP_ENV=production` 时启动会硬拒绝该开关，在「运行环境」切到生产时也会先被拦下
- 勿提交 `config/`、`data/`、`var/`、`uploads/`。站点设置权威源是安装根 `config/*.json`（目录 700 / 文件 600）。模板在 `scripts/config.example/`；`install` / `run` / `restart` / `update` 与启动按文件 `_version` 补缺失键，不覆盖已有值（含密钥），也不会用模板新建 `database.json`。存量根 `.env` 只作一次性迁入，迁完可删。绑定凭证继续 Fernet 加密入库。`SECRET_KEY` 仍自动写 `data/runtime/.secret_key`

## 战鸽自走棋

登录专属页 `/autochess`（前端挂在 `PrivateRoute` + `PlatformRoute featureId="guides.autochess"` 下；总开关默认开启，可在管理端「任务配置」关闭）。

- **访问控制**：`/api/autochess/*` 全部路由强制依赖 `Depends(get_current_user)` 与 `Depends(require_feature("guides.autochess"))`，复用站内 Cookie + CSRF / Bearer 会话；未登录一律 401，关闭总开关一律 403。
- **权威计分**：`POST /api/autochess/runs/{run_id}/finish` 由服务端按回合上限、血量上限与通关条件（`round_reached >= 20`，或走 Boss 近路 `act >= 3` 且 `round_reached >= 3` 且胜出才计通关分）权威核算最终积分落库并幂等返回，不信任客户端上报总分。站内采用朋友互信，接受客户端上报的回合、血量、战果与构筑，不在服务端复算战斗。
- **存档与镜像**：个人续玩档和开战检查点只对本人提供；浏览器备份按用户 ID 隔离，无归属旧档仅在本人进行中的 `run_id` 匹配时迁移。带版本的对局在行锁内检查写入基线；版本只用于防止并发覆盖，不能代替账号归属检查。镜像与排行榜只投影棋子、装备、道具和有效战斗加成，不包含持仓明细、现金或完整存档。人物美术使用本地原创像素资源，不使用玩家头像作棋子；站内玩家名片仍沿用原有资料。
- **限流与排队**（`platform_limiter`；生产靠 `REDIS_URL`，短窗口 **60 秒**）：开局 / 结算各 60/IP、30/账号；异步匹配 240/IP、120/账号；备战存档 360/IP、180/账号。所有写接口超限均返回 429 与剩余秒数 `Retry-After`（按滑动窗口最早命中的剩余时间计算）；前端备战读写按去抖窗口合并最新本地快照（开战与结算检查点直接携带未落库存档），遇到 429 时按 `Retry-After` 自动排队重传最新状态，不再因快速操作弹出失败提示。
- **账号注销**：注销时放弃该账号进行中的 `autochess_runs` 并清空 `active_state_json`；已结算排行榜记录与镜像池行通过 `users.id` 保留，展示为「已注销用户」。

## 摸鱼合集

登录专属页 `/moyu`、`/moyu/:gameId`（前端挂在 `PrivateRoute` + `PlatformRoute featureId="guides.moyu"` 下；总开关默认开启，可在管理端「任务配置」关闭）。

- **访问控制**：`/api/moyu/*` 强制依赖 `Depends(get_current_user)` 与 `Depends(require_feature("guides.moyu"))`；未登录一律 401，关闭总开关一律 403。
- **外部仓库与路径边界**：所有游戏源码通过 `upstream_repos.py` 统一浅克隆至 `data/repos/moyu-*`，由定时任务 `moyu_repos_sync` 自动更新；请求路径只读本地文件，拒绝绝对路径、`..`、隐藏文件/目录（含 `.git`）和越界链接。
- **同源运行边界（仅限内部自用）**：`/api/moyu/play/*` 返回 `X-Frame-Options: SAMEORIGIN` 与允许 `frame-ancestors 'self'` 及 `'unsafe-inline' 'unsafe-eval'` 的局部 CSP。由于游戏脚本与主站同源，本功能**仅适用于圈子内部受信任用户自用**；若后续面向公网开放或接入不可信用户，应改由独立子域名托管 `data/repos/moyu-*` 以彻底隔离 Cookie、CSRF 与 CSP。
- **云端存档**：游戏进度存入 `moyu_game_saves`（按 `user_id + game_id` 隔离，入口 HTML 由服务端内联注入当前用户存档并设置 `Cache-Control: private, no-store`，序列化 JSON 转义 `<` / `>` / `&` / 行分隔符防止突破 `<script>`）。游戏列表、详情只查存档元数据，详情限定该游戏。注销账号时物理删除全部存档行（包括重置记录）。
- **写入与重置**：`PUT /api/moyu/saves/{game_id}` 与同路径 `DELETE` 使用站内 Cookie + CSRF 校验并共享 `platform_limiter` 限流（120/分钟/IP、60/分钟/账号）。PUT 单条上限 4 MiB（超限 413）；`expected_revision` 在请求体中，0 或缺省仅能首次建档。DELETE 的同名查询参数必填（缺失 422），只能清空当前有效存档。两者按用户、游戏、版本原子写入，版本失配返回 409，不重试覆盖。
- **冲突处理**：重置清除两类快照但保留递增版本，GET 和游戏入口返回 `exists=false` 及当前 `revision`，重新保存必须基于此版本。旧标签页遇到冲突保留内存进度、暂停自动写入；仅在读取到更新的有效存档且用户二次确认后，才允许按已展示版本显式覆盖，不能用本地版本代替或跳过校验。

## 战鸽酒馆

公开页 `/tavern`、`/tavern/:slug`（未登录可看列表、正文、评论；页面走工作台 `AppLayout` 侧栏/顶栏）。写文章须酒馆作者或管理员；发表评论须登录。

- **读权限**：`GET /api/articles` 与分类/标签/**已发布**详情/评论不要求登录 Cookie / Bearer
- **写权限**：发改删文章、上传配图/附件、公式识别、版本恢复：酒馆作者（只动自己的稿）或管理员；删评与作者名单、全量文章列表走管理员；替换作者名单必须显式传 `user_ids`，缺省不清空，管理页清空前需二次确认；`POST .../comments` 须登录
- **删除**：文章为物理删除（行与评论 / 版本一并去掉），不可恢复
- **限流**（`platform_limiter`；生产靠 `REDIS_URL`）：评论 20/IP/10 分钟、10/账号/10 分钟；发稿 / 改稿等正文写入 40/IP/10 分钟、20/账号/10 分钟；公式识别 10/IP/10 分钟、6/账号/10 分钟。公式识别另在进程内同时只跑 1 路，占不到就 429「已有识别任务在运行，请稍后再试」，不解图
- **配图与附件排队**：`POST /api/articles/assets` 不占正文写入额度。每 2 分钟 200 次/IP、100 次/账号，不限制单篇配图张数。额度不足时在保存文件前返回 429 和 `Retry-After`（秒），编辑器按顺序等待并重试当前文件。
- **正文**：`body_format=html` 入库前经 `nh3` 消毒（去 script / 事件 / `javascript:`），并只保留文章排版 class（对齐 / 缩进 / 调色板 / 高亮 / 公式源）；Markdown 仍由前端 `rehype-sanitize` 渲染。公式只存 LaTeX（`article-math` / `article-math-block`），阅读页再用 KaTeX（`trust: false`）渲染，不入库 KaTeX HTML。识别图只进内存，不落 `uploads/`
- **封面**：只允许 `http(s)` 或站内 `/uploads/...`
- **导入正文**：DOC / DOCX、TXT、Markdown、HTML 原件仅在浏览器解析（文件 ≤50MB），经 DOMPurify 和编辑器白名单转换，再按 HTML 正文保存。确认前不上传；确认后内嵌图片及作者补选的本地配图复用配图上传接口及其权限、限流和校验，按顺序排队。停止或出错不写入正文，同一导入窗口重试时复用成功的图片 URL。网络图片保留链接，不经后端抓取。旧 DOC 如缺少浮动图片请先另存为 DOCX。已发布文章导入后暂停自动保存，手动保存才更新公开页
- **配图 / 附件**：只挂载 `/uploads/articles`（与头像一样，不暴露整个 upload 根目录）。图片按内容识别 JPG/PNG/WebP/GIF（≤20MB）；附件只收白名单扩展（文档/压缩包等，≤10MB）且校验魔数，拒绝 exe / html / svg。上传在工作线程里读，最多读到上限多 1 字节即判超限，不把整份读进内存。图片（含公式识别图、头像）先看文件头声明的尺寸，超过 2000 万像素直接 400「图片尺寸过大」、不解像素；解码只认 PNG / JPEG / WebP / GIF / BMP，EPS 等格式一律不解。落盘进 `user_files`（流水号 `serial` + 相对路径）；公开 URL 仍是 UUID 路径，**不要**把流水号写进 StaticFiles 路径
- **站内头像**：裁剪为正方形 JPEG，登记 `user_files`（`namespace=avatars`），沿用 `/uploads/avatars/{id}.jpg?v=` 与原 `serial`，不把流水号写进路径。个人和管理员写入按固定路径互斥，竞争返回 409，可稍后重试。登记与成员 URL 先 flush，外层提交时再切换文件，普通回滚恢复旧内容；删除或注销标 `deleted` 并清盘。`UPLOAD_DIR/.transactions` 仅存路径锁、临时文件和补偿副本，禁止公开挂载或对外代理上传根目录。异常退出处理见[部署说明](deploy.md#头像文件切换)。
- 功能开关 `tavern`（任务配置「战鸽数据」；与站点模型更新同组）；关闭后公开 API 403、侧栏「社区」隐藏

## 塔科夫图鉴与工具

公开页 `/guides/tarkov`（未登录可看首页、物品/弹药/地图/商人/BOSS、任务目录与详情、搜索、藏身处目录百科、钥匙分类百科、工作台读枪/算属性/枪匠求解/社区方案、三狗状态、联机大厅列表与房间预览）。个人中心六个 Tab、出图代理、创建/加入房间与房间 WS 须登录；页内用登录卡，不整站踢去 `/login`。

- **本地文件**：浏览器仅通过用户授权的目录句柄读取游戏日志、截图文件名与元数据。日志路径页分别恢复两类目录授权，读取失败时允许重试或更换目录。网页可见时定期检查已授权的截图目录，定位只需读权限。删除旧截图须开启清理并取得写权限。原始日志与截图留在本机，站点仅接收解析后的状态与战局摘要，房间定位只发送所需的坐标信息。
- **战局导入**：只提交摘要，每批最多 500 条，目录字段仅传日志目录名，不传本地绝对路径。按当前用户和完整身份去重（有 `raid_id` 或 `started_at` 时保持 `v2:` 键公式不变，不重写历史行；仅在两者均为空的弱身份记录上使用 `v2w:` 并纳入 `ended_at`）。同批首条有效记录优先，`skipped` 计空白等无效摘要及批内重复，`unchanged` 计已存在且未变化，`total = inserted + updated`；每人默认保留按开局时间最近的 2000 局，响应附加 `pruned`、`retained`、`retention_limit`。出站 `location` / `map_id` 与本地展示标签 `map_label` 分离：仅接受安全 ASCII 字符集（`location` ≤128 字符 `[A-Za-z0-9 _\-()]`，`map_id` ≤64 字符 `[a-z0-9_-]`），拒绝控制字符、路径片段（`/`、`\`、`..`）、非字符串、Unicode 与旧版逗号格式；非法出站 `location` 清空为 `""` 并附固定原因码（`non_string` / `control_char` / `path_like` / `too_long` / `invalid_charset`），不截断身份也不拒收同批有效行（转小写后超长的 `map_id` 仍按无效行跳过以免截断去重键）。不把目录名、战局 ID 或原文写入迁移诊断。
- **读权限**：图鉴 GET、搜索、工作台 `allowed-items` / `calculate` / `community-builds` / `gunsmith-solve`、三狗 GET、`GET /api/guides/tarkov/online-players`（`no-store`）、`GET /api/guides/tarkov/traders/restock`（`no-store`）、`GET /api/guides/tarkov/prestige`（带 ETag）、大厅列表与房间预览不要求登录 Cookie / Bearer。仍 `require_feature("guides.tarkov")`。非成员（含未登录）`GET` 房间只回预览，不含棋盘/人员。图鉴 GET 的 ETag 跟随主文件与对应 locale / 关联资源 raw 版本及 `PARSE_REV` 变化。
- **写权限**：资料 / 藏身处等级 / 钥匙拥有 / 3×4 / 任务进度（完成、进行中、失败、小步骤） / 日志摘要 / 云端 raid-prep state / 地图筛选喜好、`build-image`、创建加入房间、队友转生观测上报须登录
- **队友转生互认上报**（`POST /api/guides/tarkov/prestige/observations`）：仅接收脱敏公开字段 `{ aid, prestige_level, observed_at }`（最多 100 条/批，限流 30/账号/10 分钟），不接收昵称、`_id` 或日志原文；拒绝越界转数（仅 `0–6`）、非纯数字 `aid` 与超过当前时间 10 分钟的未来时间戳；按 `account_id + game_mode` 匹配且跳过本人，仅在观测时间更晚且转数更高时更新（只升不降，防老日志覆盖手动校准）。响应仅返回脱敏计数（`received`/`matched`/`updated`/`skipped`/`ignored`），不回传对方身份或账号信息。
- **限流**（`platform_limiter`；生产靠 `REDIS_URL`）：搜索 40/IP/分钟；在线人数 `online-players` 60/IP/分钟；商人补货 `traders/restock` 60/IP/分钟；工作台 allowed/calculate 60/IP/分钟；community-builds 30/IP/10 分钟；gunsmith-tasks 30/IP/分钟；gunsmith-solve 20/IP/分钟；出图 40/IP/10 分钟、20/账号/10 分钟；三狗 40/IP/分钟；大厅列表 40/IP/分钟（登录用户另计账号）。个人中心写接口按账号另计：任务账 / 钥匙 / 收集勾选 / 藏身处各 120/60 秒，raid-prep state 120/60 秒，藏身处等级 60/60 秒，资料 / 地图筛选 / 3×4 摆放各 30/60 秒；钥匙与收集的「并入账号」各 20/600 秒，日志摘要 30/600 秒
- **回源**：只拉 json.tarkov.dev 全文件 dump，单文件上限 64MiB（`TARKOV_DUMP_MAX_BYTES`；此前用 8MiB 默认值，物品 / 地图两条大 dump 在线上一直下载失败）。定时整站同步、管理员同步、各栏目同步与读接口的冷启动补拉共用跨进程写锁 `tarkov_catalog_writer`，覆盖两个模式。整站同步另抢占 `tarkov_catalog_full`，同一执行线程嵌套回源沿用已持有的锁，管理端将锁交给后台线程释放。读接口碰上库里还没有该栏目 dump 时最多等锁 3 秒，仍在回源就 503「数据同步中，请稍后再试」并带 `Retry-After: 30`。管理员 `POST /api/guides/tarkov/sync` 转后台执行，立即 202 返回执行记录 `run_id`（进度与各栏目结果在「任务管理」`tarkov_full_sync`）；已有回源在跑时它和各栏目 `.../sync` 都回 409。定时整站同步碰上已有整站同步在跑就直接跳过，否则最多等锁 10 分钟；等锁期间别处开始过一轮整站同步，或始终等不到锁，都跳过。Web、定时任务与 CLI 需共用安装根及锁配置。未配置 Redis 时使用运行目录下 `job-locks/` 的文件锁，配置后使用 Redis 租约并以本地文件锁保护同一安装根。Redis 锁不可用时拒绝启动写入，续租失败时需核对同步结果。多主机租约失效时无法保证全局互斥。
- **三狗 WebSocket**：握手 `Origin` 规则同「塔科夫联机」；首帧 10 秒内带登录令牌，否则 4401；客户端单帧 ≤16KB（超限 1009），ping 按令牌桶限速；推送 5 秒发不出去即断开（1013）
- **截图文字识别已下线**：不再有钥匙箱 / 局前任务截图识别，也不再有站点「文字识别」设置；旧的 `config/ocr.json` 不再读取，启动时删除。唯一保留的图像识别是战鸽酒馆的公式识别（TexTeller ONNX，见「战鸽酒馆」）
- 功能开关 `guides.tarkov`；关闭后公开 API 403。访客侧栏靠 `allowGuest` 露出入口，不打需登录的 `/platform-features/effective`

## 塔科夫联机

公开页 `/legal/terms`、`/legal/privacy`（未登录可看；文案在 `frontend/src/features/legal/model/legalDocs.ts`）。邮箱注册须勾选同意；登录 / QQ 登录旁注明即表示同意。页脚备案号由运营者配置（管理端「安全设置」），留空不展示。

- **读权限**：未登录可看大厅列表。未入座（含未登录）`GET /api/guides/tarkov/raid-rooms/{id}` 只回预览：标题、`game_mode`、是否上大厅、人数、`max_members`、是否要密码、`created_at`、`is_host`（`is_member=false`）。房间级 `map_slug` 恒为空。预览不含人员名单、房主 user_id、认领、标点、钥匙、目标完成、进度重叠、各人查看图；**公开大厅列表**按设计带 `host_user_id` 与在座成员的 `user_id`（都是公开房里已对外的信息），另有在座昵称、每人当前地图和相位（战局 / 匹配用进程内日志相位里的图，否则用查看图；不入库）。房间 WebSocket 须已入座。网页报 `web`；协议仍兼容既有的 `desktop` 标记。同一账号有任一连接即在线。端类型不进大厅列表。访客不能占座
- **写权限**：认领 / 标点等须在座；密码只在 **join** 时校验（口令哈希在事务外先比对，不占房间锁）。公开或私密在创建时确定，之后不能改。私密房可不设密码，设了须 4–32 个字符（否则 400）。房间写事务按**房间**串行到提交为止，同一账号的建房、加入与保留座位还须先串行处理；撞唯一键（并发占座、重复声明）整笔重跑一次，仍冲突回 409「房间状态刚变过，请刷新后重试」。写操作顺手刷新该成员 `last_seen_at`：只走 HTTP 的成员不会因为不发心跳而被收座位

- **跨房入座**：单 app 进程内，建房、加入和选择保留座位先锁账号，再重读本人座位，按房间号顺序锁房到事务提交及广播入队。同账号并发换房保留最后成功的目标房，失败整笔回滚。账号已有多个座位时普通建房或加入返回 409，不自动清理。仅登录本人可从 `GET /raid-rooms/mine` 的 `conflicts` 查看跨模式重复座位（含私密房），原 `item` 保留。用户在顶栏选择并二次确认后，`POST /raid-rooms/{public_id}/keep` 按登录账号及确认清单复核，目标必须已在座，账号或清单变化返回 409。其余座位按现有退座规则清理个人贡献、移交房主或解散空房，提交后处理连接。此保护不跨进程。

- **MariaDB 1020 与心跳**：MariaDB ≥ 11.6.2 默认 `innodb_snapshot_isolation=ON`，事务**读过**的行若被别的事务改过，本事务再写该行会抛 1020 `ER_CHECKREAD`，且**整笔事务回滚**。房间写事务与 WS 心跳都改成员的 `last_seen_at`，因此心跳也进房间锁（不再锁外直写），并按 `last_seen_at` 的落库间隔节流（45 秒，远小于 2 分钟空闲回收窗口），避免心跳频率撞上写事务。`run_in_room_tx` 另把 1020 视同死锁：整笔重跑一次（只认错误号 1020，其余 `OperationalError` 照旧上抛），不再冒成 500 让前端显示「服务暂时不可用」
- **限流**（`platform_limiter`；生产靠 `REDIS_URL`）：创建 20/IP/10 分钟、10/账号/10 分钟；加入（含密码错误）10/IP+房间/10 分钟、10/账号+房间/10 分钟；大厅列表 40/IP/分钟、40/账号/分钟；房间详情 `GET /raid-rooms/{id}` 60/IP/分钟；房间写操作 120/账号/分钟
- **房间 WebSocket**：握手先校验 `Origin`，须是本站 Host（含 `X-Forwarded-Host`）、`PUBLIC_FRONTEND_URL` / `PUBLIC_BACKEND_URL`、`CORS_ORIGINS` 或当前 CORS 正则，否则 4403；不带 `Origin` 的非浏览器客户端放行，仍靠首帧令牌。首帧须在 10 秒内带令牌，否则 4401；未入座 4403，房间不存在 4404。**连接数上限**：同一账号在同一房间最多 3 条、同一房间最多 40 条（每条连接各有一套令牌桶，不限量就是 N 倍画笔速率），超出以 4429 关闭；单帧 ≤256KB（超限 1009 断开）；ping、切查看图、草图、坐标、日志相位各有令牌桶，超出的帧直接丢弃。推送 5 秒发不出去视为慢消费者，断开（1013）。入站事件距上次复核满 10 秒就回库再查一次座位。离座 / 被移出在事务提交后先给该成员已连的 socket 发 `member_leave`，再以 4403 关闭；房间解散（最后一人离开、座位过期回收后无人，或房主清空）在提交后发最后一帧，再以 4404 关闭全部 socket
- **广播顺序**：每笔房间写在**持房间锁时**占一个 `seq` 并入队，hub 按 seq 升序发送；同一房间的帧不会因为线程调度乱序。HTTP 响应与 WS 快照都带 `seq`，前端丢弃比手上更旧的帧。广播前会剥掉 `is_host` / `is_member` / `can_edit` 这三个按发起人算的视角字段
- **房间快照接纳**：HTTP 详情附带公开的单进程标识 `service_generation`。WS 带 `with_generation=1` 时，通过来源检查后先发同名控制帧，不包含房间数据，也不替代认证。旧客户端仍直接等认证快照。切房隔离回调。未入座时不会建立 WS，当前登录主动加入成功后，若仍停在原服务代次的同一房间预览，允许以包含本人座位的响应建立新代次。已入座后只有当前连接的首份完整快照可以切换服务代次。相同代次取有效正整数序号，外层优先，外层为零或缺失时取内层。同号允许补全，零号或缺号只覆盖未编号状态。旧服务两端均无代次时按同代处理。接纳后保留 WS 在线信息并按本人身份重算权限。
- **大厅查询**：只加载当前顶栏模式、`listed` 且无密码、仍有人在座的房；过期座位按 `last_seen` 定向回收，不把全部房间扫进内存
- **座位回收**：`GET` 房间与大厅列表不再每次请求都写库。回收是写操作，全进程最多每 20 秒触发一次（`room_prune_due`），命中且确实有座位过期才提交并踢 socket
- **房间画板上限**：单张图钉点 80 / 直线 80 / 笔画 240 / 文字 80，另加**整房总量 600**；快照随地图数增长会被整房上限挡住
- **日志**：客户端本机解析；同步后在浏览器审阅（日志行、任务名、状态变更），原文不入库。库表 `tarkov_user_raid_logs` 只存摘要。离线战局手选地图只在本机 localStorage。截图坐标只广播数字坐标（`x`/`y`/`z`/`yaw`）、`map_id` 与服务端时间戳 `at`，不传图片也不广播截图 `file_name`（服务端兼容旧客户端传入的 `file_name` 并直接剥离，不写入 Hub、广播或快照）；最近一次坐标留在进程内存，供同房间晚加入的入座成员（含同一账号的其他设备）从 WS snapshot 拿到，不落库

## 上游资源仓、干员信息与终末地客栈求解

上游资源的浅克隆保存在安装根 `data/repos/`，由任务管理维护。资源 API 只解析登记仓库中的相对路径。缺文件返回 404，仓库尚未同步返回带 `UPSTREAM_REPO_NOT_SYNCED` 的 503，前端引导管理员同步对应仓库。其他仓库错误返回 503。备份排除这些可重建副本（在线文件管理功能与 Minecraft 模块已下线移除）。同步周期见[部署文档](deploy.md#上游数据仓)。

明日方舟 `GET` 和 `HEAD /api/skland/arknights/assets/{kind}/{name}` 受森空岛功能开关控制。文件限定为 `arknights-game-resource/` 中 `avatar`、`portrait`、`item`、`skill`、`enemy`、`skin` 六类目录下的单个 `.png` 文件名。非法路径或符号链接返回 404。服务端按请求读取本地图片文件，响应类型为 `image/png`。

“烟火生缘”从本地 EndfieldData 读取客栈主题、菜单、厨师与五星目标数据，只受 `skland.endfield` 功能开关控制，不读取森空岛绑定凭证或养成盒数据。

终末地「干员信息」使用只读 `GET /api/skland/endfield/catalog`，要求站点登录和终末地功能开关。请求从本地 EndfieldData 读取干员名称，依据 [国服版本索引](../backend/app/services/skland/endfield_releases.py) 分组，使用终末地官网的静态头像。随国服公告补录版本与首次获得的干员，已公告未开放的干员登记开放时间，角色表尚无条目时可补录官方名称。该接口不读取森空岛凭证或个人养成盒。

明日方舟「干员信息」使用只读 `GET /api/skland/arknights/operator-releases`，要求站点登录和明日方舟功能开关，不读取个人信息或森空岛凭证。只有「干员上线时间同步」任务请求固定的 PRTS MediaWiki HTTPS API，不发送用户信息或 Cookie，不跟随跳转，限制正文与超时。经校验的干员上线表和客户端版本表原文作为同一份快照保存在 `guide_raws`，任一来源失败都不覆盖旧快照；浏览器使用 API 返回的文本、可用头像和来源链接。PRTS 原始 HTML 仅供服务端解析。客户端版本按来源页的上线日期匹配；「干员预告」「国服上线途径」「主要获得方式」分别展示为预告主题、首发寻访途径和主要获取方式。没有可靠版本匹配时保留「客户端版本未确认」，不推断版本号。检索列表从同一份上线快照和本地 ArknightsGameData 表读取。

同页的 `GET /api/skland/arknights/operator-ownership` 仅返回当前登录用户所选明日方舟角色的获得状态和练度，响应标记为 `private, no-store`。服务端优先读取该角色的盒子快照，缺少时仅用当前用户的森空岛绑定补拉。角色 UID 必须属于该绑定的已同步角色列表，绑定变更会清除旧盒子快照。

养成盒及成员对比接口保留原权限。自己的练度允许凭自己的绑定凭证刷新，其他成员的练度仅读取 `endfield_box_raws` 缓存快照。

明日方舟「抽卡分析」通过 `GET /api/skland/arknights/gacha/roles` 查询当前登录用户在森空岛的绑定列表，只返回明日方舟角色的 UID、名称与渠道。响应使用 `Cache-Control: private, no-store`。导入预览和确认分别校验当前绑定，导出记录的 UID 必须与所选角色一致。

官网同步以站内账号及加入本站的明日方舟角色为范围。任务用已加密存储的森空岛绑定凭证向鹰角官网换取会话。会话仅在单次同步期间保存在内存中。数据库保存归一化记录和翻页状态。取消加入或解绑后停止后续归档，删除历史后暂停该角色的同步直至用户主动恢复。

## 塔科夫工作台出图

工作台中间用 dump 枪图做底板，在图上点槽位换配件。第三方出图接口默认关闭（`TARKOV_WORKBENCH_IMAGE_GEN=false`）。若手动打开，限流仍为出图 `POST /api/guides/tarkov/workbench/build-image` 40/IP/10 分钟、20/账号/10 分钟；返回的 `image_url` 只接受 `image-gen.tarkov-changes.com`。

## 塔科夫工作台社区方案

选枪后可浏览 EFTForge **公开**社区方案（`GET /builds/public?gun_id=`）。只读列表，投影成本站 dump 可装的 `pairs`；不落库（短时 KV 缓存原始 JSON）、不代投票/评论、不热链对方卡图。对方仓库为 MIT，社区用户内容按公开列表展示并署名来源。关闭：`TARKOV_WORKBENCH_COMMUNITY=false`。限流：`GET /api/guides/tarkov/workbench/community-builds` 30/IP/10 分钟（公开接口，只按 IP）。

## 塔科夫工作台枪匠求解

枪匠改装目标从本站 tasks dump 的 `buildWeapon` 投影，不 vendor 第三方任务包。`POST /api/guides/tarkov/workbench/gunsmith-solve` 在工作台索引上做约束满足；限流 20/IP/分钟（公开接口，只按 IP）。求解入口在本站任务详情与地图右侧任务卡，结果只在工作台展示。

对外宣传前的环境核对见 [`deploy.md`](deploy.md)「公开运营检查」。

平台数据约定（养成盒 / 旁路 raw、签到展示始终 force 回源）见 [`engineering-guidelines.md`](engineering-guidelines.md)「签到、盒子与平台 raw 缓存」。森空岛官服/B服与补奖见 [`engineering-guidelines.md`](engineering-guidelines.md)「森空岛渠道与凭证」。米游社签到日志按稳定 UID 哈希 `account_key` 隔离同日账号；换绑后只按当前回源角色展示，历史奖励仅在账号与角色均相同且结果可信时补回，无法确认身份时不使用或写入旧日志。
