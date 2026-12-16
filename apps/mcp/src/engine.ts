import {
  randomBytes,
} from "node:crypto";

import {
  isAbsolute,
  join,
  relative,
} from "node:path";

import {
  REPO_ROOT,
} from "../../runtime/path-policy.ts";

import {
  engineeringService,

  validateLoadEnvelope,

  selectOperations,

  isIssuedSupport,

  nativeZero,

  type EngineeringResult,

  type EngineeringPlan,

  type SupportReport,

  type NativeEvidence,

  type SmtEngineeringResult,

  type RepairOptions,

  type MigrationOptions,
} from "../../engineering-service/src/index.ts";

import {
  assertDisjoint,
  assertWritableLocation,

  checkedDirectory,
  checkedRegular,

  resolveProject,
  scanTree,

  samePath,
  within,

  sha256,
} from "../../project-workspace/src/index.ts";

import {
  ProjectRegistry,

  type RegisteredProject,
} from "../../studio/src/projects.ts";

import {
  ManufacturingRegistry,
} from "../../studio/src/manufacturing.ts";

import {
  studioMeasurement,
} from "../../studio/src/applicability.ts";

import {
  smtStudioView,
} from "../../studio/src/smt-view.ts";

import {
  ALIAS,

  HASH,

  McpFault,

  object,

  requireMcp,

  type Arguments,

  type Data,

  type ToolName,

  type Action,
} from "./schema.ts";

import {
  makeScope,

  PreviewLedger,

  sameIds,
} from "./ledger.ts";

export interface McpOptions {
  workDir: string;

  bin?: string;

  allowApply: boolean;

  projects: Map<string, string>;

  packs: Map<string, string>;
}

type Service = Pick<
  typeof engineeringService,

  | "doctor"
  | "audit"
  | "verify"
  | "repair"
  | "migrate"
  | "smtReview"
>;

type ServiceResult =
  | EngineeringResult
  | SmtEngineeringResult;

type Row = Record<string, any>;

function alias(
  value: string | undefined
): string {
  requireMcp(
    value &&

    ALIAS.test(value) &&

    !/^result_/i.test(value),

    "INVALID_STARTUP_ALIAS"
  );

  return value;
}

function absolute(
  value: string | undefined
): string {
  requireMcp(
    value &&
      value.length <= 4096 &&
      value === value.trim() &&
      isAbsolute(value) &&
      !value.split(/[\\/]+/).includes("..") &&
      !/^[\\/]{2}/.test(value) &&
      !/[\u0000-\u001f\u007f]/u.test(value),

    "ABSOLUTE_LOCAL_PATH_REQUIRED"
  );

  return value;
}

export function parseMcpOptions(
  argv: readonly string[]
): McpOptions {
  const projects = new Map<string, string>();

  const packs = new Map<string, string>();

  const used = new Set<string>();

  let workDir: string | undefined;

  let bin: string | undefined;

  let allowApply = false;

  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];

    switch (flag) {
      case "--project":

      case "--pack": {
        const key = alias(argv[++i]);

        const path = absolute(argv[++i]);

        requireMcp(
          !used.has(key.toLowerCase()) &&
            used.size < 64,

          "DUPLICATE_OR_EXCESSIVE_ALIAS"
        );

        used.add(key.toLowerCase());

        const map = flag === "--project"
          ? projects
          : packs;

        map.set(key, path);

        break;
      }

      case "--bin": {
        requireMcp(
          bin === undefined,

          "DUPLICATE_STARTUP_OPTION"
        );

        bin = checkedRegular(
          absolute(argv[++i])
        );

        break;
      }

      case "--work-dir": {
        requireMcp(
          workDir === undefined,

          "DUPLICATE_STARTUP_OPTION"
        );

        workDir = absolute(argv[++i]);

        break;
      }

      case "--allow-apply": {
        requireMcp(
          !allowApply,

          "DUPLICATE_STARTUP_OPTION"
        );

        allowApply = true;

        break;
      }

      default:
        throw new McpFault(
          "UNSUPPORTED_STARTUP_OPTION"
        );
    }
  }

  const output = assertWritableLocation(
    workDir ??

    join(REPO_ROOT, ".cache", "mcp")
  );

  if (within(REPO_ROOT, output)) {
    const cache = join(
      REPO_ROOT,

      ".cache"
    );

    requireMcp(
      within(cache, output) &&
        !samePath(cache, output),

      "MCP_REPO_OUTPUT_RESTRICTED"
    );
  }

  const directories: string[] = [];

  for (const [name, path] of projects) {
    const project = resolveProject(path);

    assertDisjoint(
      project.directory,

      output
    );

    projects.set(
      name,

      project.manifestPath
    );

    directories.push(project.directory);
  }

  for (const [name, path] of packs) {
    const pack = checkedDirectory(path);

    assertDisjoint(pack, output);

    packs.set(name, pack);

    directories.push(pack);
  }

  for (let i = 0; i < directories.length; i++) {
    for (let j = 0; j < i; j++) {
      assertDisjoint(
        directories[i]!,

        directories[j]!
      );
    }
  }

  return {
    workDir: output,

    bin,

    allowApply,

    projects,

    packs,
  };
}

