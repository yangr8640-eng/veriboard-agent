# VeriBoard MCP

VeriBoard 提供本地 stdio MCP 服务，支持已有嘉立创EDA专业版工程的
确定性诊断、受控 ECO、供应链迁移与贴装前审查。

## 运行条件

- Node.js 24
- 完整 VeriBoard 仓库及公开器件快照
- 实际工程回读需要兼容的本地嘉立创EDA专业版环境
- 受控修改使用经过校准的 HALF_OFFLINE 环境
- 无需额外 npm 依赖
- MCP 服务不请求外部模型

仅检查制造包时可以不启动编辑器。

## 快速开始

在仓库根目录执行以下命令，生成通用 JSON 配置片段。

```text
node apps/cli/src/index.ts mcp-config
```

登记本地工程和制造包。

```text
node apps/cli/src/index.ts mcp-config --project board "<PROJECT_ABS>" --pack fab "<MANUFACTURING_ABS>"
```

可显式指定本机编辑器与工作目录。

```text
node apps/cli/src/index.ts mcp-config --bin "<EDITOR_ABS>" --work-dir "<WORK_ABS>" --project board "<PROJECT_ABS>"
```

将占位符替换为实际本机绝对路径。

配置生成器自动解析当前 Node 可执行文件与仓库中的 MCP 服务入口。
它不会自动编辑宿主配置文件。

生成结果包含本机路径，属于本地私有配置。
不要提交到公开 Git 仓库。

## 宿主配置模板

| 目标宿主 | 生成参数 | 输出结构 |
|---|---|---|
| 通用 JSON | `--host generic` | `mcpServers.veriboard` |
| Claude Code | `--host claude-code` | JSON，显式 stdio 类型 |
| Cursor | `--host cursor` | JSON，command 与 args |
| Antigravity | `--host antigravity` | JSON，command 与 args |
| Codex | `--host codex` | TOML，`[mcp_servers.veriboard]` |

`--host` 必须是生成器的首个选项。

```text
node apps/cli/src/index.ts mcp-config --host claude-code --project board "<PROJECT_ABS>"

node apps/cli/src/index.ts mcp-config --host cursor --project board "<PROJECT_ABS>"

node apps/cli/src/index.ts mcp-config --host antigravity --project board "<PROJECT_ABS>"

node apps/cli/src/index.ts mcp-config --host codex --project board "<PROJECT_ABS>"
```

将生成的条目合入目标宿主的本地 MCP 配置。
保留已有服务器及其他配置项。

若宿主要求单独填写服务器名称、命令和参数，
使用服务器名称 `veriboard` 以及生成结果中的 `command` 和 `args`。

将每个参数作为独立参数传递。
不要将整个数组拼接成 shell 命令。

配置模板的实际识别方式、配置存放位置、工具审批策略与超时选项
取决于宿主版本。启用前请核查本机宿主配置要求。

工程操作可能需要较长时间。
建议为工程工具提供足够的超时预算，并在同一台机器上串行操作。

## 配置作用域

### 工程登记

```text
--project <alias> <absolute-project-path>
```

接受包含唯一 `.eprj3` 清单的目录或清单文件。

### 制造目录登记

```text
--pack <alias> <absolute-directory>
```

目录包含：

```text
BOM.csv
PickAndPlace.csv
Gerber.zip
```

`Gerber.zip` 可选。

BOM 与 CPL 支持 UTF-8、带 BOM 的 UTF-8，
以及带 FF FE 字节序标记的 UTF-16LE。

### 别名

- 以英文字母开头
- 总长度不超过 48 个字符
- 可包含数字、下划线和短横线
- 工程与制造包共用启动别名空间
- 启动别名不区分大小写进行重复检查
- `result_` 前缀由服务保留
- 启动登记总计不超过 64 个别名

启动后工具只接受已经登记的别名。

工程、制造包和工作目录须物理隔离。
不得使用符号链接、目录联接、路径穿越或未经确认的物理别名。

## 权限模式

### 默认只读

未指定 `--allow-apply` 时，允许检查及预演，
拒绝实际执行工程修改。

即使启用只读模式，也可能在工作目录建立独立读取副本、
分析报告及验证证据。

用户源工程始终保持受保护。

### 显式允许受控副本执行

仅在确实需要执行 ECO 且宿主能够要求人工确认时使用。

```text
node apps/cli/src/index.ts mcp-config --host generic --allow-apply --project board "<PROJECT_ABS>"
```

启用前应为以下两个工具设置人工授权。

- `veriboard_repair`
- `veriboard_migrate`

进程启动允许执行并不代表用户已经审核具体计划。

MCP 服务使用一次性预演凭据绑定工程范围，
人工授权由宿主和工程师共同落实。

## 工具清单

| 工具 | 功能 |
|---|---|
| `veriboard_doctor` | 引擎与别名诊断 |
| `veriboard_support_level` | 修复支持域评估 |
| `veriboard_audit` | 确定性工程审查 |
| `veriboard_repair` | 受控走线宽度修复 |
| `veriboard_migrate` | 受约束供应链整单重算和跨封装迁移 |
| `veriboard_verify` | 工程或结果副本独立回读 |
| `veriboard_smt_review` | 贴装前极性、焊盘与 CAM 审查 |

