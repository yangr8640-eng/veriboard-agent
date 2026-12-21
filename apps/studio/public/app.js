(() => {
  "use strict";

  const $ = id => document.getElementById(id);

  const all = selector =>
    [...document.querySelectorAll(selector)];

  const CSRF_NAME = "vb-studio-csrf";

  const initialBoot = new URLSearchParams(
    location.hash.slice(1)
  ).get("boot");

  history.replaceState(null, "", "/");

  const PAGES = {
    home: [
      "PROJECT CENTER",
      "工程中心",
      "登记工程，检查原生证据，安全生成隔离副本。"
    ],

    audit: [
      "ENGINEERING INSPECTION",
      "工程体检",
      "分级检查原理图、PCB、原生 DRC 与电气物理证据。"
    ],

    repair: [
      "SELECTIVE ECO",
      "按条勾选 ECO 修复",
      "仅执行经过确认的操作，并独立检查修改后的工程。"
    ],

    migrate: [
      "SUPPLY CHAIN",
      "断货换料与整单重算",
      "在负载包络与库存约束下重算整单成本。"
    ],

    create: [
      "CONTRACT SYNTHESIS",
      "从需求生成新板",
      "确认硬约束、规划提案和独立工程门禁。"
    ],

    smt: [
      "PRE-ASSEMBLY REVIEW",
      "SMT 贴装前审查",
      "按位号核对制造文件、焊盘几何与极性，汇总工厂确认事项。"
    ],

    system: [
      "SYSTEM & EVIDENCE",
      "模型与任务",
      "管理内存凭据、检查任务状态并查看隔离证据。"
    ]
  };

  const COMMANDS = {
    doctor: "环境诊断",
    audit: "工程体检",
    verify: "独立验签",
    repair: "选择性修复",
    migrate: "整单迁移",
    create: "正向造板",
    "connection-test": "模型连接测试",
    "smt-review": "SMT 贴装前审查"
  };

  const ERRORS = {
    STUDIO_TASK_BUSY:
      "当前已有任务运行，请等待任务结束。",

    STUDIO_PROJECT_CHANGED:
      "工程树已变化，请重新体检或生成预演。",

    STUDIO_PROJECT_NOT_REGISTERED:
      "工程已解除登记，请重新登记。",

    STUDIO_LOCAL_AUDIT_REQUIRED:
      "当前工程缺少具备完整物理绑定和契约证据的本地体检报告。",

    STUDIO_AUDIT_EVIDENCE_CHANGED:
      "本地报告或工程契约已变化，请重新执行确定性体检。",

    STUDIO_DIAGNOSTIC_CONTRADICTION:
      "诊断证据与修改权限存在矛盾，已停止后续操作。",

    STUDIO_DIAGNOSTIC_SESSION_MISMATCH:
      "无法确认诊断会话已完整关闭。",

    STUDIO_DIAGNOSTIC_INTEGRITY_FAILURE:
      "诊断结果未满足原工程保护或零模型调用要求。",

    STUDIO_DIAGNOSTIC_FOLLOWUP_REJECTED:
      "只读诊断不能生成后续确认任务。",

    STUDIO_CONFIRMATION_EXPIRED:
      "确认已过期，请重新生成预演。",

    STUDIO_CONFIRMATION_UNAVAILABLE:
      "确认上下文已失效或已消费，请重新预演。",

    STUDIO_STALE_PLAN:
      "计划摘要已失效，请重新生成预演。",

    STUDIO_WHOLE_ORDER_REPLAN_REQUIRED:
      "换料子集必须先重新计算整单报价。",

    STUDIO_MODEL_CONFIGURATION_CHANGED:
      "模型配置已经变化，请重新预览外发请求。",

    STUDIO_LOAD_ENVELOPE_INVALID:
      "负载包络无效，请检查范围、电流与工程摘要。",

    EXTERNAL_MODEL_NOT_CONFIGURED:
      "请先在模型设置中配置所需槽位。",

    DUAL_MODEL_REQUESTED_IDENTITY_SAME:
      "两个槽位请求了相同模型，无法构成异构双审。",

    EXTERNAL_APPROVAL_ALREADY_USED:
      "该外发授权已使用，请生成新的预览。",

    EXTERNAL_PRIVACY_REJECTED:
      "隐私守卫发现本地身份、路径或疑似凭据，外发已阻断。",

    EXTERNAL_KEY_REQUIRED:
      "该公网模型需要配置 API Key。",

    STUDIO_DEMO_NOT_INSTALLED:
      "未找到已签收的 Demo 发行文件。",

    STUDIO_DEMO_DIGEST_MISMATCH:
      "Demo 文件摘要与发行版本不一致，已拒绝打开。",

    STUDIO_SMT_INPUT_REJECTED:
      "输入目录重叠、不安全或不贴位号无效。",

    STUDIO_SMT_DNP_INVALID:
      "请检查不贴位号格式及重复项。",

    STUDIO_MANUFACTURING_REGISTRATION_REJECTED:
      "制造目录不可读取，请检查 BOM.csv 和 PickAndPlace.csv。",

    STUDIO_MANUFACTURING_CHANGED:
      "制造文件或目录身份已变化，请重新登记并审查。",

    STUDIO_SMT_SOURCE_CONFLICT:
      "工程与审查结果摘要不一致，请重新运行。",

    SMT_NATIVE_FINDING_REQUIRES_REVIEW:
      "原生 DRC 或飞线存在非零结果，已保留 SMT 专项报告。",

    SMT_FULL_PHYSICAL_MODEL_UNAVAILABLE:
      "工程未取得完整物理回读资格，未生成三方对账结论。",

    STUDIO_COMPANION_READ_ONLY:
      "嘉立创伴侣只读会话禁止修复、迁移、建板、SMT 审查和外部模型调用。",

    STUDIO_COMPANION_SCOPE_REJECTED:
      "请求工程不属于当前嘉立创伴侣绑定工程。",

    STUDIO_COMPANION_PROJECT_CHANGED:
      "绑定的源工程已发生变化，当前只读快照已失效；请先在嘉立创EDA保存并重新启动伴侣重新确认工程路径与 SHA-256 摘要",

    STUDIO_COMPANION_RESULT_CHANGED:
      "绑定的源工程已发生变化，当前只读快照已失效；请先在嘉立创EDA保存并重新启动伴侣重新确认工程路径与 SHA-256 摘要",

    STUDIO_PROJECT_IDENTITY_CHANGED:
      "绑定的源工程已发生变化，当前只读快照已失效；请先在嘉立创EDA保存并重新启动伴侣重新确认工程路径与 SHA-256 摘要",

    STUDIO_PROJECT_UNAVAILABLE:
      "绑定的源工程已发生变化，当前只读快照已失效；请先在嘉立创EDA保存并重新启动伴侣重新确认工程路径与 SHA-256 摘要",

    STUDIO_COMPANION_RESULT_UNVERIFIED:
      "只读结果未能证明仍对应绑定源工程，当前快照已锁定。"
  };

  const SPEC_EXAMPLE =
    "设计一块48×36mm双层板，USB-C 5V输入，3.3V供电，" +
    "STM32G030F6P6TR主控，SHT40温湿度传感器，" +
    "CH340N串口，USB数据线ESD保护，SWD调试接口和1颗状态LED。";

  const SPEC_REJECTION =
    "8×8mm，1×4 2.54mm 排针，禁止旋转，距板边1mm。";

  const providers = {
    openai: "OpenAI",
    deepseek: "DeepSeek",
    dashscope: "Qwen / DashScope",
    gemini: "Gemini 兼容端点",
    ollama: "Ollama · 本机",
    vllm: "vLLM · 本机",
    custom: "自定义兼容网关"
  };

  const COMPANION_READ_ONLY_TEXT =
    "🔒 嘉立创伴侣 · 只读检查（当前工程已绑定源文件快照；允许工程体检与证据查看，禁止修复、迁移及外部模型调用）";

  const COMPANION_DRIFT_TEXT =
    "绑定的源工程已发生变化，当前只读快照已失效；请先在嘉立创EDA保存并重新启动伴侣重新确认工程路径与 SHA-256 摘要";

  const COMPANION_FORBIDDEN_PAGES = new Set([
    "repair",
    "migrate",
    "create",
    "smt"
  ]);

  const COMPANION_FORBIDDEN_RUN_IDS = new Set([
    "register-project",
    "sample-b02",
    "sample-b03",
    "audit-single",
    "audit-dual",
    "repair-preview",
    "migrate-preview",
    "create-preview",
    "smt-submit",
    "envelope-defaults",
    "stockout-ldo"
  ]);

  const COMPANION_DRIFT_CODES = new Set([
    "STUDIO_PROJECT_CHANGED",
    "STUDIO_COMPANION_PROJECT_CHANGED",
    "STUDIO_COMPANION_RESULT_CHANGED",
    "STUDIO_PROJECT_IDENTITY_CHANGED",
    "STUDIO_PROJECT_UNAVAILABLE",
    "STUDIO_COMPANION_RESULT_UNVERIFIED"
  ]);

  let csrf = "";

  let currentPage = "home";

  let activeId = "";

  let localBusy = false;

  let sessionValid = false;

  let state = {
    projects: [],
    models: {},
    jobs: [],
    doctor: null,
    busy: false
  };

  let companionAlertCode = "";

  let statePollInFlight = false;

  let stateVersion = 0;

  let viewerVersion = 0;

  let migrationVersion = 0;

  let createVersion = 0;

  let smtVersion = 0;

  const modelPanels = new Map();

  function clearDomAttribute(
    node,
    name
  ) {
    if (name === "title") {
      node.title = "";
    }

    if (
      name === "data-snapshot-state" &&
      node.dataset
    ) {
      node.dataset.snapshotState = "";
    }

    if (
      typeof node.removeAttribute ===
      "function"
    ) {
      node.removeAttribute(name);

      return;
    }

    if (
      typeof node.setAttribute ===
      "function"
    ) {
      node.setAttribute(name, "");
    }
  }

  function el(tag, value, className) {
    const node = document.createElement(tag);

    if (className) node.className = className;

    if (value !== undefined && value !== null) {
      node.textContent = String(value);
    }

    return node;
  }

  function group(className, ...children) {
    const node = el("div", undefined, className);

    node.append(...children.filter(Boolean));

    return node;
  }

  function labeled(node, id) {
    node.id = id;

    return node;
  }

  function display(value) {
    if (value === null || value === undefined) {
      return "未提供";
    }

    if (value === true) return "是";

    if (value === false) return "否";

    return typeof value === "object"
      ? JSON.stringify(value)
      : String(value);
  }

  function list(value) {
    return Array.isArray(value) ? value : [];
  }

  function companionState() {
    const value = state?.companion;

    if (
      !value ||
      value.mode !== "SAVED_PROJECT_READ_ONLY" ||
      value.mutationAllowed !== false ||
      value.externalModelCallsAllowed !== false ||
      value.userSessionInvocationAllowed !== false
    ) {
      return null;
    }

    return value;
  }

  function isCompanionSession() {
    return companionState() !== null;
  }

  function companionEffectiveSnapshotState() {
    const companion = companionState();

    if (!companion) {
      return "CONFIRMED";
    }

    const authoritative =
      companion.snapshotState;

    if (
      authoritative === "CHANGED" ||
      authoritative === "IDENTITY_CHANGED" ||
      authoritative === "UNAVAILABLE"
    ) {
      return authoritative;
    }

    if (companionAlertCode) {
      if (
        companionAlertCode ===
          "STUDIO_PROJECT_IDENTITY_CHANGED"
      ) {
        return "IDENTITY_CHANGED";
      }

      if (
        companionAlertCode ===
          "STUDIO_PROJECT_UNAVAILABLE"
      ) {
        return "UNAVAILABLE";
      }

      return "CHANGED";
    }

    return authoritative ||
      "CONFIRMED";
  }

  function companionSnapshotConfirmed() {
    return (
      !isCompanionSession() ||
      companionEffectiveSnapshotState() ===
        "CONFIRMED"
    );
  }

  function companionSnapshotBlocked() {
    return (
      isCompanionSession() &&
      !companionSnapshotConfirmed()
    );
  }

  function shortHash(value) {
    if (
      typeof value !== "string" ||
      !/^[a-f0-9]{64}$/i.test(value)
    ) {
      return "未提供";
    }

    return value.slice(0, 12) +
      "…" +
      value.slice(-8);
  }

  function renderCompanion() {
    const bar = $("companion-bar");

    if (!bar) return;

    const companion = companionState();

    if (!companion) {
      bar.hidden = true;

      clearDomAttribute(
        bar,
        "data-snapshot-state"
      );

      return;
    }

    const effective =
      companionEffectiveSnapshotState();

    const confirmed =
      effective === "CONFIRMED";

    const active = project();

    const currentTree =
      companionAlertCode &&
      companion.snapshotState === "CONFIRMED"
        ? null
        : companion.currentTreeSha256;

    $("companion-message").textContent =
      COMPANION_READ_ONLY_TEXT;

    $("companion-project-name").textContent =
      companion.projectName ||
      active?.name ||
      "已绑定工程";

    const bound = $("companion-bound-sha");

    bound.textContent =
      shortHash(companion.treeSha256);

    bound.title =
      companion.treeSha256 ||
      "未提供完整绑定 SHA-256";

    const current = $("companion-current-sha");

    current.textContent =
      currentTree
        ? shortHash(currentTree)
        : confirmed
          ? shortHash(companion.treeSha256)
          : "不可读取";

    current.title =
      currentTree ||
      (
        confirmed
          ? companion.treeSha256 || ""
          : "当前摘要不可读取"
      );

    $("companion-checked-at").textContent =
      companion.checkedAtIso
        ? "最近核对 " +
          timestamp(companion.checkedAtIso)
        : "尚未核对";

    const status = $("companion-snapshot-state");

    status.textContent =
      confirmed
        ? "快照已核对"
        : effective === "CHANGED"
          ? "源树已漂移"
          : effective === "IDENTITY_CHANGED"
            ? "工程身份已变化"
            : "工程不可用";

    status.className =
      "badge " +
      (confirmed ? "good" : "bad");

    bar.hidden = false;

    bar.dataset.snapshotState =
      effective;

    bar.classList.toggle(
      "companion-alert",
      false
    );

    bar.classList.toggle(
      "companion-drifted",
      !confirmed
    );

    const alert = $("companion-drift-message");

    alert.hidden = confirmed;

    alert.textContent =
      confirmed
        ? ""
        : COMPANION_DRIFT_TEXT;
  }

  function markCompanionDrift(code) {
    if (
      !isCompanionSession() ||
      !COMPANION_DRIFT_CODES.has(code)
    ) {
      return;
    }

    companionAlertCode = code;

    renderCompanion();

    syncControls();
  }

  function assertCompanionRequest(
    path,
    method,
    body
  ) {
    const companion = companionState();

    if (!companion || method === "GET") {
      return;
    }

    const blockedCode =
      companionSnapshotBlocked()
        ? "STUDIO_COMPANION_PROJECT_CHANGED"
        : "STUDIO_COMPANION_READ_ONLY";

    if (
      method !== "POST" ||
      path !== "/api/jobs"
    ) {
      throw new Error(blockedCode);
    }

    const command =
      body &&
      typeof body === "object"
        ? body.command
        : undefined;

    if (command === "doctor") {
      return;
    }

    if (companionSnapshotBlocked()) {
      throw new Error(
        "STUDIO_COMPANION_PROJECT_CHANGED"
      );
    }

    if (
      command === "verify" &&
      body.projectId === companion.projectId
    ) {
      return;
    }

    if (
      command === "audit" &&
      body.projectId === companion.projectId &&
      body.mode === "off" &&
      body.reportJobId === undefined
    ) {
      return;
    }

    throw new Error(blockedCode);
  }

  function errorText(error) {
    const code = error instanceof Error
      ? error.message
      : String(error);

    if (
      isCompanionSession() &&
      COMPANION_DRIFT_CODES.has(code)
    ) {
      return COMPANION_DRIFT_TEXT;
    }

    return ERRORS[code] ||
      (
        /^[A-Z][A-Z0-9_]{2,120}$/.test(code)
          ? code
          : "请求未完成，请检查本地服务和工程状态。"
      );
  }

  function notice(message, tone = "info") {
    const area = $("notice");

    area.className = "notice " + tone;

    area.textContent = message || "";

    area.hidden = !message;
  }

  function explain(message, tone = "info") {
    return el(
      "div",
      message,
      "notice " + tone
    );
  }

  function invoke(fn) {
    Promise.resolve()
      .then(fn)
      .catch(error => {
        notice(errorText(error), "bad");
      });
  }

  function on(id, fn) {
    $(id).addEventListener(
      "click",
      () => invoke(fn)
    );
  }

  function button(
    label,
    id,
    fn,
    className = "",
    heavy = false
  ) {
    const node = el("button", label, className);

    node.type = "button";

    if (id) node.id = id;

    if (heavy) node.dataset.run = "";

    node.addEventListener(
      "click",
      () => invoke(fn)
    );

    return node;
  }

  function gate(node, blocked) {
    node.dataset.blocked = blocked ? "1" : "0";

    syncControls();
  }

  function project() {
    return state.projects.find(
      p => p.projectId === activeId
    ) || null;
  }

  function requireProject() {
    const p = project();

    if (!p) {
      go("home");

      $("project-path").focus();

      throw new Error("STUDIO_PROJECT_NOT_REGISTERED");
    }

    return p;
  }

  function tone(value) {
    if ([
      "READY",
      "PASS",
      "CONNECTED",
      "COMPLETED",
      "MEASURED",
      "CLOSED",
      "FEASIBLE"
    ].includes(value)) return "good";

    if ([
      "BLOCKED",
      "FAILED",
      "EXECUTION_FAILED",
      "ORIGINAL_CHANGED",
      "ROLLBACK_FAILED",
      "SESSION_UNCONFIRMED",
      "INVALID_REQUEST"
    ].includes(value)) return "bad";

    if ([
      "DRY_RUN",
      "RUNNING",
      "COLD_STANDBY",
      "NO_CHANGE"
    ].includes(value)) return "info";

    return "warn";
  }

  function badge(value, color) {
    return el(
      "span",
      display(value),
      "badge " + (color || tone(value))
    );
  }

  function metric(title, value, color, note) {
    const node = group(
      "metric " + (color || ""),

      el("small", title),

      el("strong", display(value))
    );

    if (note) node.append(el("p", note));

    return node;
  }

  function panel(title, description) {
    const node = el("article", undefined, "panel");

    if (title) node.append(el("h2", title));

    if (description) {
      node.append(el("p", description, "help"));
    }

    return node;
  }

  function hashLine(name, value) {
    const code = el(
      "code",

      value ?? "未提供"
    );

    return group(
      "hash-line",

      el("span", name),

      code
    );
  }

  function details(title, content, open = false) {
    const node = el("details");

    node.open = open;

    node.append(el("summary", title));

    node.append(content);

    return node;
  }

  function jsonDetail(
    title,
    value,
    open = false
  ) {
    const pre = el(
      "pre",

      JSON.stringify(value, null, 2)
    );

    pre.tabIndex = 0;

    return details(title, pre, open);
  }

  function bullets(values, empty = "未提供") {
    const items = list(values);

    if (!items.length) {
      return el("p", empty, "help");
    }

    const ul = el("ul", undefined, "evidence-list");

    for (const value of items) {
      ul.append(el("li", display(value)));
    }

    return ul;
  }

  function table(headers, rows, empty = "暂无记录") {
    if (!rows.length) {
      return el("div", empty, "empty");
    }

    const area = group("scroll");

    area.tabIndex = 0;

    area.setAttribute("role", "region");

    area.setAttribute(
      "aria-label",
      headers.join("、")
    );

    const grid = el("table");

    const head = el("thead");

    const headRow = el("tr");

    for (const name of headers) {
      const cell = el("th", name);

      cell.scope = "col";

      headRow.append(cell);
    }

    head.append(headRow);

    const body = el("tbody");

    for (const row of rows) {
      const tr = el("tr");

      for (const item of row) {
        const td = el("td");

        if (item instanceof Node) {
          td.append(item);
        } else {
          td.textContent = display(item);
        }

        tr.append(td);
      }

      body.append(tr);
    }

    grid.append(head, body);

    area.append(grid);

    return area;
  }

  function timestamp(value) {
    const date = new Date(value);

    return Number.isFinite(date.getTime())
      ? date.toLocaleString("zh-CN", {
          hour12: false
        })
      : "未提供";
  }

  function invalidateSession(
    title = "安全会话已失效",
    message =
      "请使用新启动的 Studio 一次性引导链接重新进入。"
  ) {
    sessionValid = false;

    csrf = "";

    companionAlertCode = "";

    try {
      sessionStorage.removeItem(CSRF_NAME);
    } catch {
      // 浏览器可能禁用标签页存储。
    }

    clearPasswordInputs();

    $("studio").hidden = true;

    $("companion-bar").hidden = true;

    $("session").hidden = false;

    $("session").querySelector("h1").textContent =
      title;

    $("session-message").textContent =
      message;
  }

  async function api(
    path,
    method = "GET",
    body,
    html = false
  ) {
    if (!sessionValid) {
      throw new Error("STUDIO_SESSION_REQUIRED");
    }

    assertCompanionRequest(
      path,
      method,
      body
    );

    const init = {
      method,

      credentials: "same-origin",

      redirect: "error",

      cache: "no-store",

      referrerPolicy: "no-referrer",

      headers: {
        "X-VeriBoard-Token": csrf
      }
    };

    if (method !== "GET") {
      init.headers["Content-Type"] =
        "application/json";

      init.body = JSON.stringify(body ?? {});
    }

    const request = fetch(path, init);

    // 请求已经由浏览器接收。
    delete init.body;

    const response = await request;

    if (response.status === 401) {
      invalidateSession();

      throw new Error("STUDIO_SESSION_REQUIRED");
    }

    if (html && response.ok) {
      const policy =
        response.headers.get("content-security-policy") || "";

      if (
        !/^sandbox(?:;|$)/.test(policy) ||
        !policy.includes("script-src 'none'")
      ) {
        throw new Error("STUDIO_REPORT_POLICY_INVALID");
      }

      return response.text();
    }

    const data = await response.json();

    if (!response.ok) {
      const code =
        data.error || "STUDIO_REQUEST_FAILED";

      markCompanionDrift(code);

      throw new Error(code);
    }

    return data;
  }

  function syncControls() {
    const busy = localBusy || state.busy;

    const companion = isCompanionSession();

    const snapshotBlocked =
      companionSnapshotBlocked();

    const snapshotControlIds = [
      "audit-local",
      "verify-local"
    ];

    for (const id of snapshotControlIds) {
      const node = $(id);

      node.dataset.companionBlocked =
        snapshotBlocked ? "1" : "0";
    }

    for (const node of all("[data-run]")) {
      const expired = node.dataset.expires &&
        Date.now() >= Number(node.dataset.expires);

      const companionBlocked =
        companion &&
        COMPANION_FORBIDDEN_RUN_IDS.has(
          node.id
        );

      if (
        !snapshotControlIds.includes(
          node.id
        )
      ) {
        node.dataset.companionBlocked =
          companionBlocked ? "1" : "0";
      }

      node.disabled =
        !sessionValid ||
        busy ||
        node.dataset.blocked === "1" ||
        node.dataset.companionBlocked === "1" ||
        (
          node.hasAttribute("data-project") &&
          !project()
        ) ||
        Boolean(expired);
    }

    for (const item of all(
      "#navigation [data-go]"
    )) {
      const forbidden =
        companion &&
        COMPANION_FORBIDDEN_PAGES.has(
          item.dataset.go
        );

      item.disabled = forbidden;

      if (forbidden) {
        item.title =
          "嘉立创伴侣只读模式已禁用此操作";
      } else {
        clearDomAttribute(
          item,
          "title"
        );
      }
    }

    for (const id of [
      "task-repair",
      "task-migrate",
      "task-create",
      "task-smt"
    ]) {
      const node = $(id);

      if (!node) continue;

      node.disabled = companion;

      if (companion) {
        node.title =
          "嘉立创伴侣只读模式已禁用此操作";
      } else {
        clearDomAttribute(
          node,
          "title"
        );
      }
    }

    $("active-project").disabled =
      busy ||
      !state.projects.length ||
      companion;

    $("project-path").disabled =
      companion;

    $("migration-fields").disabled =
      busy ||
      !project() ||
      companion;

    $("create-fields").disabled =
      busy ||
      companion;

    $("smt-fields").disabled =
      busy ||
      companion;

    const smtProjectRequired =
      $("smt-mode").value !== "pack";

    $("smt-submit").disabled =
      !sessionValid ||
      busy ||
      companion ||
      (smtProjectRequired && !project());

    $("models-clear").disabled =
      busy ||
      companion;

    for (const box of all(
      ".operation input[type=checkbox]"
    )) {
      box.disabled =
        busy ||
        companion ||
        box.dataset.permanentDisabled === "1";
    }

    for (const control of all(
      "[data-selection-control]"
    )) {
      control.disabled =
        busy ||
        companion;
    }

    for (const controls of modelPanels.values()) {
      controls.provider.disabled =
        busy || companion;

      controls.endpoint.disabled =
        busy || companion;

      controls.model.disabled =
        busy || companion;

      controls.key.disabled =
        busy || companion;

      controls.loopback.disabled =
        busy || companion;

      controls.save.disabled =
        busy || companion;

      controls.test.disabled =
        busy || companion;

      controls.clear.disabled =
        busy || companion;
    }

    $("queue-indicator").classList.toggle(
      "busy",
      busy
    );

    $("queue-text").textContent = busy
      ? "任务执行中"
      : "任务空闲";

    $("main").setAttribute(
      "aria-busy",
      String(busy)
    );
  }

  function loading(active, message = "") {
    localBusy = active;

    $("progress").hidden = !active;

    $("progress-text").textContent = message;

    syncControls();
  }

  async function exclusive(message, fn) {
    if (localBusy || state.busy) {
      throw new Error("STUDIO_TASK_BUSY");
    }

    notice("");

    loading(true, message);

    try {
      return await fn();
    } finally {
      loading(false);
    }
  }

  function clearPasswordInputs() {
    for (const node of all('input[type="password"]')) {
      node.value = "";
    }
  }

  function go(page) {
    if (!Object.hasOwn(PAGES, page)) {
      return;
    }

    if (
      isCompanionSession() &&
      COMPANION_FORBIDDEN_PAGES.has(page)
    ) {
      notice(
        "嘉立创伴侣只读模式已禁用修复、迁移、建板和 SMT 审查。",
        "warn"
      );

      return;
    }

    if (currentPage === "system" && page !== "system") {
      clearPasswordInputs();
    }

    currentPage = page;

    for (const view of all("[data-view]")) {
      view.hidden = view.dataset.view !== page;
    }

    for (const item of all("#navigation [data-go]")) {
      if (item.dataset.go === page) {
        item.setAttribute("aria-current", "page");
      } else {
        item.removeAttribute("aria-current");
      }
    }

    const [kicker, title, subtitle] = PAGES[page];

    $("page-kicker").textContent = kicker;

    $("page-title").textContent = title;

    $("page-description").textContent = subtitle;

    document.title = title + " · VeriBoard Studio";

    notice("");

    syncControls();

    if (page === "audit") {
      invoke(findLocalAudit);
    }

    $("main").focus({ preventScroll: true });

    window.scrollTo({
      top: 0,

      behavior: "instant"
    });
  }

  function selectProject(
    id,
    internal = false
  ) {
    if (
      !internal &&
      isCompanionSession() &&
      id !== companionState()?.projectId
    ) {
      notice(
        "嘉立创伴侣会话只能查看当前绑定工程。",
        "warn"
      );

      return;
    }

    if (id === activeId) {
      renderProjects();

      return;
    }

    activeId = id;

    migrationVersion++;

    smtVersion++;

    $("smt-result").replaceChildren();

    $("smt-dnp").value = "";

    $("smt-manufacturing-path").value = "";

    for (const name of [
      "audit-result",
      "audit-external",
      "repair-result",
      "migrate-result"
    ]) {
      $(name).replaceChildren();
    }

    $("migration-form").reset();

    renderProjects();

    if (currentPage === "audit") {
      invoke(findLocalAudit);
    }

    syncControls();
  }

  function renderProjects() {
    const companion = companionState();

    if (
      companion?.projectId &&
      state.projects.some(
        item =>
          item.projectId ===
          companion.projectId
      )
    ) {
      activeId = companion.projectId;
    }

    const select = $("active-project");

    select.replaceChildren();

    if (!state.projects.length) {
      select.append(new Option(
        "尚未登记工程",
        ""
      ));
    }

    for (const p of state.projects) {
      select.append(
        new Option(
          (p.sample ? "[示例] " : "") + p.name,

          p.projectId
        )
      );
    }

    select.value = activeId;

    const active = project();

    $("active-project-info").textContent = active
      ? `${active.fileCount} 文件 · ${active.totalBytes} B`
      : "请选择本地工程或示例副本";

    $("envelope-tree").value =
      active?.treeSha256 ?? "";

    $("project-count").textContent =
      `本次会话已登记 ${state.projects.length} 个工程`;

    const area = $("project-list");

    area.replaceChildren();

    if (!state.projects.length) {
      area.append(
        el(
          "div",
          "尚未登记工程。粘贴本机工程路径，或克隆一个示例副本。",
          "empty"
        )
      );
    }

    for (const p of state.projects) {
      const selected = p.projectId === activeId;

      const item = group(
        "project-item" + (selected ? " active" : "")
      );

      item.dataset.projectId = p.projectId;

      const labels = group(
        "badges",

        p.sample
          ? badge("示例副本", "info")
          : badge("本地工程", "neutral"),

        selected
          ? badge("当前工程", "good")
          : null
      );

      const activate = button(
        selected ? "当前激活" : "设为当前工程",

        "activate-" + p.projectId,

        () => selectProject(p.projectId),

        "compact",

        true
      );

      activate.dataset.blocked =
        isCompanionSession()
          ? "1"
          : selected
            ? "1"
            : "0";

      const remove = button(
        "解除登记",

        "unregister-" + p.projectId,

        () => exclusive(
          "正在解除工程登记…",

          async () => {
            await api(
              "/api/projects/" + p.projectId,

              "DELETE",

              {}
            );

            await refresh();

            notice(
              "已解除登记，磁盘原工程及所有副本均已保留。",
              "good"
            );
          }
        ),

        "danger compact",

        true
      );

      remove.dataset.blocked =
        isCompanionSession()
          ? "1"
          : "0";

      item.append(
        group(
          "project-head",

          el("h3", p.name),

          labels
        ),

        el(
          "p",
          isCompanionSession()
            ? "源路径由伴侣启动器绑定，前端不重新选择。"
            : p.manifestPath,
          "mono"
        ),

        hashLine("Tree SHA-256", p.treeSha256),

        group(
          "row-between",

          el(
            "p",
            `${p.fileCount} 个文件 · ${p.totalBytes} B`,
            "help"
          ),

          group("actions", activate, remove)
        )
      );

      area.append(item);
    }

    for (const context of all(".project-context")) {
      context.replaceChildren();

      if (active) {
        context.append(
          el("strong", active.name),

          el(
            "p",
            isCompanionSession()
              ? "源路径由伴侣启动器绑定，前端不重新选择。"
              : active.manifestPath,
            "mono"
          )
        );
      } else {
        context.append(
          el("p", "请先登记并激活一个工程。"),

          button(
            "前往工程中心",

            "",

            () => go("home"),

            "link-button"
          )
        );
      }
    }

    renderAuditSource();

    syncControls();
  }

  async function registerPath(path, destination = "home") {
    if (isCompanionSession()) {
      throw new Error(
        "STUDIO_COMPANION_READ_ONLY"
      );
    }

    return exclusive(
      "正在校验工程目录与文件身份…",

      async () => {
        const registered = await api(
          "/api/projects",

          "POST",

          { path }
        );

        await refresh(registered.projectId);

        $("project-path").value = "";

        go(destination);

        notice(
          "工程已登记并激活：" + registered.name,

          "good"
        );
      }
    );
  }

  async function sample(name) {
    if (isCompanionSession()) {
      throw new Error(
        "STUDIO_COMPANION_READ_ONLY"
      );
    }

    return exclusive(
      "正在克隆独立示例工程…",

      async () => {
        const p = await api(
          "/api/projects/sample",

          "POST",

          { sample: name }
        );

        await refresh(p.projectId);

        notice(
          "示例副本已激活。可开始本地体检或供应链预演。",
          "good"
        );
      }
    );
  }

  function renderDoctor() {
    const d = state.doctor;

    const readiness =
      d?.engineReadiness ?? "UNAVAILABLE";

    const labels = {
      CONNECTED: "EDA 已连接",
      COLD_STANDBY: "EDA 冷待机",
      BLOCKED: "EDA 环境受阻",
      UNAVAILABLE: d ? "EDA 不可用" : "引擎待探测"
    };

    $("engine-status").textContent =
      labels[readiness] || "引擎状态未知";

    $("engine-status").className =
      "badge " + (
        d ? tone(readiness) : "neutral"
      );

    $("engine-note").hidden =
      !d || readiness === "CONNECTED";

    $("engine-note").className =
      "notice " + (
        readiness === "COLD_STANDBY"
          ? "info"
          : "warn"
      );

    $("engine-note").textContent =
      d?.message || "";

    const target = $("doctor-result");

    target.replaceChildren();

    if (!d) {
      target.append(
        el("p", "尚未完成环境诊断。")
      );

      return;
    }

    target.append(
      group(
        "metrics",

        metric(
          "后台桥接",

          d.bridgeConnected === true
            ? "已连接"
            : d.bridgeConnected === false
              ? "未连接"
              : "未测量"
        ),

        metric("运行模式", d.runMode),

        metric("用户 GUI 会话", d.userGuiSessions),

        metric("CLI 无头会话", d.cliHeadlessSessions),

        metric("未知归属", d.unknownOriginSessions),

        metric("Node.js", d.nodeVersion)
      ),

      hashLine("编辑器版本", d.editorVersion),

      el("p", d.message || "", "help")
    );
  }

  function retireUnavailableConfirmations() {
    for (const prefix of [
      "repair",

      "migrate"
    ]) {
      const target = $(prefix + "-result");

      const confirm = $(
        prefix + "-confirm"
      );

      const reprice = $(
        prefix + "-reprice"
      );

      if (!confirm && !reprice) {
        continue;
      }

      const header = target.querySelector(
        "[data-job-id]"
      );

      const sourceJobId =
        header?.dataset.jobId;

      const expected = prefix === "repair"
        ? "REPAIR"
        : "MIGRATE";

      const active = project();

      const available = state.jobs.some(
        job =>
          job.jobId === sourceJobId &&

          job.projectId === active?.projectId &&

          job.originalTreeSha256 ===
            active?.treeSha256 &&

          job.state === "COMPLETED" &&

          job.status === "DRY_RUN" &&

          job.evidenceScope !==
            DIAGNOSTIC_SCOPE &&

          job.confirmation === expected
      );

      if (!available) {
        target.replaceChildren(
          explain(
            "原预演的确认资格已经失效，请重新生成预演。",

            "warn"
          )
        );
      }
    }
  }

  async function refresh(preferredId) {
    const version = ++stateVersion;

    const latest = await api("/api/state");

    if (version !== stateVersion) {
      return;
    }

    const previousRevision =
      state.models?.revision;

    const previousTree =
      project()?.treeSha256;

    state = latest;

    const latestSnapshotState =
      latest.companion?.snapshotState;

    const knownSnapshotState = [
      "CONFIRMED",
      "CHANGED",
      "IDENTITY_CHANGED",
      "UNAVAILABLE"
    ];

    if (
      !isCompanionSession() ||
      knownSnapshotState.includes(
        latestSnapshotState
      )
    ) {
      companionAlertCode = "";
    }

    renderCompanion();

    const companion =
      companionState();

    const desired =
      companion?.projectId ||
      preferredId ||
      activeId;

    const next = state.projects.some(
      p => p.projectId === desired
    )
      ? desired
      : state.projects[0]?.projectId || "";

    if (
      next !== activeId ||
      (
        previousTree &&
        state.projects.find(
          p => p.projectId === next
        )?.treeSha256 !== previousTree
      )
    ) {
      activeId = "__refresh__";

      selectProject(next, true);
    }

    if (
      previousRevision !== undefined &&
      previousRevision !== latest.models.revision
    ) {
      revokeModelPreviews();
    }

    renderProjects();

    renderDoctor();

    renderModels();

    renderJobs();

    retireUnavailableConfirmations();

    syncControls();

    if (
      currentPage === "audit" &&
      project() &&
      !localBusy
    ) {
      invoke(findLocalAudit);
    }
  }

  async function runTask(
    body,
    render,
    previousId,
    action = "confirm"
  ) {
    return exclusive(
      "正在提交工程任务…",

      async () => {
        const path = previousId
          ? `/api/jobs/${previousId}/${action}`
          : "/api/jobs";

        let job;

        try {
          const requestBody =
            typeof body === "function"
              ? await body()
              : body;

          assertCompanionRequest(
            path,
            "POST",
            requestBody
          );

          job = await api(
            path,

            "POST",

            requestBody
          );

          const started = Date.now();

          while (job.state === "RUNNING") {
            const seconds = Math.floor(
              (Date.now() - started) / 1000
            );

            $("progress-text").textContent =
              `${COMMANDS[job.command] || job.command}执行中 · ` +
              `${seconds} 秒 · 请勿关闭本地服务`;

            $("progress").dataset.jobId = job.jobId;

            await new Promise(resolve =>
              setTimeout(resolve, 550)
            );

            job = await api(
              "/api/jobs/" + job.jobId
            );
          }
        } finally {
          delete $("progress").dataset.jobId;

          await refresh();
        }

        if (job.state === "FAILED") {
          throw new Error(
            job.error || "STUDIO_TASK_FAILED"
          );
        }

        if (
          job.projectId &&
          job.projectId !== activeId
        ) {
          notice(
            "任务已完成，结果属于其他工程，请在最近任务中查看。",
            "warn"
          );

          return job;
        }

        render(job);

        syncControls();

        return job;
      }
    );
  }

  function diagnose() {
    return runTask(
      { command: "doctor" },

      job => {
        state.doctor = job.result;

        renderDoctor();

        notice(
          job.result.message ||
            display(job.result.engineReadiness),

          tone(job.result.status)
        );
      }
    );
  }

  function renderRecoveryCard(result) {
    const recovery = result.workspaceRecovery;

    const status = result.status;

    const recoveryOutcome =
      recovery?.outcome;

    const visible =
      [
        "ROLLED_BACK",
        "ROLLBACK_FAILED",
        "SESSION_UNCONFIRMED",
        "ORIGINAL_CHANGED"
      ].includes(status) ||

      (
        Boolean(recovery) &&
        typeof recoveryOutcome === "string" &&
        recoveryOutcome !== "NONE"
      );

    if (!visible) {
      return null;
    }

    const outcome =
      recovery?.outcome ||
      status ||
      "EXECUTION_FAILED";

    const severe =
      [
        "ROLLBACK_FAILED",
        "SESSION_UNCONFIRMED",
        "ORIGINAL_CHANGED",
        "RESULT_RETRACTION_FAILED"
      ].includes(outcome);

    const card = panel(
      "故障恢复与隔离现场",
      "恢复账本由服务端生成。当前卡片不允许继续写入用户原工程。"
    );

    card.classList.add("recovery-card");

    card.classList.toggle(
      "recovery-card-bad",
      severe
    );

    card.classList.toggle(
      "recovery-card-good",
      outcome === "ROLLED_BACK" ||
        outcome ===
          "SNAPSHOT_RESTORED"
    );

    card.dataset.recoveryOutcome =
      outcome;

    card.append(
      group(
        "badges",

        badge(
          outcome,
          severe ? "bad" : "good"
        ),

        result.workspaceState
          ? badge(
              "工作区 · " +
                result.workspaceState,
              result.workspaceState ===
                "QUARANTINED"
                ? "bad"
                : "info"
            )
          : null,

        result.workspaceRecoveryMethod
          ? badge(
              "恢复方法 · " +
                result.workspaceRecoveryMethod,
              "info"
            )
          : null
      )
    );

    const sessions =
      recovery?.sessions;

    const recoveryResult =
      recovery?.result;

    card.append(
      group(
        "metrics",

        metric(
          "已开启无头会话",
          result.openedHeadlessSessions ??
            sessions?.openedHeadlessSessions ??
            "未测量",
          "info"
        ),

        metric(
          "已确认关闭",
          result.confirmedClosedSessions ??
            sessions?.confirmedClosedSessions ??
            "未测量",
          "info"
        ),

        metric(
          "发布计数",
          result.publicationCount ??
            recoveryResult?.publicationCount ??
            0,
          recoveryResult?.publicationCount > 0
            ? "warn"
            : "good"
        ),

        metric(
          "结果目录",
          recoveryResult?.present === true
            ? "仍存在"
            : "不存在",
          recoveryResult?.present === true
            ? "bad"
            : "good"
        )
      )
    );

    const renameRows =
      Array.isArray(recovery?.rename)
        ? recovery.rename.map(item => [
            item.operation,
            item.profile,
            item.attempts,
            item.totalWaitMs === null ||
            item.totalWaitMs === undefined
              ? "未测量"
              : `${item.totalWaitMs} ms`,
            item.finalErrorCode ||
              (item.succeeded
                ? "PASS"
                : "FAILED"),
            item.succeeded
              ? badge("PASS", "good")
              : badge("FAILED", "bad")
          ])
        : [];

    if (renameRows.length) {
      card.append(
        el("h3", "目录改名恢复记录"),

        table(
          [
            "操作",
            "Profile",
            "尝试次数",
            "等待总时长",
            "最终错误码",
            "结果"
          ],
          renameRows
        )
      );
    }

    const pathRows = [];

    const workingPath =
      recovery?.working
        ?.quarantineRelativePath;

    const resultPath =
      recoveryResult
        ?.quarantineRelativePath;

    if (workingPath) {
      pathRows.push([
        "working 隔离目录",
        workingPath
      ]);
    }

    if (resultPath) {
      pathRows.push([
        "result 撤回目录",
        resultPath
      ]);
    }

    if (
      typeof recovery?.safeNextAction ===
        "string" &&
      recovery.safeNextAction !== "NONE"
    ) {
      pathRows.push([
        "安全处置",
        recovery.safeNextAction
      ]);
    }

    if (
      typeof result.failureReportRelativePath ===
        "string"
    ) {
      pathRows.push([
        "失败报告",
        result.failureReportRelativePath
      ]);
    }

    if (pathRows.length) {
      card.append(
        table(
          ["证据项", "工作区相对路径"],
          pathRows
        )
      );
    }

    const guidance = result.operatorGuidance;

    if (guidance) {
      card.append(
        explain(
          guidance.message,
          severe ? "bad" : "info"
        ),

        details(
          "安全处置指引",
          bullets(guidance.steps),
          true
        )
      );
    } else if (
      status === "SESSION_UNCONFIRMED"
    ) {
      card.append(
        explain(
          "会话关闭状态未确认。当前工作区禁止移动和再次写入。" +
            "严禁对用户桌面 GUI 执行 lceda-pro stop。",
          "bad"
        )
      );
    }

    return card;
  }

  function jobHeader(job, title) {
    const r = job.result || {};

    const card = panel();

    card.dataset.jobId = job.jobId;

    card.dataset.status = r.status || "UNKNOWN";

    card.append(
      group(
        "result-head",

        el("h2", title),

        group(
          "badges",

          badge(r.status || "UNKNOWN"),

          badge("实物 HOLD", "warn")
        )
      )
    );

    if (
      r.originalChangedBytes !== undefined
    ) {
      if (r.originalChangedBytes === 0) {
        card.append(
          badge("原工程 0 B 已验证", "good")
        );
      } else {
        card.append(
          badge(
            r.originalChangedBytes === null
              ? "原工程变化量未测量或不适用"
              : "原工程发生变化",

            r.originalChangedBytes === null
              ? "neutral"
              : "bad"
          )
        );
      }
    }

    for (const key of [
      "message",
      "error",
      "externalError",
      "migrationProblem"
    ]) {
      if (!r[key]) continue;

      card.append(
        explain(
          ERRORS[r[key]] || display(r[key]),

          key === "message" ? "info" : "bad"
        )
      );
    }

    const recoveryCard =
      renderRecoveryCard(r);

    if (recoveryCard) {
      card.append(recoveryCard);
    }

    if (list(r.reasons).length) {
      card.append(
        bullets(r.reasons)
      );
    }

    if (list(r.feedbackHistory).length) {
      card.append(
        details(
          "确定性门禁反馈",

          bullets(r.feedbackHistory),

          true
        )
      );
    }

    card.append(
      button(
        "查看本次只读证据",

        "",

        () => showJob(job.jobId, true),

        "link-button"
      )
    );

    return card;
  }

  function renderNative(native) {
    const area = group("metrics");

    for (const [key, title] of [
      ["schDrc", "SCH DRC"],
      ["pcbDrc", "PCB DRC"],
      ["ratlines", "飞线 Ratlines"]
    ]) {
      const m = native?.[key];

      const measured =
        m?.state === "MEASURED" &&
        Number.isSafeInteger(m.value) &&
        m.value >= 0;

      const label = measured
        ? String(m.value)
        : m?.state === "FAILED"
          ? "采集失败"
          : "未测量";

      const color = measured
        ? m.value === 0 ? "good" : "bad"
        : m?.state === "FAILED"
          ? "bad"
          : "warn";

      const node = metric(
        title,

        label,

        color,

        measured
          ? "MEASURED"
          : m?.reason || "UNMEASURED"
      );

      node.dataset.measurement = key;

      node.dataset.state = measured
        ? "MEASURED"
        : m?.state === "FAILED"
          ? "FAILED"
          : "UNMEASURED";

      area.append(node);
    }

    return area;
  }

  function numeric(value, digits = 4) {
    return typeof value === "number" &&
      Number.isFinite(value)
      ? String(Number(value.toFixed(digits)))
      : "未测量";
  }

  function renderWidths(rows) {
    return table(
      [
        "网络",
        "最窄实测 / mil",
        "硬下限 / mil",
        "逐段证据"
      ],

      list(rows).map(r => [
        r.net,

        numeric(r.observedMinimumMil),

        numeric(r.minimumMil),

        jsonDetail("查看原始记录", r)
      ]),

      "未返回电源线宽违规记录。"
    );
  }

  function renderDecoupling(rows) {
    return table(
      [
        "配对",
        "XYZ 距离 / mm",
        "限制 / mm",
        "判定",
        "证据"
      ],

      list(rows).map((r, i) => {
        const measured =
          r.measured === true &&
          Number.isFinite(r.distanceMm) &&
          r.distanceMm >= 0;

        return [
          r.capDesignator && r.icDesignator
            ? `${r.capDesignator} ↔ ${r.icDesignator}`
            : `配对 ${i + 1}`,

          measured
            ? numeric(r.distanceMm, 6)
            : "未测量",

          numeric(r.limitMm),

          measured && typeof r.passed === "boolean"
            ? badge(
                r.passed ? "PASS" : "BLOCKED"
              )
            : badge("UNMEASURED"),

          jsonDetail("配对详情", r)
        ];
      }),

      "未返回三维去耦测量证据。"
    );
  }

  function renderFindings(rows) {
    return table(
      [
        "严重度",
        "规则",
        "问题",
        "完整证据"
      ],

      list(rows).map(v => [
        badge(
          v.severity,

          ["P0", "P1"].includes(v.severity)
            ? "bad"
            : "warn"
        ),

        v.rule,

        v.title,

        jsonDetail("规则证据", v)
      ]),

      "已执行范围内未返回 VEMRE 违规记录。"
    );
  }

  const DIAGNOSTIC_SCOPE =
    "ISOLATED_DIAGNOSTIC_READ";

  const READ_CLASS_LABELS = {
    INVALID_MANIFEST: "工程清单无效",

    MALFORMED_STREAM: "主文档流结构损坏",

    MISSING_STREAMS: "主文档流缺失",

    DOCUMENT_IDENTITY_CONFLICT:
      "文档身份不一致",

    FORMAT_UNMEASURED:
      "格式证据不完整",

    FORMAT_REJECTED:
      "格式不满足读取条件",

    SCHEMA_ONLY:
      "历史格式兼容读取",

    DANGLING_DIAGNOSTIC:
      "悬空引用诊断读取",

    STRICT:
      "严格格式读取"
  };

  const SCRATCH_LABELS = {
    IDENTICAL:
      "读取副本字节一致",

    MANIFEST_WHITESPACE_ONLY:
      "仅清单 JSON 空白变化",

    ECFG_DOCHEAD_TICKET_BACKFILL:
      "仅 ECFG 文档头票据回填",

    FORBIDDEN_CHANGE:
      "存在未获认可的副本变化"
  };

  const DENIAL_LABELS = {
    SUPPORT_DOMAIN:
      "工程支持域",

    LOAD_ENVELOPE:
      "电气负载包络",

    PLAN_BINDING:
      "计划指纹",

    OPERATION_SELECTION:
      "操作选择",

    SUPPLY_FEASIBILITY:
      "供应可行性"
  };

  function diagnosticResult(value) {
    return value?.evidenceScope ===
      DIAGNOSTIC_SCOPE;
  }

  function nonnegative(value) {
    return (
      Number.isSafeInteger(value) &&
      value >= 0
    );
  }

  function observedCount(value) {
    return nonnegative(value)
      ? String(value)
      : "未测量";
  }

  function diagnosticMetric(
    title,

    value,

    id,

    note
  ) {
    const node = metric(
      title,

      observedCount(value),

      nonnegative(value)
        ? "info"
        : "warn",

      note
    );

    if (id) node.id = id;

    node.dataset.state =
      nonnegative(value)
        ? "MEASURED"
        : "UNMEASURED";

    return node;
  }

  function documentMetric(
    value,

    name,

    uuid
  ) {
    const measured =
      value?.state === "MEASURED" &&
      nonnegative(value.value);

    const state = measured
      ? "MEASURED"

      : value?.state === "FAILED"
        ? "FAILED"

        : "UNMEASURED";

    const node = el(
      "span",

      measured
        ? String(value.value)

        : state === "FAILED"
          ? "采集失败"
          : "未测量",

      "document-value " + (
        measured
          ? value.value === 0
            ? "good"
            : "bad"

          : state === "FAILED"
            ? "bad"
            : "warn"
      )
    );

    node.dataset.documentMetric = name;

    node.dataset.documentId =
      uuid || "";

    node.dataset.state = state;

    if (measured) {
      node.dataset.value =
        String(value.value);
    }

    node.title = measured
      ? "MEASURED"

      : value?.reason || state;

    return node;
  }

  function diagnosticId(value) {
    return el(
      "code",

      value || "未确认",

      "document-id"
    );
  }

  function renderStructuralDiagnosis(
    r,

    prefix
  ) {
    const d = r.structuralDiagnostic;

    if (!d) return null;

    const card = labeled(
      panel(
        "工程结构诊断",

        "结构检查在启动无头编辑器之前结束。"
      ),

      prefix + "-structural-diagnostic"
    );

    card.classList.add("diagnostic-panel");

    card.dataset.diagnosticCode =
      d.code || "UNKNOWN";

    card.append(
      labeled(
        badge(
          d.code || "PROJECT_STRUCTURE_INVALID",

          "bad"
        ),

        prefix + "-diagnostic-code"
      )
    );

    if (d.relativePath) {
      card.append(
        labeled(
          hashLine(
            "工程内相对文件",

            d.relativePath
          ),

          prefix + "-diagnostic-path"
        )
      );
    }

    const values = group(
      "diagnostic-summary"
    );

    if (nonnegative(d.line)) {
      values.append(
        diagnosticMetric(
          "故障行号",

          d.line,

          prefix + "-diagnostic-line"
        )
      );
    }

    if (nonnegative(d.bytes)) {
      values.append(
        diagnosticMetric(
          "故障记录长度 / B",

          d.bytes,

          prefix + "-diagnostic-bytes"
        )
      );
    }

    if (nonnegative(d.missingCount)) {
      values.append(
        diagnosticMetric(
          "缺失主文档",

          d.missingCount,

          prefix + "-missing-documents"
        )
      );
    }

    if (values.childElementCount) {
      card.append(values);
    }

    if (d.lineSha256) {
      card.append(
        labeled(
          hashLine(
            "故障记录 SHA-256",

            d.lineSha256
          ),

          prefix + "-diagnostic-line-hash"
        )
      );
    }

    card.append(
      explain(
        "未尝试修复输入文件，未创建缺失文档，未执行原生 DRC。",

        "warn"
      )
    );

    return card;
  }

  function renderPageCoverage(
    r,

    prefix
  ) {
    const m = r.measurement;

    if (!m) return null;

    const card = labeled(
      panel(
        "原理图与元件清点范围",

        "原理图 DRC 按原理图文档执行，元件清点按图页执行。"
      ),

      prefix + "-page-coverage"
    );

    card.classList.add("diagnostic-panel");

    const complete =
      m.measurementsCompleteForProbeScope === true;

    const sampled =
      m.sampledProject === true;

    card.dataset.sampled =
      sampled ? "true" : "false";

    card.dataset.complete =
      complete ? "true" : "false";

    card.append(
      group(
        "diagnostic-summary",

        diagnosticMetric(
          "声明图页",

          m.declaredPageCount,

          prefix + "-declared-pages"
        ),

        diagnosticMetric(
          "活动图页",

          m.activePageCount,

          prefix + "-active-pages"
        ),

        diagnosticMetric(
          complete
            ? "已清点图页"
            : "计划清点图页",

          m.sampledPageCount,

          prefix + "-sampled-pages"
        ),

        diagnosticMetric(
          "未抽取活动图页",

          m.omittedActivePageCount,

          prefix + "-omitted-pages"
        ),

        diagnosticMetric(
          "已证明删除的图页",

          r.documentCoverage?.tombstoneCount,

          prefix + "-tombstone-pages"
        ),

        diagnosticMetric(
          "抽样页元件记录",

          r.observed?.sampledSchComponentCount,

          prefix + "-sampled-components",

          "跨页记录合计，未按物理器件去重"
        )
      )
    );

    if (sampled) {
      const warning = labeled(
        el(
          "div",

          `元件清点采用确定性抽样。` +

          `活动图页 ${observedCount(m.activePageCount)}，` +

          `抽取 ${observedCount(m.sampledPageCount)}，` +

          `未抽取 ${observedCount(m.omittedActivePageCount)}。` +

          "超过 8 页的原理图按 UUID 顺序选择首、下中位、末页。" +

          "未抽页的元件清单与物理绑定未获得证明。",

          "scope-warning"
        ),

        prefix + "-sampling-warning"
      );

      card.append(warning);
    }

    if (!complete) {
      card.append(
        explain(
          "部分计划证据未收集完整，不能据此推断所有计划图页均已完成清点。",

          "warn"
        )
      );
    }

    const orphan = list(
      r.documentCoverage?.orphanBoardUuids
    );

    if (orphan.length) {
      card.append(
        labeled(
          explain(
            `清单包含 ${orphan.length} 个未被文档引用的空板。` +

            "已保留清单声明，原生板级身份仅完成数量对账。",

            "warn"
          ),

          prefix + "-orphan-board-warning"
        ),

        details(
          "未引用板 UUID",

          bullets(orphan)
        )
      );
    }

    const documentGroups = list(
      r.perDocument?.sch
    );

    for (const item of documentGroups) {
      card.append(
        details(
          "原理图 " +
            (item.schematicUuid || item.uuid) +
            " · 抽样清单",

          group(
            "stack",

            el("h3", "抽取图页"),

            bullets(
              item.sampled,

              "未取得抽样清单"
            ),

            el("h3", "未抽取活动图页"),

            bullets(
              item.omitted,

              complete
                ? "无未抽取活动图页"
                : "未取得完整清单"
            ),

            el("h3", "已删除图页"),

            bullets(
              item.tombstonePageUuids,

              complete
                ? "无已证明删除的图页"
                : "未取得完整清单"
            )
          )
        )
      );
    }

    return card;
  }

  function renderDocumentNative(
    r,

    prefix
  ) {
    const card = labeled(
      panel(
        "逐文档原生检查",

        "逐项保留测量状态。缺少 PCB 时不生成模拟板或零飞线结果。"
      ),

      prefix + "-document-native"
    );

    card.classList.add("diagnostic-panel");

    const sch = list(
      r.perDocument?.sch
    );

    const pcb = list(
      r.perDocument?.pcb
    );

    const checks = list(
      r.observed?.schematicChecks
    );

    card.append(
      labeled(
        renderNative(r.native),

        prefix + "-native"
      )
    );

    if (r.structuralDiagnostic) {
      card.append(
        explain(
          "输入结构检查未通过，本次没有启动原生文档检查。",

          "warn"
        )
      );

      return card;
    }

    card.append(
      group(
        "badges",

        badge(
          r.native?.schWarningsIncluded === true
            ? "已包含 SCH 警告"
            : "SCH 警告未确认",

          r.native?.schWarningsIncluded === true
            ? "info"
            : "warn"
        ),

        badge(
          "只读观测 · 未签发整板通过结论",

          "warn"
        )
      )
    );

    if (sch.length) {
      card.append(
        el("h3", "原理图 DRC"),

        labeled(
          table(
            [
              "原理图 UUID",

              "DRC 总数",

              "Fatal",

              "Error",

              "Warn",

              "Unknown"
            ],

            sch.map(item => {
              const uuid =
                item.schematicUuid || item.uuid;

              const check = checks.find(
                x => x.schematicUuid === uuid
              );

              return [
                diagnosticId(uuid),

                documentMetric(
                  item.drc,

                  "schDrc",

                  uuid
                ),

                observedCount(check?.fatalError),

                observedCount(check?.errorCount),

                observedCount(check?.warn),

                observedCount(check?.unknown)
              ];
            })
          ),

          prefix + "-schematic-table"
        )
      );
    } else {
      card.append(
        explain(
          "未取得可展示的原理图 DRC 文档证据。",

          "warn"
        )
      );
    }

    if (pcb.length) {
      const inventory = list(
        r.observed?.pcbDocuments
      );

      card.append(
        el("h3", "PCB DRC 与飞线"),

        labeled(
          table(
            [
              "PCB UUID",

              "板级归属",

              "PCB DRC",

              "Ratlines",

              "铜层数",

              "观测范围"
            ],

            pcb.map(item => {
              const physical = inventory.find(
                x => x.uuid === item.uuid
              );

              return [
                diagnosticId(item.uuid),

                physical?.detached === true
                  ? badge("游离 PCB", "warn")

                  : item.boardUuid
                    ? diagnosticId(item.boardUuid)
                    : "未确认",

                documentMetric(
                  item.drc,

                  "pcbDrc",

                  item.uuid
                ),

                documentMetric(
                  item.ratlines,

                  "ratlines",

                  item.uuid
                ),

                observedCount(
                  physical?.copperLayers
                ),

                physical?.singleObservationOnly === true
                  ? "单次原生观测"
                  : "未确认"
              ];
            })
          ),

          prefix + "-pcb-table"
        )
      );
    } else {
      const missing =
        r.observed?.pcbCount === 0 &&

        r.native?.pcbDrc?.reason ===
          "PCB_DOCUMENT_MISSING";

      card.append(
        labeled(
          explain(
            missing

              ? "工程没有 PCB 文档。PCB DRC 与飞线均为 UNMEASURED。"

              : "未取得可展示的 PCB 原生文档证据。",

            "warn"
          ),

          prefix + "-pcb-unmeasured"
        )
      );
    }

    return card;
  }

  function renderDiagnosticPhysical(
    r,

    prefix
  ) {
    const pcbs = list(
      r.observed?.pcbDocuments
    );

    if (!pcbs.length) return null;

    const card = labeled(
      panel(
        "PCB 物理清单与铜层证据",

        "立创料号匹配仅核对字符串，未完成引脚、焊盘及器件模型绑定。"
      ),

      prefix + "-physical-inventory"
    );

    card.classList.add("diagnostic-panel");

    card.append(
      labeled(
        table(
          [
            "PCB UUID",

            "元件",

            "SKU 匹配",

            "铜走线",

            "过孔",

            "铜层"
          ],

          pcbs.map(p => [
            diagnosticId(p.uuid),

            observedCount(p.componentCount),

            observedCount(p.catalogSkuMatchCount),

            observedCount(p.traceCount),

            observedCount(p.viaCount),

            observedCount(p.copperLayers)
          ])
        ),

        prefix + "-physical-table"
      )
    );

    card.append(
      el("h3", "未纳入完整铜模型的图元"),

      labeled(
        table(
          [
            "PCB UUID",

            "Pour",

            "Arc",

            "Fill",

            "Region",

            "Polyline"
          ],

          pcbs.map(p => [
            diagnosticId(p.uuid),

            observedCount(
              p.unsupportedCopper?.Pour
            ),

            observedCount(
              p.unsupportedCopper?.Arc
            ),

            observedCount(
              p.unsupportedCopper?.Fill
            ),

            observedCount(
              p.unsupportedCopper?.Region
            ),

            observedCount(
              p.unsupportedCopper?.Polyline
            )
          ])
        ),

        prefix + "-copper-table"
      )
    );

    const area = group(
      "physical-summary"
    );

    for (const pcb of pcbs) {
      const stackup = pcb.stackup;

      if (!stackup) {
        area.append(
          explain(
            `PCB ${pcb.uuid} 未取得可用叠层。`,

            "warn"
          )
        );

        continue;
      }

      const content = group("stack");

      const tied =
        stackup.orderBasis ===
          "NATIVE_ARRAY_DIELECTRIC_COPPER_TIE";

      const positions = Object.entries(
        stackup.conductorZMil || {}
      ).filter(
        ([, z]) =>
          typeof z === "number" &&
          Number.isFinite(z) &&
          z >= 0
      ).sort(
        (a, b) => a[1] - b[1]
      );

      content.append(
        group(
          "badges",

          badge(
            stackup.valid === true
              ? "叠层观测成立"
              : "叠层未证明",

            stackup.valid === true
              ? "info"
              : "warn"
          ),

          badge(
            "未获制造叠层认证",

            "warn"
          )
        ),

        el(
          "p",

          "排序依据 " +
            (stackup.orderBasis || "未确认"),

          "evidence-note"
        )
      );

      if (tied) {
        content.append(
          explain(
            "原生 zIndex 存在介质与内铜并列。" +

            "按原始物理数组顺序积分，保留连续介质子层。" +

            "并列索引 " +

            list(stackup.tiedZIndices).join("、"),

            "warn"
          )
        );
      }

      if (
        stackup.valid === true &&

        positions.length > 0 &&

        positions.length ===
          stackup.copperLayers
      ) {
        content.append(
          table(
            [
              "物理次序",

              "铜层 ID",

              "铜中心 Z / mil"
            ],

            positions.map(
              ([id, z], index) => [
                index + 1,

                id,

                numeric(z, 9)
              ]
            )
          )
        );
      } else {
        content.append(
          explain(
            "铜中心坐标证据不完整。",

            "warn"
          )
        );
      }

      area.append(
        details(
          "PCB " + pcb.uuid + " · 原生叠层",

          content,

          tied || pcbs.length === 1
        )
      );
    }

    card.append(area);

    return card;
  }

  function renderReadCopy(
    r,

    prefix
  ) {
    const scratch = r.scratch;

    const card = labeled(
      panel(
        "读取副本与执行边界"
      ),

      prefix + "-read-copy"
    );

    card.classList.add("diagnostic-panel");

    const sessionText =
      nonnegative(r.openedHeadlessSessions) &&

      nonnegative(r.confirmedClosedSessions)

        ? `${r.confirmedClosedSessions} / ` +
          `${r.openedHeadlessSessions}`

        : "未确认";

    const noSession =
      r.openedHeadlessSessions === 0 &&

      r.confirmedClosedSessions === 0;

    card.append(
      group(
        "diagnostic-summary",

        labeled(
          metric(
            "无头会话 · 已关闭 / 开启",

            sessionText,

            noSession ? "neutral" : "info"
          ),

          prefix + "-session-count"
        ),

        diagnosticMetric(
          "原工程变化 / B",

          r.originalChangedBytes,

          prefix + "-original-bytes"
        ),

        diagnosticMetric(
          "外部模型调用",

          r.externalModelCalls,

          prefix + "-external-calls"
        ),

        diagnosticMetric(
          "发布工程数",

          r.publicationCount,

          prefix + "-publication-count"
        )
      )
    );

    if (scratch) {
      const disposition =
        scratch.disposition || "UNKNOWN";

      const node = labeled(
        group(
          "stack",

          badge(
            disposition,

            disposition === "IDENTICAL"
              ? "info"
              : "warn"
          ),

          el(
            "p",

            SCRATCH_LABELS[disposition] ||
              "读取副本变化未获确认。",

            "evidence-note"
          )
        ),

        prefix + "-scratch-disposition"
      );

      node.dataset.disposition =
        disposition;

      card.append(node);

      if (scratch.ecfgBackfill) {
        const b = scratch.ecfgBackfill;

        card.append(
          details(
            "ECFG 票据回填证明",

            group(
              "stack",

              hashLine(
                "工程内相对文件",

                b.path
              ),

              table(
                ["检查项", "结果"],

                [
                  [
                    "原理图 UUID",

                    diagnosticId(
                      b.schematicUuid
                    )
                  ],

                  [
                    "回填票据",

                    observedCount(b.ticket)
                  ],

                  [
                    "原文件 / B",

                    observedCount(b.beforeBytes)
                  ],

                  [
                    "读取后 / B",

                    observedCount(b.afterBytes)
                  ],

                  [
                    "插入字节数",

                    observedCount(b.insertedBytes)
                  ],

                  [
                    "其余字节一致",

                    display(
                      b.remainingBytesIdentical
                    )
                  ]
                ]
              ),

              hashLine(
                "回填前文件 SHA-256",

                b.beforeSha256
              ),

              hashLine(
                "回填后文件 SHA-256",

                b.afterSha256
              )
            )
          )
        );
      }

      card.append(
        details(
          "读取副本树摘要",

          group(
            "stack",

            hashLine(
              "读取前 Tree SHA-256",

              scratch.beforeSha256
            ),

            hashLine(
              "读取后 Tree SHA-256",

              scratch.afterSha256
            )
          )
        )
      );
    } else {
      card.append(
        explain(
          noSession
            ? "本次没有开启无头读取会话。"

            : "没有取得完整的读取副本证据。",

          "info"
        )
      );
    }

    card.append(
      el(
        "div",

        "自动修改未授权，未启动 ECO 写入事务。" +

        "原生检查及目录清点不能证明完整电气连接、" +

        "去耦几何、阻抗、制造可行性或实物上电安全。",

        "diagnostic-boundary"
      )
    );

    return card;
  }

  function renderDiagnostic(
    job,

    prefix
  ) {
    const r = job.result;

    const target = $(prefix + "-result");

    const support = r.support;

    const title = job.command === "audit"
      ? "工程体检结果"

      : job.command === "verify"
        ? "独立验签结果"

        : job.command === "repair"
          ? "修复适用性诊断"

          : "换料适用性诊断";

    const header = jobHeader(
      job,

      title
    );

    header.classList.add("diagnostic-panel");

    header.dataset.evidenceScope =
      DIAGNOSTIC_SCOPE;

    header.dataset.readClass =
      r.readClass || "";

    header.dataset.supportLevel =
      support?.level || "";

    header.append(
      group(
        "diagnostic-summary",

        labeled(
          metric(
            "支持等级",

            support?.level,

            "warn"
          ),

          prefix === "audit"
            ? "support-level"

            : prefix + "-support-level"
        ),

        labeled(
          metric(
            "读取分类",

            r.readClass,

            "info",

            READ_CLASS_LABELS[r.readClass] ||
              "未确认"
          ),

          prefix + "-read-class"
        ),

        labeled(
          metric(
            "自动修改权限",

            "只读",

            "warn"
          ),

          prefix + "-mutation-policy"
        ),

        metric(
          "实物放行",

          "HOLD",

          "warn"
        )
      ),

      explain(
        r.structuralDiagnostic
          ? "输入结构未通过检查。未开启工程读取会话。"

          : r.status === "UNSUPPORTED_DOMAIN"
            ? "当前工程超出自动修改支持域，未签发可执行计划。"

            : r.status === "BLOCKED"
              ? "原生检查存在正数结果，请逐文档核对。"

              : r.status === "PARTIAL_SUPPORT"
                ? "已完成当前只读检查范围，完整物理绑定仍未建立。"

                : "当前读取范围存在未测量项目。",

        "warn"
      )
    );

    if (r.denialStage) {
      const stage = labeled(
        metric(
          "请求停止阶段",

          r.denialStage,

          "warn",

          DENIAL_LABELS[r.denialStage] ||
            "请查看工程证据"
        ),

        prefix + "-denial-stage"
      );

      stage.dataset.denialStage =
        r.denialStage;

      header.append(stage);
    }

    header.append(
      details(
        "自动修改阻断原因",

        bullets(
          support?.blockedReasons,

          "未提供阻断明细"
        ),

        true
      ),

      hashLine(
        "源工程 Tree SHA-256",

        r.originalTreeSha256
      ),

      hashLine(
        "本次诊断 SHA-256",

        r.diagnosticSha256
      )
    );

    const cards = [
      header,

      renderStructuralDiagnosis(
        r,

        prefix
      ),

      renderPageCoverage(
        r,

        prefix
      ),

      renderDocumentNative(
        r,

        prefix
      ),

      renderDiagnosticPhysical(
        r,

        prefix
      ),

      renderReadCopy(
        r,

        prefix
      )
    ];

    const limits = panel(
      "检查覆盖与未验证范围"
    );

    limits.classList.add(
      "diagnostic-panel"
    );

    limits.append(
      explain(
        "本次未执行完整 VEMRE 电气规则、引脚与焊盘物理绑定、" +

        "三维去耦验算或受控整单换料求解。",

        "warn"
      ),

      group(
        "evidence-groups",

        details(
          "已取得的检查证据",

          bullets(
            support?.coveredChecks
          ),

          true
        ),

        details(
          "未覆盖能力与限制",

          bullets([
            ...new Set([
              ...list(
                support?.uncoveredAreas
              ),

              ...list(
                r.limitations
              )
            ])
          ])
        )
      )
    );

    cards.push(limits);

    target.replaceChildren(
      ...cards.filter(Boolean)
    );
  }

  function renderInspection(job) {
    const r = job.result;

    if (diagnosticResult(r)) {
      renderDiagnostic(
        job,

        "audit"
      );

      return;
    }

    const root = $("audit-result");

    const support = r.support;

    const header = jobHeader(
      job,

      job.command === "audit"
        ? "工程体检结果"
        : "独立验签结果"
    );

    root.replaceChildren(header);

    if (support) {
      const coverage = panel(
        "支持域与检查覆盖"
      );

      const level = labeled(
        metric(
          "支持等级",

          support.level,

          support.level === "L4"
            ? "good"
            : "warn"
        ),

        "support-level"
      );

      coverage.append(
        group(
          "metrics",

          level,

          metric(
            "铜层数",

            support.copperLayers
          ),

          metric(
            "自动修改权限",

            support.autoMutationAllowed === true
              ? "允许副本操作"
              : "只读",

            support.autoMutationAllowed === true
              ? "good"
              : "warn"
          ),

          metric(
            "器件数量",

            r.observed?.componentCount
          )
        ),

        group(
          "split",

          details(
            `已覆盖检查 · ${list(support.coveredChecks).length}`,

            bullets(support.coveredChecks),

            true
          ),

          details(
            "未覆盖范围与能力边界",

            bullets([
              ...list(support.uncoveredAreas),

              ...list(r.limitations)
            ]),

            true
          )
        )
      );

      if (list(support.blockedReasons).length) {
        coverage.append(
          details(
            "自动修改阻断原因",

            bullets(support.blockedReasons),

            true
          )
        );
      }

      root.append(coverage);
    }

    const native = panel(
      "原生 DRC 与飞线",
      "三个检查项分别保留独立测量状态。"
    );

    native.append(
      labeled(
        renderNative(r.native),

        "audit-native"
      )
    );

    if (r.native) {
      native.append(
        group(
          "badges",

          badge(
            r.native.schWarningsIncluded === true
              ? "已包含 SCH 警告"
              : "SCH 警告未确认",

            r.native.schWarningsIncluded === true
              ? "good"
              : "warn"
          ),

          badge(
            r.native.strictPcbPassed === true
              ? "PCB 严格检查通过"
              : "PCB 严格检查未通过或未测量",

            r.native.strictPcbPassed === true
              ? "good"
              : "warn"
          )
        )
      );
    }

    if (r.perDocument) {
      native.append(
        jsonDetail("逐文档原生证据", r.perDocument)
      );
    }

    root.append(native);

    const physical = panel(
      "三维去耦与电源互连"
    );

    physical.append(
      el("h3", "电源端子去耦距离"),

      renderDecoupling(r.decoupling),

      el("h3", "电源线宽瓶颈"),

      renderWidths(r.railWidthFindings)
    );

    if (r.observed?.stackup) {
      physical.append(
        jsonDetail(
          "原生铜层层叠证据",

          r.observed.stackup
        )
      );
    }

    root.append(physical);

    const findings = panel(
      "VEMRE 规则发现"
    );

    findings.append(
      renderFindings(r.findings)
    );

    if (r.executedRules) {
      findings.append(
        details(
          "实际执行的规则",

          bullets(r.executedRules)
        )
      );
    }

    root.append(findings);

    if (r.originalTreeSha256) {
      header.append(
        hashLine(
          "源工程 Tree SHA-256",

          r.originalTreeSha256
        )
      );
    }

    if (r.semanticSha256) {
      header.append(
        hashLine(
          "语义 SHA-256",

          r.semanticSha256
        )
      );
    }
  }

  function eligibleAudit(job, p) {
    if (isCompanionSession()) {
      return false;
    }

    return Boolean(
      p &&

      job &&

      job.command === "audit" &&

      job.projectId === p.projectId &&

      job.state === "COMPLETED" &&

      job.localAudit === true &&

      job.externalReviewEligible === true &&

      job.evidenceScope !== DIAGNOSTIC_SCOPE &&

      job.modelRequested === "off" &&

      job.modelParticipation === "NONE" &&

      job.originalTreeSha256 ===
        p.treeSha256
    );
  }

  function latestAuditSource(p) {
    if (!p) return null;

    // state.jobs 按时间倒序排列。
    // 选择最新本地体检，不回退旧报告。
    return state.jobs.find(
      item =>
        item.projectId === p.projectId &&

        item.command === "audit" &&

        item.localAudit === true
    ) || null;
  }

  function renderAuditSource() {
    const p = project();

    const item = latestAuditSource(p);

    const companion = isCompanionSession();

    const snapshotReady =
      companionSnapshotConfirmed();

    const eligible =
      !companion &&
      eligibleAudit(item, p);

    const source = $("audit-source");

    let message;

    let reviewState;

    if (companion) {
      message = snapshotReady
        ? "嘉立创伴侣模式已禁用外部模型辅助审查。"
        : COMPANION_DRIFT_TEXT;

      reviewState = snapshotReady
        ? "COMPANION_READ_ONLY"
        : "COMPANION_DRIFT";
    } else if (!p) {
      message = "请先登记并激活本地工程。";

      reviewState = "EMPTY";
    } else if (!item) {
      message =
        "请先完成一次当前工程的本地体检。";

      reviewState = "EMPTY";
    } else if (item.state === "RUNNING") {
      message =
        "正在建立新的本地体检证据。";

      reviewState = "PENDING";
    } else if (
      item.evidenceScope === DIAGNOSTIC_SCOPE
    ) {
      message =
        "本次仅取得只读诊断证据，缺少完整引脚、" +
        "焊盘、连接关系或工程契约，外部模型审查已禁用。";

      reviewState = "DIAGNOSTIC";
    } else if (
      item.originalTreeSha256 &&
      item.originalTreeSha256 !==
        p.treeSha256
    ) {
      message =
        "源工程摘要已变化，请重新执行本地体检。";

      reviewState = "STALE";
    } else if (!eligible) {
      message =
        "当前本地报告未取得完整外审资格，请重新体检并检查工程证据。";

      reviewState = "INELIGIBLE";
    } else {
      message =
        "可用本地体检任务 " + item.jobId +
        "。外发前仍需核对正文并单独批准。";

      reviewState = "AVAILABLE";
    }

    source.textContent = message;

    source.dataset.reviewState =
      reviewState;

    for (const id of [
      "audit-single",
      "audit-dual"
    ]) {
      $(id).dataset.blocked =
        eligible ? "0" : "1";
    }

    const priorPreview =
      $("audit-external").querySelector(
        "[data-approval-job]"
      );

    if (priorPreview) {
      const stillPending =
        state.jobs.some(
          job =>
            job.jobId ===
              priorPreview.dataset.approvalJob &&
            job.projectId ===
              p?.projectId &&
            job.confirmation === "EXTERNAL"
        );

      if (!eligible || !stillPending) {
        $("audit-external").replaceChildren();
      }
    }

    syncControls();
  }

  function findLocalAudit() {
    renderAuditSource();
  }

  function inspect(command) {
    const p = requireProject();

    $("audit-external").replaceChildren();

    return runTask(
      {
        command,

        projectId: p.projectId,

        ...(command === "audit"
          ? { mode: "off" }
          : {})
      },

      job => {
        renderInspection(job);

        renderAuditSource();
      }
    );
  }

  function modelIdentity(identity) {
    if (!identity) {
      return el("p", "未取得模型响应身份。", "help");
    }

    return table(
      ["身份字段", "实际记录"],

      [
        ["Provider", identity.providerKind],

        ["端点 Origin", identity.endpointOrigin],

        ["请求模型", identity.requestedModel],

        [
          "服务端报告模型",

          identity.reportedModel === null
            ? "null · 服务端未报告"
            : identity.reportedModel
        ],

        ["身份来源", identity.identitySource]
      ]
    );
  }

  function renderReceipts(receipts) {
    const rows = list(receipts);

    if (!rows.length) {
      return el("p", "本次没有外部模型调用回执。", "help");
    }

    return table(
      [
        "槽位",
        "请求模型",
        "报告模型",
        "身份来源",
        "耗时",
        "状态"
      ],

      rows.map(r => [
        r.slot,

        r.identity?.requestedModel,

        r.identity?.reportedModel ?? "null",

        r.identity?.identitySource,

        Number.isFinite(r.latencyMs)
          ? `${r.latencyMs} ms`
          : "未提供",

        badge(r.status)
      ])
    );
  }

  function previewPanel(
    job,
    prefix,
    label,
    execute
  ) {
    const r = job.result;

    const preview = r.externalPreview;

    const node = panel("外发请求确认");

    node.dataset.approvalJob = job.jobId;

    node.dataset.modelApproval = "true";

    node.append(
      explain(
        "以下为实际发送的完整 UTF-8 请求正文。请核对其中的需求、器件和网络信息。授权前不会发往外部模型。",
        "warn"
      ),

      group(
        "metrics",

        metric(
          "最多请求",

          preview.maxRequests
        ),

        metric(
          "正文总上限",

          `${preview.maxBodyBytes} B`
        ),

        metric(
          "已发送",

          `${r.modelCalls ?? 0} 次`
        )
      ),

      hashLine(
        "approvalSha256",

        preview.approvalSha256
      )
    );

    list(preview.requests).forEach((request, index) => {
      const content = group("stack");

      const pre = el(
        "pre",

        request.bodyUtf8,

        "payload"
      );

      pre.id = `${prefix}-body-${index}`;

      pre.tabIndex = 0;

      content.append(
        modelIdentity(request.identity),

        hashLine(
          "bodySha256",

          request.bodySha256
        ),

        pre
      );

      node.append(
        details(
          `${request.slot} · ${request.purpose} · ` +
          `第 ${request.attempt} 次 · ${request.bodyBytes} B`,

          content,

          index === 0
        )
      );
    });

    const expiry = job.confirmationExpiresAtIso;

    if (expiry) {
      node.append(
        el(
          "p",

          "授权截止时间：" + timestamp(expiry),

          "help"
        )
      );
    }

    const ack = el("input");

    ack.type = "checkbox";

    ack.id = prefix + "-ack";

    const checkLabel = el(
      "label",

      undefined,

      "check-row"
    );

    checkLabel.append(
      ack,

      el(
        "span",

        prefix === "create"
          ? "我已核对需求锁、外发范围与执行方式"
          : "我已核对外发正文、模型与端点"
      )
    );

    const confirm = button(
      label,

      prefix + "-confirm",

      () => {
        if (!ack.checked) return;

        const body = {
          approvalSha256: preview.approvalSha256
        };

        if (r.lockSha256 !== undefined) {
          body.lockSha256 = r.lockSha256;
        }

        return execute(body);
      },

      "primary",

      true
    );

    confirm.dataset.blocked = "1";

    if (expiry) {
      confirm.dataset.expires =
        String(Date.parse(expiry));
    }

    ack.addEventListener("change", () => {
      gate(confirm, !ack.checked);
    });

    node.append(checkLabel, confirm);

    return node;
  }

  function renderReview(job) {
    const r = job.result;

    const target = $("audit-external");

    target.replaceChildren();

    if (
      r.externalPreview &&
      job.confirmation === "EXTERNAL"
    ) {
      target.append(
        previewPanel(
          job,

          "audit",

          "确认发送并重新回读审查",

          body => runTask(
            body,

            renderReview,

            job.jobId
          )
        )
      );

      return;
    }

    const review = r.externalReview;

    const card = jobHeader(
      job,

      "辅助审查结果"
    );

    card.append(
      group(
        "metrics",

        metric(
          "确定性工程判定",

          r.deterministicStatus ?? r.status,

          tone(r.deterministicStatus ?? r.status)
        ),

        metric(
          "审查参与方式",

          r.modelParticipation ?? "NONE"
        ),

        metric(
          "外部审查状态",

          r.externalStatus,

          tone(r.externalStatus)
        )
      ),

      explain(
        "模型审查仅作为辅助证据。模型不具备 ECO 写入或工程放行权限。"
      ),

      renderReceipts(r.externalReceipts)
    );

    if (review) {
      if (review.status === "IDENTITY_UNPROVEN") {
        card.append(
          explain(
            "无法证明两个响应模型身份存在差异，本次不计为异构双盲审。",
            "warn"
          )
        );
      }

      for (const proposal of list(review.proposals)) {
        card.append(
          details(
            "独立审查意见 · " +
            (
              proposal.identity?.reportedModel ??
              proposal.identity?.requestedModel ??
              "未报告"
            ),

            group(
              "stack",

              modelIdentity(proposal.identity),

              el("h3", "提出的规则"),

              bullets(
                proposal.flaggedRules,

                "未提出规则"
              ),

              el("h3", "模型审查备注"),

              bullets(
                proposal.notes,

                "无审查备注"
              )
            ),

            true
          )
        );
      }

      card.append(
        el("h3", "分歧与确定性仲裁"),

        table(
          [
            "规则或目标",
            "模型 A",
            "模型 B",
            "仲裁决定",
            "依据"
          ],

          list(review.disagreements).map(d => [
            d.ruleOrTarget,

            d.modelAStance,

            d.modelBStance,

            d.arbiterDecision,

            d.rationale
          ]),

          "未返回双模型分歧记录。"
        )
      );
    }

    target.append(card);
  }

  function auditReview(mode) {
    if (isCompanionSession()) {
      throw new Error(
        "STUDIO_COMPANION_READ_ONLY"
      );
    }

    const p = requireProject();

    const source = latestAuditSource(p);

    if (!eligibleAudit(source, p)) {
      renderAuditSource();

      throw new Error(
        "STUDIO_LOCAL_AUDIT_REQUIRED"
      );
    }

    return runTask(
      {
        command: "audit",

        projectId: p.projectId,

        mode,

        reportJobId: source.jobId
      },

      renderReview
    );
  }

  function currency(micro) {
    if (
      !Number.isSafeInteger(micro) ||
      micro < 0
    ) return "未提供";

    const whole = Math.floor(micro / 1_000_000);

    const fraction = String(
      micro % 1_000_000
    ).padStart(6, "0");

    return `¥${whole}.${fraction}`;
  }

  function quoteOf(result) {
    return result.migration?.wholeOrder?.cost?.totalMicro ??
      result.verification?.cost?.totalMicro;
  }

  function renderQuote(r, previous) {
    const migration = r.migration;

    const card = panel(
      "受控供应目录 · 整单报价",
      "45 颗器件目录快照。报价使用整数微元，实际采购价格与库存需要另行核实。"
    );

    const amount = quoteOf(r);

    const data = group(
      "metrics",

      metric(
        "整单成本 / 微元",

        Number.isSafeInteger(amount)
          ? String(amount)
          : "未提供"
      ),

      metric(
        "折算人民币",

        currency(amount),

        "info"
      ),

      metric(
        "选中稳压器",

        migration?.wholeOrder?.winnerLdo
      ),

      metric(
        "求解状态",

        migration?.status
      )
    );

    if (Number.isSafeInteger(previous)) {
      data.append(
        metric(
          "重算前整单",

          currency(previous)
        )
      );

      if (Number.isSafeInteger(amount)) {
        const delta = amount - previous;

        data.append(
          metric(
            "重算差额 / 微元",

            (delta > 0 ? "+" : "") + String(delta),

            delta > 0 ? "warn" : "good"
          )
        );
      }
    }

    card.append(data);

    if (migration?.wholeOrder?.replacements) {
      card.append(
        el("h3", "整单换料结果"),

        table(
          ["目标位号", "替换记录"],

          Object.entries(
            migration.wholeOrder.replacements
          ),

          "当前没有可执行替换项。"
        )
      );
    }

    if (migration) {
      const evidence = [];

      function inspect(value, path, depth) {
        if (
          !value ||
          typeof value !== "object" ||
          depth > 4
        ) return;

        for (const [key, child] of Object.entries(value)) {
          const name = path + "." + key;

          if (
            /candidate|reason|reject|exclud|diagnostic|infeasible/i
              .test(key)
          ) {
            evidence.push([name, child]);

            continue;
          }

          if (!Array.isArray(child)) {
            inspect(child, name, depth + 1);
          }
        }
      }

      inspect(migration, "migration", 0);

      card.append(
        details(
          "候选选型及拒绝证据",

          evidence.length
            ? table(
                ["证据字段", "服务端记录"],

                evidence.map(([key, value]) => [
                  key,

                  jsonDetail("展开", value)
                ])
              )
            : el(
                "p",
                "本次响应未单独公开逐候选筛选记录。可查看完整整单求解证据。",
                "help"
              )
        ),

        jsonDetail(
          "完整整单求解证据",

          migration
        )
      );
    }

    return card;
  }

  function resultProject(card, r, prefix) {
    if (
      r.applied !== true ||
      typeof r.projectFile !== "string"
    ) return;

    card.append(
      hashLine(
        "已发布的隔离副本工程",

        r.projectFile
      ),

      button(
        "登记该结果副本并继续处理",

        prefix + "-register-result",

        () => registerPath(
          r.projectFile,

          "audit"
        ),

        "primary",

        true
      )
    );
  }

  function renderApplied(job, prefix) {
    const r = job.result;

    const target = $(prefix + "-result");

    const card = jobHeader(
      job,

      prefix === "repair"
        ? "已执行修复操作"
        : "已执行迁移操作"
    );

    card.append(
      group(
        "metrics",

        labeled(
          metric(
            "所选操作 · operationStatus",

            r.operationStatus,

            tone(r.operationStatus)
          ),

          prefix + "-operation-status"
        ),

        labeled(
          metric(
            "整板判定 · boardStatus",

            r.boardStatus,

            tone(r.boardStatus)
          ),

          prefix + "-board-status"
        ),

        metric(
          "整板策略满足",

          r.wholeBoardPolicySatisfied === true
            ? "是"
            : r.wholeBoardPolicySatisfied === false
              ? "否"
              : "未确认",

          r.wholeBoardPolicySatisfied === true
            ? "good"
            : "warn"
        ),

        metric(
          "剩余线宽项",

          r.remainingOperationCount
        )
      )
    );

    if (
      r.operationStatus === "PASS" &&
      r.wholeBoardPolicySatisfied === false
    ) {
      card.append(
        labeled(
          explain(
            "所选 ECO 已在副本完成，但整板仍有剩余阻断项未处理。",
            "warn"
          ),

          prefix + "-partial-warning"
        )
      );
    }

    if (r.planSha256) {
      card.append(
        hashLine(
          "执行计划 planSha256",

          r.planSha256
        )
      );
    }

    if (r.native) {
      card.append(
        renderNative(r.native)
      );
    }

    if (list(r.railWidthFindings).length) {
      card.append(
        renderWidths(r.railWidthFindings)
      );
    }

    if (list(r.executedOpIds).length) {
      card.append(
        details(
          "实际执行的操作 ID",

          bullets(r.executedOpIds)
        )
      );
    }

    if (r.verification) {
      card.append(
        jsonDetail(
          "独立验签与位姿保持证据",

          r.verification
        )
      );
    }

    resultProject(card, r, prefix);

    target.replaceChildren(card);

    if (prefix === "migrate") {
      target.append(renderQuote(r));
    }
  }

  function renderOperations(
    job,
    prefix,
    previousQuote
  ) {
    const r = job.result;

    if (diagnosticResult(r)) {
      renderDiagnostic(
        job,

        prefix
      );

      return;
    }

    if (r.applied === true) {
      renderApplied(job, prefix);

      return;
    }

    const target = $(prefix + "-result");

    const migrate = prefix === "migrate";

    const card = jobHeader(
      job,

      migrate ? "整单换料预演" : "ECO 修复预演"
    );

    target.replaceChildren(card);

    if (
      migrate &&

      (
        r.migration ||
        Number.isSafeInteger(quoteOf(r))
      )
    ) {
      target.append(
        renderQuote(r, previousQuote)
      );
    }

    if (r.denialStage) {
      card.append(
        labeled(
          metric(
            "请求停止阶段",

            r.denialStage,

            "warn",

            DENIAL_LABELS[r.denialStage] ||
              "请查看工程证据"
          ),

          prefix + "-denial-stage"
        )
      );
    }

    if (r.support) {
      card.append(
        group(
          "badges",

          badge(
            r.support.level,

            r.support.level === "L4"
              ? "good"
              : "warn"
          ),

          badge(
            r.support.autoMutationAllowed === true
              ? "授权范围内可执行"
              : "禁止自动修改",

            r.support.autoMutationAllowed === true
              ? "good"
              : "warn"
          )
        )
      );

      if (list(r.support.blockedReasons).length) {
        card.append(
          bullets(r.support.blockedReasons)
        );
      }
    }

    if (r.planSha256) {
      card.append(
        labeled(
          hashLine(
            "当前 planSha256",

            r.planSha256
          ),

          prefix + "-plan-hash"
        )
      );
    }

    if (r.previousPlanSha256) {
      card.append(
        hashLine(
          "重算前 planSha256",

          r.previousPlanSha256
        ),

        explain(
          "整单重算完成。请重新核对报价和换料集合，并确认新计划。",
          "warn"
        )
      );
    }

    if (
      r.status !== "DRY_RUN" ||

      r.support?.level !== "L4" ||

      r.support?.autoMutationAllowed !== true ||

      r.autoMutationAllowed === false ||

      r.denialStage != null ||

      r.applied !== false ||

      r.transactionStarted === true ||

      job.confirmation !== (
        migrate
          ? "MIGRATE"

          : "REPAIR"
      )
    ) {
      if (r.findings) {
        card.append(
          renderFindings(r.findings)
        );
      }

      return;
    }

    const operations = list(r.plan?.operations);

    const sourceId = job.projectId;

    const version = migrationVersion;

    const restricted =
      migrate && r.requiresReconfirmation === true;

    const operationPanel = panel(
      migrate ? "选择换料范围" : "选择要执行的 ECO"
    );

    const boxes = [];

    const count = labeled(
      el("strong", ""),

      prefix + "-selected-count"
    );

    const shortcuts = group("actions");

    const selectionArea = labeled(
      group("stack"),

      prefix + "-operations"
    );

    operations.forEach((op, index) => {
      const box = el("input");

      box.type = "checkbox";

      box.id = `${prefix}-op-${index}`;

      box.dataset.opId = op.opId;

      box.dataset.target = op.targetRef || "";

      const eligible =
        op.executable === true &&
        op.reversible === true;

      box.checked = migrate && eligible;

      box.dataset.permanentDisabled =
        !eligible || restricted ? "1" : "0";

      box.disabled =
        box.dataset.permanentDisabled === "1";

      boxes.push({ box, op, eligible });

      const label = el(
        "label",

        undefined,

        "check-row"
      );

      label.htmlFor = box.id;

      label.append(
        box,

        el(
          "span",

          `${op.targetRef} · ${op.kind || "ECO"}`
        )
      );

      const item = group(
        "operation",

        label,

        el(
          "p",

          op.rationale || "未返回规则说明"
        ),

        hashLine("opId", op.opId)
      );

      item.dataset.opId = op.opId;

      if (op.atomicGroup) {
        item.append(
          badge(
            "原子组 · " + op.atomicGroup,

            "warn"
          )
        );
      }

      if (op.payload?.segmentIds) {
        item.append(
          details(
            "目标走线段",

            bullets(op.payload.segmentIds)
          )
        );
      }

      item.append(
        jsonDetail(
          "前置条件与物理操作参数",

          {
            ruleKey: op.ruleKey,

            precondition: op.precondition,

            payload: op.payload,

            requires: op.requires,

            conflicts: op.conflicts,

            writes: op.writes
          }
        )
      );

      if (eligible && !restricted) {
        item.append(
          button(
            "仅选此项",

            `${prefix}-only-${index}`,

            () => {
              for (const other of boxes) {
                other.box.checked =
                  other.box === box;
              }

              updateSelection();
            },

            "compact"
          )
        );
      }

      box.addEventListener(
        "change",

        updateSelection
      );

      selectionArea.append(item);
    });

    function chosen() {
      return boxes
        .filter(item => item.box.checked && item.eligible)
        .map(item => item.op.opId);
    }

    async function apply(action) {
      if (
        sourceId !== activeId ||
        (migrate && version !== migrationVersion)
      ) {
        throw new Error("STUDIO_STALE_PLAN");
      }

      const ids = chosen();

      if (!ids.length) return;

      const selected = {
        projectId: sourceId,

        planSha256: r.planSha256,

        selectedOpIds: ids
      };

      return runTask(
        selected,

        next => renderOperations(
          next,

          prefix,

          action === "reprice"
            ? quoteOf(r)
            : undefined
        ),

        job.jobId,

        action
      );
    }

    const confirm = button(
      migrate
        ? restricted
          ? "确认新计划并执行迁移"
          : "在隔离副本执行整单迁移"
        : "在隔离副本执行所选 ECO",

      prefix + "-confirm",

      () => apply("confirm"),

      "primary",

      true
    );

    const reprice = button(
      "先重新计算整单报价",

      prefix + "-reprice",

      () => apply("reprice"),

      "primary",

      true
    );

    const warning = explain("", "warn");

    for (const control of [confirm, reprice]) {
      control.dataset.expires =
        String(Date.parse(job.confirmationExpiresAtIso));
    }

    function updateSelection() {
      const ids = chosen();

      const selected = new Set(ids);

      const full = ids.length === operations.length;

      count.textContent =
        `已选 ${ids.length} / ${operations.length} 项`;

      let reason = "";

      if (!migrate) {
        for (const item of boxes) {
          const op = item.op;

          if (!selected.has(op.opId)) continue;

          if (
            list(op.requires).some(
              id => !selected.has(id)
            )
          ) {
            reason = "所选操作缺少依赖项。";
          }

          if (
            list(op.conflicts).some(
              id => selected.has(id)
            )
          ) {
            reason = "所选操作之间存在冲突。";
          }

          if (
            op.atomicGroup &&
            boxes.some(
              other =>
                other.op.atomicGroup === op.atomicGroup &&
                !selected.has(other.op.opId)
            )
          ) {
            reason = "原子组必须完整选择。";
          }
        }
      }

      if (migrate && !full && ids.length) {
        reason =
          "换料范围已变化，需要重新计算同 SKU 汇总用量、贴装费用及整单成本。";
      }

      warning.textContent = reason;

      warning.hidden = !reason;

      confirm.hidden = migrate && !full;

      reprice.hidden =
        !migrate ||
        full ||
        restricted ||
        ids.length === 0;

      gate(
        confirm,

        !ids.length ||
        (migrate && !full) ||
        (!migrate && Boolean(reason))
      );

      gate(
        reprice,

        !migrate ||
        !ids.length ||
        full ||
        restricted
      );
    }

    if (!restricted) {
      shortcuts.append(
        button(
          "全选可执行项",

          prefix + "-all",

          () => {
            for (const item of boxes) {
              item.box.checked = item.eligible;
            }

            updateSelection();
          },

          "compact"
        ),

        button(
          "清空选择",

          prefix + "-none",

          () => {
            for (const item of boxes) {
              item.box.checked = false;
            }

            updateSelection();
          },

          "compact"
        )
      );
    }

    operationPanel.append(
      shortcuts,

      selectionArea,

      warning,

      group(
        "action-bar",

        count,

        group("actions", reprice, confirm)
      ),

      el(
        "p",

        "确认截止时间：" +
          timestamp(job.confirmationExpiresAtIso),

        "help"
      )
    );

    target.append(operationPanel);

    for (
      const control of operationPanel.querySelectorAll(
        ".operation button, .actions > button:not([data-run])"
      )
    ) {
      control.dataset.selectionControl = "true";
    }

    updateSelection();
  }

  function previewRepair() {
    if (isCompanionSession()) {
      throw new Error(
        "STUDIO_COMPANION_READ_ONLY"
      );
    }

    const p = requireProject();

    $("repair-result").replaceChildren();

    return runTask(
      {
        command: "repair",

        projectId: p.projectId
      },

      job => renderOperations(
        job,

        "repair"
      )
    );
  }

  const ENVELOPE_KEYS = [
    "vinMinMv",
    "vinMaxMv",
    "continuousMa",
    "peakMa",
    "ambientC",
    "loadAbsoluteMaximumMv"
  ];

  function invalidateMigration() {
    migrationVersion++;

    $("migrate-result").replaceChildren();
  }

  function fillEnvelope(value) {
    for (const key of ENVELOPE_KEYS) {
      $(key).value = String(value[key]);
    }

    $("outputMinMv").value =
      String(value.outputRangeMv[0]);

    $("outputMaxMv").value =
      String(value.outputRangeMv[1]);

    $("enable-mode").value = "always_on";

    $("load-confirmed").checked = false;

    invalidateMigration();
  }

  function integerInput(id) {
    const value = $(id).valueAsNumber;

    if (!Number.isSafeInteger(value)) {
      throw new Error("STUDIO_LOAD_ENVELOPE_INVALID");
    }

    return value;
  }

  function buildEnvelope(p) {
    const values = Object.fromEntries(
      ENVELOPE_KEYS.map(
        key => [key, integerInput(key)]
      )
    );

    const low = integerInput("outputMinMv");

    const high = integerInput("outputMaxMv");

    if (
      values.vinMinMv > values.vinMaxMv ||
      values.continuousMa > values.peakMa ||
      low > high ||
      high > values.loadAbsoluteMaximumMv ||
      $("envelope-tree").value !== p.treeSha256
    ) {
      throw new Error("STUDIO_LOAD_ENVELOPE_INVALID");
    }

    return {
      schemaVersion: "electrical-envelope-v1",

      provenance: "user_confirmed",

      evidenceId: "studio-load-confirmation",

      sourceTreeSha256: p.treeSha256,

      ...values,

      outputRangeMv: [low, high],

      enableRequirement: {
        mode: $("enable-mode").value
      }
    };
  }

  async function importEnvelope() {
    const input = $("envelope-file");

    const file = input.files?.[0];

    if (!file) return;

    const p = requireProject();

    try {
      if (file.size > 65536) {
        throw new Error("STUDIO_LOAD_ENVELOPE_INVALID");
      }

      const bytes = await file.arrayBuffer();

      const value = JSON.parse(
        new TextDecoder(
          "utf-8",

          { fatal: true }
        ).decode(bytes)
      );

      if (
        activeId !== p.projectId ||
        value.schemaVersion !== "electrical-envelope-v1" ||
        value.sourceTreeSha256 !== p.treeSha256 ||
        value.enableRequirement?.mode !== "always_on" ||
        !Array.isArray(value.outputRangeMv) ||
        value.outputRangeMv.length !== 2 ||
        !value.outputRangeMv.every(Number.isSafeInteger) ||
        !ENVELOPE_KEYS.every(
          key => Number.isSafeInteger(value[key])
        )
      ) {
        throw new Error("STUDIO_LOAD_ENVELOPE_INVALID");
      }

      fillEnvelope(value);

      notice(
        "已导入绑定当前工程的包络，请重新核对并确认。",
        "info"
      );
    } finally {
      input.value = "";
    }
  }

  function previewMigration() {
    if (isCompanionSession()) {
      throw new Error(
        "STUDIO_COMPANION_READ_ONLY"
      );
    }

    const p = requireProject();

    if (!$("migration-form").reportValidity()) return;

    const requested = $("out-of-stock").value
      .split(/[,，\s]+/)
      .map(s => s.trim().toUpperCase())
      .filter(Boolean);

    if (
      new Set(requested).size !== requested.length ||
      requested.some(
        id => !/^C(?!99)[1-9]\d{0,11}$/.test(id)
      )
    ) {
      throw new Error("STUDIO_STOCKOUT_INVALID");
    }

    const body = {
      command: "migrate",

      projectId: p.projectId,

      batch: integerInput("batch"),

      outOfStock: requested,

      envelope: buildEnvelope(p)
    };

    invalidateMigration();

    const version = migrationVersion;

    return runTask(
      body,

      job => {
        if (version !== migrationVersion) return;

        renderOperations(job, "migrate");
      }
    );
  }

  function renderLocks(locks) {
    const card = labeled(
      panel(
        "RequirementLock · 硬约束确认",
        "仅已提取的结构化约束获得对应检查。请人工复核未识别的功能、器件和机械要求。"
      ),

      "requirement-lock"
    );

    const b = locks.boardSize;

    const v = locks.inputVoltage;

    const scalar = (item, unit) =>
      item && Number.isFinite(item.value)
        ? `${item.value} ${unit}`
        : "未锁定";

    const joinField = (items, key) =>
      list(items).map(
        item => item[key]
      ).filter(Boolean).join("、") || "未锁定";

    card.append(
      table(
        ["约束项目", "确定性提取结果"],

        [
          [
            "板框尺寸",

            b
              ? `${b.isUpperBound ? "≤ " : ""}` +
                `${b.widthMm} × ${b.heightMm} mm`
              : "未锁定"
          ],

          [
            "输入电压",

            v
              ? `${v.nominalV} V · ${v.minV}–${v.maxV} V`
              : "未锁定"
          ],

          [
            "环境温度",

            scalar(locks.ambientTempC, "°C")
          ],

          [
            "最大结温",

            scalar(locks.maxJunctionTempC, "°C")
          ],

          [
            "持续电流",

            scalar(locks.continuousCurrentMa, "mA")
          ],

          [
            "峰值电流",

            scalar(locks.peakCurrentMa, "mA")
          ],

          [
            "指定 MPN",

            joinField(locks.requiredMpns, "mpn")
          ],

          [
            "封装限制",

            joinField(locks.allowedPackages, "pkg")
          ],

          [
            "禁用特征",

            joinField(locks.forbiddenFeatures, "feature")
          ],

          [
            "I²C 速率",

            scalar(locks.i2cSpeedHz, "Hz")
          ],

          [
            "板边间距",

            scalar(locks.edgeClearanceMm, "mm")
          ],

          [
            "直连约束",

            list(locks.directConnections).length
              ? locks.directConnections
              : "未锁定"
          ],

          [
            "排针约束",

            locks.headerConstraints ?? "未锁定"
          ]
        ]
      ),

      details(
        "逐条需求锁与原文依据",

        table(
          ["锁 ID", "类型", "原文", "约束值"],

          list(locks.items).map(item => [
            item.reqId,

            item.kind,

            item.sourceSnippet,

            item.value
          ])
        )
      )
    );

    if (list(locks.clarificationNeeded).length) {
      card.append(
        explain("存在待澄清项目。", "warn"),

        bullets(locks.clarificationNeeded)
      );
    }

    if (list(locks.coverage?.limitations).length) {
      card.append(
        bullets(locks.coverage.limitations)
      );
    }

    return card;
  }

  function renderCreate(job) {
    const r = job.result;

    const target = $("create-result");

    const header = jobHeader(job, "正向设计结果");

    target.replaceChildren(header);

    const locks = r.requirementLocks ?? r.locks;

    if (locks) {
      target.append(renderLocks(locks));
    }

    if (r.lockSha256) {
      header.append(
        hashLine("lockSha256", r.lockSha256)
      );
    }

    if (r.status === "LLM_REQUIRED") {
      header.append(
        explain(
          "当前关闭模型。自然语言规划需要明确选择外部模型或已有精确录制。",
          "warn"
        )
      );
    }

    if (r.status === "CACHE_MISS") {
      header.append(
        explain(
          "未找到匹配的历史录制。本次未发起在线回退。",
          "warn"
        )
      );
    }

    if (r.numericProof) {
      const p = r.numericProof;

      const proof = labeled(
        panel("独立数值拒答证明"),

        "numeric-proof"
      );

      proof.append(
        group(
          "metrics",

          metric("计算值", `${p.actual} ${p.unit}`, "bad"),

          metric("适用限值", `${p.limit} ${p.unit}`),

          metric("证明范围", p.scope)
        ),

        hashLine("计算公式", p.formula),

        jsonDetail("完整数值证据", p)
      );

      target.append(proof);
    }

    if (r.externalPreview && job.confirmation === "EXTERNAL") {
      const version = createVersion;

      const actual = r.dryRun === false;

      target.append(
        explain(
          actual
            ? "已选择实际建板。确认后将执行模型规划、无头合成及独立会话验签。"
            : "已选择仅规划与预检，不创建工程。",

          actual ? "warn" : "info"
        ),

        previewPanel(
          job,

          "create",

          actual
            ? "确认硬约束并执行建板"
            : "确认硬约束并运行规划",

          body => {
            if (version !== createVersion) {
              throw new Error("STUDIO_REQUIREMENT_LOCK_CHANGED");
            }

            return runTask(
              body,

              renderCreate,

              job.jobId
            );
          }
        )
      );
    }

    if (job.confirmation === "REPLAY") {
      const version = createVersion;

      const card = panel("确认历史录制回放");

      card.append(
        explain(
          r.dryRun === false
            ? "匹配成功后将执行实际无头合成与验签。"
            : "仅执行精确回放及规划预检。",

          r.dryRun === false ? "warn" : "info"
        )
      );

      const confirm = button(
        "确认需求锁并精确回放",

        "replay-confirm",

        () => {
          if (version !== createVersion) {
            throw new Error("STUDIO_REQUIREMENT_LOCK_CHANGED");
          }

          return runTask(
            {
              lockSha256: r.lockSha256
            },

            renderCreate,

            job.jobId
          );
        },

        "primary",

        true
      );

      confirm.dataset.expires =
        String(Date.parse(job.confirmationExpiresAtIso));

      card.append(confirm);

      target.append(card);
    }

    if (r.preflight) {
      const gates = list(r.preflight.gates);

      const passed = gates.filter(
        g => g.verdict === "PASS"
      ).length;

      const gateCard = labeled(
        panel("11 项契约预检"),

        "create-gates"
      );

      gateCard.append(
        group(
          "metrics",

          metric(
            "严格 PASS",

            `${passed} / 11`,

            passed === 11 && gates.length === 11
              ? "good"
              : "warn"
          ),

          metric(
            "实际返回门数",

            gates.length
          ),

          metric(
            "预检总判定",

            r.preflight.passed === true
              ? "PASS"
              : "BLOCKED",

            r.preflight.passed === true
              ? "good"
              : "bad"
          )
        ),

        table(
          ["Gate", "检查项", "判定", "工程依据"],

          gates.map(g => [
            g.gateId,

            g.title,

            badge(g.verdict),

            g.detail
          ])
        )
      );

      target.append(gateCard);
    }

    if (r.boardPlan) {
      const board = panel("已验证的规划提案");

      board.append(
        group(
          "metrics",

          metric("拓扑族", r.boardPlan.family),

          metric(
            "功能块",

            list(r.boardPlan.blocks).length
          ),

          metric(
            "创建工程数量",

            r.createdProjects
          )
        ),

        jsonDetail("BoardPlan", r.boardPlan),

        jsonDetail(
          "确定性选择的立创料号",

          r.selectedLcscByBlockId ?? {}
        )
      );

      target.append(board);
    }

    if (r.native) {
      const verified = panel(
        "独立合成验签结果"
      );

      verified.append(
        renderNative(r.native)
      );

      if (r.verification?.measuredDecoupling) {
        verified.append(
          jsonDetail(
            "实测三维去耦",

            r.verification.measuredDecoupling
          )
        );
      }

      target.append(verified);
    }

    if (list(r.externalReceipts).length) {
      const models = panel("模型参与记录");

      models.append(
        renderReceipts(r.externalReceipts)
      );

      target.append(models);
    }

    resultProject(header, r, "create");
  }

  function previewCreate() {
    if (isCompanionSession()) {
      throw new Error(
        "STUDIO_COMPANION_READ_ONLY"
      );
    }

    if (!$("create-form").reportValidity()) return;

    const spec = $("spec").value.trim();

    if (!spec) return;

    const version = ++createVersion;

    $("create-result").replaceChildren();

    return runTask(
      {
        command: "create",

        spec,

        mode: $("create-mode").value,

        dryRun:
          $("create-dry-run").value === "true"
      },

      job => {
        if (version === createVersion) {
          renderCreate(job);
        }
      }
    );
  }

  function createModeNote() {
    const mode = $("create-mode").value;

    const labels = {
      off:
        "关闭模型时保留需求锁提取，返回 LLM_REQUIRED，不生成默认板。",

      external:
        "使用槽位 A 规划。首次提交只生成硬约束与外发预览。",

      replay:
        "先确认需求锁，再读取精确录制。缓存缺失时不会转为在线调用。"
    };

    $("create-mode-note").textContent =
      labels[mode] || "";
  }

  function modelField(title, control) {
    const label = el("label", title);

    label.htmlFor = control.id;

    label.append(control);

    return label;
  }

  function input(id, type = "text") {
    const node = el("input");

    node.type = type;

    node.id = id;

    node.autocomplete = "off";

    node.spellcheck = false;

    return node;
  }

  function buildModelPanel(slot) {
    const root = labeled(
      group("model-card"),

      "model-" + slot
    );

    const provider = labeled(
      el("select"),

      "provider-" + slot
    );

    for (const [key, title] of Object.entries(providers)) {
      provider.append(new Option(title, key));
    }

    provider.value = "custom";

    const endpoint = input("endpoint-" + slot, "url");

    endpoint.placeholder = "https://…/v1";

    const model = input("model-id-" + slot);

    model.placeholder = "输入准确的模型标识";

    model.maxLength = 192;

    const key = input("key-" + slot, "password");

    key.autocomplete = "new-password";

    key.maxLength = 4096;

    key.placeholder = "仅在保存时发送至本地后端";

    const loopback = input(
      "loopback-" + slot,

      "checkbox"
    );

    const authorization = el(
      "label",

      undefined,

      "check-row"
    );

    authorization.append(
      loopback,

      el(
        "span",

        "显式允许本机 127.0.0.1 / localhost 回环服务"
      )
    );

    const status = labeled(
      group("stack"),

      "model-status-" + slot
    );

    const testResult = labeled(
      group("stack"),

      "connection-result-" + slot
    );

    provider.addEventListener("change", () => {
      const preset = state.models.presets?.[provider.value];

      endpoint.value = preset || "";

      loopback.checked = false;

      key.value = "";

      model.value = "";

      testResult.replaceChildren();
    });

    const save = button(
      "保存到后端内存",

      "save-model-" + slot,

      () => exclusive(
        `正在配置槽位 ${slot}…`,

        async () => {
          if (!model.value.trim()) {
            throw new Error("EXTERNAL_MODEL_NAME_INVALID");
          }

          const config = {
            providerKind: provider.value,

            model: model.value.trim(),

            allowLoopback: loopback.checked,

            ...(endpoint.value.trim()
              ? { endpoint: endpoint.value.trim() }
              : {})
          };

          const body = { config };

          if (key.value) {
            body.apiKey = key.value;
          }

          let request;

          try {
            request = api(
              "/api/models/" + slot,

              "PUT",

              body
            );
          } finally {
            key.value = "";

            delete body.apiKey;
          }

          await request;

          await refresh();

          notice(
            `槽位 ${slot} 已配置。密码输入框已清空。`,

            "good"
          );
        }
      ),

      "primary",

      true
    );

    const clear = button(
      "清空槽位",

      "clear-model-" + slot,

      async () => {
        key.value = "";

        await api(
          "/api/models/" + slot,

          "DELETE",

          {}
        );

        testResult.replaceChildren();

        await refresh();

        notice(
          `槽位 ${slot} 已清除，旧外部审批已撤销。`,

          "good"
        );
      },

      "danger"
    );

    const test = button(
      "连接测试预览",

      "test-model-" + slot,

      () => runTask(
        {
          command: "connection-test",

          slot
        },

        job => renderConnection(slot, job)
      ),

      "",

      true
    );

    root.append(
      el(
        "h3",

        slot === "A"
          ? "槽位 A · 规划与独立审查"
          : "槽位 B · 第二独立审查者"
      ),

      status,

      modelField("兼容厂商", provider),

      modelField("Base URL", endpoint),

      modelField("模型 ID", model),

      modelField("API Key", key),

      authorization,

      el(
        "p",

        "保存会替换整个槽位。已有密钥不会回填到输入框，重新配置时需要重新输入。",

        "help"
      ),

      group("actions", save, test, clear),

      testResult
    );

    $("model-slots").append(root);

    modelPanels.set(
      slot,
      {
        provider,
        endpoint,
        model,
        key,
        loopback,
        status,
        save,
        test,
        clear,
        testResult
      }
    );
  }

  function renderModels() {
    const summary = [];

    const companion = isCompanionSession();

    for (const slot of ["A", "B"]) {
      const controls = modelPanels.get(slot);

      controls.status.replaceChildren();

      if (companion) {
        summary.push(
          `${slot} · 伴侣模式禁用`
        );

        controls.status.append(
          badge(
            "伴侣模式禁用",
            "warn"
          ),

          el(
            "p",
            "外部模型配置、连接测试和外发审查均已禁用。",
            "help"
          )
        );

        controls.test.dataset.blocked = "1";

        controls.save.dataset.blocked = "1";

        controls.clear.dataset.blocked = "1";

        continue;
      }

      const configured = state.models[slot];

      if (!configured) {
        summary.push(`${slot} · 未配置`);

        controls.status.append(
          badge("未配置", "neutral")
        );

        controls.test.dataset.blocked = "1";

        controls.save.dataset.blocked = "0";

        controls.clear.dataset.blocked = "0";

        continue;
      }

      const identity = configured.identity;

      summary.push(
        `${slot} · ${identity.providerKind}`
      );

      controls.status.append(
        group(
          "badges",

          badge("已配置", "good"),

          badge(
            configured.hasKey
              ? "内存密钥已设置"
              : "未设置密钥",

            configured.hasKey
              ? "good"
              : "neutral"
          ),

          configured.loopback
            ? badge("本机回环", "info")
            : null
        ),

        el(
          "p",
          identity.requestedModel,
          "mono"
        ),

        el(
          "p",
          identity.endpointOrigin,
          "mono"
        )
      );

      controls.test.dataset.blocked = "0";

      controls.save.dataset.blocked = "0";

      controls.clear.dataset.blocked = "0";
    }

    $("model-shortcut").textContent =
      companion
        ? "嘉立创伴侣 · 外部模型已禁用"
        : summary.join(" / ");

    $("model-shortcut").title =
      companion
        ? "伴侣模式禁止外部模型调用"
        : "";

    syncControls();
  }

  function revokeModelPreviews() {
    for (const node of all("[data-model-approval]")) {
      node.replaceChildren(
        explain(
          "模型配置已变化，旧审批已撤销，请重新生成预览。",
          "warn"
        )
      );

      delete node.dataset.modelApproval;
    }
  }

  function renderConnection(slot, job) {
    const target = modelPanels.get(slot).testResult;

    const r = job.result;

    target.replaceChildren();

    if (
      job.confirmation === "EXTERNAL" &&
      r.externalPreview
    ) {
      target.append(
        previewPanel(
          job,

          "test-" + slot,

          "确认发送连接测试",

          body => runTask(
            body,

            next => renderConnection(slot, next),

            job.jobId
          )
        )
      );

      return;
    }

    target.append(
      badge(r.status),

      r.modelIdentity
        ? modelIdentity(r.modelIdentity)
        : explain(
            ERRORS[r.error] ||
              r.error ||
              "未获得有效连接响应。",

            "bad"
          )
    );
  }

  function renderJobs() {
    const rows = state.jobs.map(job => {
      const p = state.projects.find(
        item => item.projectId === job.projectId
      );

      const inspect = button(
        "查看",

        "job-" + job.jobId,

        () => showJob(job.jobId, false),

        "compact"
      );

      inspect.dataset.jobId = job.jobId;

      return [
        timestamp(job.startedAtIso),

        COMMANDS[job.command] || job.command,

        p?.name ||
          (job.projectId ? "已解除登记" : "工作台"),

        badge(job.state),

        job.status
          ? badge(job.status)
          : "等待结果",

        job.boardStatus
          ? badge(job.boardStatus)
          : "—",

        inspect
      ];
    });

    $("job-list").replaceChildren(
      table(
        [
          "开始时间",
          "任务",
          "工程",
          "运行状态",
          "工程判定",
          "整板判定",
          "详情"
        ],

        rows,

        "暂无任务记录。"
      )
    );
  }

  function closeViewer() {
    viewerVersion++;

    $("report-frame").hidden = true;

    $("report-frame").removeAttribute("srcdoc");

    $("demo-frame").hidden = true;

    $("demo-frame").removeAttribute("src");

    $("viewer-title").textContent =
      "选择历史任务报告或内置 B02 真实示例。";
  }

  async function showReport(job) {
    closeViewer();

    const version = viewerVersion;

    const source = await api(
      `/api/jobs/${job.jobId}/report`,

      "GET",

      undefined,

      true
    );

    if (version !== viewerVersion) return;

    /*
     * 服务端报告由固定模板和 HTML 转义的 JSON 组成。
     * 仅读取固定模板里的文本证据，再重新构造无脚本子文档。
     */
    const match = /<pre>([^<]*)<\/pre>/u.exec(source);

    if (!match) {
      throw new Error("STUDIO_REPORT_FORMAT_INVALID");
    }

    const decoded = match[1]
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&quot;", '"')
      .replaceAll("&#39;", "'")
      .replaceAll("&amp;", "&");

    const evidence = JSON.parse(decoded);

    if (
      evidence.schemaVersion !== "studio-readonly-report-v1" ||
      evidence.hardwareRelease !== "HOLD"
    ) {
      throw new Error("STUDIO_REPORT_FORMAT_INVALID");
    }

    const doc = document.implementation
      .createHTMLDocument("VeriBoard 只读工程证据");

    const h = doc.createElement("h2");

    h.textContent = "VeriBoard · 只读工程证据";

    const boundary = doc.createElement("p");

    boundary.textContent =
      "实物放行 HOLD · 无工程写入权限";

    const pre = doc.createElement("pre");

    pre.textContent = JSON.stringify(
      evidence,

      null,

      2
    );

    doc.body.append(h, boundary, pre);

    const frame = $("report-frame");

    frame.srcdoc =
      "<!doctype html>" +
      doc.documentElement.outerHTML;

    frame.hidden = false;

    $("viewer-title").textContent =
      COMMANDS[job.command] + " · " +
      timestamp(job.finishedAtIso);

    $("viewer-panel").scrollIntoView({
      block: "start"
    });
  }

  async function showJob(id, report) {
    go("system");

    const job = await api("/api/jobs/" + id);

    const target = $("job-detail");

    target.replaceChildren();

    target.append(
      group(
        "badges",

        badge(job.state),

        job.result?.status
          ? badge(job.result.status)
          : null
      ),

      hashLine("任务 ID", job.jobId),

      jsonDetail(
        "脱敏结构化任务详情",

        job,

        false
      )
    );

    if (job.result && job.state !== "RUNNING") {
      target.append(
        button(
          "打开只读报告",

          "view-job-report",

          () => showReport(job),

          "primary"
        )
      );

      if (report) {
        await showReport(job);

        return;
      }
    }

    target.scrollIntoView({
      block: "nearest"
    });
  }

  async function openDemo() {
    go("system");

    closeViewer();

    const version = viewerVersion;

    const response = await fetch(
      "/demo",

      {
        credentials: "omit",

        redirect: "error",

        cache: "no-store",

        referrerPolicy: "no-referrer"
      }
    );

    if (!response.ok) {
      const error = await response.json();

      throw new Error(
        error.error || "STUDIO_DEMO_NOT_INSTALLED"
      );
    }

    const policy =
      response.headers.get("content-security-policy") || "";

    if (
      !policy.includes("sandbox allow-scripts") ||
      policy.includes("allow-same-origin")
    ) {
      throw new Error("STUDIO_DEMO_POLICY_INVALID");
    }

    if (response.body) {
      await response.body.cancel();
    }

    if (version !== viewerVersion) return;

    const frame = $("demo-frame");

    frame.src = "/demo";

    frame.hidden = false;

    $("viewer-title").textContent =
      "B02 · 已通过发行摘要验证的独立交互证据";

    $("viewer-panel").scrollIntoView({
      block: "start"
    });
  }

  function smtInputsChanged() {
    smtVersion++;

    $("smt-result").replaceChildren();

    const mode = $("smt-mode").value;

    const pack = mode !== "project";

    $("smt-package-input").hidden = !pack;

    $("smt-manufacturing-path").required = pack;

    $("smt-project-context").hidden =
      mode === "pack";

    $("smt-scope-note").textContent =
      mode === "pack"

        ? "仅制造包模式不启动 EDA。库投影焊盘数不能替代 PCB 实测，结果保留证据缺口。"

        : mode === "both"

          ? "使用独立回读副本核对已有制造包。请确认文件来自同一版工程。"

          : "使用两次独立读取副本，比较语义摘要后导出 BOM、CPL 和 Gerber。";

    syncControls();
  }

  function smtDirection(value) {
    return ({
      BR: "右下 BR",

      BL: "左下 BL",

      TL: "左上 TL",

      TR: "右上 TR",

      L: "左侧 L",

      R: "右侧 R",

      T: "上方 T",

      B: "下方 B",

      CENTER: "中心"
    })[value] || "未测量";
  }

  function smtMetric(
    id,

    title,

    value,

    color,

    note
  ) {
    const node = labeled(
      metric(
        title,

        value === null || value === undefined
          ? "未测量"
          : value,

        color,

        note
      ),

      id
    );

    node.dataset.state =
      value === null || value === undefined
        ? "UNMEASURED"
        : "MEASURED";

    return node;
  }

  function smtProcessCards(
    report,

    target
  ) {
    for (const row of list(report.rows)) {
      if (row.connector) {
        const usb = row.connector;

        const card = panel(
          `${row.ref} · 混装连接器`,

          "库外形包围盒只用于机械位置筛查，插头护套及实体边界仍须复核。"
        );

        card.dataset.smtConnector = row.ref;

        card.append(
          group(
            "metrics",

            metric(
              "表贴焊盘",

              observedCount(usb.smdPads)
            ),

            metric(
              "外壳槽脚",

              observedCount(usb.shellPads)
            ),

            metric(
              "定位孔匹配",

              observedCount(usb.matchedLocatorHoles)
            ),

            metric(
              "槽孔最近板边 / mm",

              numeric(usb.nearestSlotEdgeMm, 6)
            ),

            metric(
              "库外形距板边 / mm",

              numeric(usb.libraryEnvelopeEdgeMm, 6)
            ),

            metric(
              "插口方向",

              smtDirection(usb.facing)
            )
          ),

          explain(
            row.dnp
              ? "已明确标为不贴，请再次确认工艺安排。"

              : "核对订单中的器件装配状态、信号焊盘回流焊和金属外壳后焊。",

            "warn"
          )
        );

        target.append(card);
      }

      if (row.sensor) {
        const sensor = row.sensor;

        const card = panel(
          `${row.ref} · 环境敏感传感器`,

          "展示 Gerber 开窗实测及库铜盘投影。钢网比例仍需复核。"
        );

        card.dataset.smtSensor = row.ref;

        card.append(
          group(
            "metrics",

            metric(
              "EP 最小阻焊桥 / mm",

              numeric(sensor.maskBridgeMm, 6)
            ),

            metric(
              "EP 最小阻焊桥 / mil",

              numeric(sensor.maskBridgeMil, 6)
            ),

            metric(
              "EP 锡膏面积比",

              numeric(sensor.pasteAreaRatio, 6)
            ),

            metric(
              "钢网 1:1",

              sensor.pasteOneToOne === true
                ? "是"

                : sensor.pasteOneToOne === false
                  ? "否"

                  : "未测量",

              "warn"
            )
          ),

          explain(
            "使用适用的免洗锡膏与助焊剂，严禁水洗、溶剂洗板及超声波清洗。保护顶部感湿开口。",

            "warn"
          ),

          jsonDetail(
            "EP 阻焊与钢网证据",

            sensor
          )
        );

        target.append(card);
      }
    }
  }

  function renderSmt(job) {
    const r = job.result;

    const root = $("smt-result");

    const header = jobHeader(
      job,

      "贴装前审查结果"
    );

    header.id = "smt-header";

    header.dataset.smtStatus =
      r.smtStatus || "UNMEASURED";

    root.replaceChildren(header);

    header.append(
      group(
        "metrics",

        labeled(
          metric(
            "最终工程判定",

            r.status,

            tone(r.status)
          ),

          "smt-engineering-status"
        ),

        labeled(
          metric(
            "SMT 专项判定",

            r.smtStatus ?? "未测量",

            tone(r.smtStatus)
          ),

          "smt-special-status"
        ),

        metric(
          "无头会话 · 关闭 / 开启",

          nonnegative(r.confirmedClosedSessions) &&
          nonnegative(r.openedHeadlessSessions)

            ? `${r.confirmedClosedSessions} / ${r.openedHeadlessSessions}`

            : "未测量"
        ),

        metric(
          "模型调用",

          observedCount(r.externalModelCalls)
        )
      )
    );

    if (r.originalTreeSha256) {
      header.append(
        hashLine(
          "源工程 Tree SHA-256",

          r.originalTreeSha256
        )
      );
    }

    const native = panel(
      "原生工程证据",

      "保留原始 DRC 和飞线判定。贴装专项结果不会覆盖原生阻断项。"
    );

    native.append(
      labeled(
        renderNative(r.native),

        "smt-native"
      )
    );

    if (list(r.schematicIssues).length) {
      native.append(
        table(
          ["SCH 规则", "原生类型"],

          list(r.schematicIssues).map(
            item => [
              item.rule,

              item.type
            ]
          )
        )
      );
    }

    root.append(native);

    const report = r.report;

    if (!report) {
      root.append(
        explain(
          "本次未建立可信的完整 SMT 报告，请检查上方工程状态。",

          "warn"
        )
      );

      return;
    }

    const s = report.summary;

    const counts = labeled(
      panel(
        "BOM / CPL / PCB 对账",

        "物理焊盘数与工厂实际计费折算分别处理。"
      ),

      "smt-reconciliation"
    );

    counts.dataset.threeWay =
      String(s.threeWayReconciled);

    counts.append(
      group(
        "metrics",

        smtMetric(
          "smt-bom-count",

          "BOM 位号",

          s.bomPlacements
        ),

        smtMetric(
          "smt-cpl-count",

          "CPL 位号",

          s.cplPlacements
        ),

        smtMetric(
          "smt-pcb-count",

          "PCB 回读器件",

          s.pcbPlacements
        ),

        smtMetric(
          "smt-factory-count",

          "计划工厂装配",

          s.factoryPlacements
        ),

        smtMetric(
          "smt-expected-pads",

          "库投影表贴焊盘",

          s.expectedSmdPads
        ),

        smtMetric(
          "smt-observed-pads",

          "PCB 对账表贴焊盘",

          s.observedSmdPads,

          s.threeWayReconciled
            ? "good"
            : "warn"
        ),

        smtMetric(
          "smt-factory-through",

          "工厂插件焊点",

          s.factoryThroughPads
        ),

        metric(
          "完整三方对账",

          s.threeWayReconciled
            ? "已建立"
            : "未建立",

          s.threeWayReconciled
            ? "good"
            : "warn"
        )
      ),

      table(
        [
          "统计范围",

          "SKU",

          "基础库",

          "扩展库",

          "未知"
        ],

        [
          [
            "完整 BOM",

            s.bomSkus.total,

            s.bomSkus.basic,

            s.bomSkus.extended,

            s.bomSkus.unknown
          ],

          [
            "工厂装配",

            s.factorySkus.total,

            s.factorySkus.basic,

            s.factorySkus.extended,

            s.factorySkus.unknown
          ]
        ]
      )
    );

    if (!s.threeWayReconciled) {
      counts.append(
        labeled(
          explain(
            "PCB 三方物理对账尚未建立。库投影统计不可替代实际工程证据。",

            "warn"
          ),

          "smt-incomplete-warning"
        )
      );
    }

    root.append(counts);

    const concerns = labeled(
      panel(
        "阻断项、证据缺口与人工确认"
      ),

      "smt-findings"
    );

    concerns.append(
      group(
        "metrics",

        metric(
          "阻断",

          s.blocking,

          s.blocking ? "bad" : "good"
        ),

        metric(
          "证据缺口",

          s.gaps,

          s.gaps ? "warn" : "good"
        ),

        metric(
          "工程确认",

          s.manualReviewItems,

          s.manualReviewItems ? "warn" : "info"
        )
      ),

      table(
        [
          "等级",

          "位号",

          "检查代码",

          "工程说明"
        ],

        list(report.findings).map(
          item => [
            badge(
              item.level,

              item.level === "BLOCK"
                ? "bad"

                : item.level === "INFO"
                  ? "info"

                  : "warn"
            ),

            item.ref ?? "整板",

            item.code,

            item.detail
          ]
        )
      )
    );

    root.append(concerns);

    const parts = labeled(
      panel(
        "逐器件极性与贴装清单",

        "方向按当前工程顶视坐标表示。贴装系统模型零度仍须人工核对。"
      ),

      "smt-parts"
    );

    parts.append(
      table(
        [
          "位号",

          "立创编号",

          "库别",

          "层 / 旋转",

          "SMD 标记",

          "表贴 / 插件",

          "装配",

          "参考方向",

          "极性检查",

          "物理绑定",

          "详情"
        ],

        list(report.rows).map(row => [
          row.ref,

          row.lcsc,

          row.tier,

          row.layer
            ? `${row.layer} / ${numeric(row.rotation)}°`
            : "未测量",

          row.smdFlag === true
            ? "Yes"
            : row.smdFlag === false
              ? "No"
              : "未测量",

          `${observedCount(row.smdPads)} / ` +
            observedCount(row.throughPads),

          row.dnp
            ? badge("DNP", "neutral")
            : "计划装配",

          smtDirection(
            row.polarity?.observedDirection
          ),

          badge(
            row.polarity?.state ?? "UNMEASURED",

            row.polarity?.state === "MATCH"
              ? "good"

              : row.polarity?.state === "MISMATCH"
                ? "bad"

                : "warn"
          ),

          row.physicalBindingVerified
            ? "已验证"
            : "未建立",

          jsonDetail("焊盘与封装", row)
        ])
      )
    );

    root.append(parts);

    if (report.cam) {
      const c = report.cam;

      const cam = labeled(
        panel(
          "Gerber 与钻孔",

          "本次覆盖板框、钻孔、阻焊和钢网子集，未执行完整异网铜距复算。"
        ),

        "smt-cam"
      );

      cam.append(
        group(
          "metrics",

          metric(
            "板框 / mm",

            `${numeric(c.widthMm, 5)} × ` +
              numeric(c.heightMm, 5)
          ),

          metric(
            "独立孔位",

            observedCount(
              c.physicalHolesInProvidedDrills
            )
          ),

          metric(
            "过孔",

            observedCount(c.vias)
          ),

          metric(
            "金属化槽孔",

            observedCount(c.platedSlots)
          ),

          metric(
            "NPTH",

            observedCount(c.npth)
          ),

          metric(
            "Via 子集",

            c.viaSubsetVerified === true
              ? "已核验"
              : "未测量"
          )
        ),

        jsonDetail(
          "CAM 文件及解析范围",

          c
        )
      );

      root.append(cam);
    }

    smtProcessCards(report, root);

    const production = labeled(
      panel(
        "生产工程确认备注",

        "仅供人工复核与沟通，未经官方贴装预览和工程确认不得直接生产。"
      ),

      "smt-production"
    );

    const notes = (
      r.status === "PASS"

        ? ""

        : "【当前工程未通过全部检查，禁止直接生产】\n"
    ) + report.productionNotes;

    const pre = labeled(
      el("pre", notes),

      "smt-production-notes"
    );

    pre.tabIndex = 0;

    production.append(
      pre,

      button(
        "复制生产备注草稿",

        "smt-copy-notes",

        async () => {
          if (!navigator.clipboard?.writeText) {
            const selection = window.getSelection();

            const range = document.createRange();

            range.selectNodeContents(pre);

            selection?.removeAllRanges();

            selection?.addRange(range);

            notice("已选中备注，请手动复制。");

            return;
          }

          try {
            await navigator.clipboard.writeText(
              notes
            );

            notice("生产备注草稿已复制。", "good");
          } catch {
            notice(
              "浏览器未授权剪贴板，请选中备注手动复制。",

              "warn"
            );
          }
        },

        "quiet"
      )
    );

    root.append(production);

    const evidence = panel(
      "制造证据边界"
    );

    evidence.append(
      explain(
        "M1 原生证据与 M2、M3 专项结果分别保留。" +
        "本次未建立完整制造认证，M4 尚未取证，M5 未实施。" +
        "hardwareRelease=HOLD。",

        "warn"
      ),

      hashLine(
        "BOM SHA-256",

        report.hashes.bomSha256
      ),

      hashLine(
        "CPL SHA-256",

        report.hashes.cplSha256
      ),

      hashLine(
        "Gerber SHA-256",

        report.hashes.gerberSha256
      ),

      hashLine(
        "物理语义 SHA-256",

        report.hashes.physicalSemanticSha256
      )
    );

    root.append(evidence);
  }

  function submitSmt() {
    if (isCompanionSession()) {
      throw new Error(
        "STUDIO_COMPANION_READ_ONLY"
      );
    }

    if (!$("smt-form").reportValidity()) {
      return;
    }

    const mode = $("smt-mode").value;

    const p = mode === "pack"
      ? null
      : requireProject();

    const path = $("smt-manufacturing-path")
      .value.trim();

    const raw = $("smt-dnp").value.trim();

    const refs = raw
      ? raw.split(/[,，]/).map(
          item => item.trim()
        )
      : [];

    if (
      refs.length > 4096 ||

      refs.some(
        ref =>
          !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/
            .test(ref)
      ) ||

      new Set(
        refs.map(ref => ref.toUpperCase())
      ).size !== refs.length
    ) {
      throw new Error("STUDIO_SMT_DNP_INVALID");
    }

    const version = ++smtVersion;

    $("smt-result").replaceChildren();

    return runTask(
      async () => {
        const body = {
          command: "smt-review",

          dnpRefs: refs
        };

        if (p) {
          body.projectId = p.projectId;
        }

        if (mode !== "project") {
          const pack = await api(
            "/api/manufacturing",

            "POST",

            { path }
          );

          body.manufacturingId =
            pack.manufacturingId;

          $("smt-manufacturing-path").value = "";
        }

        return body;
      },

      job => {
        if (version !== smtVersion) {
          return;
        }

        renderSmt(job);
      }
    );
  }

  function bind() {
    for (const item of all("[data-go]")) {
      item.addEventListener("click", () => {
        go(item.dataset.go);
      });
    }

    $("active-project").addEventListener(
      "change",

      event => {
        selectProject(event.target.value);
      }
    );

    $("register-form").addEventListener(
      "submit",

      event => {
        event.preventDefault();

        invoke(
          () => registerPath(
            $("project-path").value.trim()
          )
        );
      }
    );

    on("refresh-projects", () => refresh());

    on("sample-b02", () => sample("B02"));

    on("sample-b03", () => sample("B03"));

    $("smt-form").addEventListener(
      "submit",

      event => {
        event.preventDefault();

        invoke(submitSmt);
      }
    );

    $("smt-form").addEventListener(
      "input",

      smtInputsChanged
    );

    $("smt-mode").addEventListener(
      "change",

      smtInputsChanged
    );

    smtInputsChanged();

    on("doctor", diagnose);

    on("doctor-system", diagnose);

    on("audit-local", () => inspect("audit"));

    on("verify-local", () => inspect("verify"));

    on("audit-single", () => auditReview("single"));

    on("audit-dual", () => auditReview("dual"));

    on("repair-preview", previewRepair);

    on("envelope-defaults", () => {
      fillEnvelope({
        vinMinMv: 4900,

        vinMaxMv: 5000,

        continuousMa: 75,

        peakMa: 180,

        ambientC: 25,

        outputRangeMv: [3135, 3465],

        loadAbsoluteMaximumMv: 3600
      });

      $("batch").value = "5";

      notice(
        "已填入受控开发示例工况，请核对真实负载后勾选确认。",
        "warn"
      );
    });

    on("stockout-ldo", () => {
      $("out-of-stock").value = "C2891839";

      invalidateMigration();
    });

    $("migration-form").addEventListener(
      "input",

      event => {
        if (event.target.id !== "load-confirmed") {
          $("load-confirmed").checked = false;
        }

        invalidateMigration();
      }
    );

    $("migration-form").addEventListener(
      "submit",

      event => {
        event.preventDefault();

        invoke(previewMigration);
      }
    );

    $("envelope-file").addEventListener(
      "change",

      () => invoke(importEnvelope)
    );

    function invalidateCreate() {
      createVersion++;

      $("create-result").replaceChildren();

      createModeNote();
    }

    $("create-form").addEventListener(
      "input",

      invalidateCreate
    );

    $("create-form").addEventListener(
      "change",

      invalidateCreate
    );

    $("create-form").addEventListener(
      "submit",

      event => {
        event.preventDefault();

        invoke(previewCreate);
      }
    );

    on("spec-example", () => {
      $("spec").value = SPEC_EXAMPLE;

      invalidateCreate();
    });

    on("spec-rejection", () => {
      $("spec").value = SPEC_REJECTION;

      invalidateCreate();
    });

    on("models-clear", async () => {
      clearPasswordInputs();

      await api(
        "/api/models",

        "DELETE",

        {}
      );

      revokeModelPreviews();

      await refresh();

      notice(
        "全部模型凭据已清除，未消费的外部审批已撤销。",
        "good"
      );
    });

    on("refresh-jobs", () => refresh());

    on("queue-shortcut", async () => {
      go("system");

      await refresh();

      $("queue-panel").scrollIntoView({
        block: "start"
      });
    });

    on("home-demo", openDemo);

    on("open-demo", openDemo);

    on("close-viewer", closeViewer);

    window.addEventListener(
      "pagehide",

      clearPasswordInputs
    );

    window.addEventListener(
      "focus",

      () => {
        if (sessionValid && !localBusy) {
          invoke(() => refresh());
        }
      }
    );

    setInterval(() => {
      if (!sessionValid) return;

      syncControls();

      const shouldPoll =
        (
          state.busy ||
          isCompanionSession()
        ) &&
        !localBusy &&
        document.visibilityState === "visible";

      if (
        shouldPoll &&
        !statePollInFlight
      ) {
        statePollInFlight = true;

        invoke(
          async () => {
            try {
              await refresh();
            } finally {
              statePollInFlight = false;
            }
          }
        );
      }
    }, 2000);
  }

  async function initialize() {
    if (initialBoot) {
      let response;

      try {
        response = await fetch(
          "/api/bootstrap",

          {
            method: "POST",

            credentials: "same-origin",

            cache: "no-store",

            redirect: "error",

            referrerPolicy: "no-referrer",

            headers: {
              "Content-Type": "application/json"
            },

            body: JSON.stringify({
              boot: initialBoot
            })
          }
        );
      } catch {
        throw new Error("STUDIO_BOOTSTRAP_FAILED");
      }

      if (!response.ok) {
        let data = {};

        try {
          data = await response.json();
        } catch {
          // 保留统一启动错误。
        }

        throw new Error(
          data.error ||
          "STUDIO_BOOTSTRAP_FAILED"
        );
      }

      const data = await response.json();

      if (
        data.authenticated !== true ||
        !/^[A-Za-z0-9_-]{43}$/.test(data.csrf)
      ) {
        throw new Error("STUDIO_BOOTSTRAP_FAILED");
      }

      csrf = data.csrf;

      try {
        sessionStorage.setItem(
          CSRF_NAME,

          csrf
        );
      } catch {
        // 当前页面仍可通过内存令牌正常使用。
      }
    } else {
      try {
        csrf = sessionStorage.getItem(
          CSRF_NAME
        ) || "";
      } catch {
        csrf = "";
      }
    }

    if (!csrf) {
      throw new Error("STUDIO_SESSION_REQUIRED");
    }

    sessionValid = true;

    buildModelPanel("A");

    buildModelPanel("B");

    bind();

    createModeNote();

    await refresh();

    $("session").hidden = true;

    $("studio").hidden = false;

    go("home");

    if (!state.doctor && !state.busy) {
      invoke(diagnose);
    }
  }

  initialize().catch(error => {
    const code = error instanceof Error
      ? error.message
      : String(error);

    if (
      code ===
      "STUDIO_COMPANION_PROJECT_CHANGED"
    ) {
      invalidateSession(
        "伴侣源工程需要重新确认",
        COMPANION_DRIFT_TEXT
      );

      return;
    }

    invalidateSession();
  });
})();
