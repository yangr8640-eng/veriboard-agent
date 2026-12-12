import {
  HEADLESS_PHASE2_HELPERS_JS,
  BARRIER_HELPERS_JS,
} from "./execute.ts";

import {
  READ_NATIVE_PCB_CHECK_JS_FN,
  type NativePcbCheck,
} from "../../jlc-adapter/src/index.ts";

export interface RailEditPolicy {
  net: string;
  targetMil: number;
  minimumMil: number;
  forceWidthMil?: number;
  requireLongSegment?: boolean;
  verifyOnly?: boolean;
}

export interface RailEditAudit {
  net: string;
  requestedWidthMil: number;
  minimumWidthMil: number;
  measuredMinimumMil: number;
  measuredMinimumTrunkMil: number;
  longSegmentCount: number;
  widenedSegments: number;
  narrowedSegments: number;
  rollbackSegments: number;
  rollbackAttempts: number;
  targetReached: boolean;
  verifyOnly: boolean;
}

export interface CompletionEcoResult {
  state: "completed";
  attempt: number;
  durationMs: number;
  nativePcb: NativePcbCheck;
  rails: RailEditAudit[];
}

// 单次路由180s + 取消确认20s，最多3轮。
// 额外预算留给逐段DRC、持久化和画布初始化。
export const ECO_INVOKE_TIMEOUT_MS = 1_200_000;