工具参数以运行中的 `tools/list` 返回的 JSON Schema 为准。

## 首次连接验证

1. 完成 MCP 初始化及 initialized 通知。
2. 调用 `tools/list`，确认发现七个工具。
3. 调用 `veriboard_doctor`，核对登记别名及执行权限。
4. 对测试工程调用 `veriboard_support_level`。
5. 调用 `veriboard_audit`。
6. 仅执行 `dryRun=true` 预演，确认没有发布副本。
7. 完成工程师审批后再测试受控副本执行。

## 预演与凭据

第一次调用修复工具。

```json
{
  "project": "board",
  "dryRun": true
}
```

成功预演的响应包含：

```text
planSha256
operations
preview.previewId
preview.planSha256
preview.selectedOpIds
preview.expiresInMs
```

选择操作子集后，用上次预演的凭据重新预演该集合。

```json
{
  "project": "board",
  "dryRun": true,
  "previewId": "<PREVIOUS_PREVIEW_ID>",
  "planSha256": "<PREVIOUS_PLAN_SHA256>",
  "selectedOpIds": ["<SELECTED_OPERATION_ID>"]
}
```

修复子集预演可能保持相同的完整计划摘要。
应核对新签发的凭据和选中集合。

迁移子集预演必须生成新的整单计划摘要，
同时保留原生产批量、缺货集合及电气负载约束。

用户确认后使用最新凭据申请实际执行。

```json
{
  "project": "board",
  "dryRun": false,
  "previewId": "<LATEST_PREVIEW_ID>",
  "planSha256": "<LATEST_PLAN_SHA256>",
  "selectedOpIds": ["<CONFIRMED_OPERATION_ID>"]
}
```

上述占位符只说明字段关系，不能直接作为有效凭据使用。

预演记录保存在当前进程内，最长有效期十分钟。
服务器重启、源工程变化、凭据过期或成功消费后需要重新预演。

每个工程只保留当前有效的预演。

不要在日志和公开截图中展示有效凭据。

## 执行结果

实际写入将发布到隔离工作目录下的结果工程，
成功响应返回 `resultProject`、`resultTreeSha256`
和 `resultDirectoryRelative`。

`resultProject` 是本次 MCP 会话中可继续使用的结果别名。

服务重启后，若要继续处理既有结果，
请将其作为新输入工程登记，并选择与该工程不重叠的工作目录。

对于实际工程任务，必须确认 `originalChangedBytes=0`。
仅制造包模式该字段为 null，表示没有工程源树需要验证。

`operationStatus` 代表已选择操作的执行结果。

`boardStatus` 代表执行后整板的工程状态。

局部操作完成后，整板仍可能为 `BLOCKED`。
应使用 `veriboard_verify` 重新读取结果副本。

## 支持域与制造边界

- L0 至 L2 主要提供不同覆盖范围的只读证据。
- L3 已建立较完整的工程分析，仍可能缺少修改资格。
- L4 表示对应的受控修改策略具备执行资格。
- 工程错误数量和修改授权分别记录。
- 缺失原生证据保持 `UNMEASURED` 或 `FAILED`。
- 制造文件审查保留投影数据与 PCB 实际回读数据的区别。
- `SMD=No` 不能直接作为不贴判据。
- 已知未校准的底层贴装方向维持未测量。
- 供应报价来自受控快照，不表示实时库存或实时采购报价。
- M4 官方在线 DFM 与贴装预览尚未取得正式验证记录。
- M5 实物加工、装配及上电测试本次未实施。

所有工具保持 `hardwareRelease="HOLD"`。

## stdio 与故障恢复

传输使用 UTF-8 NDJSON，每条请求以 LF 终止，接受 CRLF。

单帧输入上限为 256 KiB，最多允许八个未完成工具请求。
工程执行严格串行。

取消仅作用于尚未启动的工程任务。
已开始的工程操作将继续完成必要的验证、关闭或回滚。

请勿强制终止正在执行工程任务的进程。

遇到会话关闭不确定、源工程漂移、回滚失败、
发布复核失败或通信中断时，停止新的修改。

核对工作区和原工程状态后再决定恢复方式。
不要无条件重放 `dryRun=false` 请求。

进程内互斥不覆盖其他独立 MCP 进程、Studio 或手动 CLI 会话。

## Skill 挂载

技能入口位于仓库：

```text
skills/veriboard/SKILL.md
```

将 `veriboard` 整个技能目录复制或登记到宿主支持的技能位置。
对于采用其他指令文件格式的宿主，可以将该文件作为项目操作规程引用。

技能本身不授予 MCP 访问权限，也不会自动注册工程或开启写入。
MCP 配置与宿主人工审批需要独立完成。

## 本地验收

```text
node scripts/p1/run.ts offline
node scripts/p1/run.ts mcp
node scripts/p1/run.ts mcp-config
node scripts/p1/run.ts privacy
```

离线门禁覆盖配置生成、参数转义、仓外工作目录、
真实 stdio 初始化与七工具发现。

第三方宿主的实际挂载验收应单独记录宿主版本、
工具发现结果、只读调用及审批行为。
