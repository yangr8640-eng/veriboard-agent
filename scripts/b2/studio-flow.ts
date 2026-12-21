import assert from "node:assert/strict";

import {
  CdpClient,
} from "./cdp.ts";

import {
  sleep,
} from "./process.ts";

import {
  privacyProbeScript,
  REDACT_PUBLIC_NODES,
  type BrowserPrivacyProbeResult,
} from "./privacy.ts";

export interface AuditStage {
  cardStatus: "BLOCKED";
  nativeMeasuredCount: number;
  hasZeroB: true;
  hasFindings: true;
  schDrc: 0;
  pcbDrc: 0;
  ratlines: 0;
}

export interface RepairOperation {
  id: string;
  target: "VBUS" | "3V3";
  checked: boolean;
}

export interface PreviewStage {
  cardStatus: "DRY_RUN";
  operations: RepairOperation[];
  selectedCountText: string;
  confirmText: string;
  confirmDisabled: true;
}

export interface SelectStage {
  selectedCountText: string;
  selectedOpIds: string[];
  selectedTargets: string[];
  uncheckedTargets: string[];
  confirmDisabled: false;
}

export interface AppliedStage {
  cardStatus: "PASS";
  operationStatus: "PASS";
  boardStatus: "BLOCKED";
  partialWarningVisible: true;
  mentions3V3: true;
  remainingOperationCount: 1;
  nativeZeroAfter: true;
  resultPathNodesObserved: number;
}

export async function waitFor<T>(
  page: CdpClient,
  expression: string,
  predicate: (value: T) => boolean,
  timeoutMs = 30_000,
  label = "WAIT"
): Promise<T> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const value =
      await page.evaluate<T>(expression);

    if (predicate(value)) {
      return value;
    }

    await sleep(100);
  }

  throw new Error(
    `B2_STUDIO_WAIT_TIMEOUT_${label}`
  );
}

async function click(
  page: CdpClient,
  selector: string
): Promise<void> {
  const clicked =
    await page.evaluate<boolean>(
      `(() => {
        const element =
          document.querySelector(
            ${JSON.stringify(selector)}
          );

        if (!element) return false;

        element.click();
        return true;
      })()`
    );

  assert.equal(
    clicked,
    true,
    "B2_STUDIO_SELECTOR_MISSING"
  );
}

async function setInputValue(
  page: CdpClient,
  selector: string,
  value: string
): Promise<void> {
  const changed =
    await page.evaluate<boolean>(
      `(() => {
        const element =
          document.querySelector(
            ${JSON.stringify(selector)}
          );

        if (!(element instanceof HTMLInputElement)) {
          return false;
        }

        const setter =
          Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value"
          )?.set;

        if (!setter) return false;

        setter.call(
          element,
          ${JSON.stringify(value)}
        );

        element.dispatchEvent(
          new Event("input", { bubbles: true })
        );

        element.dispatchEvent(
          new Event("change", { bubbles: true })
        );

        return true;
      })()`
    );

  assert.equal(
    changed,
    true,
    "B2_STUDIO_INPUT_MISSING"
  );
}

async function assertPrivacy(
  page: CdpClient
): Promise<BrowserPrivacyProbeResult> {
  await page.evaluate(REDACT_PUBLIC_NODES);

  const result =
    await page.evaluate<BrowserPrivacyProbeResult>(
      privacyProbeScript()
    );

  if (!result.ok) {
    throw new Error(
      [
        "B2_STUDIO_PRIVACY_PROBE_FAILED",
        result.reason ?? "UNKNOWN",
        result.elementTag ?? "DOCUMENT",
        result.elementId ?? "",
      ].join("_")
    );
  }

  return result;
}

