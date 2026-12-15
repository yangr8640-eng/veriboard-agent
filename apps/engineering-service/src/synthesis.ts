import assert from "node:assert/strict";

import { randomUUID } from "node:crypto";

import {
  lstatSync,
} from "node:fs";

import {
  join,
} from "node:path";

import type {
  PlannerOutcome,
} from "../../runtime/planner.ts";

import {
  auditRawSynthesisReadback,
  type RawLiveExtraction,
} from "../../../packages/project-reader/src/index.ts";

import {
  createDefaultVemreEngine,
} from "../../../packages/vemre/src/index.ts";

import {
  buildSynthesisPlanFromContract,
  executeCompiledSynthesisPlanOnce,
  type CompiledSynthesisPlan,
} from "../../../packages/circuit-synthesis/src/index.ts";

import {
  PlacementInfeasibleError,
} from "../../../packages/placement/src/index.ts";

import {
  hardenPlan,
} from "../../../benchmarks/stress-3c/src/policy.ts";

import {
  ScopedLcedaAdapter,
  checkedDirectory,
  checkedRegular,
  samePath,
  createWorkspace,
  inspectProjectFormat,
  assertWritableLocation,
} from "../../project-workspace/src/index.ts";

import {
  nativeZero,
} from "./evidence.ts";

import {
  loadProductCatalog,
} from "./catalog.ts";

import {
  readProductProject,
  type ProductReadback,
} from "./reader.ts";

import {
  inspectProduct,
  padDistance3dMm,
} from "./inspection.ts";

import {
  analyzeProduct,
} from "./analysis.ts";

import {
  requireMutationRuntime,
} from "./mutation.ts";

type Feasible = Extract<
  PlannerOutcome,
  { status: "FEASIBLE" }
>;

export async function requireSynthesisRuntime(
  adapter: Pick<
    ScopedLcedaAdapter,

    | "queryMode"
    | "getVersionBanner"
    | "doctor"
  >,

  phase: "BEFORE_OPEN" | "BEFORE_CREATE"
): Promise<void> {
  await requireMutationRuntime(adapter);

  const health = await adapter.doctor();

  assert(
    health.ok,

    "UNSUPPORTED_MUTATION_DOMAIN:EDITOR_PROBE_FAILED"
  );

  const bridge = health.value;

  if (bridge.connected === true) {
    assert(
      bridge.versionMatch === true &&
        typeof bridge.bridgeVersion === "string" &&
        /^4\.1\.128(?:\.[A-Za-z0-9_-]+)?$/
          .test(bridge.bridgeVersion),

      "UNSUPPORTED_MUTATION_DOMAIN:EDITOR_BRIDGE_VERSION"
    );

    return;
  }

  // 仅允许首次打开会话前处于冷待机状态。
  // 实际建板前必须取得桥接连接及版本一致性证据。
  assert(
    phase === "BEFORE_OPEN" &&
      bridge.connected === false &&
      bridge.bridgeVersion === null &&
      bridge.versionMatch === null,

    "UNSUPPORTED_MUTATION_DOMAIN:EDITOR_BRIDGE_UNAVAILABLE"
  );
}

export interface SynthesisJournal {
  writerSessionId: string | null;

  requestedProject: string | null;

  confirmedProject: string | null;

  createdProjects: number | null;

  attempts: Array<{
    variant: string;
    status:
      | "LAYOUT_REJECTED"
      | "SELECTED";

    detail?: string;
  }>;
}

export function newSynthesisJournal(): SynthesisJournal {
  return {
    writerSessionId: null,
    requestedProject: null,
    confirmedProject: null,
    createdProjects: 0,
    attempts: [],
  };
}

export function compileProductSynthesis(
  outcome: Feasible,

  journal: SynthesisJournal
): CompiledSynthesisPlan {
  assert(
    outcome.preflight.passed &&
      outcome.contract.components.length > 0,
    "SYNTHESIS_PREFLIGHT_FAILED"
  );

  assert(
    !outcome.contract.components.some(
      (c) =>
        c.lcscPartNumber.required ===
          "C82942"
    ),
    "UNQUALIFIED_REGULATOR_C82942"
  );

  assert.equal(
    outcome.plan.board.layers,
    2,
    "SYNTHESIS_LAYER_COUNT_UNSUPPORTED"
  );

  const base =
    "vb-p02-build-" +
    randomUUID().replaceAll("-", "");

  for (const variant of [
    "v0",
    "v1",
    "v2",
  ] as const) {
    try {
      const compiled =
        buildSynthesisPlanFromContract(
          outcome.contract,

          {
            projectSlug: base + "-" + variant,

            variant,

            bindings: outcome.bindings,

            designatorByComponentId:
              outcome.designatorMap,

            targetWidthMm:
              outcome.plan.board.widthMm,

            targetHeightMm:
              outcome.plan.board.heightMm,

            preferNativeCapValue: true,
          }
        );

      hardenPlan(
        compiled,
        outcome.locks.userText
      );

      journal.attempts.push({
        variant,
        status: "SELECTED",
      });

      return compiled;
    } catch (error) {
      if (
        !(error instanceof PlacementInfeasibleError)
      ) throw error;

      journal.attempts.push({
        variant,
        status: "LAYOUT_REJECTED",

        detail: error.message,
      });
    }
  }

  throw new Error(
    "PRODUCT_LAYOUT_SEARCH_EXHAUSTED"
  );
}

