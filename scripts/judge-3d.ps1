param([ValidateSet("live","replay")][string]$Llm="replay",[ValidateRange(1,4)][int]$Concurrency=4,[switch]$Confirm336)
$ErrorActionPreference="Stop"
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    if (($Llm -eq "live") -ne $Confirm336.IsPresent) { throw "LIVE_EXPLICIT_CONFIRMATION" }
    $a=@("benchmarks/ablation-3d/run.ts","--llm=$($Llm.ToLowerInvariant())","--concurrency=$Concurrency")
    if ($Confirm336) { $a+="--confirm-336" }
    & node @a
    if ($LASTEXITCODE -ne 0) { throw "JUDGE_3D_FAILED" }
} finally { Pop-Location }
