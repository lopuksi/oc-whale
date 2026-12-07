# 来源与改编说明（NOTICE）

本项目是第三方补丁，不是 OpenChamber 官方产品，也不是上游小鲸鱼的官方移植版。

## 上游

- **DSH 小鲸鱼 / DeepSeek-Balance-Whale-Widget**
  <https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget>
  MIT License · Copyright (c) 2026 MeteorNOX（全文见 `LICENSE.upstream`）
  参考版本：`main`（`package.json` 0.4.2）

- **OpenChamber** <https://github.com/openchamber/openchamber>（MIT）
  本项目不改 `app.asar`；只在 `resources/web-dist` 注入脚本/目录，并替换 `assets/UsageStatsView-*.js` 的自动刷新条件（原文件备份为 `.bak-ocw-usage-refresh`）。

- **openchamber-deepseek-usage** <https://github.com/shusongLu/openchamber-deepseek-usage>
  参考其 opencode.db 结构与 DeepSeek 凭据读取顺序、峰谷价重算口径（未复制代码，仅参考做法）。

## 逐项来源

| 文件 / 内容 | 来源 | 改动 |
|---|---|---|
| `whale/assets/DSniang1.png` | 上游 `assets/DSniang1.png` | 未改动（小鲸鱼立绘） |
| `whale/assets/Ya1.mp3`、`Ya2.mp3` | 上游同名文件 | 未改动（按压/松开音「小黄鸭」） |
| `whale/assets/D1.mp3`、`D2.mp3` | 上游同名文件 | 未改动（「音效1」按压/松开，基线自带） |
| `whale/assets/minecraft-exp-orb.wav`、`task-end-a.wav` | 上游同名文件 | 未改动（任务结束音） |
| `whale/assets/ask-default.wav`、`approve-default.wav` | 上游同名文件 | 未改动（提问 / 授权提示音） |
| 泡泡 SVG 几何（`1026×700`、`FRAME_CLASSIC_BIG_D`、两个小椭圆、三层弹出延迟） | 上游 `assets/whale-widget.js` | 数值逐字符沿用 |
| 按压 `scaleY(0.88) scaleX(1.05)` + `cubic-bezier(.34,1.56,.64,1)` | 上游 `assets/whale-widget.js` | 沿用 |
| 吸附/翻转几何（立绘占 59.45%、判定点、默认 10%/0%/10%/15%、翻转线 50%） | 上游 `assets/whale-widget.js` | 沿用 |
| `sidecar/lib/pricing.mjs` 的价目、峰谷时段、法定节假日表 | 上游 `lib/index.js` | 改写为 ESM，去掉 DSH 依赖 |
| `sidecar/lib/money.mjs` | 上游 `lib/accounting.mjs` | 只移植 1e8 定点运算；账本逻辑未使用 |
| `sidecar/lib/store.mjs` 的 SQL 口径 | 本项目 + openchamber-deepseek-usage 的查询写法 | 新写 |
| `whale/whale.js` | 新写（保留上游几何常量与动效参数） | 原 1.14 MB 单文件 IIFE 与 26 条 `/dsh-whale/*` 路由不适合直接搬，重写为无依赖挂件 |
| `scripts/*.ps1`、`sidecar/server.mjs`、`README.md` | 本项目 | 新写 |

## 未复制的内容

上游的菜单系统、泡泡编辑器（模块树/随机图片）、34 个厂商模板、订阅额度接口、自定义单价、
Codex 统计、`lib/index.js` 的宿主路由与事件监听均未复制。
多厂商余额做的是通用 HTTP + JSON 字段映射（`sidecar/lib/vendors.mjs`），不是上游模板库。

## 版本说明

- 本项目曾短暂合并过一个二次创作分支（多角色皮肤/额外音效/台词），随后**已完整回退**；
  当前 `HEAD` 不含该分支的角色立绘或台词。
- `D1/D2.mp3` 是上游基线自带的音效，不属于那次合并。

## 商标

「DeepSeek」「OpenChamber」「Kimi」「Moonshot」「Qwen」是其各自权利人的商标，本项目仅作描述性使用，
与上述公司/项目无隶属关系，也未获得其背书。