export async function prepareStudio(
  page: CdpClient,
  manifestPath: string
): Promise<void> {
  await waitFor<boolean>(
    page,
    `(() => {
      const studio =
        document.getElementById("studio");

      const register =
        document.getElementById(
          "register-project"
        );

      const doctor =
        document.getElementById(
          "doctor-result"
        );

      return Boolean(
        studio &&
        !studio.hidden &&
        register &&
        !register.disabled &&
        doctor &&
        doctor.textContent &&
        doctor.textContent.trim()
      );
    })()`,
    Boolean,
    240_000,
    "INITIAL_DOCTOR"
  );

  const submitted =
    await page.evaluate<boolean>(
      `(() => {
        const input =
          document.getElementById(
            "project-path"
          );

        const form =
          document.getElementById(
            "register-form"
          );

        if (
          !(input instanceof HTMLInputElement) ||
          !(form instanceof HTMLFormElement)
        ) {
          return false;
        }

        const setter =
          Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value"
          )?.set;

        if (!setter) return false;

        setter.call(
          input,
          ${JSON.stringify(manifestPath)}
        );

        input.dispatchEvent(
          new Event("input", { bubbles: true })
        );

        input.dispatchEvent(
          new Event("change", { bubbles: true })
        );

        form.requestSubmit();
        return true;
      })()`
    );

  assert.equal(
    submitted,
    true,
    "B2_REGISTER_FORM_MISSING"
  );

  await waitFor<boolean>(
    page,
    `(() => {
      const items =
        document.querySelectorAll(
          "#project-list .project-item"
        );

      const active =
        document.getElementById(
          "active-project"
        );

      return (
        items.length === 1 &&
        Boolean(
          active &&
          "value" in active &&
          active.value
        )
      );
    })()`,
    Boolean,
    240_000,
    "PROJECT_REGISTER"
  );

  await setInputValue(
    page,
    "#project-path",
    ""
  );

  await assertPrivacy(page);
}

function metricExpression(
  rootSelector: string,
  measurement: string
): string {
  return `(() => {
    const element =
      document.querySelector(
        ${JSON.stringify(
          `${rootSelector} ` +
          `[data-measurement="${measurement}"]` +
          `[data-state="MEASURED"] strong`
        )}
      );

    if (!element) return null;

    const value =
      Number(element.textContent?.trim());

    return Number.isFinite(value)
      ? value
      : null;
  })()`;
}

export async function audit(
  page: CdpClient
): Promise<AuditStage> {
  await click(page, "#nav-audit");

  await waitFor<boolean>(
    page,
    `(() => {
      const element =
        document.getElementById(
          "view-audit"
        );

      return Boolean(
        element &&
        !element.hidden
      );
    })()`,
    Boolean,
    30_000,
    "AUDIT_VIEW"
  );

  await click(page, "#audit-local");

  const nativeMeasuredCount =
    await waitFor<number>(
      page,
      `(() => document.querySelectorAll(
        "#audit-native " +
        "[data-state='MEASURED']"
      ).length)()`,
      (value) => value === 3,
      240_000,
      "AUDIT_NATIVE"
    );

  const values =
    await waitFor<{
      schDrc: number | null;
      pcbDrc: number | null;
      ratlines: number | null;
      cardStatus: string;
      hasFindings: boolean;
    }>(
      page,
      `(() => ({
        schDrc: ${metricExpression(
          "#audit-native",
          "schDrc"
        )},
        pcbDrc: ${metricExpression(
          "#audit-native",
          "pcbDrc"
        )},
        ratlines: ${metricExpression(
          "#audit-native",
          "ratlines"
        )},
        cardStatus:
          (
            document.getElementById(
              "audit-result"
            )?.textContent ?? ""
          ).includes("BLOCKED")
            ? "BLOCKED"
            : "UNKNOWN",
        hasFindings:
          /VBUS/i.test(
            document.getElementById(
              "audit-result"
            )?.textContent ?? ""
          ) &&
          /3V3/i.test(
            document.getElementById(
              "audit-result"
            )?.textContent ?? ""
          )
      }))()`,
      (value) =>
        value.schDrc === 0 &&
        value.pcbDrc === 0 &&
        value.ratlines === 0 &&
        value.cardStatus === "BLOCKED" &&
        value.hasFindings,
      240_000,
      "AUDIT_RESULT"
    );

  return {
    cardStatus: "BLOCKED",
    nativeMeasuredCount,
    hasZeroB: true,
    hasFindings: true,
    schDrc: values.schDrc as 0,
    pcbDrc: values.pcbDrc as 0,
    ratlines: values.ratlines as 0,
  };
}

