<div align="center">
  <img src="whale/assets/DSniang1.png" width="112" alt="oc-whale" />
  <h1>oc-whale</h1>
  <p><b>给 OpenChamber 加一只会报账、会卖萌的小鲸鱼。</b></p>
  <p>
    <code>非官方</code> · <code>MIT</code> · <code>Windows 10/11</code> ·
    <code>OpenChamber ≥ 2.7（2.8.x 实测）</code> · <code>Node ≥ 22.13</code>
  </p>
</div>

> 不改 `app.asar`，只在 `resources/web-dist` 里注入 **一行脚本 + 一个目录**。
> OpenChamber 自动更新会覆盖 `resources`，更新后重跑一次安装脚本即可恢复。

> **快速开始**：`git clone` 本仓库 → `powershell -File .\scripts\apply.ps1 -Target "<OpenChamber 安装目录>"` → 重启 OpenChamber。


---

## 这是什么 / 给谁

**oc-whale** 把 [DSH 小鲸鱼](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget)（MIT）的右下角常驻浮窗移植到 **OpenChamber 桌面端 / 网页端**：

- 余额、今日用量、峰谷倒计时、本轮消耗、随机台词；
- 拖拽吸附、贴左镜像、按压 Q 弹、提示音；
- 按当前对话模型自动切换立绘（9 套默认图，可自定义）；
- 多厂商余额（DeepSeek / Kimi / Qwen / OpenRouter / Novita…）。

**适合谁**：在本机用 OpenChamber + DeepSeek / Kimi / Qwen 等模型，想随时瞄一眼余额和消耗的人。
**不适合**：不想改 OpenChamber 安装目录、或需要官方支持的人。

![气泡与立绘](docs/images/bubble.png)

---

## 30 秒上手

### 环境要求

| 项目 | 要求 |
|---|---|
| 系统 | Windows 10 / 11（脚本为 PowerShell 5.1+） |
| OpenChamber | **≥ 2.7.0**（2.8.x 实测通过） |
| Node.js | **≥ 22.13**（sidecar 用到 `node:sqlite`；OpenChamber 自带 Node 通常满足） |
| 端口 | `127.0.0.1:47831` 未被占用 |
| 数据 | 可读 `~/.local/share/opencode/opencode.db` |

### 安装（最小可运行示例）

```powershell
git clone https://github.com/lopuksi/oc-whale.git
cd oc-whale

# 先指向你的 OpenChamber 安装目录（不是数据目录）
powershell -ExecutionPolicy Bypass -File .\scripts\apply.ps1 `
  -Target "C:\Path\To\OpenChamber"
```

脚本会：备份 `index.html` → 复制 `whale/` 到 `resources/web-dist/oc-whale/` →
注入一行 `<script src="/oc-whale/whale.js" data-oc-whale="1">` → 注册并启动 sidecar 登录任务。

### 怎么跑

1. 启动（或刷新）OpenChamber；
2. 右下角出现小鲸鱼 —— 出现即成功；
3. 确认 sidecar：

```powershell
Invoke-RestMethod http://127.0.0.1:47831/health
# ok : True
# key: deepseek / source: opencode.db
```

### 更新 / 卸载

```powershell
# OpenChamber 升级后：重跑一次即可恢复
powershell -ExecutionPolicy Bypass -File .\scripts\apply.ps1 -Target "C:\Path\To\OpenChamber"

