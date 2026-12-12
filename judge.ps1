# VeriBoard (真源造板) — One-Command Judge Reproduction Script (Windows PowerShell)
# Verifies Node >= 22.6, runs unit tests, checks LLM cache integrity, runs JLCEDA doctor,
# and executes B01 -> B02 -> B03 live in headless JLCEDA Pro using recorded dual-model replay (--llm=replay).

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

Write-Host "=== [1/5] Checking Node.js >= 22.6.0 ===" -ForegroundColor Cyan
$nodeVerRaw = (& node -v).Trim()
if ($LASTEXITCODE -ne 0) { Write-Error "Node.js not found on PATH."; exit 1 }
$verNums = $nodeVerRaw.TrimStart("v").Split(".")
$major = [int]$verNums[0]
$minor = [int]$verNums[1]
if ($major -lt 22 -or ($major -eq 22 -and $minor -lt 6)) {
  Write-Error "Node.js >= 22.6.0 is required for native TypeScript execution (found $nodeVerRaw)."
  exit 1
}
Write-Host "Node.js OK: $nodeVerRaw" -ForegroundColor Green

Write-Host "`n=== [2/5] Running zero-dependency unit tests ===" -ForegroundColor Cyan
& node --test "packages/**/test/*.test.ts"
if ($LASTEXITCODE -ne 0) { Write-Error "Unit tests failed."; exit $LASTEXITCODE }

Write-Host "`n=== [3/5] Verifying recorded LLM cache fixtures (SHA-256 + Privacy) ===" -ForegroundColor Cyan
& node scripts/verify-llm-cache.ts
if ($LASTEXITCODE -ne 0) { Write-Error "LLM cache fixture verification failed."; exit $LASTEXITCODE }

Write-Host "`n=== [4/5] Running JLCEDA Pro environment doctor ===" -ForegroundColor Cyan
& node apps/cli/src/index.ts doctor
if ($LASTEXITCODE -ne 0) { Write-Error "JLCEDA Pro doctor failed. Ensure JLCEDA Pro v4.1.70+ is installed in HALF_OFFLINE mode."; exit $LASTEXITCODE }

Write-Host "`n=== [5/5] Running B01 -> B02 -> B03 live in headless JLCEDA Pro (--llm=replay) ===" -ForegroundColor Cyan
& node apps/cli/src/index.ts bench all --llm=replay
if ($LASTEXITCODE -ne 0) { Write-Error "Benchmark suite failed."; exit $LASTEXITCODE }

$reportPath = Join-Path $PSScriptRoot "evidence-pack\benchmark-suite-report.html"
Write-Host "`n=== ALL CHECKS PASSED ===" -ForegroundColor Green
Write-Host "Suite Verification Report: $reportPath" -ForegroundColor Green
exit 0
