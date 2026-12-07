# M0 审计：能不能做、复用什么、风险在哪

> **历史归档**：本文写于 2026-11-22，针对 OpenChamber 2.7.2 / 2.8.0。
> 当前补丁点、功能与已知问题以 [README](../README.md) 和 [CHANGELOG](../CHANGELOG.md) 为准。
>
> **2026-12-07 复核**：当前 OpenChamber 2.8.x、oc-whale 1.6.16；新增统计面板 60s 刷新补丁、
> 侧栏面板「小鲸鱼」开关、网页版登录后补拉、单独窗口按钮层级等，详见 README/CHANGELOG。

审计时间：2026-11-22（Asia/Shanghai）
本机：Windows，OpenChamber **2.7.2**（`resources/app.asar` 41,332,055 B），最新发布 **2.8.0**

## 1. 结论

可以做资源级注入，**不需要 fork、不需要改 app.asar**。理由是协议层与页面层都给足了空间：

| 检查项 | 结果 | 证据 |
|---|---|---|
| `resources/web-dist/index.html` 可直接编辑 | ✅ | 36,627 B / 635 行，普通静态文件 |
| 有 CSP 阻止内联/外链脚本 | ❌ 没有 | 全文无 `Content-Security-Policy`、无 `integrity=` |
| 有 SRI 校验 | ❌ 没有 | 同上 |
| 桌面端怎么加载 | 自定义协议 `openchamber-ui://app` | `protocol.registerSchemesAsPrivileged({scheme:"openchamber-ui", privileges:{standard:true, secure:true, supportFetchAPI:true, corsEnabled:true}})` |
| 协议 handler 是否只认固定文件 | ❌ 任意 web-dist 内路径 | `resolveWebDistDir()` + 路径穿越校验；`.html` 走 `injectRuntimeConfigIntoHtml()`，其它文件走 `electronNet.fetch(file://…)` |
| 网页端 | 同一个 web-dist | 本地服务器 `Serving static files from …\resources\web-dist` |
| 注入点 | `</body>` 前 | 2.8.0 的 index.html 与 2.7.2 仅差 hash 资源名/preload 列表，结构一致 |
| 服务端 CSP 头 | 无 | 协议与本地服务器都没设 CSP；`sw.js` 只处理通知，**没有 fetch 缓存**，不会缓存旧 index.html |
| 主题标记 | `<html class="dark|light">` + `data-splash-variant` | index.html 的阻塞脚本 |
| 当前会话 id | URL `?session=<id>`（另有 `?message=`） | 客户端 deep-link 解析 `searchParams.get("session")`；本机实测当前页 URL 带该参数 |

因此「改一行 index.html + 放一个目录」成立，且对桌面端和网页端同时生效。

## 2. 上游文件：可复用 / 必须重写

小鲸鱼本体是 **22,320 行 / 1.14 MB 的单文件 IIFE**，依赖 26 条 `/dsh-whale/*` 路由和 DSH 的宿主事件
（`assistant/message`、`turn/end`、`sessionTitle` 服务等）。整包搬过来在 OpenChamber 里跑不起来，
所以按「几何与动效逐值沿用、宿主胶水重写」的原则拆：

### 可直接复用（MIT，保留原文件）

| 上游文件 | 用途 | 处理 |
|---|---|---|
| `assets/DSniang1.png` | 鲸鱼立绘（610×610 cut-out） | 原样复制到 `whale/assets/` |
| `assets/Ya1.mp3` / `Ya2.mp3` | 按压 / 松开音「小黄鸭」 | 原样复制 |
| `assets/minecraft-exp-orb.wav` / `task-end-a.wav` | 任务结束音 | 原样复制 |
| `assets/rua.gif` | 备用动图 | 原样复制（当前未用） |
| `assets/whale-widget.js` 中的常量 | 泡泡 `viewBox 0 0 1026 700`、`FRAME_CLASSIC_BIG_D`、两个小椭圆、三层弹出延迟、`SQUISH`、`59.45%` 立绘占比、吸附默认 10/0/10/15、翻转线 50% | 数值逐字符照抄进新前端 |
| `lib/index.js` 的价目/峰谷/节假日 | Flash `0.02/1/4`、Pro `0.15/4.5/13.5`（峰时 ×2）、北京时间工作日 9–12 / 14–18、2026 节假日表 | 移植进 `sidecar/lib/pricing.mjs` |
| `lib/accounting.mjs` | 1e8 定点金额运算 | 只移植 `moneyUnits / sumMoney / unitsToMoney` 到 `sidecar/lib/money.mjs` |

### 必须重写（原实现绑定 DSH）

| 上游文件 | 原职责 | 为什么不搬 | 替代 |
|---|---|---|---|
| `assets/whale-widget.js` | 挂件 DOM/CSS/菜单/泡泡编辑器/音效组/拖拽吸附 | 22k 行里 ~90% 是 DSH 专属：26 条路由、会话事件、`window.__DSH__` 状态、菜单与编辑器 UI；且入口用 `[data-composer-input]` 判断「是不是聊天页」，OpenChamber 没有这个节点 | `whale/whale.js`（~750 行）：只保留立绘、泡泡、拖拽吸附、镜像、Q 弹、音效、菜单 |
| `lib/index.js` | DSH 宿主路由 + 记账 + 热读资源 | DSH 插件 API，OpenChamber 不加载 DSH 插件 | `sidecar/server.mjs`：6 个只读接口 + 1 个写接口 |
| `lib/accounting.mjs` | 余额差分账本（把余额下降累计成消费） | 余额是官方接口的权威值，用量是 DB 的事实值；再做一套差分账本只会引入对账问题 | 直接读 DB + 官方余额，定点运算保留 |

