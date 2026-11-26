$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

function Assert-ExitCode($step) {
    if ($LASTEXITCODE -ne 0) {
        throw "Step failed ($step) with exit code $LASTEXITCODE"
    }
}

Write-Host "==> 1/3 Building React frontend (web/dist)..." -ForegroundColor Cyan
Push-Location (Join-Path $root "web")
try {
    npm run typecheck; Assert-ExitCode "frontend typecheck"
    npm test; Assert-ExitCode "frontend vitest"
    npm run build; Assert-ExitCode "frontend vite build"
} finally {
    Pop-Location
}

Write-Host "==> 2/3 Running Go vet & backend test suite..." -ForegroundColor Cyan
Push-Location $root
try {
    go vet ./...; Assert-ExitCode "backend go vet"
    go test ./...; Assert-ExitCode "backend go test"
    Write-Host "==> 3/3 Building folio.exe binary..." -ForegroundColor Cyan
    go build -trimpath -o folio.exe ./cmd/folio; Assert-ExitCode "backend go build"
} finally {
    Pop-Location
}

Write-Host "Build complete! Run: .\folio.exe serve --mock" -ForegroundColor Green
