$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

function Assert-ExitCode($step) {
    if ($LASTEXITCODE -ne 0) {
        throw "Step failed ($step) with exit code $LASTEXITCODE"
    }
}

Write-Host "==> 1/3 Checking & building React frontend (web/dist)..." -ForegroundColor Cyan
Push-Location (Join-Path $root "web")
try {
    npm run lint; Assert-ExitCode "frontend eslint"
    npm run check:css; Assert-ExitCode "frontend check:css"
    npm test; Assert-ExitCode "frontend vitest"
    npm run build; Assert-ExitCode "frontend typecheck & vite build"
} finally {
    Pop-Location
}

Write-Host "==> 2/3 Running gofmt, Go vet & backend test suite..." -ForegroundColor Cyan
Push-Location $root
try {
    $unfmt = gofmt -l cmd internal
    Assert-ExitCode "backend gofmt"
    if ($unfmt) {
        throw "Unformatted Go files:`n$unfmt"
    }
    go vet ./...; Assert-ExitCode "backend go vet"
    go test ./...; Assert-ExitCode "backend go test"
    Write-Host "==> 3/3 Building folio.exe binary..." -ForegroundColor Cyan
    go build -trimpath -ldflags="-s -w" -o folio.exe ./cmd/folio; Assert-ExitCode "backend go build"
} finally {
    Pop-Location
}

Write-Host "Build complete! Run: .\folio.exe serve --mock" -ForegroundColor Green