function rawForSynthesis(
  raw: ProductReadback
): RawLiveExtraction {
  const page = raw.pages[0]!;
  const pcb = raw.pcbs[0]!;

  assert(
    page.drc &&
      pcb.native &&
      nativeZero(raw.native),
    "SYNTHESIS_NATIVE_EVIDENCE_MISSING"
  );

  return {
    projectName: raw.projectName,
    projectUuid: raw.projectUuid,

    schPageUuid: page.uuid,
    pcbUuid: pcb.uuid,

    schComponents: page.components.map(
      (c) => ({
        primitiveId: c.primitiveId,

        designator: c.ref,

        componentType: c.componentType,

        name: c.component.name,

        value: c.value,

        mpn: c.mpn,
        lcsc: c.lcsc,

        footprint: c.footprint.name,

        pins: c.pins.map((p) => ({
          pinNumber: p.number,
          pinName: p.name,

          // 此处只允许 SCH 直接证据。
          // auditRawSynthesisReadback 自行交叉核对 Protel2。
          net: p.directNet ?? "",

          x: p.x,
          y: p.y,

          ...(p.noConnected !== null
            ? {
                noConnected: p.noConnected,
              }
            : {}),
        })),
      })
    ),

    protelNetlistText: page.protel,

    schDrcViolations: page.drc.map(
      (v) => ({
        ...v,
        detail: "",
      })
    ),

    pcbComponents: pcb.components.map(
      (c) => ({
        primitiveId: c.primitiveId,

        designator: c.ref,

        layer: c.layer,

        x: c.x,
        y: c.y,
        rotation: c.rotation,

        pads: c.pads.map((p) => ({
          padNumber: p.padNumber,
          net: p.net,
          x: p.x,
          y: p.y,
        })),
      })
    ),

    pcbTraces: pcb.traces.map(
      (t) => ({
        id: t.id,
        net: t.net,
        layer: t.layer,
        width: t.width,

        startX: t.startX,
        startY: t.startY,
        endX: t.endX,
        endY: t.endY,
      })
    ),

    pcbVias: pcb.vias.map(
      (v) => ({
        id: v.id,
        net: v.net,

        x: v.x,
        y: v.y,

        holeDiameter: v.holeDiameter,
        diameter: v.diameter,
      })
    ),

    ...(pcb.outlineBounds
      ? {
          outlineBoundsMil: pcb.outlineBounds,
        }
      : {}),

    ratlineCount: pcb.native.ratlines,

    pcbDrcViolationCount:
      pcb.native.totalCount,

    nativePcb: pcb.native,
  };
}

