# VeriBoard Stage 3G B2

## 目标

B2 生成一段 18 秒、540 帧、30 fps 的阶段同步真实操作速览。

真实 JLCEDA Pro 后台执行等待时间不会被压缩成“EDA 在 18 秒内完成”。审计、预演和 ECO 执行先在真实工程上完整完成，再采集完成状态。公开短片明确记录阶段真实墙钟耗时，并在 `workflow-v1.json` 中保存。

成片阶段如下。

1. Stage 1 展示真实审计结果
2. Stage 2 展示真实 `DRY_RUN` 选择列表
3. Stage 3 真实点击 `VBUS` 复选框并展示选中前后状态
4. Stage 4 展示真实选择性 ECO 结果

帧分配固定为：

- Stage 1 135 帧，4.5 秒
- Stage 2 120 帧，4 秒
- Stage 3 90 帧，3 秒
- Stage 4 195 帧，6.5 秒

## 真实后台时序

B2 先执行真实工程操作，再进入对应阶段截图。

- 故障注入通过 `ScopedLcedaAdapter` 和独立无头会话完成
- Studio 自动 doctor 完成后才登记工程
- `audit-local` 使用 240 秒上限
- `repair-preview` 使用 240 秒上限
- `confirmSelectedEco` 使用 420 秒上限
- 每个阶段完成后再进入阶段同步截图
- Stage 3 的 `VBUS` 点击发生在真实视频帧序列中
- Stage 4 路径节点先被读取并计入 `resultPathNodesObserved`，随后才执行路径清除和隐私探针

`stageWallClockMs` 包含以下真实耗时。

- `faultPreparationMs`
- `faultInjectionMs`
- `auditMs`
- `previewMs`
- `selectMs`
- `applyMs`
- `totalEdaWallMs`
- `excludedBackendWaitMs`

`excludedBackendWaitMs` 与 `totalEdaWallMs` 相等，明确表示后台等待没有进入 18 秒成片。

## 故障注入

默认情况下，B2 使用内置双故障注入脚本。

内置脚本只读引用 `COMPLETION_ECO_HELPERS_JS`，执行以下门禁。

- 自动等待工程就绪
- 读取当前工程 UUID
- 读取唯一 PCB UUID
- 验证初始 `SCH DRC=0`
- 验证初始 `PCB DRC=0`
- 验证初始 `Ratlines=0`
- 在 `VBUS` 和 `3V3` 中分别寻找长度至少 80 mil 且线宽至少 10 mil 的未锁定走线段
- 将两条走线分别收窄至 `5.5 mil`
- 保存工程
- 通过独立事务验证持久化线宽与原生零 DRC

也支持两个可选输入。

- `--fault-js-file` 替换内置注入正文
- `--faulted-project` 使用已完成注入的隔离工程

`--fault-js-file` 和 `--faulted-project` 不能同时使用。

## 运行方式

PowerShell 示例。

```powershell
node scripts/b2/run.ts capture `
  --source-project "<source-eprj3-directory>" `
  --bin "<lceda-pro-executable>" `
  --chrome "<chrome-executable>" `
  --ffmpeg "<ffmpeg-executable>" `
  --ffprobe "<ffprobe-executable>" `
  --cache-dir ".cache/b2" `
  --public-dir "docs/b2"