export async function previewRepair(
  page: CdpClient
): Promise<PreviewStage> {
  await click(page, "#nav-repair");

  await waitFor<boolean>(
    page,
    `(() => {
      const element =
        document.getElementById(
          "view-repair"
        );

      return Boolean(
        element &&
        !element.hidden
      );
    })()`,
    Boolean,
    30_000,
    "REPAIR_VIEW"
  );

  await click(page, "#repair-preview");

  const operations =
    await waitFor<RepairOperation[]>(
      page,
      `(() => Array.from(
        document.querySelectorAll(
          "#repair-operations " +
          "input[type=checkbox]"
        )
      ).map((input) => ({
        id: input.dataset.opId ?? "",
        target: input.dataset.target ?? "",
        checked: input.checked
      })))()`,
      (value) =>
        value.length === 2 &&
        value.every(
          (operation) =>
            /^op_[0-9a-f]{64}$/.test(
              operation.id
            ) &&
            (
              operation.target === "VBUS" ||
              operation.target === "3V3"
            ) &&
            operation.checked === false
        ),
      240_000,
      "REPAIR_PREVIEW"
    );

  const state =
    await page.evaluate<{
      cardStatus: string;
      selectedCountText: string;
      confirmText: string;
      confirmDisabled: boolean;
    }>(
      `(() => {
        const result =
          document.getElementById(
            "repair-result"
          );

        const count =
          document.getElementById(
            "repair-selected-count"
          );

        const confirm =
          document.getElementById(
            "repair-confirm"
          );

        const text =
          result?.textContent ?? "";

        return {
          cardStatus:
            text.includes("DRY_RUN")
              ? "DRY_RUN"
              : "UNKNOWN",
          selectedCountText:
            count?.textContent?.trim() ?? "",
          confirmText:
            confirm?.textContent?.trim() ?? "",
          confirmDisabled:
            confirm instanceof HTMLButtonElement
              ? confirm.disabled
              : true
        };
      })()`
    );

  assert.equal(state.cardStatus, "DRY_RUN");
  assert.equal(state.confirmDisabled, true);
  assert.equal(
    state.confirmText,
    "在隔离副本执行所选 ECO"
  );

  return {
    cardStatus: "DRY_RUN",
    operations,
    selectedCountText:
      state.selectedCountText,
    confirmText: state.confirmText,
    confirmDisabled: true,
  };
}

export async function prepareSelection(
  page: CdpClient
): Promise<void> {
  await click(page, "#repair-none");

  await waitFor<boolean>(
    page,
    `(() => Array.from(
      document.querySelectorAll(
        "#repair-operations " +
        "input[type=checkbox]"
      )
    ).every(
      (input) => input.checked === false
    ))()`,
    Boolean,
    30_000,
    "REPAIR_NONE"
  );
}

export async function clickVbus(
  page: CdpClient
): Promise<SelectStage> {
  const clicked =
    await page.evaluate<boolean>(
      `(() => {
        const input =
          document.querySelector(
            "#repair-operations " +
            "input[data-target='VBUS']"
          );

        if (!(input instanceof HTMLInputElement)) {
          return false;
        }

        input.click();
        return true;
      })()`
    );

  assert.equal(
    clicked,
    true,
    "B2_VBUS_CHECKBOX_MISSING"
  );

  const state =
    await waitFor<{
      selectedCountText: string;
      selectedOpIds: string[];
      selectedTargets: string[];
      uncheckedTargets: string[];
      confirmDisabled: boolean;
    }>(
      page,
      `(() => {
        const inputs = Array.from(
          document.querySelectorAll(
            "#repair-operations " +
            "input[type=checkbox]"
          )
        );

        const selected =
          inputs.filter(
            (input) => input.checked
          );

        const unchecked =
          inputs.filter(
            (input) => !input.checked
          );

        const count =
          document.getElementById(
            "repair-selected-count"
          );

        const confirm =
          document.getElementById(
            "repair-confirm"
          );

        return {
          selectedCountText:
            count?.textContent?.trim() ?? "",
          selectedOpIds:
            selected.map(
              (input) =>
                input.dataset.opId ?? ""
            ),
          selectedTargets:
            selected.map(
              (input) =>
                input.dataset.target ?? ""
            ),
          uncheckedTargets:
            unchecked.map(
              (input) =>
                input.dataset.target ?? ""
            ),
          confirmDisabled:
            confirm instanceof HTMLButtonElement
              ? confirm.disabled
              : true
        };
      })()`,
      (value) =>
        value.selectedOpIds.length === 1 &&
        value.selectedTargets.length === 1 &&
        value.selectedTargets[0] === "VBUS" &&
        value.uncheckedTargets.length === 1 &&
        value.uncheckedTargets[0] === "3V3" &&
        value.confirmDisabled === false,
      30_000,
      "SELECT_VBUS"
    );

  assert.match(
    state.selectedOpIds[0] ?? "",
    /^op_[0-9a-f]{64}$/
  );

  return {
    selectedCountText:
      state.selectedCountText,
    selectedOpIds:
      state.selectedOpIds,
    selectedTargets: ["VBUS"],
    uncheckedTargets: ["3V3"],
    confirmDisabled: false,
  };
}

export async function selectVbus(
  page: CdpClient
): Promise<SelectStage> {
  await prepareSelection(page);
  return clickVbus(page);
}

