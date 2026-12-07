# patch/ —— 注入点与片段

## 第一处改动：注入脚本

`resources/web-dist/index.html` 末尾、`</body>` 之前加一行：

```html
    <script src="/oc-whale/whale.js?v=1.6.15" data-oc-whale="1"></script>
```

`data-oc-whale="1"` 是幂等标记：`apply.ps1` 用它判断是否已注入，`restore.ps1` 用它判断是否已还原。

## 第二处改动：统计面板 60s 自动刷新

OpenChamber 的 `assets/UsageStatsView-*.js` 里，自动刷新只在时间范围为 `"1d"` 时启用：

```js
ds(o === "1d", callback)   // 变量名随构建变化
```

`apply.ps1` 用正则匹配任意 minified 函数名，把它替换成：

```js
ds(!0, callback)           // 所有时间范围都每 60s 刷新
```

- 原文件备份为 `UsageStatsView-*.js.bak-ocw-usage-refresh`；
- `restore.ps1` 会还原并删除该备份；
- OpenChamber 更新后 `.js` 文件名会变，`apply.ps1` 重新查找。

## 为什么是 classic script，而不是 `type="module"`

桌面端由自定义协议 `openchamber-ui://app` 提供页面，非 HTML 文件走 `electronNet.fetch(file://…)`。
`<script type="module" crossorigin>` 需要 CORS 响应头，而 `file://` fetch 不保证带；
classic script 没有这个约束，桌面端和网页端都能加载。

## 注入锚点

`apply.ps1` 的行为：

1. 在 `index.html` 中找**最后一个** `</body>`（大小写不敏感）。
2. 用该行原有的缩进插入片段，换行符跟随原文件（CRLF/LF）。
3. 写回 UTF-8（无 BOM）。
4. 自检：标记出现次数必须为 1，文件增长不超过 300 字节，否则中止且不落盘。

## 如果新版 OpenChamber 改了 index.html

| 变化 | 表现 | 处理 |
|---|---|---|
| 仍以 `</body>` 结尾，只是 hash 变了 | 一切正常 | 无需处理；2.8.0 就是这样 |
| 注入点变成 `<div id="root">` 前 | 脚本仍能加载，但 DOM 未就绪 | 现有 `boot()` 会在 `DOMContentLoaded` 后挂载，仍可用 |
| 出现 CSP meta | 外链脚本被拒、控制台报 CSP | **停止**，不要绕过 CSP；评估 fork / 主进程方案 |
| web-dist 进 app.asar | `apply.ps1` 报「index.html not found」 | **停止**；资源级方案失效 |
| 引入 SRI/完整性校验 | 只会校验 hash 资源，不影响新增文件 | 脚本会打印提示，不阻断 |

## 备份与还原

- 备份在 `backups/index.html.<yyyyMMdd-HHmmss>.bak`，`backups/manifest.json` 记录
  target、sha256、创建时间、app 版本。
- `restore.ps1` 取该 target 最近一条备份，先校验 sha256 再覆盖；校验不过就报错不写。
- 备份按「原始内容 sha256」去重：重复执行 `apply.ps1` 不会堆一堆同样的备份；
  升级后的新 index.html 会再备份一份，旧备份保留（可回滚到更早版本）。
