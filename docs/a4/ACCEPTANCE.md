# A4 失败回滚与中断恢复验收

- runId: `8b38bdda-1e76-4fee-9624-bf828571643e`
- editorVersion: `JLCEDA Pro 4.1.128.eafc08c8`
- runMode: `HALF_OFFLINE`
- realEdaExecutedByThisSuite: `true`
- userGuiSessionsPreserved: `true`
- nativeCompletionCancellationObserved: `false`
- hostDirectoryRenameBoundaryObserved: `true`
- coreRecoveryGatePassed: `true`
- externalModelCalls: `0`
- hardwareRelease: `HOLD`
- cases: `4 PASS / 0 FAILED / 4 TOTAL`

## 场景

| 场景 | 状态 | 工作区状态 | 恢复结果 | 原工程变化 / B | 发布计数 |
|---|---|---|---|---:|---:|
| A4_SESSION_UNCERTAIN | PASS | QUARANTINED | ROLLBACK_SKIPPED_SESSION_UNCONFIRMED | 0 | 0 |
| A4_PERSISTENT_SCH_HANDLE | PASS | QUARANTINED | ROLLBACK_FAILED | 0 | 0 |
| A4_EPERM_EXHAUST | PASS | QUARANTINED | ROLLBACK_FAILED | 0 | 0 |
| A4_RESULT_RETRACTION | PASS | QUARANTINED | RESULT_RETRACTION_FAILED | 0 | 1 |

## 诚信边界

真实 JLCEDA 会话生命周期与隔离工作区恢复证据分别记录。
只有在回执明确标记 nativeCompletionCancellationObserved=true 时，才可宣称真实 COMPLETION 取消现场已被本套件直接观察。
实物制造、上电、EMC 和官方制造认证继续保持 HOLD。
