[CmdletBinding()]
param(
    [ValidateSet("check","replay","verify","final-live","final-verify","final-replay")]
    [string]$Mode = "check",
    [string]$RunId,
    [string]$KeyPin,
    [switch]$UnlockHoldout
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$code = 0
function Gate {
    param([string[]]$Arguments)
    & node @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "3C gate failed: $($Arguments -join ' ')"
    }
}
Push-Location -LiteralPath $root
try {
    $v = (& node -p "process.versions.node").Trim()
    if ($LASTEXITCODE -ne 0 -or [version]$v -lt [version]"24.0.0") {
        throw "Node.js >= 24 required"
    }
    $Mode = $Mode.ToLowerInvariant()
    Gate @("scripts/3c/verify-public.ts")
    Gate @("scripts/verify-llm-cache.ts")
    Gate @("--test","benchmarks/stress-3c/test/*.test.ts")
    Gate @("--test","packages/**/test/*.test.ts")
    Gate @("--test","packages/planner/test/enumerate.test.ts","scripts/test-eval-3b-negatives.ts")
    if (Test-Path -LiteralPath "evidence-pack/unseen-3b/summary-live.json") {
        Gate @("scripts/verify-frozen-replay.ts")
    } else {
        Write-Warning "Local 3B historical comparison unavailable; legacy cache hashes checked."
    }
    if ($Mode -like "final-*") {
        if (!$env:VB3C_WITNESS -or !$env:VB3C_PROTOCOL_SHA) {
            throw "External witness directory and protocol commit are required"
        }
        $entry = "benchmarks/stress-3c/src/runner.ts"
        if ($Mode -eq "final-live") {
            if (!$UnlockHoldout) { throw "Explicit one-time authorization required" }
            Gate @("apps/cli/src/index.ts","doctor")
            Gate @($entry,"--split=holdout","--llm=live","--unlock-holdout")
        } elseif ($Mode -eq "final-verify") {
            Gate @($entry,"--split=holdout","--verify")
        } else {
            Gate @("apps/cli/src/index.ts","doctor")
            Gate @($entry,"--split=holdout","--llm=replay")
        }
    } elseif ($Mode -ne "check") {
        Gate @("scripts/verify-llm-cache.ts","--require-3c")
        if ($Mode -eq "verify") {
            if (!$RunId -or !$KeyPin) { throw "External RunId and KeyPin required" }
            Gate @("scripts/3c/accept-dev.ts","verify",$RunId,$KeyPin)
        } else {
            Gate @("apps/cli/src/index.ts","doctor")
            Gate @("scripts/3c/accept-dev.ts","replay")
        }
        Gate @("scripts/verify-llm-cache.ts","--require-3c")
    }
    Write-Host "3C $Mode gates passed."
}
catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    $code = 1
}
finally {
    Pop-Location
}
exit $code
