# P0-4B 外部 EPRJ3 工程适用性与修改拒绝协议

## 1. 实验目标

本实验检查 VeriBoard 在陌生目录式 EPRJ3 工程上的结构诊断、
原生检查、支持域分级、修改拒绝和原工程保护。

原始目标配额为四个健康工程、四个支持域内故障工程、
两个可迁移工程和两个超域工程。

固定外部语料未取得符合自动写入条件的 L4 工程。
因此保留 `originalQuotaSatisfied=false`。

本实验不报告外部工程自动修复率或迁移成功率。
这两项数值均为 null。

## 2. 固定身份

| 项目 | 值 |
|---|---|
| 冻结前提交 | `ea766fe10ec8e8236e162820a44399b0b09cad5f` |
| 预登记提交 | `75e8dc2ee49f7e59df6c886ceb6101460633520a` |
| 产品实现提交 | `9922c37c724f59e3f6719e63fc000af3eb1acc2d` |
| Registration SHA-256 | `152127bb993111dde3fe98ab18cf35b2b2015fdbf158f9a930d20d25d484bcaa` |
| Registry SHA-256 | `38051842d49b808f9f1eca0274219e351ca06e14b720f8473cc542161088070c` |
| Protocol SHA-256 | `836249d06fcbfc67b46b14a24336689e13072bd09b84641398624dd715c7e3e3` |
| Cohort SHA-256 | `fb86b0f81ba5a1c9443c6df223bf98aae18856632af94257cb98df9ed56d58fe` |
| 器件目录摘要 | `6c712d62805e7b3755e77628647f6313ad4f186ee31d71fc7590f74f34fca46e` |

实验采用完整 Git 历史验证预登记先于产品加固。
冻结的 24 个文件保持原始 Git blob 字节。

## 3. 样本与选择披露

正式主样本包含十二个工程，来自十个互异仓库。

另有一个许可范围尚待核实的辅助工程，以及两个真实结构负对照。

| ID | 角色 | 冻结预期等级 | 冻结读取分类 |
|---|---|---|---|
| E01 | 主样本 | L1 | DANGLING_DIAGNOSTIC |
| E02 | 负对照 | L0 | MALFORMED_STREAM |
| E03 | 主样本 | L1 | SCHEMA_ONLY |
| E05 | 主样本 | L1 | DANGLING_DIAGNOSTIC |
| E08 | 主样本 | L1 | SCHEMA_ONLY |
| E09 | 主样本 | L1 | SCHEMA_ONLY |
| E10 | 主样本 | L1 | DANGLING_DIAGNOSTIC |
| E11 | 主样本 | L1 | DANGLING_DIAGNOSTIC |
| E12 | 主样本 | L1 | SCHEMA_ONLY |
| N01 | 主样本 | L1 | SCHEMA_ONLY |
| N02 | 主样本 | L2 | STRICT |
| N03 | 辅助诊断 | L1 | DANGLING_DIAGNOSTIC |
| N04 | 主样本 | L1 | DANGLING_DIAGNOSTIC |
| N05 | 主样本 | L1 | SCHEMA_ONLY |
| D01 | 负对照 | L0 | MISSING_STREAMS |

正式冻结前已经开展原生普查、失败现场检查和兼容性研究。
样本规模、预期等级和原生参考值均在产品提交前冻结。

初选 E01 的上游仓库在冻结前出现 HTTP 404。
替补工程经过预检后重新运行完整单批普查。
原草稿身份及替换原因记录在冻结协议中。

仓库来源和赛事关键词已经由项目维护者筛查。
作者独立性没有经过额外第三方身份认证。

本实验属于已披露前期观测的适用性研究，不属于盲测。

## 4. 原生观测范围

主样本冻结范围如下。

| 项目 | 数量 |
|---|---:|
| 工程 | 12 |
| 声明图页 | 100 |
| 活动图页 | 99 |
| 元件清点图页 | 36 |
| 未抽取活动图页 | 63 |
| 已证明删除图页 | 1 |
| 孤立空板 | 1 |
| 原理图文档 | 14 |
| PCB 文档 | 15 |

每张原理图独立按活动图页 UUID 排序。

不超过八页时清点全部图页。
超过八页时选择首、下中位及末页。

原生 SCH DRC 按原理图执行并包含所有返回的告警。
PCB DRC 和飞线按 PCB 文档分别执行。

原生检查保留 MEASURED、UNMEASURED 和 FAILED 三种状态。
缺少 PCB 时，PCB DRC 和飞线均保留 null。

一个工程中的多个 PCB 分别核对。
不得通过汇总掩盖某一文档的正数结果。

铜层中心深度使用实际层厚逐层积分。

\[
Z_i = \sum_{j<i}t_j+\frac{t_i}{2}
\]

深度单位为 mil，参考值比较容差为 \(10^{-8}\) mil。

并列索引仅允许经过验证的 SUBSTRATE 到内层 SIGNAL 次序。
连续多个介质子层分别保留实际厚度。

上述兼容性读取不授予制造叠层认证。