# 卸载（还原 index.html、删除目录、停止任务）
powershell -ExecutionPolicy Bypass -File .\scripts\restore.ps1 -Target "C:\Path\To\OpenChamber"
```

> 详见 [`docs/`](docs/) 与 [`patch/README.md`](patch/README.md)。

---

## 界面

| 气泡 | 设置 |
|---|---|
| ![气泡](docs/images/bubble.png) | ![设置](docs/images/settings.png) |

右键小鲸鱼 →「设置…」：尺寸、音量、页面开关、模型形象、提醒、位置都在一个面板里。

---

## 功能一览

| 能力 | 说明 |
|---|---|
| **余额页** | 仅当前模型可获取余额时显示；DeepSeek 账户 / Kimi 开放平台余额 |
| **今日已用** | 当前模型今日费用（无余额则今日 Token）+ 7 天对话次数 + 7 天费用/Token |
| **当前时段** | 仅 DeepSeek 显示；峰谷价 + 距下一次切换倒计时 |
| **本轮消耗** | 当前模型本轮费用（无余额则 Token） |
| **随机台词** | 35 句内置，可编辑；重复点击随机换一句 |
| **模型立绘** | 9 套默认图（Claude / DeepSeek / Gemini / GLM / GPT / Grok / Kimi / OpenCode / Qwen），按模型自动切换，支持上传自定义 |
| **多厂商余额** | 菜单「多厂商余额」，模板 + JSON 编辑；密钥只读环境变量或 OpenCode 凭据 |
| **声音** | 按压 / 松开 / 结束 / 提问 / 授权 5 类事件，独立音效 + 统一音量 |
| **交互** | 拖拽、左右吸附、贴左镜像、按压 Q 弹、9 秒自动收起 |
| **侧栏开关** | OpenChamber「侧栏面板」里可勾选显示/隐藏「小鲸鱼」，状态持久化 |
| **统计刷新** | 让统计面板在任意时间范围下每 60 秒刷新一次 |
| **统计刷新** | 补丁让 OpenChamber 统计面板在任意时间范围下每 60 秒自动刷新 |

### 示例输出

```
余额        DeepSeek 余额   ¥88.88
今日已用    ¥1.23 · 128 次 · 7天 ¥9.87 · 12.3M tokens
当前时段    谷价 · 距高峰 2小时15分 · 10:00
本轮消耗    ¥0.0123 · 123.4K tokens
随机台词    今天也要好好写代码哦~
```

---

## 工作原理

```text
OpenChamber 页面（openchamber-ui://app 或 http://127.0.0.1:57123）
  └─ index.html 末尾一行 <script src="/oc-whale/whale.js">   ← 唯一改动
       ├─ whale/whale.js   浮窗：拖拽/吸附/翻转/气泡/音效/设置
       └─ fetch http://127.0.0.1:47831/*
            └─ sidecar/server.mjs
                 ├─ 只读 opencode.db → Token / 费用 / 会话 / 本轮
                 ├─ DeepSeek 余额接口
                 └─ 多厂商余额（data/vendors.json）

Desktop / Web ── 同一份 web-dist，同一套补丁
```

- **前端**：无构建、无依赖，原生 JS + CSS；
- **sidecar**：Node 22 单文件服务，只监听 `127.0.0.1`；
- **数据**：只读打开 `opencode.db`（WAL 缺失时复制快照再读），绝不写库。

### 数据口径

| 数据 | 来源 |
|---|---|
| Token | `opencode.db` 的 assistant 消息：`input + cache.read + output + reasoning`，**所有 provider** |
| 今日 / 7 天 | 按**北京时间**自然日切分 |
| 对话次数 | 当前模型近 7 天 assistant 消息数 |
| 本轮 | 当前会话最近一条当前模型非空 assistant 消息（含该轮该模型的多条消息） |
| DeepSeek 费用 | 官方价目 + 峰谷重算 |
| Kimi 费用 | K3.1 Pro 价目：缓存命中 ¥1.3 / 未命中 ¥13 / 输出 ¥68 每百万 token |
| 其他厂商费用 | OpenCode 记录的 USD cost × 7.2（无记录则为 0） |
| 余额 | DeepSeek 官方接口；Kimi 开放平台；其他厂商可配 `vendors.json` |

---

## 可选：Kimi Coding 配额

开放平台（`moonshot_ai`，按量付费）只有余额接口；Kimi Coding Plan 额外支持配额窗口：

```text
GET https://api.kimi.com/coding/v1/usages      （国内）
GET https://api.kimi.ai/coding/v1/usages       （国际）
```

sidecar 提供只读接口：

```text
GET http://127.0.0.1:47831/kimi/quota
→ { ok, configured, windows: [{ label, limit, used, remaining, usedPercent, resetAt }] }
```

key 来源（不落盘、不写日志）：

- 环境变量 `KIMI_CODING_KEY`；
- 或 `opencode.db` credential 的 `kimi` / `kimi-for-coding` / `kimi-code-plan-cn` / `kimi-code-plan-global`。

没有 Coding key 时返回 `configured: false`，不影响现有余额/Token 功能。

## 配置

| 文件 | 作用 |
|---|---|
| `data/config.json` | 气泡开关、页面开关、尺寸、音量、模型图片映射 |
| `data/vendors.json` | 多厂商余额配置（不含密钥） |
| `data/images/` | 自定义模型图片（由界面写入） |
| `config/vendors.example.json` | 多厂商配置示例 |

浏览器端另有 `localStorage` 缓存位置与用户偏好；sidecar 配置优先，重启不丢。

---

## 目录结构

```text
oc-whale/
├─ patch/                 # 注入片段与说明
├─ whale/                 # 前端挂件（js / css / assets / models）
├─ sidecar/               # 本地 Node 服务（余额 / 用量 / 峰谷 / 厂商）
├─ scripts/               # apply.ps1 / restore.ps1 / make-archive.ps1
├─ config/                # vendors.example.json
└─ docs/                  # 审计、本地留档、README 图片
```

---

## HTTPS / 远程访问

HTTP 本地访问直接用 `http://127.0.0.1:47831`。通过 HTTPS 域名访问时，浏览器会拦截 http sidecar，
且客户端自己的 `127.0.0.1` 不是服务器，所以需要在同域加一条反向代理：