export async function synthesizeAndPublish(
  adapter: ScopedLcedaAdapter,

  outcome: Feasible,

  journal: SynthesisJournal,

  output?: string
) {
  const plan = compileProductSynthesis(
    outcome,
    journal
  );

  if (output) {
    assertWritableLocation(output);
  }

  await requireSynthesisRuntime(
    adapter,

    "BEFORE_OPEN"
  );

  let projectsRoot = "";

  const execution =
    await executeCompiledSynthesisPlanOnce(
      adapter,

      plan,

      async (sid) => {
        journal.writerSessionId = sid;

        const roots =
          await adapter.invokeCode<string[]>(
            sid,

            "return await eda.sys_FileSystem.getProjectsPaths();",

            {
              timeoutMs: 30_000,
              maxColdStartRetries: 0,
            }
          );

        assert(
          roots.ok &&
            Array.isArray(roots.value) &&
            roots.value[0],
          "SYNTHESIS_PROJECT_ROOT_MISSING"
        );

        projectsRoot = checkedDirectory(
          roots.value[0]!
        );

        const expected = assertWritableLocation(
          join(projectsRoot, plan.projectSlug)
        );

        assert(
          !lstatSync(expected, {
            throwIfNoEntry: false,
          }),

          "SYNTHESIS_PROJECT_ALREADY_EXISTS"
        );

        await requireSynthesisRuntime(
          adapter,

          "BEFORE_CREATE"
        );

        await adapter.confirmOwnership(sid);

        assert(
          !lstatSync(expected, {
            throwIfNoEntry: false,
          }),

          "SYNTHESIS_PROJECT_APPEARED_BEFORE_CREATE"
        );

        journal.requestedProject = expected;

        // 所有环境、会话和目录身份确认通过后，
        // 才允许进入可能实际创建工程的阶段。
        journal.createdProjects = null;
      }
    );

  assert(
    journal.writerSessionId &&
      journal.requestedProject &&
      projectsRoot,

    "SYNTHESIS_WRITER_ACCOUNTING_MISSING"
  );

  const createdDir = checkedDirectory(
    execution.projectDir
  );

  assert(
    samePath(
      createdDir,
      journal.requestedProject
    ),

    "SYNTHESIS_CREATED_UNEXPECTED_DIRECTORY"
  );

  const file = checkedRegular(
    execution.eprj3Path
  );

  assert(
    samePath(
      file,
      join(
        createdDir,
        plan.projectSlug + ".eprj3"
      )
    ),

    "SYNTHESIS_MANIFEST_PATH_MISMATCH"
  );

  journal.confirmedProject = createdDir;
  journal.createdProjects = 1;

  assert(
    execution.selfCheck.converged,
    "SYNTHESIS_NOT_CONVERGED"
  );

  const workspace = createWorkspace(
    file,
    output
  );

  const catalog = await loadProductCatalog();

  const tx = await workspace.transact({
    adapter,

    generated: {
      sessionId: journal.writerSessionId,
      manifestPath: file,

      data: {
        selfCheck: execution.selfCheck,
        planVariant: plan.variant,
      },
    },

    async verify(scope) {
      const format = await inspectProjectFormat(
        adapter,
        scope.manifestPath
      );

      assert(
        format.passed,
        "CREATED_FORMAT_FAILED"
      );

      const raw = await readProductProject(
        adapter,
        scope,
        format
      );

      assert(
        nativeZero(raw.native) &&
          raw.allDocumentsMatched &&
          raw.pages.length === 1 &&
          raw.pcbs.length === 1,
        "CREATED_NATIVE_DRC_FAILED"
      );

      const inspection = inspectProduct(
        raw,
        catalog
      );

      assert(
        inspection.componentSetsMatched &&
          inspection.connectivityVerified &&
          inspection.geometryVerified &&
          inspection.stackup.valid &&
          inspection.stackup.copperLayers ===
            outcome.plan.board.layers &&
          inspection.unsupportedCopperCount === 0,

        "CREATED_DEVICE_BINDING_FAILED:" +
        inspection.problems.join(",")
      );

      const pcb = raw.pcbs[0]!;

      assert(
        pcb.outlineVerifiedRectangle &&
          pcb.outlineBounds,
        "CREATED_OUTLINE_UNPROVEN"
      );

      const widthMm = (
        pcb.outlineBounds.maxX -
        pcb.outlineBounds.minX
      ) * 0.0254;

      const heightMm = (
        pcb.outlineBounds.maxY -
        pcb.outlineBounds.minY
      ) * 0.0254;

      assert(
        Math.abs(
          widthMm - outcome.plan.board.widthMm
        ) <= 0.01 &&
        Math.abs(
          heightMm - outcome.plan.board.heightMm
        ) <= 0.01,

        "CREATED_BOARD_DIMENSIONS_MISMATCH"
      );

      const rawAudit = auditRawSynthesisReadback(
        outcome.contract,

        rawForSynthesis(raw),

        {
          requiredPowerWidthsMil:
            plan.requiredPowerWidthsMil,

          decouplingSnaps:
            plan.decouplingSnaps,
        }
      );

      assert(
        rawAudit.componentSetPassed &&
          rawAudit.netBindingsPassed &&
          rawAudit.e06Passed &&
          rawAudit.powerWidthPassed,

        "CREATED_RAW_CONTRACT_FAILED:" +
          rawAudit.diagnostics.join("|")
      );

      const byRef = new Map(
        inspection.bindings.map(
          (b) => [b.ref, b]
        )
      );

      const plannedNets = new Map(
        plan.netBindings.map(
          (b) => [
            b.designator + "." + b.pinNumber,
            b.netName,
          ]
        )
      );

      for (const sch of raw.pages[0]!.components) {
        const binding = byRef.get(sch.ref);

        assert(binding);

        for (const pin of sch.pins) {
          const key = sch.ref + "." + pin.number;

          const expected =
            plannedNets.get(key) ?? "";

          assert.equal(
            binding.nets[pin.number],
            expected,

            "CREATED_UNEXPECTED_NET:" + key
          );

          if (!expected) {
            assert.equal(
              pin.noConnected,
              true,
              "CREATED_MISSING_NC:" + key
            );
          }
        }
      }

      const measuredDecoupling =
        plan.decouplingSnaps.map((snap) => {
          const ic = pcb.components.find(
            (c) =>
              c.ref === snap.icDesignator
          );

          const cap = pcb.components.find(
            (c) =>
              c.ref === snap.capDesignator
          );

          const p = ic?.pads.find(
            (x) =>
              x.padNumber ===
                snap.icPowerPadNumber
          );

          const q = cap?.pads.find(
            (x) =>
              x.padNumber ===
                snap.capPowerPadNumber
          );

          assert(
            p &&
            q &&
            p.net &&
            p.net === q.net,
            "CREATED_DECOUPLING_NET_MISMATCH"
          );

          const distanceMm = padDistance3dMm(
            p,
            q,
            inspection.stackup
          );

          assert(
            distanceMm !== null &&
            distanceMm <= snap.maxE06Mm + 0.001,
            "CREATED_DECOUPLING_XYZ_FAILED"
          );

          return {
            ...snap,
            distanceMm,
          };
        });

      for (const [net, required] of Object.entries(
        plan.requiredPowerWidthsMil
      )) {
        const traces = pcb.traces.filter(
          (t) => t.net === net
        );

        assert(
          traces.length &&
          traces.every(
            (t) => t.width + 0.0001 >= required
          ),
          "CREATED_RAIL_WIDTH_FAILED:" + net
        );
      }

      const observed = analyzeProduct(
        raw,
        inspection,
        catalog
      );

      assert(
        observed.contract,
        "CREATED_OBSERVED_CONTRACT_MISSING"
      );

      const contract = structuredClone(
        outcome.contract
      );

      assert.equal(
        observed.contract.boardConstraints.layers,
        contract.boardConstraints.layers
      );

      assert.equal(
        observed.contract.boardConstraints
          .copperWeightOz,

        contract.boardConstraints.copperWeightOz,

        "CREATED_COPPER_WEIGHT_MISMATCH"
      );

      contract.pcbPhysical =
        observed.contract.pcbPhysical;

      const actualParts = new Map(
        observed.contract.components.map(
          (c) => [c.designator, c]
        )
      );

      for (const c of contract.components) {
        const actual = actualParts.get(
          c.designator
        );

        assert(
          actual && actual.pcbPlacement,
          "CREATED_MISSING_COMPONENT:" +
            c.designator
        );

        assert.equal(
          c.lcscPartNumber.required,
          actual.lcscPartNumber.observed
        );

        c.pcbPlacement = actual.pcbPlacement;

        c.mpn.observed = actual.mpn.observed;

        c.lcscPartNumber.observed =
          actual.lcscPartNumber.observed;

        c.footprintName.observed =
          actual.footprintName.observed;

        c.valueText.observed =
          actual.valueText.observed;

        const actualBinding = byRef.get(
          c.designator
        )!;

        for (const pin of c.pins) {
          assert(
            Object.hasOwn(
              actualBinding.nets,
              pin.pinNumber
            ),
            "CREATED_PIN_MISSING"
          );

          pin.connectedNet.observed =
            actualBinding.nets[pin.pinNumber];
        }
      }

      const findings =
        createDefaultVemreEngine()
          .evaluateAll(contract);

      assert(
        !findings.some(
          (v) =>
            v.severity === "P0" ||
            v.severity === "P1"
        ),

        "CREATED_VEMRE_BLOCKED:" +
          findings.map((v) => v.id).join(",")
      );

      return {
        passed: true as const,

        scope:
          "SYNTHESIS_REQUIREMENTS_AND_PHYSICAL_READBACK",

        format,
        native: raw.native,

        rawAudit,

        widthMm,
        heightMm,

        bindings: inspection.bindings,

        semanticSha256:
          inspection.semanticSha256,

        measuredDecoupling,

        findings,

        contract,

        hardwareRelease: "HOLD",
      };
    },
  });

  return {
    projectFile: tx.projectFile,
    resultDirectory: tx.resultDirectory,

    workspaceRoot: tx.root,

    verification: tx.verification,

    audit: tx.audit,

    writerSelfCheck: execution.selfCheck,
    variant: plan.variant,

    lifecycle: adapter.lifecycle,

    createdProjects: journal.createdProjects,

    hardwareRelease: "HOLD",
  };
}