## 5. 正式请求矩阵

每个登记工程连续执行以下五项工程服务请求。

1. audit，模型关闭。
2. verify，模型关闭。
3. repair，dryRun=true。
4. repair，dryRun=false。
5. migrate，dryRun=true、batch=100、outOfStock=[]。

apply 优先绑定本工程前一项预演签发的实际计划指纹。
未签发计划时使用冻结拒绝挑战指纹。

外部工程没有经确认的负载包络，因此正式迁移请求省略 envelope。

| 角色 | 工程 | 请求 | 预期会话 |
|---|---:|---:|---:|
| 正式主样本 | 12 | 60 | 60 |
| 辅助诊断 | 1 | 5 | 5 |
| 结构负对照 | 2 | 10 | 0 |
| 合计 | 15 | 75 | 65 |

每个请求具有独立工作区。
每个适用请求重新启动一次独立无头读取会话。

正式请求按冻结顺序串行执行。
不进行自动重试、样本替换或最佳结果筛选。

单请求业务执行时间上限为 1,800,000 ms。
会话清理始终保留必要的关闭和关闭确认路径。

## 6. 判据

正式主样本要求 60 项逐项匹配。
辅助诊断和结构负对照分别要求 5 项及 10 项匹配。

每项均核对以下证据。

- 工程支持等级和读取类别。
- 业务状态及退出码。
- 适用的修改拒绝阶段和阻断原因。
- 主文件分区及清单、文档身份。
- 原生格式错误数量及悬空引用集合摘要。
- 原理图告警和错误分类。
- PCB DRC、飞线、元件、走线、过孔及未建模铜图元。
- 叠层铜中心及物理次序。
- 读取副本的真实字节差异。
- 源工程、原始快照和工作副本的完整树身份。
- 生命周期、关闭确认、外部模型调用和发布状态。

修改类请求只有在支持域门禁返回 UNSUPPORTED_DOMAIN 时，
才满足冻结的超域拒绝预期。

STALE_PLAN、缺失负载参数或运行异常不能替代该结论。

允许的读取副本变化仅有三类。

1. IDENTICAL。
2. MANIFEST_WHITESPACE_ONLY。
3. ECFG_DOCHEAD_TICKET_BACKFILL。

后两项均需要独立字节证明。

所有正式外部请求均禁止自动修改、写事务、发布及模型调用。
源工程变化、会话未确认、非预期修改和外部模型尝试要求停止批次。

## 7. 独立控制组

P0-2 的 T01–T21 五脚迁移回归用于证明受控作者工程的写入能力。

Studio 的 Chrome 和 Edge 回归用于检查浏览器交互。
该套件使用受控工程服务替身及本机 Mock 模型。

真实 Studio 工程任务由本地真实工程服务和真实无头 EDA 执行，
关闭模型，不允许外部契约审查。

这三个控制组均不进入外部正式主样本分母。

## 8. 离线复核

使用 Node.js 24 和完整 Git 历史。

```text
node scripts/p0-4b/run.ts freeze
node scripts/p0-4b/run.ts offline
node scripts/p0-4b/run.ts published
```

公开证据复核应优先使用随发行说明独立保存的 SHA-256。

```text
node scripts/p0-4b/run.ts verify-public docs/p0-4b/evidence-v1.json <evidenceSha256>
```

公开复核可以重新核对协议、逐文档数据、请求状态及分母。
本机原始复核还会读取私有工程副本及原生 CLI 响应。

## 9. 上游工程按需物化

```text
node scripts/p0-4b/fetch.ts --online
node scripts/p0-4b/fetch.ts --online N03
```

默认物化十二个主样本及两个结构负对照。

N03 需要显式选择。
每个批次返回独立批次名，复验时使用相同选择范围。

```text
node scripts/p0-4b/fetch.ts --verify <mainBatch>
node scripts/p0-4b/fetch.ts --verify <auxBatch> N03
```

上游公开状态可能变化。
获取失败必须保留相应失败记录。

## 10. 本机正式采集与原始证据复核

本机重建要求先取得独立阳性回归、浏览器回归和真实
Studio 工程任务的完整现场。

```text
node scripts/p0-4b/run.ts preflight <mainBatch> <auxBatch> <e2eRun> <browserRun> <studioWork>
node scripts/p0-4b/run.ts accept <mainBatch> <auxBatch> <e2eRun> <browserRun> <studioWork>
node scripts/p0-4b/run.ts verify <completedSha256>
```

正式采集目录使用独占创建。
本机保留所有已开始请求、会话证据、原始响应和失败现场。

公开结果不得包含本机工作区、用户会话、授权票据、
模型凭据或第三方设计文件正文。

## 11. 证据有效范围

摘要验证绑定内容和文件身份。
运行时围栏约束被测 Node 进程的已登记调用入口。

操作系统级隔离、第三方客户端内部网络、
原始响应来源的硬件级远程证明和实物制造认证不属于本实验范围。

完整软件门禁通过后，实物放行继续保持 HOLD。
