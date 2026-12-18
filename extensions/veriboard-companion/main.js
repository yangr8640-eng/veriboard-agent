const vbErrors = Object.freeze({
  DOCUMENT_REQUIRED: "请先打开原理图页或 PCB。",
  DOCUMENT_CHANGED: "活动文档已切换，请在目标画布重新操作。",
  PROJECT_UNAVAILABLE: "无法确认当前工程身份。",
  INVALID_INPUT: "输入格式无效，请检查名称和长度。",
  NOT_FOUND: "当前画布中未找到指定目标。",
  AMBIGUOUS: "目标存在多个匹配项，已拒绝自动定位。",
  DATA_UNAVAILABLE: "当前编辑器未返回可验证的图元数据。",
  SELECTION_FAILED: "未能确认实际选中的目标图元。",
  VIEWPORT_FAILED: "无法确认目标视口，请检查当前画布。",
  HOST_ERROR: "编辑器操作未完成，请确认文档已加载。",
});

function vbRequire(condition, code) {
  if (!condition) {
    throw { vbCode: code };
  }
}

function vbArray(value) {
  vbRequire(Array.isArray(value), "DATA_UNAVAILABLE");
  return value;
}

function vbIdentity(value) {
  vbRequire(
    typeof value === "string" &&
      value.length > 0 &&
      value.length <= 512,
    "DATA_UNAVAILABLE"
  );

  return value;
}

function vbUnique(values) {
  vbRequire(values.length > 0, "NOT_FOUND");
  vbRequire(values.length === 1, "AMBIGUOUS");

  return values[0];
}

function vbPoint(item) {
  const x = item.getState_X();
  const y = item.getState_Y();

  vbRequire(
    Number.isFinite(x) && Number.isFinite(y),
    "DATA_UNAVAILABLE"
  );

  return { x, y };
}

function vbNetworkAnchors(primitives) {
  const anchors = [];

  function append(point) {
    vbRequire(
      point !== null &&
        typeof point === "object" &&
        Number.isFinite(point.x) &&
        Number.isFinite(point.y),
      "DATA_UNAVAILABLE"
    );

    anchors.push({
      x: point.x,
      y: point.y,
    });
  }

  for (const primitive of primitives) {
    const type = primitive.pcbItemPrimitiveType;

    if (type === "Track") {
      append(primitive.start);
      append(primitive.end);

      continue;
    }

    if (type === "Via" || type === "Pad") {
      append(primitive.center);
    }
  }

  vbRequire(
    anchors.length > 0,
    "DATA_UNAVAILABLE"
  );

  return anchors;
}

function vbInput(kind, value) {
  vbRequire(
    typeof value === "string" &&
      value.length > 0 &&
      value.length <= 128 &&
      value === value.trim() &&
      !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u
        .test(value),
    "INVALID_INPUT"
  );

  if (kind === "component") {
    vbRequire(
      /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(value),
      "INVALID_INPUT"
    );

    return { ref: value };
  }

  if (kind === "pad") {
    const match =
      /^([A-Za-z][A-Za-z0-9.-]{0,62})_([A-Za-z0-9][A-Za-z0-9.-]{0,62})$/
        .exec(value);

    vbRequire(Boolean(match), "INVALID_INPUT");

    return {
      ref: match[1],
      pad: match[2],
    };
  }

  vbRequire(kind === "net", "INVALID_INPUT");

  return { net: value };
}

async function vbDocument(type, previous) {
  const item =
    await eda.dmt_SelectControl.getCurrentDocumentInfo();

  vbRequire(
    item &&
      item.documentType === type &&
      (type === 1 || type === 3),
    previous ? "DOCUMENT_CHANGED" : "DOCUMENT_REQUIRED"
  );

  const current = {
    type,
    uuid: vbIdentity(item.uuid),
    tabId: vbIdentity(item.tabId),
    project: vbIdentity(item.parentProjectUuid),
  };

  if (previous) {
    vbRequire(
      previous.type === current.type &&
        previous.uuid === current.uuid &&
        previous.tabId === current.tabId &&
        previous.project === current.project,
      "DOCUMENT_CHANGED"
    );
  }

  return current;
}

async function vbProject(doc) {
  const project =
    await eda.dmt_Project.getCurrentProjectInfo();

  vbRequire(
    project &&
      typeof project.uuid === "string" &&
      project.uuid === doc.project,
    "PROJECT_UNAVAILABLE"
  );

  await vbDocument(doc.type, doc);

  return project;
}