export async function confirmSelectedEco(
  page: CdpClient
): Promise<AppliedStage> {
  await click(page, "#repair-confirm");

  const state =
    await waitFor<{
      operationStatus: string;
      boardStatus: string;
      partialWarningVisible: boolean;
      mentions3V3: boolean;
      remainingOperationCount: number | null;
      nativeZeroAfter: boolean;
      resultPathNodesObserved: number;
      cardStatus: string;
    }>(
      page,
      `(() => {
        const result =
          document.getElementById(
            "repair-result"
          );

        const operation =
          document.querySelector(
            "#repair-operation-status strong"
          );

        const board =
          document.querySelector(
            "#repair-board-status strong"
          );

        const warning =
          document.getElementById(
            "repair-partial-warning"
          );

        const resultText =
          result?.textContent ?? "";

        const remainingMetric =
          Array.from(
            document.querySelectorAll(
              "#repair-result .metric"
            )
          ).find((metric) =>
            (
              metric.querySelector("small")
                ?.textContent ?? ""
            ).trim() === "剩余线宽项"
          );

        const structuredText =
          remainingMetric
            ?.querySelector("strong")
            ?.textContent
            ?.trim() ?? "";

        const structuredValue =
          /^\\d+$/.test(structuredText)
            ? Number(structuredText)
            : null;

        const fallback =
          resultText.match(
            /剩余线宽项\\s*(\\d+)/
          );

        const remainingOperationCount =
          structuredValue ??
          (
            fallback
              ? Number(fallback[1])
              : null
          );

        const nativeZeroAfter =
          ${metricExpression(
            "#repair-result",
            "schDrc"
          )} === 0 &&
          ${metricExpression(
            "#repair-result",
            "pcbDrc"
          )} === 0 &&
          ${metricExpression(
            "#repair-result",
            "ratlines"
          )} === 0;

        const pathPattern =
          new RegExp(
            ${JSON.stringify(
              String.raw`[A-Za-z]:[\\/]`
            )}
          );

        const resultPathNodes =
          Array.from(
            document.querySelectorAll(
              "#repair-result code, " +
              "#repair-result pre, " +
              "#repair-result .hash-line code, " +
              "#audit-result code, " +
              "#audit-result pre"
            )
          ).filter((node) => {
            const text =
              node.textContent?.trim() ?? "";

            return (
              pathPattern.test(text) ||
              text.startsWith("/") ||
              (
                text.charCodeAt(0) === 92 &&
                text.charCodeAt(1) === 92
              )
            );
          }).length;

        return {
          operationStatus:
            operation?.textContent?.trim() ?? "",
          boardStatus:
            board?.textContent?.trim() ?? "",
          partialWarningVisible:
            warning
              ? !warning.hidden
              : false,
          mentions3V3:
            /3V3/i.test(resultText),
          remainingOperationCount,
          nativeZeroAfter,
          resultPathNodesObserved:
            resultPathNodes,
          cardStatus:
            resultText.includes("PASS")
              ? "PASS"
              : "UNKNOWN"
        };
      })()`,
      (value) =>
        value.operationStatus === "PASS" &&
        value.boardStatus === "BLOCKED" &&
        value.partialWarningVisible &&
        value.mentions3V3 &&
        value.remainingOperationCount === 1 &&
        value.nativeZeroAfter,
      420_000,
      "REPAIR_APPLY"
    );

  assert(
    state.resultPathNodesObserved >= 1,
    "B2_RESULT_PATH_NODE_NOT_OBSERVED"
  );

  return {
    cardStatus: "PASS",
    operationStatus: "PASS",
    boardStatus: "BLOCKED",
    partialWarningVisible: true,
    mentions3V3: true,
    remainingOperationCount: 1,
    nativeZeroAfter: true,
    resultPathNodesObserved:
      state.resultPathNodesObserved,
  };
}

export async function assertNoTestDouble(
  page: CdpClient
): Promise<void> {
  const marker = [
    "CONTROLLED",
    "_UI",
    "_TEST_DOUBLE",
  ].join("");

  const found =
    await page.evaluate<boolean>(
      `(() => document.documentElement.outerHTML.includes(
        ${JSON.stringify(marker)}
      ))()`
    );

  assert.equal(
    found,
    false,
    "B2_ENGINEERING_SERVICE_DOUBLE_MARKER"
  );
}

export async function assertCleanPrivacy(
  page: CdpClient
): Promise<void> {
  await assertNoTestDouble(page);
  await assertPrivacy(page);
}