function safeAtom(
  value: unknown
): string | null {
  return (
    typeof value === "string" &&

    /^[A-Za-z0-9_+.:-]{1,128}$/
      .test(value)
  )
    ? value
    : null;
}

function safeHash(
  value: unknown
): string | null {
  return (
    typeof value === "string" &&
    HASH.test(value)
  )
    ? value
    : null;
}

function numeric(
  value: unknown
): number | null {
  return (
    typeof value === "number" &&
      Number.isFinite(value)
  )
    ? value
    : null;
}

function nativeView(
  raw: unknown
) {
  if (!raw) return null;

  const n = object(raw);

  return {
    schDrc: studioMeasurement(n.schDrc),

    pcbDrc: studioMeasurement(n.pcbDrc),

    ratlines: studioMeasurement(n.ratlines),

    schWarningsIncluded:
      n.schWarningsIncluded === true,

    strictPcbPassed:
      n.strictPcbPassed === true,

    passed: n.passed === true,

    complete: n.complete === true,
  };
}

function supportedView(
  result: Row
) {
  const s = result.support as
    | SupportReport
    | undefined;

  if (!s) return null;

  return {
    level: s.level,

    action: s.action,

    autoMutationAllowed:
      s.autoMutationAllowed === true,

    copperLayers: s.copperLayers,

    blockedReasons:
      s.blockedReasons
        .slice(0, 128)
        .map(safeAtom),

    coveredChecks:
      s.coveredChecks
        .slice(0, 128)
        .map(safeAtom),

    uncoveredAreas:
      s.uncoveredAreas
        .slice(0, 128)
        .map(safeAtom),
  };
}

function operationView(
  plan: EngineeringPlan
) {
  return plan.operations.map((op) => {
    const payload = object(op.payload);

    const replacements =
      Array.isArray(payload.replacements)
        ? payload.replacements.map(
            (item) => {
              const p = object(item);

              return {
                ref: safeAtom(p.ref),

                oldLcsc: safeAtom(p.oldLcsc),

                newLcsc: safeAtom(p.newLcsc),
              };
            }
          )
        : [];

    return {
      opId: op.opId,

      kind: op.kind,

      targetRef:
        op.targetRef.split(",").map(safeAtom),

      ruleKey: safeAtom(op.ruleKey),

      executable: op.executable,

      reversible: op.reversible,

      requires: op.requires,

      conflicts: op.conflicts,

      atomicGroup: safeAtom(op.atomicGroup),

      writeCount: op.writes.length,

      minimumWidthMil:
        numeric(payload.minimumWidthMil),

      replacements,
    };
  });
}

export class McpEngine {
  readonly #service: Service;

  readonly #registry: ProjectRegistry;

  readonly #manufacturing: ManufacturingRegistry;

  readonly #projects =
    new Map<string, RegisteredProject>();

  readonly #packs = new Map<string, string>();

  readonly #ledger = new PreviewLedger();

  readonly #seen = new Set<string>();

  readonly #allowApply: boolean;

  readonly #bin?: string;

  #halted = false;