function vbDisplayName(value) {
  if (typeof value !== "string") {
    return "未命名工程";
  }

  return value
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/gu, " ")
    .slice(0, 120);
}

async function vbSummary(doc) {
  const project = await vbProject(doc);

  const pages = vbArray(
    await eda.dmt_Schematic.getAllSchematicPagesInfo()
  );

  const boards = vbArray(
    await eda.dmt_Pcb.getAllPcbsInfo()
  );

  await vbDocument(doc.type, doc);

  const components = doc.type === 1
    ? vbArray(
        await eda.sch_PrimitiveComponent.getAll()
      ).filter(
        (c) => c.getState_ComponentType() === "part"
      )
    : vbArray(
        await eda.pcb_PrimitiveComponent.getAll()
      );

  await vbProject(doc);

  return {
    name: vbDisplayName(
      project.friendlyName || project.name
    ),

    project: project.uuid,

    pages: pages.length,

    boards: boards.length,

    components: components.length,

    canvas: doc.type === 1 ? "原理图" : "PCB",
  };
}

async function vbResolve(doc, kind, value) {
  const query = vbInput(kind, value);

  if (doc.type === 1) {
    vbRequire(kind === "component", "INVALID_INPUT");

    const all = vbArray(
      await eda.sch_PrimitiveComponent.getAll()
    );

    const component = vbUnique(
      all.filter(
        (c) =>
          c.getState_ComponentType() === "part" &&
          c.getState_Designator() === query.ref
      )
    );

    return {
      kind,
      value,
      ids: [
        vbIdentity(component.getState_PrimitiveId()),
      ],
      point: vbPoint(component),
    };
  }

  vbRequire(doc.type === 3, "DOCUMENT_REQUIRED");

  if (kind === "net") {
    const names = vbArray(
      await eda.pcb_Net.getAllNetsName()
    );

    vbUnique(
      names.filter((name) => name === query.net)
    );

    await vbDocument(doc.type, doc);

    const primitives = vbArray(
      await eda.pcb_Net.getAllPrimitivesByNet(query.net)
    );

    vbRequire(
      primitives.length > 0,
      "NOT_FOUND"
    );

    const ids = new Set();

    for (const primitive of primitives) {
      // 当前宿主返回裸 RPC 图元，身份来自 globalIndex。
      vbRequire(
        primitive !== null &&
          typeof primitive === "object" &&
          !Array.isArray(primitive) &&
          !("getState_PrimitiveId" in primitive),
        "DATA_UNAVAILABLE"
      );

      const identity = Object.getOwnPropertyDescriptor(
        primitive,
        "globalIndex"
      );

      const id = vbIdentity(identity?.value);

      vbRequire(
        id === id.trim() &&
          !/[\u0000-\u001f\u007f-\u009f]/u.test(id) &&
          !ids.has(id),
        "DATA_UNAVAILABLE"
      );

      // 允许宿主省略网络字段。
      // 显式提供时必须是自身的数据属性且精确匹配。
      if ("net" in primitive) {
        const network = Object.getOwnPropertyDescriptor(
          primitive,
          "net"
        );

        vbRequire(
          network &&
            typeof network.value === "string" &&
            network.value === query.net,
          "DATA_UNAVAILABLE"
        );
      }

      ids.add(id);
    }

    vbRequire(
      ids.size === primitives.length,
      "DATA_UNAVAILABLE"
    );

    return {
      kind,
      value,
      ids: Array.from(ids),

      anchors: vbNetworkAnchors(primitives),
    };
  }

  const all = vbArray(
    await eda.pcb_PrimitiveComponent.getAll()
  );

  const component = vbUnique(
    all.filter(
      (c) => c.getState_Designator() === query.ref
    )
  );

  const componentId =
    vbIdentity(component.getState_PrimitiveId());

  if (kind === "component") {
    return {
      kind,
      value,
      ids: [componentId],
      point: vbPoint(component),
    };
  }

  vbRequire(kind === "pad", "INVALID_INPUT");

  await vbDocument(doc.type, doc);

  const pads = vbArray(
    await eda.pcb_PrimitiveComponent
      .getAllPinsByPrimitiveId(componentId)
  );

  const pad = vbUnique(
    pads.filter(
      (p) => p.getState_PadNumber() === query.pad
    )
  );

  return {
    kind,
    value,
    ids: [
      vbIdentity(pad.getState_PrimitiveId()),
    ],
    point: vbPoint(pad),
  };
}