export const COMPLETION_ECO_HELPERS_JS = `
${READ_NATIVE_PCB_CHECK_JS_FN}
${HEADLESS_PHASE2_HELPERS_JS}
${BARRIER_HELPERS_JS}

async function requireCleanCopper() {
  const lines = await eda.pcb_PrimitiveLine.getAll();
  const vias = await eda.pcb_PrimitiveVia.getAll();
  if (!Array.isArray(lines) || !Array.isArray(vias)) {
    throw new Error('CLEAR_ROUTING_READBACK_UNAVAILABLE');
  }

  const copper = lines.filter((line) => {
    const layer = readFiniteState(line, 'getState_Layer', 'clear.layer');
    return layer === 1 || layer === 2;
  });

  if (copper.length || vias.length) {
    throw new Error(
      'CLEAR_ROUTING_INCOMPLETE: lines=' + copper.length +
      ' vias=' + vias.length
    );
  }
}

async function clearCopperStrict() {
  const ok = await eda.pcb_Document.clearRouting('all');
  if (ok !== true) {
    throw new Error('CLEAR_ROUTING_REJECTED');
  }
  await waitMs(600);
  await requireCleanCopper();
}

function readEcoLine(line) {
  const id = line.getState_PrimitiveId();
  if (typeof id !== 'string' || !id) {
    throw new Error('INVALID_COPPER_LINE_ID');
  }

  const net = String(line.getState_Net() || '').trim();
  const layer = readFiniteState(line, 'getState_Layer', id + '.layer');
  const width = readFiniteState(line, 'getState_LineWidth', id + '.width');
  const x1 = readFiniteState(line, 'getState_StartX', id + '.x1');
  const y1 = readFiniteState(line, 'getState_StartY', id + '.y1');
  const x2 = readFiniteState(line, 'getState_EndX', id + '.x2');
  const y2 = readFiniteState(line, 'getState_EndY', id + '.y2');

  if (width <= 0) throw new Error('INVALID_COPPER_WIDTH: ' + id);

  return {
    id, net, layer, width, x1, y1, x2, y2,
    length: Math.hypot(x2 - x1, y2 - y1),
  };
}

async function getRailLines(net) {
  const raw = await eda.pcb_PrimitiveLine.getAll();
  if (!Array.isArray(raw)) throw new Error('PCB_LINES_UNAVAILABLE');

  return raw
    .filter((l) => String(l.getState_Net() || '').trim() === net)
    .map(readEcoLine)
    .filter((l) => l.layer === 1 || l.layer === 2)
    .sort((a, b) =>
      b.length - a.length ||
      a.layer - b.layer ||
      a.x1 - b.x1 ||
      a.y1 - b.y1 ||
      a.x2 - b.x2 ||
      a.y2 - b.y2
    );
}

async function verifyWidth(old, width) {
  const obj = await eda.pcb_PrimitiveLine.get(old.id);
  if (!obj) throw new Error('WIDTH_READBACK_MISSING: ' + old.id);

  const actual = readEcoLine(obj);

  if (
    actual.net !== old.net ||
    actual.layer !== old.layer ||
    Math.abs(actual.width - width) > WIDTH_EPS_MIL ||
    Math.abs(actual.x1 - old.x1) > 0.001 ||
    Math.abs(actual.x2 - old.x2) > 0.001 ||
    Math.abs(actual.y1 - old.y1) > 0.001 ||
    Math.abs(actual.y2 - old.y2) > 0.001
  ) {
    throw new Error('WIDTH_READBACK_MISMATCH: ' + old.id);
  }

  return actual;
}

async function writeAndReadWidth(old, width) {
  await eda.pcb_PrimitiveLine.modify(old.id, { lineWidth: width });
  await waitMs(120);
  return verifyWidth(old, width);
}

async function tryWidenOne(old, desired) {
  if (old.width + WIDTH_EPS_MIL >= desired) return true;
  const doc = eda.pcb_Document;
  const { groupId } = await doc.beginCommandGroup('widen-' + old.id);
  if (typeof groupId !== 'string' || !groupId) throw new Error('WIDTH_GROUP_ID_MISSING');
  let committed = false;
  let trial, failure;
  try {
    await eda.pcb_PrimitiveLine.modify(old.id, { lineWidth: desired });
    if (await doc.commitCommandGroup(groupId) !== true) throw new Error('WIDTH_COMMIT_REJECTED');
    committed = true;
    await waitMs(200);
    await verifyWidth(old, desired);
    trial = await readSettledWidthCheck();
    if (trial.stable) return true;
  } catch (err) { failure = err; }
  try {
    const ok = committed ? await doc.undoLastCommandGroup() : await doc.rollbackCommandGroup(groupId);
    if (ok !== true) throw new Error('group reversal rejected');
    await waitMs(350);
    await verifyWidth(old, old.width);
  } catch (err) {
    throw new Error('WIDTH_ROLLBACK_FAILED: GROUP ' + old.id + ' ' + String(err));
  }
  const restored = await readSettledWidthCheck();
  if (failure !== undefined) throw failure;
  if (!restored.stable) throw new Error('WIDTH_ROLLBACK_FAILED: DIRTY ' + JSON.stringify({
    id: old.id, net: old.net, oldWidth: old.width, requestedWidth: desired,
    trialSample: trial?.last?.sample, restored: restored.last,
  }).slice(0, 3000));
  return false;
}

async function applyRailPolicy(policy) {
  const net = policy.net;
  const target = policy.targetMil;
  const minimum = policy.minimumMil;
  const forced = policy.forceWidthMil;

  if (
    typeof net !== 'string' || !net ||
    !Number.isFinite(target) ||
    !Number.isFinite(minimum) ||
    minimum < 5 ||
    target < minimum ||
    (forced !== undefined &&
      (!Number.isFinite(forced) || forced < minimum))
  ) {
    throw new Error('INVALID_RAIL_POLICY: ' + net);
  }

  const before = await getRailLines(net);
  if (!before.length) throw new Error('EMPTY_POWER_RAIL: ' + net);

  let widenedSegments = 0;
  let narrowedSegments = 0;
  let rollbackAttempts = 0;
  let rollbackSegments = 0;

  if (policy.verifyOnly && forced !== undefined) throw new Error('CONFLICTING_RAIL_POLICY');
  if (forced !== undefined) {
    for (const line of before) {
      if (Math.abs(line.width - forced) <= WIDTH_EPS_MIL) continue;
      const result = await writeAndReadWidth(line, forced);
      if (result.width < line.width) narrowedSegments++;
      else widenedSegments++;
    }

    const checked = await readStableNative();
    if (!checked.passed) {
      throw new Error('FORCED_WIDTH_NATIVE_FAILED: ' + net);
    }
  } else if (!policy.verifyOnly) {
    for (const line of before) {
      const desired = line.length >= 80 ? target : minimum;
      if (line.width + WIDTH_EPS_MIL >= desired) continue;

      if (await tryWidenOne(line, desired)) {
        widenedSegments++;
        continue;
      }

      rollbackAttempts++;
      rollbackSegments++;

      if (line.width + WIDTH_EPS_MIL < minimum && desired > minimum) {
        if (await tryWidenOne(line, minimum)) {
          widenedSegments++;
        } else {
          rollbackAttempts++;
        }
      }
    }
  }

  const after = await getRailLines(net);
  const long = after.filter((l) => l.length >= 80);
  const effective = long.length ? long : after;

  if (
    !after.length ||
    after.length !== before.length ||
    (policy.requireLongSegment === true && !long.length)
  ) {
    throw new Error('RAIL_GEOMETRY_INCOMPLETE: ' + net);
  }

  if (after.some((l) => l.width + WIDTH_EPS_MIL < minimum)) {
    throw new Error('RAIL_HARD_WIDTH_FAILED: ' + net);
  }

  if (
    forced !== undefined &&
    after.some((l) => Math.abs(l.width - forced) > WIDTH_EPS_MIL)
  ) {
    throw new Error('FORCED_WIDTH_NOT_PERSISTENT: ' + net);
  }

  return {
    net,
    requestedWidthMil: target,
    minimumWidthMil: minimum,
    measuredMinimumMil: Math.min(...after.map((l) => l.width)),
    measuredMinimumTrunkMil: Math.min(...effective.map((l) => l.width)),
    longSegmentCount: long.length,
    widenedSegments,
    narrowedSegments,
    rollbackSegments,
    rollbackAttempts,
    targetReached: effective.every((l) => l.width + WIDTH_EPS_MIL >= target),
    verifyOnly: policy.verifyOnly === true,
  };
}

async function routeCompletionStrict(policies) {
  let durationMs = 0;
  let lastReason = '';

  for (let attempt = 1; attempt <= 3; attempt++) {
    if (attempt > 1) await clearCopperStrict();

    const job = await runBoundedAutoRouteJob(
      eda.pcb_Document,
      { optimization: 1, existingPrimitiveMode: 'remove' },
      180
    );

    durationMs += job.durationMs;

    if (
      job.status?.state !== 'completed' ||
      job.status.cancelRequested === true
    ) {
      lastReason = 'job=' + String(job.status?.state);
      continue;
    }

    await waitMs(1200);

    const initial = await readStableNative();
    if (!initial.passed) {
      lastReason =
        'drc=' + initial.totalCount + ' rats=' + initial.ratlines;
      continue;
    }

    const rails = [];
    try {
      for (const policy of policies) {
        rails.push(await applyRailPolicy(policy));
      }
    } catch (err) {
      const msg = String(err?.message || err);
      if (msg.startsWith('WIDTH_ROLLBACK_FAILED: DIRTY ') && attempt < 3) {
        lastReason = msg;
        console.warn('COMPLETION_CLEAN_RETRY: attempt=' + attempt + ' ' + msg);
        continue;
      }
      if (
        msg.startsWith('RAIL_HARD_WIDTH_FAILED:') ||
        msg.startsWith('RAIL_GEOMETRY_INCOMPLETE:') ||
        msg.startsWith('FORCED_WIDTH_NATIVE_FAILED:')
      ) {
        lastReason = msg;
        continue;
      }
      throw err;
    }

    const nativePcb = await readStableNative();
    if (!nativePcb.passed) {
      lastReason = 'post-edit native check failed';
      continue;
    }

    return {
      state: 'completed',
      attempt,
      durationMs,
      nativePcb,
      rails,
    };
  }

  throw new Error('COMPLETION_NOT_CONVERGED: ' + lastReason);
}

async function persistEcoStrict(pageUuid, pcbUuid, projectUuid) {
  if (!pageUuid || !pcbUuid || !projectUuid) {
    throw new Error('PERSIST_DOCUMENT_ID_MISSING');
  }

  await eda.pcb_Document.save();

  const st = await eda.dmt_EditorControl.openDocument(pageUuid);
  if (!st) throw new Error('SCH_ACTIVATION_FAILED');
  await eda.dmt_EditorControl.waitForDocumentReady(st, 30000);
  await ensureSchAllDocsConsistent(30000);

  const drc = await eda.sch_Drc.check(true, false, true);
  if (!Array.isArray(drc)) throw new Error('SCH_DRC_UNAVAILABLE');

  const errors = drc.filter((v) =>
    !String(v?.errorType || v?.type || '').toLowerCase().includes('warn')
  );

  if (errors.length) {
    throw new Error('SCH_DRC_FAILED: ' + JSON.stringify(errors.slice(0, 5)));
  }

  await eda.sch_Document.save();
  await ensureSchAllDocsConsistent(30000);

  const pt = await eda.dmt_EditorControl.openDocument(pcbUuid);
  if (!pt) throw new Error('PCB_ACTIVATION_FAILED');
  await eda.dmt_EditorControl.waitForDocumentReady(pt, 30000);
  await waitMs(1200);

  const finalNative = await readStableNative();
  if (!finalNative.passed) throw new Error('FINAL_NATIVE_PCB_FAILED');

  await eda.pcb_Document.save();
  await ensureProjectPersistReady(projectUuid);
  await waitMs(1000);
  const persisted = await readStableNative();
  if (!persisted.passed) throw new Error('POST_SAVE_NATIVE_FAILED');
  return persisted;
}
`;
