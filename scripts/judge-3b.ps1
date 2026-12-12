[CmdletBinding()]
param(
    [ValidateSet("live", "replay")]
    [string]$Llm = "replay",
    [switch]$SkipLegacyJudge
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$oldNodeOptions = $env:NODE_OPTIONS
$expectedHash = "ea2b30525c9629e7c9af8a6cccffe7b2251d00e1003365d6fa308a42baf61b6c"
$exitCode = 0

function Invoke-Gate {
    param(
        [string]$Name,
        [string]$Program,
        [string[]]$Arguments
    )
    Write-Host "`n=== $Name ===" -ForegroundColor Cyan
    & $Program @Arguments
    $code = $LASTEXITCODE
    if ($code -ne 0) {
        throw "$Name failed (exit code $code)"
    }
}

Push-Location -LiteralPath $root
try {
    $nodeVersion = (& node -p "process.versions.node").Trim()
    if ($LASTEXITCODE -ne 0 -or [version]$nodeVersion -lt [version]"22.6.0") {
        throw "Node.js >= 22.6.0 required"
    }
    Write-Host "Node.js $nodeVersion" -ForegroundColor Green

    if ([version]$nodeVersion -lt [version]"22.18.0" -or
        ([version]$nodeVersion -ge [version]"23.0.0" -and
         [version]$nodeVersion -lt [version]"23.6.0")) {
        $env:NODE_OPTIONS = "$oldNodeOptions --experimental-strip-types".Trim()
    }

    $Llm = $Llm.ToLowerInvariant()
    Invoke-Gate "Unit tests and geometric enumeration" "npm.cmd" @("test")
    Invoke-Gate "3B enumeration and referee negative controls" "npm.cmd" @("run", "test:3b")
    Invoke-Gate "Cache integrity and privacy" "node" @("scripts/verify-llm-cache.ts")

    $fixture = Join-Path $root "fixtures\unseen-3b\requirements.json"
    $actualHash = (Get-FileHash -LiteralPath $fixture -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -cne $expectedHash) {
        throw "Frozen fixture SHA-256 mismatch: $actualHash"
    }

    Invoke-Gate "Natural-language off control" "node" @("scripts/eval-unseen-3b.ts", "--llm=off")
    Invoke-Gate "Unseen full evaluation ($Llm)" "node" @("scripts/eval-unseen-3b.ts", "--llm=$Llm")
    Invoke-Gate "Post-evaluation cache integrity" "node" @("scripts/verify-llm-cache.ts")

    foreach ($mode in @("off", $Llm)) {
        $file = Join-Path $root "evidence-pack\unseen-3b\summary-$mode.json"
        $s = Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($s.mode -cne $mode -or $s.requirementsSha256 -cne $expectedHash -or
            $s.complete -ne $true -or $s.diagnostic -ne $false -or
            $s.releasePassed -ne $true -or $s.aborted -ne $false -or
            $s.records.Count -ne 16 -or $s.blockedProviderCalls -ne 0) {
            throw "Invalid or incomplete $mode acceptance summary"
        }
        if ($mode -eq "off" -and ($s.passedOff -ne 16 -or $s.liveCalls -ne 0)) {
            throw "Offline control failed"
        }
        if ($mode -ne "off" -and ($s.passedFeasible -lt 11 -or $s.passedRejected -ne 3)) {
            throw "Unseen acceptance threshold not met"
        }
        if ($mode -eq "replay" -and ($s.cacheMisses -ne 0 -or $s.liveCalls -ne 0)) {
            throw "Replay isolation failed"
        }
    }

    if (-not $SkipLegacyJudge) {
        Write-Host "`n=== Legacy regression ===" -ForegroundColor Cyan
        & (Join-Path $root "judge.ps1")
        if ($LASTEXITCODE -ne 0) {
            throw "Legacy judge failed: $LASTEXITCODE"
        }
    } else {
        Write-Warning "Legacy regression skipped. This is not a full release verification."
    }

    Write-Host "`nSprint 3B gates passed." -ForegroundColor Green
    Write-Host (Join-Path $root "evidence-pack\unseen-3b\unseen-3b-report.md")
}
catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    $exitCode = 1
}
finally {
    $env:NODE_OPTIONS = $oldNodeOptions
    Pop-Location
}
exit $exitCode