  #busy = false;

  constructor(
    options: McpOptions,

    service: Service = engineeringService
  ) {
    this.#service = service;

    this.#bin = options.bin;

    this.#allowApply = options.allowApply;

    this.#registry = new ProjectRegistry(
      options.workDir
    );

    this.#manufacturing =
      new ManufacturingRegistry(
        this.#registry.workDir
      );

    for (const [name, path] of options.projects) {
      this.#projects.set(
        name,

        this.#registry.register(path)
      );
    }

    for (const [name, path] of options.packs) {
      const pack =
        this.#manufacturing.register(path);

      this.#packs.set(
        name,

        pack.manufacturingId
      );
    }
  }

  close(): void {
    this.#ledger.clear();

    this.#manufacturing.clear();

    this.#projects.clear();

    this.#packs.clear();

    this.#halted = true;
  }

  #halt(
    code: string
  ): never {
    this.#halted = true;

    this.#ledger.clear();

    throw new McpFault(code);
  }

  #project(
    key: string
  ): RegisteredProject {
    const registered = this.#projects.get(key);

    requireMcp(
      registered,

      "PROJECT_NOT_REGISTERED"
    );

    try {
      return this.#registry.current(
        registered.projectId,

        registered.treeSha256
      );
    } catch {
      this.#ledger.revoke(key);

      throw new McpFault(
        "SOURCE_CHANGED_OR_UNAVAILABLE"
      );
    }
  }

  #pack(key: string) {
    const id = this.#packs.get(key);

    requireMcp(
      id,

      "MANUFACTURING_NOT_REGISTERED"
    );

    try {
      return this.#manufacturing.current(
        id
      );
    } catch {
      throw new McpFault(
        "MANUFACTURING_CHANGED_OR_UNAVAILABLE"
      );
    }
  }

  #checkIntegrity(
    value: ServiceResult,

    source?: RegisteredProject
  ) {
    const r = value as Row;

    if (
      r.status === "ORIGINAL_CHANGED" ||
      r.status === "SESSION_UNCONFIRMED" ||
      r.status === "ROLLBACK_FAILED"
    ) {
      this.#halt(r.status);
    }

    if (
      r.hardwareRelease !== "HOLD" ||

      (
        r.modelCalls !== undefined &&
        r.modelCalls !== 0
      ) ||

      (
        r.externalModelCalls !== undefined &&
        r.externalModelCalls !== 0
      ) ||

      (
        r.modelRequested !== undefined &&
        r.modelRequested !== "off"
      ) ||

      (
        r.modelParticipation !== undefined &&
        r.modelParticipation !== "NONE"
      ) ||

      r.blindAudit != null ||
      r.externalPreview != null
    ) {
      this.#halt("SERVICE_POLICY_CONTRADICTION");
    }

    if (source) {
      try {
        this.#registry.current(
          source.projectId,

          source.treeSha256
        );
      } catch {
        this.#halt("ORIGINAL_CHANGED");
      }

      if (
        r.originalChangedBytes !== 0 ||

        r.originalTreeSha256 !==
          source.treeSha256 ||

        !Array.isArray(r.sourceCheckpoints) ||

        r.sourceCheckpoints.length === 0 ||

        !r.sourceCheckpoints.every(
          (p: Row) =>
            p.identical === true &&

            p.beforeSha256 === source.treeSha256 &&

            p.afterSha256 === source.treeSha256
        )
      ) {
        this.#halt(
          "SOURCE_PROTECTION_UNCONFIRMED"
        );
      }
    }

    const lifecycle = r.lifecycle;

    const receipts = r.sessions;

    if (
      !Array.isArray(lifecycle) ||
      !Array.isArray(receipts) ||

      lifecycle.length !== receipts.length
    ) {
      this.#halt(
        "SESSION_LEDGER_UNCONFIRMED"
      );
    }

    const sessions: string[] = [];

    for (const life of lifecycle as Row[]) {
      const sid = life.sessionId;

      const matches = receipts.filter(
        (v: Row) => v.sessionId === sid
      );

      if (
        typeof sid !== "string" ||
        sid.length === 0 ||

        this.#seen.has(sid) ||

        matches.length !== 1 ||

        life.requestedProject !== true ||

        life.originVerified !== true ||
        life.pathVerified !== true ||
        life.callbackEntered !== true ||
        life.closeConfirmed !== true ||

        !(
          (
            life.status === "CLOSED" &&
            life.callbackSucceeded === true
          ) ||

          (
            life.status === "CALLBACK_FAILED_CLOSED" &&
            life.callbackSucceeded === false &&
            !["PASS", "DRY_RUN"].includes(r.status)
          )
        ) ||

        matches[0].closed !== true ||
        matches[0].headless !== true ||
        matches[0].origin !== "cli" ||
        matches[0].pathVerified !== true
      ) {
        this.#halt(
          "SESSION_LEDGER_UNCONFIRMED"
        );
      }

      this.#seen.add(sid);

      sessions.push(
        sha256(sid)
      );
    }

    if (
      source &&
      ["PASS", "DRY_RUN"].includes(r.status) &&
      sessions.length === 0
    ) {
      this.#halt(
        "MISSING_REQUIRED_SESSION"
      );
    }

    return {
      openedHeadlessSessions:
        sessions.length,

      confirmedClosedSessions:
        sessions.length,

      sessionSha256: sessions,
    };
  }

  #registerResult(
    r: Row,

    out: string
  ) {
    try {
      requireMcp(
        typeof r.projectFile === "string" &&

        typeof r.resultDirectory === "string" &&

        r.verification?.passed === true &&

        r.audit?.writerClosed === true &&
        r.audit?.verifierClosed === true &&

        r.audit?.independentSessions === true &&

        r.audit.operation === "MUTATE_ISOLATED_COPY" &&

        r.audit.originalChangedBytes === 0 &&

        r.audit.originalTreeSha256 ===
          r.originalTreeSha256 &&

        r.audit.workingTreeSha256 ===
          r.candidateTreeSha256 &&

        r.audit.candidateTreeSha256 ===
          r.candidateTreeSha256 &&

        r.audit.modification?.identical === false &&

        r.audit.modification?.beforeSha256 ===
          r.originalTreeSha256 &&

        r.audit.modification?.afterSha256 ===
          r.candidateTreeSha256 &&

        Array.isArray(r.lifecycle) &&

        r.lifecycle.length >= 3 &&

        r.lifecycle.at(-2)?.sessionId ===
          r.audit.writerSessionId &&

        r.lifecycle.at(-1)?.sessionId ===
          r.audit.verifierSessionId &&

        r.verification.sourceTreeSha256 ===
          r.originalTreeSha256 &&

        r.verification.planSha256 ===
          r.planSha256 &&

        r.audit?.writerSessionId !==
          r.audit?.verifierSessionId &&

        typeof r.candidateTreeSha256 === "string" &&

        HASH.test(r.candidateTreeSha256) &&

        r.audit.resultTreeSha256 ===
          r.candidateTreeSha256 &&

        r.verification.candidateTreeSha256 ===
          r.candidateTreeSha256 &&

        nativeZero(
          r.native as NativeEvidence
        ),

        "RESULT_EVIDENCE_INVALID"
      );

      const result = resolveProject(
        r.projectFile
      );

      const root = checkedDirectory(
        r.resultDirectory
      );

      requireMcp(
        within(out, root) &&

        !samePath(out, root) &&

        samePath(
          result.directory,

          join(root, "project")
        ) &&

        scanTree(result.directory).treeSha256 ===
          r.candidateTreeSha256,

        "RESULT_PUBLICATION_CONFLICT"
      );

      const registered =
        this.#registry.register(
          result.manifestPath
        );

      requireMcp(
        registered.treeSha256 ===
          r.candidateTreeSha256,

        "RESULT_TREE_CHANGED"
      );

      const key =
        "result_" +
        randomBytes(12).toString("hex");

      this.#projects.set(
        key,

        registered
      );

      return {
        resultProject: key,

        resultTreeSha256:
          registered.treeSha256,

        resultDirectoryRelative:
          relative(
            this.#registry.workDir,

            registered.directory
          ).replaceAll("\\", "/"),
      };
    } catch {
      this.#halt(
        "PUBLICATION_RECHECK_FAILED"
      );
    }
  }

  async call(
    name: ToolName,

    args: Arguments
  ): Promise<Data> {
    requireMcp(
      !this.#halted,

      "ENGINE_HALTED"
    );

    requireMcp(
      !this.#busy,

      "ENGINE_BUSY"
    );

    this.#busy = true;

    try {
      return await this.#execute(name, args);
    } finally {
      this.#busy = false;
    }
  }

  async #execute(
    name: ToolName,

    args: Arguments
  ): Promise<Data> {
    if (name === "veriboard_doctor") {
      const r = await this.#service.doctor({
        bin: this.#bin,

        llm: "off",
      });

      requireMcp(
        r.hardwareRelease === "HOLD",

        "DOCTOR_EVIDENCE_INVALID"
      );

      return {
        status: r.status,

        exitCode: r.exitCode,

        engineReadiness:
          safeAtom(r.engineReadiness),

        engineReady:
          r.engineReady === true,

        calibratedEditor:
          r.calibratedEditor === true,

        nodeVersion:
          safeAtom(r.nodeVersion),

        runMode:
          safeAtom(r.runMode),

        userGuiSessions:
          numeric(r.userGuiSessions),

        cliHeadlessSessions:
          numeric(r.cliHeadlessSessions),

        unknownOriginSessions:
          numeric(r.unknownOriginSessions),

        projects: [...this.#projects.keys()].sort(),

        manufacturing:
          [...this.#packs.keys()].sort(),

        allowApply: this.#allowApply,

        modelCalls: 0,

        externalModelCalls: 0,

        hardwareRelease: "HOLD",
      };
    }

    const source = args.project
      ? this.#project(args.project)
      : undefined;

    const pack = args.manufacturing
      ? this.#pack(args.manufacturing)
      : undefined;

    if (name === "veriboard_smt_review") {
      let result: SmtEngineeringResult;

      try {
        result = await this.#service.smtReview({
          ...(source
            ? {
                project: source.manifestPath,

                bin: this.#bin,

                out:
                  this.#registry.allocateOutput(source),
              }
            : {}),

          ...(pack
            ? {
                manufacturingDir:
                  pack.directory,
              }
            : {}),

          policy: {
            dnpRefs: args.dnpRefs ?? [],
          },
        });
      } catch {
        this.#halt(
          "SMT_EXECUTION_UNCONFIRMED"
        );
      }

      const lifecycle = this.#checkIntegrity(
        result,

        source
      );

      if (pack) {
        try {
          this.#manufacturing.verifyResult(
            pack.manufacturingId,

            result
          );
        } catch {
          throw new McpFault(
            "MANUFACTURING_CHANGED_OR_UNAVAILABLE"
          );
        }
      }

      return {
        ...smtStudioView(result),

        ...lifecycle,

        project: args.project ?? null,

        manufacturing:
          args.manufacturing ?? null,
      };
    }

    requireMcp(
      source && args.project,

      "PROJECT_REQUIRED"
    );

    let envelope = args.envelope;

    if (envelope) {
      try {
        envelope = validateLoadEnvelope(
          envelope,

          source.treeSha256
        );
      } catch {
        throw new McpFault(
          "LOAD_ENVELOPE_TREE_MISMATCH"
        );
      }
    }

    const action: Action | null =
      name === "veriboard_repair"
        ? "repair"

        : name === "veriboard_migrate"
          ? "migrate"

          : null;

    const scope = action
      ? makeScope(
          action,

          args.project,

          source.projectId,

          source.treeSha256,

          {
            ...args,

            envelope,
          }
        )
      : null;

    const apply =
      action !== null &&
      args.dryRun === false;

    let predecessor:
      | ReturnType<PreviewLedger["consume"]>
      | undefined;

    if (action && scope) {
      if (apply) {
        requireMcp(
          this.#allowApply,

          "SERVER_READ_ONLY"
        );

        /*
         * 一个成功的 ECO 必须能够登记一个新的结果副本。
         *
         * MCP 工程队列严格串行，且登记表为当前引擎私有，
         * 因此本次检查通过后不会被其他任务抢占。
         */
        requireMcp(
          this.#registry.hasRegistrationSlot(),

          "RESULT_REGISTRATION_CAPACITY_EXHAUSTED"
        );

        predecessor = this.#ledger.consume(
          scope,

          args,

          "apply"
        );
      } else if (args.previewId) {
        predecessor = this.#ledger.consume(
          scope,

          args,

          "restrict"
        );
      } else {
        this.#ledger.revoke(args.project);
      }
    }

    const out =
      this.#registry.allocateOutput(source);

    const common = {
      project: source.manifestPath,

      bin: this.#bin,

      out,

      llm: "off" as const,

      envelope,
    };

    let result: EngineeringResult;

    try {
      if (action) {
        const request: RepairOptions = {
          ...common,

          dryRun: !apply,

          selectedOpIds:
            args.selectedOpIds,

          planSha256:
            apply
              ? predecessor!.planSha256
              : undefined,
        };

        if (action === "repair") {
          result =
            await this.#service.repair(
              request
            );
        } else {
          const migration: MigrationOptions = {
            ...request,

            batch: args.batch ?? 100,

            outOfStock: args.outOfStock ?? [],
          };

          result =
            await this.#service.migrate(
              migration
            );
        }
      } else if (
        name === "veriboard_audit"
      ) {
        result = await this.#service.audit(
          common
        );
      } else {
        result = await this.#service.verify(
          common
        );
      }
    } catch {
      this.#halt(
        "ENGINEERING_EXECUTION_UNCONFIRMED"
      );
    }

    const r = result as Row;

    const lifecycle = this.#checkIntegrity(
      result,

      source
    );

    if (
      !apply &&

      (
        r.applied !== false ||

        r.authorizedToWrite === true ||
        r.writeAuthorized === true ||
        r.transactionStarted === true ||

        r.publicationCount !== 0
      )
    ) {
      this.#halt(
        "UNEXPECTED_MUTATION"
      );
    }

    const response: Data = {
      status: r.status,

      exitCode: r.exitCode,

      project: args.project,

      originalTreeSha256:
        source.treeSha256,

      originalChangedBytes: 0,

      semanticSha256:
        safeHash(r.semanticSha256),

      readClass:
        safeAtom(r.readClass ?? r.before?.readClass),

      support: supportedView(r),

      denialStage:
        safeAtom(r.denialStage),

      native: nativeView(r.native),

      operationStatus:
        safeAtom(r.operationStatus),

      boardStatus:
        safeAtom(r.boardStatus),

      wholeBoardPolicySatisfied:
        typeof r.wholeBoardPolicySatisfied === "boolean"
          ? r.wholeBoardPolicySatisfied
          : null,

      remainingOperationCount:
        numeric(r.remainingOperationCount),

      applied: r.applied === true,

      publicationCount:
        numeric(r.publicationCount),

      modelRequested: "off",

      modelCalls: 0,

      externalModelCalls: 0,

      ...lifecycle,

      hardwareRelease: "HOLD",
    };

    if (name === "veriboard_support_level") {
      return {
        ...response,

        supportScope:
          "REPAIR_DOMAIN_ASSESSED_BY_VERIFY",

        writeAuthorizationIssued: false,
      };
    }

    const findings = Array.isArray(r.findings)
      ? r.findings as Row[]
      : [];

    const widths = Array.isArray(r.railWidthFindings)
      ? r.railWidthFindings as Row[]
      : [];

    response.findingCount = findings.length;

    response.findings = findings
      .slice(0, 128)
      .map((f) => ({
        rule: safeAtom(f.rule),

        severity: safeAtom(f.severity),

        affectedRefs:
          Array.isArray(f.affectedRefs)
            ? f.affectedRefs.slice(0, 32).map(safeAtom)
            : [],
      }));

    response.railWidthFindings = widths
      .slice(0, 128)
      .map((f) => ({
        net: safeAtom(f.net),

        observedMinimumMil:
          numeric(f.observedMinimumMil),

        minimumMil:
          numeric(f.minimumMil),
      }));

    response.findingsTruncated =
      findings.length > 128 ||
      widths.length > 128;

    const order = r.migration?.wholeOrder;

    if (order) {
      response.quote = {
        decision: safeAtom(order.decision),

        winnerLdo: safeAtom(order.winnerLdo),

        totalMicro:
          numeric(order.cost?.totalMicro),

        quoteIsLive: false,

        batch: args.batch ?? 100,
      };
    }

    if (!action || !scope) return response;

    response.dryRun = !apply;

    if (!apply && r.status === "DRY_RUN") {
      const plan = r.plan as
        | EngineeringPlan
        | null;

      const support = r.support as SupportReport;

      requireMcp(
        plan &&

        isIssuedSupport(support) &&

        support.level === "L4" &&

        support.autoMutationAllowed === true &&

        r.autoMutationAllowed === true &&

        r.denialStage === null &&

        plan.binding.action === action &&

        plan.binding.sourceTreeSha256 ===
          source.treeSha256 &&

        plan.planSha256 === r.planSha256 &&

        plan.operations.length > 0 &&
        plan.operations.length <= 256 &&

        r.selection?.authorizedToWrite === false,

        "PREVIEW_NOT_AUTHORIZED"
      );

      const decision = selectOperations(
        plan,

        plan.binding,

        support,

        {
          dryRun: true,

          selectedOpIds:
            args.selectedOpIds,
        }
      );

      requireMcp(
        !decision.authorizedToWrite &&

        decision.blockedReasons.length === 0 &&

        decision.selectedOpIds.length > 0 &&

        Array.isArray(r.selection.selectedOpIds) &&

        sameIds(
          decision.selectedOpIds,

          r.selection.selectedOpIds
        ),

        "PREVIEW_SELECTION_CONFLICT"
      );

      if (predecessor) {
        requireMcp(
          args.selectedOpIds &&

          sameIds(
            decision.selectedOpIds,

            args.selectedOpIds
          ),

          "RESTRICTED_PLAN_SELECTION_DRIFT"
        );

        if (action === "migrate") {
          requireMcp(
            r.migration?.status === "MIGRATE" &&

            r.migration.requiresReconfirmation === true &&

            r.migration.basePlan.planSha256 ===
              predecessor.planSha256 &&

            plan.planSha256 !==
              predecessor.planSha256 &&

            sameIds(
              plan.operations.map((op) => op.opId),

              args.selectedOpIds
            ),

            "MIGRATION_REPRICE_NOT_ESTABLISHED"
          );
        }
      }

      response.operations = operationView(plan);

      response.planSha256 = plan.planSha256;

      response.constraintsSha256 =
        scope.constraintsSha256;

      response.applyEnabled = this.#allowApply;

      response.requiresReconfirmation =
        Boolean(predecessor);

      response.previousPlanSha256 =
        predecessor?.planSha256 ?? null;

      response.preview = this.#ledger.issue(
        scope,

        plan.planSha256,

        decision.selectedOpIds,

        Boolean(predecessor)
      );

      return response;
    }

    if (apply && r.applied === true) {
      if (
        !predecessor ||

        r.status !== "PASS" ||
        r.operationStatus !== "PASS" ||

        r.support?.level !== "L4" ||

        r.authorizedToWrite !== true ||
        r.writeAuthorized !== true ||
        r.transactionStarted !== true ||

        r.publicationCount !== 1 ||

        r.planSha256 !== predecessor.planSha256 ||

        !Array.isArray(r.executedOpIds) ||

        !sameIds(
          r.executedOpIds,

          predecessor.selectedOpIds
        ) ||

        lifecycle.openedHeadlessSessions < 3
      ) {
        this.#halt(
          "APPLY_RECEIPT_CONTRADICTION"
        );
      }

      Object.assign(
        response,

        this.#registerResult(r, out),

        {
          executedOpIds: r.executedOpIds,

          planSha256: r.planSha256,
        }
      );
    } else if (
      apply &&
      (
        r.status === "PASS" ||
        r.publicationCount > 0
      )
    ) {
      this.#halt(
        "UNCONFIRMED_PUBLICATION"
      );
    }

    return response;
  }
}