```nginx
location /ocw/ {
    proxy_pass http://127.0.0.1:47831/;
    proxy_set_header Host 127.0.0.1:47831;
}
```

whale 在 HTTPS 页面会自动把 API 基址设为 `location.origin + "/ocw"`。
如果代理路径不同，可在控制台设置：

```js
localStorage.setItem('ocw.apiBase', 'https://your-host/your-path');
```

注意 `Host` 必须改写成 `127.0.0.1:47831`，sidecar 只接受本机 Host。

## 已知问题与限制

- **仅 Windows**：安装/回滚依赖 PowerShell 与登录计划任务。
- **改的是 `web-dist`**：OpenChamber 更新会覆盖，需要重跑 `apply.ps1`；不修改 `app.asar`。
- **未解锁的网页端不加载**：OpenChamber 有 UI 密码时，解锁前不显示、也不请求 sidecar（安全设计）。
- **无余额的模型只显示 Token**：Qwen/Claude/GPT 等没有余额接口，费用为 0 或近似值。
- **非 DeepSeek 费用可能不准**：只有 DeepSeek 与 Kimi 有内置价目；其他模型使用 OpenCode 记录的 USD × 7.2，没记录就是 0。
- **Kimi 调价需手动同步**：改 `sidecar/lib/pricing.mjs` 的 `KIMI_K3`。
- **不抓官网、不用 Cookie**：不会读取或上传任何账号 Cookie。
- **端口固定**：sidecar 固定 `127.0.0.1:47831`，被占用时无法启动。
- **网页版需与本机 sidecar 同机**：网页版通过 `127.0.0.1:47831` 读取统计；用隧道或另一台设备打开时统计不可用（只显示台词）。
- **统计刷新是资源补丁**：`apply.ps1` 会替换 `UsageStatsView-*.js` 的自动刷新条件，OpenChamber 更新后需重跑。

---

## 故障排查 / FAQ

<details>
<summary><b>刷新后没有小鲸鱼</b></summary>

1. 确认 `resources/web-dist/oc-whale/whale.js` 存在；
2. 确认 `index.html` 末尾有且只有一行 `data-oc-whale="1"`；
3. 看 OpenChamber 是否改了 `</body>` 锚点或加了 CSP，按 `apply.ps1` 的报错处理；
4. 重新执行 `apply.ps1`，然后重启 OpenChamber。
</details>

<details>
<summary><b>显示「未连接 sidecar」</b></summary>

```powershell
Invoke-RestMethod http://127.0.0.1:47831/health
Start-ScheduledTask OpenChamberWhaleSidecar
```

