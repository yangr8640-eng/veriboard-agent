import {
  publicPrivacyPatterns,
} from "./protocol.ts";

const pathPatternSource =
  String.raw`[A-Za-z]:[\\/]`;

export const REDACT_PUBLIC_NODES = `(() => {
  const pathPattern = new RegExp(
    ${JSON.stringify(pathPatternSource)}
  );

  const roots = [
    ...document.querySelectorAll(
      "#project-list, " +
      ".project-context, " +
      "#audit-result, " +
      "#repair-result"
    )
  ];

  const candidates = [];

  for (const root of roots) {
    const walker = document.createTreeWalker(
      root,
      NodeFilter.SHOW_TEXT
    );

    while (walker.nextNode()) {
      const textNode = walker.currentNode;
      const value = textNode.textContent ?? "";

      if (
        pathPattern.test(value) ||
        value.trim().startsWith("/") ||
        (
          value.charCodeAt(0) === 92 &&
          value.charCodeAt(1) === 92
        )
      ) {
        candidates.push(textNode);
      }
    }
  }

  let removed = 0;

  for (const textNode of candidates) {
    const element = textNode.parentElement;

    if (!element) continue;

    const target =
      element.closest(
        "code, pre, .hash-line, .mono"
      ) ?? element;

    target.replaceChildren();
    removed++;
  }

  return removed;
})()`;

export interface BrowserPrivacyProbeResult {
  ok: boolean;
  reason?: string;
  elementTag?: string;
  elementId?: string;
  ruleIndex?: number;
  scrollY?: number;
  height?: number;
  width?: number;
  viewport?: number;
}

export function privacyProbeScript(): string {
  const rules = publicPrivacyPatterns().map(
    (pattern) => [
      pattern.source,
      pattern.flags,
    ]
  );

  return `(() => {
    const info = (element) => ({
      elementTag:
        element?.tagName ?? "DOCUMENT",
      elementId:
        element?.id ?? ""
    });

    const pathPattern =
      new RegExp(
        ${JSON.stringify(pathPatternSource)}
      );

    const fields = Array.from(
      document.querySelectorAll(
        "input, textarea"
      )
    );

    const pathRoots = [
      document.documentElement,
      ...document.querySelectorAll(
        "#project-list, " +
        ".project-context, " +
        "#audit-result, " +
        "#repair-result"
      )
    ];

    for (const field of fields) {
      const value =
        "value" in field
          ? field.value
          : "";

      if (
        pathPattern.test(value) ||
        value.startsWith("/") ||
        (
          value.charCodeAt(0) === 92 &&
          value.charCodeAt(1) === 92
        )
      ) {
        return {
          ok: false,
          reason: "PROJECT_PATH",
          ...info(field)
        };
      }
    }

    for (const root of pathRoots) {
      const walker = document.createTreeWalker(
        root,
        NodeFilter.SHOW_TEXT
      );

      while (walker.nextNode()) {
        const textNode = walker.currentNode;
        const value =
          textNode.textContent ?? "";

        if (
          pathPattern.test(value) ||
          value.trim().startsWith("/") ||
          (
            value.charCodeAt(0) === 92 &&
            value.charCodeAt(1) === 92
          )
        ) {
          return {
            ok: false,
            reason: "PROJECT_PATH",
            ...info(textNode.parentElement)
          };
        }
      }
    }

    if (
      location.hash !== "" ||
      location.search !== "" ||
      location.pathname !== "/" ||
      location.hostname !== "127.0.0.1" ||
      document.cookie !== "" ||
      localStorage.length !== 0 ||
      document.visibilityState !== "visible"
    ) {
      return {
        ok: false,
        reason: "SESSION",
        ...info(document.documentElement)
      };
    }

    const storageKeys =
      Object.keys(sessionStorage);

    if (
      storageKeys.length !== 1 ||
      storageKeys[0] !== "vb-studio-csrf"
    ) {
      return {
        ok: false,
        reason: "STORAGE",
        ...info(document.documentElement)
      };
    }

    const csrf =
      sessionStorage.getItem(storageKeys[0]);

    if (
      !csrf ||
      !/^[A-Za-z0-9_-]{43}$/.test(csrf)
    ) {
      return {
        ok: false,
        reason: "CSRF",
        ...info(document.documentElement)
      };
    }

    if (
      Array.from(
        document.querySelectorAll("iframe")
      ).some((frame) =>
        !frame.hidden ||
        frame.hasAttribute("srcdoc") ||
        frame.hasAttribute("src")
      )
    ) {
      return {
        ok: false,
        reason: "FRAME",
        ...info(document.querySelector("iframe"))
      };
    }

    const projectPath =
      document.querySelector("#project-path");

    const manufacturingPath =
      document.querySelector(
        "#smt-manufacturing-path"
      );

    if (
      (projectPath &&
        "value" in projectPath &&
        projectPath.value !== "") ||
      (manufacturingPath &&
        "value" in manufacturingPath &&
        manufacturingPath.value !== "") ||
      fields.some((field) =>
        field.type === "password" &&
        field.value !== ""
      )
    ) {
      return {
        ok: false,
        reason: "INPUT",
        ...info(
          fields.find(
            (field) =>
              field.type === "password" &&
              field.value !== ""
          )
        )
      };
    }

    const source = [
      document.title,
      document.documentElement.outerHTML,
      document.body.innerText,
      ...fields.map((field) => field.value)
    ].join("\\n");

    if (source.includes(csrf)) {
      return {
        ok: false,
        reason: "SECRET",
        ...info(document.documentElement)
      };
    }

    const serializedRules =
      ${JSON.stringify(rules)};

    for (
      let index = 0;
      index < serializedRules.length;
      index++
    ) {
      const [sourceText, flags] =
        serializedRules[index];

      const pattern =
        new RegExp(sourceText, flags);

      for (const field of fields) {
        const value =
          "value" in field
            ? field.value
            : "";

        if (pattern.test(value)) {
          return {
            ok: false,
            reason: "RULE_" + index,
            ruleIndex: index,
            ...info(field)
          };
        }
      }

      if (pattern.test(source)) {
        return {
          ok: false,
          reason: "RULE_" + index,
          ruleIndex: index,
          ...info(document.documentElement)
        };
      }
    }

    return {
      ok: true,
      scrollY: Math.round(window.scrollY),
      height: document.documentElement.scrollHeight,
      width: window.innerWidth,
      viewport: window.innerHeight
    };
  })()`;
}