async function vbSelected(type) {
  const values = type === 1
    ? await eda.sch_SelectControl
        .getAllSelectedPrimitives_PrimitiveId()
    : await eda.pcb_SelectControl
        .getAllSelectedPrimitives_PrimitiveId();

  const ids = Array.from(
    vbArray(values),
    vbIdentity
  );

  vbRequire(
    new Set(ids).size === ids.length,
    "SELECTION_FAILED"
  );

  return ids;
}

function vbVerifySelection(target, selected) {
  const expected = new Set(target.ids);
  const actual = new Set(selected);

  vbRequire(
    expected.size > 0 &&

      expected.size === target.ids.length &&

      actual.size === selected.length &&

      actual.size === expected.size &&

      target.ids.every(
        (id) => actual.has(id)
      ),

    "SELECTION_FAILED"
  );

  if (target.kind !== "net") {
    vbRequire(
      expected.size === 1,
      "SELECTION_FAILED"
    );
  }
}

function vbViewport(raw, target) {
  vbRequire(
    raw &&
      [
        raw.left,
        raw.right,
        raw.bottom,
        raw.top,
      ].every(Number.isFinite),
    "VIEWPORT_FAILED"
  );

  const left = Math.min(raw.left, raw.right);
  const right = Math.max(raw.left, raw.right);

  const bottom = Math.min(raw.bottom, raw.top);
  const top = Math.max(raw.bottom, raw.top);

  const width = right - left;
  const height = top - bottom;

  vbRequire(
    Number.isFinite(width) &&
      Number.isFinite(height) &&
      width > 0 &&
      height > 0,
    "VIEWPORT_FAILED"
  );

  const anchors = target.kind === "net"
    ? target.anchors
    : [target.point];

  vbRequire(
    Array.isArray(anchors) &&
      anchors.length > 0 &&

      anchors.every(
        (point) =>
          point &&
          Number.isFinite(point.x) &&
          Number.isFinite(point.y) &&

          point.x >= left &&
          point.x <= right &&

          point.y >= bottom &&
          point.y <= top
      ),

    "VIEWPORT_FAILED"
  );

  return {
    left,
    right,
    bottom,
    top,
    width,
    height,
  };
}

async function vbLocate(doc, kind, value) {
  await vbProject(doc);

  // 目标不存在或不唯一时，不改变任何选中态。
  const target = await vbResolve(doc, kind, value);

  await vbDocument(doc.type, doc);

  if (doc.type === 1) {
    await eda.sch_SelectControl.clearSelected();
  } else {
    await eda.pcb_SelectControl.clearSelected();
  }

  await vbDocument(doc.type, doc);

  vbRequire(
    (await vbSelected(doc.type)).length === 0,
    "SELECTION_FAILED"
  );

  await vbDocument(doc.type, doc);

  let accepted;

  if (doc.type === 1) {
    accepted =
      await eda.sch_SelectControl.doSelectPrimitives(
        target.ids
      );
  } else {
    accepted =
      await eda.pcb_SelectControl.doCrossProbeSelect(
        kind === "component" ? [value] : undefined,
        kind === "pad" ? [value] : undefined,
        kind === "net" ? [value] : undefined,
        true,
        true
      );
  }

  vbRequire(accepted === true, "SELECTION_FAILED");

  await vbDocument(doc.type, doc);

  const selected = await vbSelected(doc.type);

  vbVerifySelection(target, selected);

  await vbDocument(doc.type, doc);

  const viewport = vbViewport(
    await eda.dmt_EditorControl
      .zoomToSelectedPrimitives(doc.tabId),

    target
  );

  await vbDocument(doc.type, doc);

  const after = await vbSelected(doc.type);

  vbVerifySelection(target, after);

  const selectedSet = new Set(selected);

  vbRequire(
    after.length === selected.length &&
      after.every((id) => selectedSet.has(id)),
    "SELECTION_FAILED"
  );

  await vbDocument(doc.type, doc);

  return {
    kind,
    selectedCount: selected.length,
    candidateCount: target.ids.length,
    verifiedAnchorCount:
      target.kind === "net"
        ? target.anchors.length
        : 1,
    viewport,
  };
}

