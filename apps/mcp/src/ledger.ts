import {
  randomBytes,
} from "node:crypto";

import {
  contentHash,
} from "../../engineering-service/src/plan.ts";

import {
  HASH,

  McpFault,

  OP,

  requireMcp,

  type Action,

  type Arguments,
} from "./schema.ts";

export const PREVIEW_TTL_MS = 600_000;

export interface PlanScope {
  action: Action;

  project: string;

  projectId: string;

  sourceTreeSha256: string;

  constraintsSha256: string;
}

export interface Preview {
  previewId: string;

  planSha256: string;

  selectedOpIds: string[];

  scope: PlanScope;

  restricted: boolean;

  expiresAt: number;
}

export function sameIds(
  left: readonly string[],

  right: readonly string[]
): boolean {
  if (left.length !== right.length) {
    return false;
  }

  const a = [...left].sort();

  const b = [...right].sort();

  return a.every(
    (v, i) => v === b[i]
  );
}

export function makeScope(
  action: Action,

  project: string,

  projectId: string,

  sourceTreeSha256: string,

  args: Arguments
): PlanScope {
  requireMcp(
    HASH.test(sourceTreeSha256),

    "INVALID_SOURCE_TREE"
  );

  return {
    action,

    project,

    projectId,

    sourceTreeSha256,

    constraintsSha256: contentHash({
      domain: "veriboard-mcp-constraints-v1",

      action,

      envelope: args.envelope ?? null,

      batch: action === "migrate"
        ? args.batch ?? 100
        : null,

      outOfStock: action === "migrate"
        ? [...(args.outOfStock ?? [])].sort()
        : [],

      llm: "off",
    }),
  };
}

export class PreviewLedger {
  readonly #entries =
    new Map<string, Preview>();

  readonly #now: () => number;

  constructor(
    now: () => number = () => performance.now()
  ) {
    this.#now = now;
  }

  clear(): void {
    this.#entries.clear();
  }

  revoke(project: string): void {
    this.#entries.delete(project);
  }

  issue(
    scope: PlanScope,

    planSha256: string,

    selectedOpIds: readonly string[],

    restricted: boolean
  ) {
    requireMcp(
      HASH.test(planSha256) &&

      selectedOpIds.length > 0 &&
      selectedOpIds.length <= 256 &&

      selectedOpIds.every(
        (id) => OP.test(id)
      ) &&

      new Set(selectedOpIds).size ===
        selectedOpIds.length,

      "INVALID_ISSUED_PLAN"
    );

    const entry: Preview = {
      previewId:
        randomBytes(32).toString("hex"),

      planSha256,

      selectedOpIds:
        [...selectedOpIds].sort(),

      scope: structuredClone(scope),

      restricted,

      expiresAt: this.#now() + PREVIEW_TTL_MS,
    };

    this.#entries.set(
      scope.project,

      entry
    );

    return {
      previewId: entry.previewId,

      planSha256,

      selectedOpIds:
        [...entry.selectedOpIds],

      expiresInMs: PREVIEW_TTL_MS,

      requiresHumanConfirmation: true,
    };
  }

  /**
   * 只在完整匹配后消费。
   * 消费发生在任何异步工程执行之前。
   */
  consume(
    scope: PlanScope,

    args: Arguments,

    intent: "apply" | "restrict"
  ): Preview {
    const current =
      this.#entries.get(scope.project);

    requireMcp(
      current &&

      current.previewId === args.previewId,

      "PREVIEW_NOT_FOUND_OR_CONSUMED"
    );

    if (this.#now() >= current.expiresAt) {
      this.revoke(scope.project);

      throw new McpFault(
        "PREVIEW_EXPIRED"
      );
    }

    requireMcp(
      current.scope.action === scope.action &&

      current.scope.projectId === scope.projectId &&

      current.scope.sourceTreeSha256 ===
        scope.sourceTreeSha256 &&

      current.scope.constraintsSha256 ===
        scope.constraintsSha256 &&

      current.planSha256 === args.planSha256,

      "PREVIEW_BINDING_MISMATCH"
    );

    const selected = args.selectedOpIds;

    requireMcp(
      selected &&
        selected.length > 0 &&
        selected.every((id) => OP.test(id)) &&
        new Set(selected).size === selected.length,

      "INVALID_SELECTION"
    );

    if (intent === "apply") {
      requireMcp(
        args.dryRun === false &&

          sameIds(
            current.selectedOpIds,

            selected
          ),

        "SELECTION_REPREVIEW_REQUIRED"
      );
    } else {
      const available = new Set(
        current.selectedOpIds
      );

      requireMcp(
        args.dryRun === true &&

          !current.restricted &&

          selected.length <
            current.selectedOpIds.length &&

          selected.every(
            (id) => available.has(id)
          ),

        "INVALID_RESTRICTED_SELECTION"
      );
    }

    this.revoke(scope.project);

    return structuredClone(current);
  }
}