检查端口占用、`node` 是否可执行、计划任务是否被安全软件拦截。
</details>

<details>
<summary><b>余额显示 ¥-- 或未设置 KEY</b></summary>

- DeepSeek：确认 DeepSeek key 在 `opencode.db` credential 或 `DEEPSEEK_API_KEY`；
- Kimi：确认 `moonshot_ai` 凭据存在；
- Qwen：没有余额接口，属正常，只显示 Token。
</details>

<details>
<summary><b>今日用量是 0</b></summary>

- 今天（北京时间）确实没有 assistant 消息；
- 或 sidecar 缓存未刷新：打开菜单「刷新余额与用量」；
- 对比 `Invoke-RestMethod "http://127.0.0.1:47831/usage?days=7"` 的 `today.tokens`。
</details>

<details>
<summary><b>网页版只显示随机文本</b></summary>

先确认打开的是本机 `http://127.0.0.1:57123`（不是隧道/别的设备），然后：

1. 确认已解锁 UI 且 sidecar 在运行；
2. 打开菜单「刷新余额与用量」，或关掉气泡重新点一次；
3. 仍不行时强制刷新页面（1.6.15 起会在打开气泡时自动补拉一次）。
</details>

<details>
<summary><b>切换模型后立绘不换 / 本轮消耗不对</b></summary>

立绘和本轮消耗都依赖输入框旁的模型选择器；OpenChamber 改版导致选择器 DOM 变化时，需要更新 `whale.js` 里的选择器与模型映射。
</details>

<details>
<summary><b>OpenChamber 升级后鲸鱼消失</b></summary>

正常现象：重跑 `apply.ps1` 即可；备份的 `index.html` 仍保留在 `backups/`。
</details>

---

## 安全边界

- sidecar 只监听 `127.0.0.1`，拒绝非本机 Host；
- CORS 仅允许 `openchamber-ui://app` 与 `http://127.0.0.1:*`；
- 写接口只接受本机来源，并校验可选的 `X-Whale-Token`（`data/write-token.txt`，随机 48 位）；
- 网页端有 UI 密码时，未解锁不加载挂件、不请求 sidecar；
- 日志统一 `redact()`，不会打印 key / Bearer / Cookie；
- `opencode.db` 只读，异常时快照读取。

---

## 文档

- [更新日志](CHANGELOG.md)
- [来源与改编说明（NOTICE）](NOTICE.md)
- [注入点与片段](patch/README.md)
- [上游移植审计](docs/M0-audit.md)
- [多厂商配置示例](config/vendors.example.json)

---

## 最近更新（1.6.16）

- 「在单独窗口中打开面板」按钮层级抬到鲸鱼之上，不再被遮挡；
- 网页版解锁后强制补拉统计并重绘气泡，不再只显示随机台词；
- 「侧栏面板」新增「小鲸鱼」开关，可与其他面板一起管理显示/隐藏；
- 本轮消耗按当前模型过滤，无数据时显示 `—`；未知模型（如 Hy4 flash Free）也能找到统计；
- Kimi K3.1 Pro 按官方价目重算费用；
- 统计面板自动刷新改为所有时间范围每 60 秒一次，适配新版 `UsageStatsView-*.js`。

完整历史见 [CHANGELOG.md](CHANGELOG.md)。

---

## 许可证与致谢

本项目以 **MIT** 发布，见 [LICENSE](LICENSE)。

- 立绘、气泡几何、音效素材与价目口径来自
  [MeteorNOX/DeepSeek-Balance-Whale-Widget](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget)（MIT）；
- 仅读取 [OpenChamber](https://github.com/openchamber/openchamber) 安装目录中的 `resources/web-dist`，不修改其源码或 `app.asar`；
- 与 OpenChamber、MeteorNOX、DeepSeek、Moonshot、阿里云均无隶属关系；
- 设计与验证全部由大肥鱼🐳完成，人类仅负责许愿。


<p align="center"><sub>用 ♥ 和一杯咖啡维护 · 有问题先看 FAQ，再开 issue</sub></p>
