# Stage 3G B1 验收协议

B1 产物由冻结的 `9cea5e5:index.html` 现场恢复生成。

## 生成入口

```text
node --test scripts/b1/offline.test.ts
node scripts/b1/run.ts --browser chrome
node scripts/b1/run.ts --browser edge
node scripts/b1/run.ts --browser chrome --browser edge --publish
```

B1 HTML 和运行期回执位于 `.cache/b1/`。只有显式使用 `--publish` 且全部浏览器门禁通过时，才写入 `docs/b1/acceptance-v1.json` 和 `docs/b1/acceptance-v1.sha256`。

## 冻结与保真门禁

- 基础 Demo SHA-256 必须为 `07c4e1eb082bd390277d165fd01d4807f98ca0a5cf7e92ab603693e800b3f670`
- 基础来源必须为 `9cea5e5:index.html`
- `vb-report-data` 逐字节一致
- `vb-images` 逐字节一致
- `vb-guide-data` 逐字节一致
- 四张内嵌 PNG 的 SHA-256 必须匹配 `SOURCE_PINS`
- B1 CSP 必须匹配新的内联脚本和样式摘要
- `externalModelCalls` 必须为 `0`
- `realEdaExecutedByThisSuite` 必须为 `false`
- `hardwareRelease` 必须为 `HOLD`

## 移动端排版门禁

视口集合为 `390×844`、`360×800` 和 `420×844`，DPR 为 `2`。

每个 `.guide-metric` 的标题和主数值执行以下断言。

- `Range.getClientRects()` 至少返回一个有效文本矩形
- `getClientRects()` 计算出的行数有效
- 多行文本的最后一行至少包含两个非空白字形
- `scrollWidth - clientWidth <= 0.5px`
- `text-overflow` 不得为 `ellipsis`
- `document.documentElement.scrollWidth <= window.innerWidth + 0.5px`
- `document.body.scrollWidth <= window.innerWidth + 0.5px`

第二张指标卡标题使用 `VeriBoard 电气物理审查`。主数值仍保持 `11 项高优违规`，工程数据未变更。

## 悬浮返回栏几何门禁

视口集合包含 `1440×900`、`390×844`、`360×800` 和 `420×844`。

以下四类按钮必须逐一执行。

- 查看 PCB 几何叠图
- 查看手册与证据链
- 双模型盲审仲裁
- 查看回滚实录

每次跳转完成后执行以下断言。

```text
tabbar.top >= guideBack.bottom - 0.5
activePanelTitle.top >= guideBack.bottom - 0.5
activePanel.top >= tabbar.bottom - 0.5
```

同时记录以下指标。

```text
maxHorizontalOverflowPx
maxOverlapPx
externalRequestCount
websocketRequestCount
consoleErrorCount
pageExceptionCount
cspViolationCount
```

所有指标必须为零，布局断言必须全部通过。

## Studio 兼容策略

`apps/studio/src/assets.ts` 继续服务历史 `07c4e1eb...` Demo。

B1 产物保持独立路径，不替换 Studio 旧版 `verifiedDemo()`，不改变 `DEMO_SHA256`，不触碰 `v0.3.1-evidence` 和 GitHub Pages 历史身份。

## 公开证据范围

公开目录仅保存轻量 Markdown、JSON 和 SHA-256 文件。

B1 HTML、PNG、浏览器临时用户目录和截图均位于 `.cache/b1/`，不进入 Git 主分支。
