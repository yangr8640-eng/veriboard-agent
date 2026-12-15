import assert from "node:assert/strict";

import childProcess from "node:child_process";

import { Socket } from "node:net";

import { syncBuiltinESMExports } from "node:module";

import { basename } from "node:path";

import {
  samePath,
} from "../../apps/project-workspace/src/tree.ts";

export function allowedEditorCommand(
  args: readonly string[]
): boolean {
  if (
    args.length === 1 &&
    (
      args[0] === "--help" ||
      args[0] === "doctor"
    )
  ) return true;

  if (
    args.length === 2 &&
    (
      (
        args[0] === "mode" &&
        args[1] === "query"
      ) ||
      (
        args[0] === "session" &&
        args[1] === "list"
      )
    )
  ) return true;

  if (
    args.length === 5 &&
    args[0] === "open" &&
    args[1] === "--path" &&
    typeof args[2] === "string" &&
    /\.eprj3$/i.test(args[2]) &&
    args[3] === "--headless" &&
    args[4] === "true"
  ) return true;

  if (
    args.length === 6 &&
    args[0] === "session" &&
    args[1] === "close" &&
    args[2] === "--session" &&
    Boolean(args[3]) &&
    args[4] === "--destroy" &&
    args[5] === "true"
  ) return true;

  if (
    args[0] === "format" &&
    args[1] === "validate" &&
    args[2] === "--file" &&
    typeof args[3] === "string" &&
    /\.(esch2|epcb2)$/i.test(args[3])
  ) {
    if (
      args.length === 6 &&
      args[4] === "--max-problems" &&
      (
        args[5] === "5000" ||
        args[5] === "10000"
      )
    ) return true;

    if (
      args.length === 6 &&
      args[4] === "--lenient" &&
      args[5] === "true"
    ) return true;

    if (
      args.length === 8 &&
      args[4] === "--max-problems" &&
      args[5] === "10000" &&
      args[6] === "--lenient" &&
      args[7] === "true"
    ) return true;

    return false;
  }

  if (
    args.length === 9 &&
    args[0] === "invoke" &&
    args[1] === "--session" &&
    Boolean(args[2]) &&
    args[3] === "--code-file" &&
    /^veriboard_invoke_[a-f0-9-]+\.js$/i
      .test(basename(args[4]!)) &&
    args[5] === "--args" &&
    typeof args[6] === "string" &&
    args[7] === "--timeout" &&
    /^[0-9]+$/.test(args[8]!)
  ) return true;

  return false;
}

export function allowedGitRead(
  args: readonly string[]
): boolean {
  return (
    args[0] === "--no-replace-objects" &&
    args[1] === "-C" &&
    typeof args[2] === "string" &&
    (
      args[3] === "rev-parse" ||
      args[3] === "ls-tree" ||
      args[3] === "cat-file" ||
      (
        args[3] === "config" &&
        args[4] === "--local" &&
        args[5] === "--get" &&
        args[6] === "remote.origin.url" &&
        args.length === 7
      )
    )
  );
}

export function installProbeFence(
  editorBinary: string,

  authorizeEditor:
    (argv: readonly string[]) => boolean =
      () => true
) {
  const restores: Array<() => void> = [];

  let blockedCalls = 0;
  let editorCliCalls = 0;
  let gitReads = 0;

  let restored = false;

  function block(): never {
    blockedCalls++;

    throw new Error("FORBIDDEN_RUNTIME_CALL");
  }

  function replace(
    target: object,
    property: string,

    allow: (
      args: unknown[]
    ) => boolean
  ) {
    const descriptor =
      Object.getOwnPropertyDescriptor(
        target,
        property
      );

    assert(
      descriptor &&
        "value" in descriptor &&
        typeof descriptor.value === "function",

      "RUNTIME_GUARD_HOOK_UNAVAILABLE"
    );

    const original = descriptor.value;

    const guarded = new Proxy(original, {
      apply(fn, receiver, args: unknown[]) {
        if (!allow(args)) block();

        return Reflect.apply(
          fn,
          receiver,
          args
        );
      },
    });

    Object.defineProperty(
      target,
      property,
      {
        ...descriptor,
        value: guarded,
      }
    );

    restores.push(() => {
      Object.defineProperty(
        target,
        property,
        descriptor
      );
    });
  }

  function restore(): void {
    if (restored) return;

    restored = true;

    for (const undo of restores.reverse()) {
      undo();
    }

    syncBuiltinESMExports();
  }

  try {
    for (const method of [
      "exec",
      "execSync",
      "execFile",
      "spawnSync",
      "fork",
    ]) {
      replace(
        childProcess,
        method,
        () => false
      );
    }

    replace(
      childProcess,
      "spawn",

      (args) => {
        const [file, argv, options] = args;

        if (
          typeof file !== "string" ||
          !samePath(file, editorBinary) ||
          !Array.isArray(argv) ||
          !argv.every(
            (arg) => typeof arg === "string"
          ) ||
          (
            options &&
            typeof options === "object" &&
            "shell" in options &&
            options.shell !== false
          ) ||
          !allowedEditorCommand(argv) ||
          !authorizeEditor(argv)
        ) {
          return false;
        }

        editorCliCalls++;

        return true;
      }
    );

    replace(
      childProcess,
      "execFileSync",

      (args) => {
        const [file, argv, options] = args;

        if (
          file !== "git" ||
          !Array.isArray(argv) ||
          !argv.every(
            (arg) => typeof arg === "string"
          ) ||
          !allowedGitRead(argv) ||
          !options ||
          typeof options !== "object" ||
          !("shell" in options) ||
          options.shell !== false
        ) {
          return false;
        }

        gitReads++;

        return true;
      }
    );

    replace(
      globalThis,
      "fetch",
      () => false
    );

    replace(
      Socket.prototype,
      "connect",
      () => false
    );

    syncBuiltinESMExports();
  } catch (error) {
    restore();
    throw error;
  }

  return {
    snapshot() {
      return {
        blockedCalls,
        editorCliCalls,
        gitReads,
      };
    },

    restore,
  };
}
