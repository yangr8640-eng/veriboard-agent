#!/usr/bin/env sh

set -eu

DIR=$(CDPATH= cd -P "$(dirname "$0")" && pwd -P)

if ! command -v node >/dev/null 2>&1; then
  printf '%s\n' \
    '[VeriBoard Studio] 未检测到 Node.js，请安装 Node.js 24 或更高版本。' \
    >&2
  exit 20
fi

if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' \
  >/dev/null 2>&1; then
  printf '%s\n' \
    '[VeriBoard Studio] 当前 Node.js 版本不足，需要 Node.js 24 或更高版本。' \
    >&2
  exit 20
fi

exec node "$DIR/scripts/studio/run.ts" "$@"