const vbNativeUi = {
  input(before, example, callback) {
    eda.sys_Dialog.showInputDialog(
      before,
      "仅定位当前画布，名称区分大小写。",
      "VeriBoard",
      "text",
      "",
      {
        maxlength: 128,
        placeholder: example,
      },
      callback
    );
  },

  info(content) {
    eda.sys_Dialog.showInformationMessage(
      content,
      "VeriBoard 只读伴侣",
      "确定"
    );
  },

  toast(content, type) {
    eda.sys_Message.showToastMessage(
      content,
      type,
      4
    );
  },
};

function vbAsk(ui, kind) {
  const prompt = kind === "component"
    ? ["请输入器件位号", "U1"]
    : kind === "pad"
      ? ["请输入位号及焊盘编号", "U1_1"]
      : ["请输入完整网络名称", "VBUS"];

  return new Promise((resolve) => {
    let settled = false;

    ui.input(
      prompt[0],
      prompt[1],
      (value) => {
        if (settled) return;

        settled = true;

        resolve(
          typeof value === "string"
            ? value
            : undefined
        );
      }
    );
  });
}

async function vbCommand(type, kind, ui) {
  try {
    const doc = await vbDocument(type);

    if (kind === "summary") {
      const summary = await vbSummary(doc);

      ui.info([
        "工程名称  " + summary.name,
        "工程标识  " + summary.project,
        "原理图页数  " + summary.pages,
        "PCB 数量  " + summary.boards,
        "当前画布  " + summary.canvas,
        "当前画布器件数  " + summary.components,
        "",
        "以上为编辑器当前可见数据。",
        "未执行 DRC、DFM 或制造放行。",
        "没有向 Studio 传输工程。",
      ].join("\n"));

      return {
        ok: true,
        summary,
      };
    }

    const input = await vbAsk(ui, kind);

    if (input === undefined) {
      return {
        ok: false,
        code: "CANCELLED",
      };
    }

    await vbDocument(type, doc);

    const result = await vbLocate(
      doc,
      kind,
      input
    );

    ui.toast(
      "已定位，确认选中 " +
        result.selectedCount +
        " 个图元。",
      "success"
    );

    return {
      ok: true,
      result,
    };
  } catch (error) {
    const candidate =
      error && typeof error.vbCode === "string"
        ? error.vbCode
        : "HOST_ERROR";

    const code = Object.prototype.hasOwnProperty.call(
      vbErrors,
      candidate
    )
      ? candidate
      : "HOST_ERROR";

    try {
      ui.toast(vbErrors[code], "error");
    } catch {
      // 消息展示异常不得触发任何补偿性工程操作。
    }

    return {
      ok: false,
      code,
    };
  }
}

async function vbSchSummary() {
  return vbCommand(1, "summary", vbNativeUi);
}

async function vbSchComponent() {
  return vbCommand(1, "component", vbNativeUi);
}

async function vbPcbSummary() {
  return vbCommand(3, "summary", vbNativeUi);
}

async function vbPcbComponent() {
  return vbCommand(3, "component", vbNativeUi);
}

async function vbPcbPad() {
  return vbCommand(3, "pad", vbNativeUi);
}

async function vbPcbNet() {
  return vbCommand(3, "net", vbNativeUi);
}

async function vbStudioGuide() {
  try {
    vbNativeUi.info([
      "1. 请自行确认需要检查的工程已经保存。",
      "2. 在 VeriBoard 仓库中启动 P2 本地伴侣。",
      "3. 核对本地工程路径，再确认接入。",
      "4. 在打开的 Studio 中执行本地体检。",
      "",
      "也可使用普通 Studio 手工登记工程。",
      "接入仅针对磁盘上已保存的工程版本。",
      "本扩展不访问本地文件、不推送工程、",
      "不执行保存操作、不调用外部模型。",
    ].join("\n"));

    return { ok: true };
  } catch {
    return {
      ok: false,
      code: "HOST_ERROR",
    };
  }
}

var edaEsbuildExportName = {
  vbSchSummary,
  vbSchComponent,
  vbPcbSummary,
  vbPcbComponent,
  vbPcbPad,
  vbPcbNet,
  vbStudioGuide,
};