### 数据源替换点（移植范围）

| 上游 | 本移植 |
|---|---|
| `DSH_HOME/.dshw-*.json` | 浏览器 `localStorage`（`ocw.pos.v1` / `ocw.opts.v1` / `ocw.cache.v1`）+ `sidecar/data/` |
| DSH 凭据服务 `DEEPSEEK_API_KEY` | 环境变量 → opencode.db `credential`（integration 含 deepseek）→ `auth.json` → `secrets/deepseek-api-key` |
| DSH 会话事件 `turn/end` | 轮询 opencode.db：最后一条 user 之后的所有 assistant 消息 |
| DSH 用量账本 | `session_message`（v2）/ `message`（v1）按每条消息时间重算峰谷价 |
| `/dsh-whale/role-image` 等资源路由 | 静态文件 `/oc-whale/assets/*`（协议与网页端都能直接取） |
| DSH 的 `ask_user_question` / 授权挂起事件 | OpenChamber 本地 `GET /api/sessions/status` 的 `pending`（`permissions` / `forms`），Bearer 用 settings.json 的 client token |

## 3. 本机数据面核对

- `~/.local/share/opencode/opencode.db`：v2 结构（`session_v2`、`session_message`、`credential`）。
  当时 79 条消息，其中 DeepSeek assistant 31 条，模型 `deepseek-flash`。
- `credential` 表里有一条 `integration_id='deepseek'`、`active=1` 的记录（58 字符 JSON），
  可直接解出 key；`auth.json` 在该机不存在 —— 所以「只读 auth.json」的实现会取不到 key，
  必须读 `credential` 表（与 openchamber-deepseek-usage 的判断一致）。
- OpenChamber 里已安装的「DeepSeek 用量」扩展显示：余额 ¥28.23、今日 ¥0.206（31 次、1.52M tokens）、
  谷时距切换 ~9h42m；本 sidecar 同一时刻输出完全一致 → 口径对齐。
- 时区：本机 Asia/Shanghai，峰谷按北京时间计算，与 UTC 01–04 / 06–10 等价。

## 4. 风险点与处置

| 风险 | 影响 | 处置 |
|---|---|---|
| 自动更新覆盖 `resources/` | 注入行与 `oc-whale/` 消失 | 补丁脚本化；`apply.ps1` 可重复执行；README 写明更新后重跑 |
| 未来版本加 CSP meta | 外链脚本被拒，鲸鱼不出现 | `apply.ps1` 在写入前检测 CSP 并**报错退出**；此时停止并转 fork 评估 |
| web-dist 被移进 app.asar / 内存加载 | 没有可写文件系统入口，方案失效 | `apply.ps1` 检测 index.html 不存在时报错；README 记录该边界 |
| 自定义协议下跨源请求 | `openchamber-ui://app` → `http://127.0.0.1` 需要 CORS | 协议注册了 `corsEnabled + supportFetchAPI`；sidecar 返回 `Access-Control-Allow-Origin`；本机在真实 Electron 渲染进程里实测通过 |
| 混合内容拦截 | 安全上下文页面向 http 发请求 | `127.0.0.1` 属 potentially-trustworthy，实测未被拦 |
| SQLite WAL 只读打开失败 | 宿主刚退出时 `-shm` 不在，查询报 CANTOPEN | sidecar 自动复制 `db(+wal/shm)` 到 `data/db-snapshot/` 再读；`/health` 标 `snapshot:true` |
| `node:sqlite` 属实验特性 | Node 版本不够会直接启动失败 | README 要求 Node 22.5+；`apply.ps1` 校验 `node.exe` |
| 端口 47831 被占 | sidecar 起不来，前端显示离线 | sidecar 以退出码 0 退出并写日志；支持 `OC_WHALE_PORT` 覆盖 |
| 一轮多条 assistant 消息 | 金额偏低 | 按「最后一条 user 之后」聚合，与上游 turn 口径一致 |
| 前端轮询开销 | 每 3 秒一次 DB 查询 | /turn 结果缓存 1.5s；`document.hidden` 时停止轮询 |
| 主安装与开发副本混淆 | 误改主安装 | 全部开发在独立副本（`-Target` 显式指定）；`apply.ps1 -Target` 显式指定；主安装 index.html 全程未改 |
| 单实例锁 | 两个 OpenChamber 抢同一 userData | 验证时用 `OPENCHAMBER_DESKTOP_USER_DATA_DIR` 指向独立目录，不影响用户正在用的实例 |

## 5. 交付形态确认

- `index.html` 只多 **1 行**（`<script src="/oc-whale/whale.js" data-oc-whale="1"></script>`），
  字节数 +63；原有 JS/CSS/hash 资源一个都没改。
- 新增目录只有 `resources/web-dist/oc-whale/`（8 个文件）。
- sidecar 是独立 Node 进程，可用任务计划关闭/删除，不挂钩 OpenChamber 生命周期。
