# VeriBoard 真实第三方 MCP 宿主独立验收

阶段：3G · A1  
证据版本：`vb-p1-host-acceptance-v1`  
结论：真实 Codex CLI 宿主配置加载、工具发现、只读工程调用与默认只读拒绝验收通过。

本报告仅验证 Codex CLI 运行时，未验证交互式 GUI/TUI 审批弹窗。

历史 v0.4.0 发行快照不变。本报告是独立的后继验收证据，不追溯修改历史发行成绩。

## 1. 验收摘要

在 Windows 上使用真实安装的 `codex-cli 0.179.0`，通过其 `app-server --stdio` 接口，由宿主实际加载 VeriBoard MCP Server 并调用工程工具。

| 项目 | 实测结果 |
|---|---|
| 验收案例 | H01–H18，18/18 通过 |
| 工具发现 | 7/7 |
| 不同工具实际调用 | 7/7 |
| MCP 工具请求 | 10 |
| 宿主 RPC 请求 | 13 |
| 无头工程回读 | 5 |
| 独立会话确认关闭 | 5/5 |
| 输入树检查 | 12 个检查点，60/60 一致 |
| 原工程净变化 | 0 B |
| 结果工程发布 | 0 |
| 工程模型调用 | 0 |
| Grok 调用 | 0 |
| 硬件放行 | HOLD |

正式回执记录的 UTC 时间窗为 416.554 秒。该时间窗不等于包含外层冻结检查和进程启动准备的完整命令耗时。

原始公开脱敏回执：[acceptance-v1.json](./acceptance-v1.json)。

## 2. 宿主挂载与工具发现

运行环境：

- Node.js 24.22.1。
- Codex CLI 0.179.0。
- JLCEDA Pro 4.1.128.eafc08c8。
- 编辑器运行模式 HALF_OFFLINE。
- VeriBoard MCP Server 1.0.0，stdio 传输。

配置由实际 CLI 的 `mcp-config --host codex` 生成，并逐字节写入本次独立宿主配置目录。

通过宿主自身的配置列表与配置详情接口核对命令、全部参数、60 秒启动超时和 1800 秒工具超时。宿主运行时随后完成工具发现。

正式发现和实际调用的七个工具：

| 工具 | 分类 | 本次验收 |
|---|---|---|
| `veriboard_doctor` | 只读 | 本地引擎诊断与登记别名 |
| `veriboard_support_level` | 只读 | 独立 B02 支持域回读 |
| `veriboard_audit` | 只读 | B02 确定性工程体检及参数契约检查 |
| `veriboard_verify` | 只读 | B02 独立重新回读验签 |
| `veriboard_repair` | 受控修改类 | B02 干净工程预演及缺失绑定拒绝 |
| `veriboard_migrate` | 受控修改类 | B03 整单迁移预演及默认只读拒绝 |
| `veriboard_smt_review` | 只读 | 独立制造包审查 |

七个工具均由真实宿主调用。工具发现和工具执行分别计量。

工程工具调用没有通过直接 MCP 客户端替代真实宿主。

## 3. 工程与制造包实测

### 3.1 B02 干净工程

冻结 B02 母板首先复制为独立物理输入副本。

支持域、工程体检、独立验签和修复预演分别使用独立无头工程会话，四次回读的工程语义摘要一致。

| 案例 | 结果 |
|---|---|
| H07 支持域 | L4，未签发写授权 |
| H08 工程体检 | PASS |
| H09 独立验签 | PASS |
| H10 修复预演 | NO_CHANGE |

四次回读均核对双层板支持域，以及原生原理图 DRC、PCB DRC 和飞线的实际测量状态与零值。

未测量或测量失败的结果不能按零违规计入。

NO_CHANGE 表示本次干净工程没有需要执行的受控修复操作，不等于执行了一次修复。

### 3.2 制造包独立审查

H11 使用 P1 的 `twin("B")` 确定性 BOM/CPL 制造包夹具。