```

使用外部故障注入正文时追加：

```powershell
--fault-js-file "<fault-js-body-file>"
```

使用预注入副本时追加：

```powershell
--faulted-project "<faulted-eprj3-directory>"
```

Studio 在录制脚本进程内启动。

```ts
await startStudioServer({
  port: 0,
  bin,
  workDir,
  idleTimeoutMs: 0,
});
```

Chrome 首先以独立临时 profile 打开 `about:blank`。脚本随后按以下顺序执行。

1. 启用 `Page`
2. 启用 `Runtime`
3. 启用 `Network`
4. 注册网络请求监听器
5. 设置 `1280×720`
6. 唯一一次导航到 `studio.launchUrl`

一次性引导票据不会被二次导航使用。

## 公开产物

真实录制成功后生成：

- `docs/b2/workflow-v1.json`
- `docs/b2/workflow-v1.sha256`
- `docs/b2/workflow-v1.gif`
- `docs/b2/workflow-v1-contact.jpg`

缓存目录保留：

- `.cache/b2/workflow-v1.mp4`
- `.cache/b2/workflow-v1-keyframes/keyframe-01.jpg`
- `.cache/b2/workflow-v1-keyframes/keyframe-02.jpg`
- `.cache/b2/workflow-v1-keyframes/keyframe-03.jpg`
- `.cache/b2/workflow-v1-keyframes/keyframe-04.jpg`
- `.cache/b2/workflow-v1-keyframes/keyframe-05.jpg`
- `.cache/b2/workflow-v1-keyframes/keyframe-06.jpg`
- `.cache/b2/workflow-v1-keyframes/keyframe-07.jpg`
- `.cache/b2/workflow-v1-keyframes/keyframe-08.jpg`

关键帧对应以下阶段。

- `keyframe-01` 和 `keyframe-02` 覆盖 Stage 1
- `keyframe-03` 和 `keyframe-04` 覆盖 Stage 2
- `keyframe-05` 覆盖 Stage 3 点击前后
- `keyframe-06`、`keyframe-07` 和 `keyframe-08` 覆盖 Stage 4

公开 GIF 体积上限为 `1,500,000 B`。公开媒体总量上限为 `2,500,000 B`。

## Studio DOM 门禁

Stage 1 直接读取：

```text
#audit-native [data-measurement="schDrc"][data-state="MEASURED"] strong
#audit-native [data-measurement="pcbDrc"][data-state="MEASURED"] strong
#audit-native [data-measurement="ratlines"][data-state="MEASURED"] strong
```

Stage 4 直接读取：

```text
#repair-result [data-measurement="schDrc"][data-state="MEASURED"] strong
#repair-result [data-measurement="pcbDrc"][data-state="MEASURED"] strong
#repair-result [data-measurement="ratlines"][data-state="MEASURED"] strong
```

Stage 3 必须满足：

- `selectedTargets = ["VBUS"]`
- `uncheckedTargets = ["3V3"]`
- `confirmDisabled = false`
- `selectedOpIds` 只有一个真实 `op_<64hex>` ID

Stage 4 必须满足：

- `operationStatus = "PASS"`
- `boardStatus = "BLOCKED"`
- `partialWarningVisible = true`
- `remainingOperationCount = 1`
- `3V3` 仍出现在结果中
- `SCH DRC=0`
- `PCB DRC=0`
- `Ratlines=0`

## 隐私门禁

每帧执行以下顺序。

1. 扫描 `#project-list`
2. 扫描 `.project-context`
3. 扫描 `#audit-result`
4. 扫描 `#repair-result`
5. 扫描 `code`、`pre`、`.hash-line`、`.mono`
6. 扫描隐藏 `details` 和 `pre` 内的文本节点
7. 清除路径展示节点
8. 执行 `privacyProbeScript`
9. 调用 Chrome `Page.captureScreenshot`

路径清除只改变可见路径文本节点。它不改变工程结果、原生判定、物理数值、操作 ID 或 SHA-256。

探针失败时只返回以下脱敏信息：

- `reason`
- `elementTag`
- `elementId`
- `ruleIndex`

不会打印路径、Token、用户名或任何 DOM 片段。

## 会话门禁

采集开始前活跃 CLI 无头会话必须为 0。

新增会话必须满足：

- `origin = "cli"`
- `headless = true`
- 最终 `status = "closed"`

用户 GUI 会话集合在采集前后必须完全一致。脚本不会执行 `lceda-pro stop`，也不会关闭 `origin="user"` 的桌面会话。

## 公开回执语义

临时 Studio 工作区会合法生成 1 个隔离结果副本。回执明确区分：

```json
{
  "isolatedResultPublishedInTempWorkspace": true,
  "sourcePublicationCount": 0,
  "unexpectedPublications": 0,
  "cleanupComplete": true
}
```

`unexpectedPublications=0` 表示没有非预期发布。它不表示临时隔离结果没有生成。

## 原工程零漂移

B2 在录制前后对原工程完整树执行逐文件 SHA-256 和逐字节差异比较。

成功条件为：

```text
sourceTreeSha256.before === sourceTreeSha256.after
originalChangedBytes === 0
```

任何原工程字节变化都会阻止公开回执生成。

## 离线验证

本地验证：

```text
node --test scripts/b2/offline.test.ts
node scripts/b2/run.ts verify
```

CI 在 Ubuntu 与 Windows 上执行：

- B2 回执结构校验
- SHA-256 sidecar 对账
- GIF 魔数、尺寸、帧数和体积校验
- JPEG 接触表魔数和体积校验
- MP4 `ftyp` 元数据回执校验
- 隐私扫描
- B2 提交范围校验
- 工作树和暂存区冻结边界校验
- B1 离线门禁
- A4 published 门禁
- Judge Guide verify 门禁
- P0-3 freeze 门禁

## 诚实边界

B2 证明真实软件工程工作流、真实 JLCEDA Pro 无头操作、真实 Studio DOM、真实 Chrome CDP 截图、隔离结果生成和原工程零漂移。

成片使用阶段同步采集。后台 EDA 等待时间不会被伪装成成片中的实时连续时间。

`hardwareRelease` 保持 `HOLD`。本任务没有实施实物打样、上电、EMC 或官方制造认证。