- 工程状态：PARTIAL_SUPPORT。
- 工厂贴装焊盘数：84。
- 工程无头会话：0。
- 原工程变化字段：null，不适用。
- 结果发布：0。

这里是制造包模式的专项审查，不是实际 PCB 三方对账，也不是官方 DFM 认证。

未将制造包专项结果提升为实物制造放行。

### 3.3 B03 受控跨封装迁移预演

H12 使用冻结 B03 母板的独立物理副本，绑定现场副本源树摘要，复用已登记的受控电气包络。

| 参数 | 取值 |
|---|---|
| 批量 | 5 |
| 断货器件 | C2891839 |
| 输入电压 | 4900–5000 mV |
| 持续电流 | 75 mA |
| 峰值电流 | 180 mA |
| 环境温度 | 25°C |
| 输出允许范围 | 3135–3465 mV |
| 负载绝对最大电压 | 3600 mV |
| 使能要求 | always_on |

实际生成 DRY_RUN 整单迁移计划。

- 受控供应快照的获选稳压器：C5446。
- 整单金额：271384200 微元，即 271.3842 元。
- 选中工程操作：6 项。
- 实时报价：否。
- 服务端应用许可：关闭。

操作数不是换料器件数。上述电气包络用于本次软件验收，不是对真实采购、供货状态或实物热性能的重新认证。

## 4. 默认只读拒绝与参数契约

本次区分服务端工程策略与 RPC 参数校验，不把参数缺失拒绝冒充默认只读保护。

| 案例 | 层次 | 实际结果 |
|---|---|---|
| H13 | MCP 工程引擎 | SERVER_READ_ONLY |
| H14 | RPC 参数契约 | -32602 / PREVIEW_REQUIRED |
| H15 | RPC 参数契约 | -32602 / ALIAS_REQUIRED |

H13 使用同次真实迁移预演生成的完整绑定字段提交修改请求，服务端返回只读策略拒绝。

依据采集基线的产品源码，默认只读策略先于预演账本消费。该次拒绝不构成预演凭据已被消费的证明，也不构成已完成内部账本有效性验证的证明。

H14 核对缺少完整预演绑定时的拒绝语义，H15 核对工程别名接口不接受路径形式输入的契约。

拒绝阶段对工作目录进行前后树清单复核，未观察到工作目录内容变化。

本轮未执行修复或迁移写入，没有发布结果工程。

## 5. 输入保护与无头生命周期

本次检查五棵物理输入树：

1. 冻结 B02 母板。
2. B02 登记副本。
3. 冻结 B03 母板。
4. B03 登记副本。
5. BOM/CPL 制造包。

12 个有序检查点累计得到 60 项输入树核对结果，60/60 一致。

工程会话为 B02 四个、B03 一个。五个会话证据摘要互异，5/5 确认关闭。

运行结束后的独立编辑器会话清点也观察到五个 CLI 无头会话均已关闭，活跃会话为零。该外部清点属于本地补充核对，未将原始会话清单纳入公开回执。

本次用户 GUI 会话数量为零。采集器只清点用户会话集合，未调用或关闭用户桌面会话。该结果不代表本轮另外验证了存在活跃用户窗口时的并发行为。

宿主通过结束标准输入正常关闭，退出码为零。

输入树一致性证明各检查点上的净内容不变，不扩大解释为逐系统调用的连续文件写入监控。

## 6. 宿主配置隔离、模型调用与网络边界

本次运行使用全新隔离的 CODEX_HOME，仅向隔离配置目录写入生成的宿主配置。

运行器采用环境变量白名单，不继承外部模型 API Key，并检查隔离宿主目录未出现认证文件。

用户宿主配置未被运行器读写。该结论的证据范围是隔离目录、启动参数和运行器交互路径，不是操作系统级全文件访问审计。

本次宿主线程为临时只读线程，工程工具通过宿主工具接口直接调用，没有启动模型轮次。

工程模型调用计数为零，Grok 调用计数为零。

实测宿主标准错误输出为 180 字节，观察到后台 Responses WebSocket 连接失败。

未进行内核级抓包，未独立核验供应商计费后台，不宣称零网络连接尝试。

宿主线程的网络权限声明不代表对后台宿主进程全部网络行为的系统级监测。

## 7. 公开证据身份与复核

以下机器可读事实块由离线校验器与首次正式回执逐行对账。

<!-- A1-FACTS-BEGIN -->
```text
schemaVersion=vb-p1-host-acceptance-v1
baselineCommit=ebda7a65183999028340b4ceae558bf619e00e07
runId=89bff9dc-c67c-4223-9282-65e1171282c5
receiptBytes=14364
receiptSha256=15899560367d057c3ffd81e1b02d3d1016dff150240db84ba8d16dde4c79f956
startedAt=2026-12-21T03:56:52.746Z
finishedAt=2026-12-21T04:03:49.300Z
durationMs=416554
collectionPlatform=win32
nodeVersion=24.22.1
editorVersion=4.1.128.eafc08c8
editorMode=HALF_OFFLINE
host=codex-cli
hostVersion=0.179.0
engineReadiness=CONNECTED
passedCases=18
discoveredTools=7
distinctCalledTools=7
toolCalls=10
rpcRequests=13
notifications=4
stderrBytes=180
selectedOperationCount=6
winnerLdo=C5446
totalMicro=271384200
factorySmdPads=84
openedHeadlessSessions=5
confirmedClosedSessions=5
uniqueSessionEvidence=5
checkpoints=12
treeChecks=60
originalChangedBytes=0
publicationCount=0
userGuiSessions=0
userSessionsUnchanged=true
userSessionInvocationPerformed=false
userHostConfigUntouched=true
allowApply=false
turnStartRequests=0
modelCalls=0
externalModelCalls=0
grokCalls=0
websocketFailureObserved=true
networkCapturePerformed=false
zeroNetworkAttemptsClaimed=false
independentBillingVerification=false
previewConsumptionVerified=false
thirdPartyHostCliRuntimeVerified=true
interactiveHostGuiApprovalUiVerified=false
historicalV040ThirdPartyHostExecution=false
hardwareRelease="HOLD"
```
<!-- A1-FACTS-END -->

### 离线复核命令

在拥有完整 Git 历史的仓库中使用 Node.js 24：

```sh
node scripts/p1-host/run.ts freeze
node scripts/p1-host/run.ts privacy
node scripts/p1-host/run.ts published
node scripts/p1-host/run.ts offline
```

离线复核不重新执行真实宿主或 EDA，不需要安装 Codex CLI、嘉立创EDA或配置模型账户。

复核内容包括：

- 原始脱敏回执的字节长度和 SHA-256。
- 首次正式运行身份、时间窗及各项结果。
- 七工具发现与十次工具调用顺序。
- 五份互异工程会话摘要及关闭计数。
- 两块冻结母板和制造包输入树的独立重建。
- 公开事实块与关键诚实边界。
- 合成回执及正式回执的变异负测试。
- 历史冻结边界及新增文件隐私检查。

公开回执未包含工程绝对路径、原始宿主协议内容、宿主配置正文、线程标识、原始会话标识或有效预演凭据。

公开回执为脱敏后的运行见证。其摘要证明公开文件身份，不等同于独立第三方签署、硬件远程证明或对原始物理运行全过程的重新执行。

## 8. 诚实能力边界

- 已验证真实安装的 Codex CLI 宿主运行时。
- 未测试其他宿主的完整工程调用流程。
- 未进行宿主桌面审批交互或人工批准写入操作。
- 保留历史 v0.4.0 的第三方宿主执行未验收状态。
- 本次没有改变既有受控修改权限与支持域门槛。
- 未实施实物打样与上电测试。
- 不提供生产放行、EMC、可靠性或制造认证。

硬件放行持续保持 HOLD。
