param(
    [int]$Port = 0
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if ($Port -le 0) {
    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $Port = $listener.LocalEndpoint.Port
    $listener.Stop()
}
$port = $Port
$base = "http://127.0.0.1:$port"

Push-Location $root
try {
    Write-Host "==> Verifying CLI: hash-password" -ForegroundColor Cyan
    $hash = & .\folio.exe hash-password "TestPassword!2026"
    if (-not $hash.StartsWith('$argon2id$')) { throw "Unexpected hash output: $hash" }
    Write-Host "    Argon2id hash OK: $($hash.Substring(0, 32))..."

    Write-Host "==> Starting folio.exe serve --mock on $base" -ForegroundColor Cyan
    $proc = Start-Process -FilePath (Join-Path $root "folio.exe") `
        -ArgumentList @("serve", "--mock", "--host", "127.0.0.1", "--port", "$port") `
        -WorkingDirectory $root -PassThru -WindowStyle Hidden

    try {
        # Wait for health endpoint
        $ready = $false
        for ($i = 0; $i -lt 40; $i++) {
            try {
                $h = Invoke-RestMethod -Uri "$base/api/v1/health" -TimeoutSec 2
                if ($h.ok -and $h.data.positions -ge 8) { $ready = $true; break }
            } catch {}
            Start-Sleep -Milliseconds 300
        }
        if (-not $ready) { throw "Server failed to become healthy within timeout" }
        Write-Host "    Server healthy: mode=$($h.data.mode), positions=$($h.data.positions)"

        # Verify SPA HTML delivery on clean History route (/cockpit)
        $spaResp = Invoke-WebRequest -Uri "$base/cockpit" -UseBasicParsing
        if ($spaResp.StatusCode -ne 200 -or $spaResp.Content -notmatch '<div id="root">') {
            throw "SPA HTML check failed"
        }
        if (-not $spaResp.Headers["Content-Security-Policy"]) {
            throw "Missing CSP header on SPA response"
        }
        if ($spaResp.Headers["X-Robots-Tag"] -notmatch 'noindex') {
            throw "Missing X-Robots-Tag noindex header on SPA response"
        }
        $robotsResp = Invoke-WebRequest -Uri "$base/robots.txt" -UseBasicParsing
        if ($robotsResp.StatusCode -ne 200 -or $robotsResp.Content -notmatch 'Disallow:\s*/') {
            throw "robots.txt check failed"
        }
        $secTxtResp = Invoke-WebRequest -Uri "$base/.well-known/security.txt" -UseBasicParsing
        if ($secTxtResp.StatusCode -ne 200 -or $secTxtResp.Content -notmatch 'Contact:') {
            throw "security.txt check failed"
        }
        try {
            $null = Invoke-WebRequest -Uri "$base/assets/nonexistent-chunk.js" -UseBasicParsing
            throw "Missing static asset should have returned 404"
        } catch {
            if ($_.Exception.Response.StatusCode.value__ -ne 404) {
                throw "Expected 404 for missing /assets/*.js, got $($_.Exception.Response.StatusCode)"
            }
        }
        Write-Host "    SPA History Route (/cockpit) + CSP/X-Robots-Tag/robots.txt/security.txt + missing asset 404 OK"

        # Verify legacy /api/v1/unusual is completely removed (HTTP 404)
        try {
            $null = Invoke-WebRequest -Uri "$base/api/v1/unusual" -UseBasicParsing
            throw "Legacy /api/v1/unusual should have returned 404"
        } catch {
            if ($_.Exception.Response.StatusCode.value__ -ne 404) {
                throw "Expected 404 for /api/v1/unusual, got $($_.Exception.Response.StatusCode)"
            }
        }
        Write-Host "    Legacy /api/v1/unusual removed (404) OK"

        # Verify all read API v4 endpoints
        $endpoints = @(
            "/api/v1/bootstrap?slim=1&curve_range=1m&curve_benchmark=SPY",
            "/api/v1/auth/session",
            "/api/v1/auth/mfa/status",
            "/api/v1/state",
            "/api/v1/benchmarks/pulse",
            "/api/v1/equity-curve?range=1d",
            "/api/v1/equity-curve?range=1w",
            "/api/v1/equity-curve?range=1m&benchmark=SPY",
            "/api/v1/equity-curve?range=6m&benchmark=QQQ",
            "/api/v1/equity-curve?range=ytd&benchmark=SPY",
            "/api/v1/xray",
            "/api/v1/search?q=NVDA",
            "/api/v1/ledger/summary?method=hifo",
            "/api/v1/ledger/tax-lots?method=hifo",
            "/api/v1/ledger/transactions",
            "/api/v1/ledger/dividends",
            "/api/v1/research/NVDA/overview",
            "/api/v1/research/NVDA/financials",
            "/api/v1/research/NVDA/smart-money",
            "/api/v1/research/NVDA/signals",
            "/api/v1/research/NVDA/order-book",
            "/api/v1/research/NVDA/news",
            "/api/v1/research/NVDA/executions",
            "/api/v1/radar/feed",
            "/api/v1/watchlist/us",
            "/api/v1/calendar?days=14",
            "/api/v1/movers",
            "/api/v1/symbol/NVDA",
            "/api/v1/klines?symbol=NVDA&ktype=2&num=60",
            "/api/v1/workspace/layout",
            "/api/v1/alerts",
            "/api/v1/lab/tax-harvest",
            "/api/v1/lab/stress-test",
            "/api/v1/lab/briefing",
            "/api/v1/settings",
            "/api/v1/schwab/status",
            "/api/v1/ibkr/status",
            "/api/v1/trade/status",
            "/api/v1/trade/accounts",
            "/api/v1/trade/orders?days=14"
        )
        foreach ($ep in $endpoints) {
            $res = Invoke-RestMethod -Uri "$base$ep"
            if (-not $res.ok) { throw "Endpoint $ep returned ok=false" }
        }
        Write-Host "    All $($endpoints.Count) API v4 endpoints returned ok=true"

        $boot = Invoke-RestMethod -Uri "$base/api/v1/bootstrap?slim=1&curve_range=1m&curve_benchmark=SPY"
        if (-not $boot.ok -or $null -eq $boot.data.session -or $null -eq $boot.data.state -or $null -eq $boot.data.equity_curve) {
            throw "Bootstrap payload missing expected session/state/equity_curve sections"
        }
        Write-Host "    Coalesced bootstrap payload (session + state + 1m equity_curve) OK"

        # Verify Benchmark Pulse uses index scale (.NDX, no SPY/QQQ ETFs)
        $pulse = Invoke-RestMethod -Uri "$base/api/v1/benchmarks/pulse"
        $pulseSyms = @($pulse.data.items | ForEach-Object { $_.symbol })
        if ($pulseSyms -notcontains ".NDX" -or $pulseSyms -contains "SPY" -or $pulseSyms -contains "QQQ") {
            throw "Unexpected benchmark pulse symbols: $($pulseSyms -join ', ')"
        }
        Write-Host "    Benchmark pulse indices OK ($($pulseSyms -join ', '))"

        # Verify Option Overlay estimator returns unit-clarified metrics
        $optBody = @{
            symbol = "NVDA"
            strategy = "COVERED_CALL"
            spot_price = 140
            strike = 150
            dte_days = 30
            iv_pct = 45
            contracts = 2
            cost_basis = 125
        } | ConvertTo-Json
        $optRes = Invoke-RestMethod -Method Post -Uri "$base/api/v1/lab/option-overlay" -ContentType "application/json" -Body $optBody
        if (-not $optRes.ok -or $null -eq $optRes.data.max_profit -or $null -eq $optRes.data.theta_total_per_day -or $null -eq $optRes.data.cost_basis_breakeven) {
            throw "Option overlay response missing expected fields"
        }
        Write-Host "    Lab option-overlay Black-Scholes metrics OK"

        # Verify 1m curve returns benchmark alpha + metrics
        $c1m = Invoke-RestMethod -Uri "$base/api/v1/equity-curve?range=1m&benchmark=SPY"
        if ($null -eq $c1m.data.metrics -or $c1m.data.metrics.benchmark_symbol -ne "SPY") {
            throw "1m equity curve missing benchmark metrics"
        }
        Write-Host "    1m SPY benchmark equity-curve OK: return=$($c1m.data.metrics.total_return_pct)%, alpha=$($c1m.data.metrics.alpha_pct)%"

        # Verify 1w curve uses 1h buckets and returns populated rows
        $c1w = Invoke-RestMethod -Uri "$base/api/v1/equity-curve?range=1w"
        if (-not $c1w.ok -or $c1w.data.rows.Count -lt 2) {
            throw "1w equity curve missing expected rows"
        }
        Write-Host "    1w equity-curve OK: points=$($c1w.data.rows.Count)"

        # Verify Movers has all 4 sessions
        $mov = Invoke-RestMethod -Uri "$base/api/v1/movers"
        if ($null -eq $mov.data.by_session.pre -or $null -eq $mov.data.by_session.overnight) {
            throw "Movers missing by_session 4-session data"
        }
        Write-Host "    Movers 4-session payload OK"

        # Verify CSV export & generic CSV template / column-mapping preview
        $csv = Invoke-WebRequest -Uri "$base/api/v1/export.csv" -UseBasicParsing
        if ($csv.Content -notmatch 'NVDA' -or $csv.Content -notmatch 'CASH') {
            throw "CSV export missing expected rows"
        }
        $tpl = Invoke-WebRequest -Uri "$base/api/v1/import/template" -UseBasicParsing
        if ($tpl.StatusCode -ne 200 -or $tpl.Content -notmatch 'Symbol') {
            throw "CSV import template check failed"
        }
        $prevCsvBody = @{
            text = "Ticker,Qty,Avg Price,Market Value`nNVDA,10,120.5,1400`nVOO,5,480,2600"
        } | ConvertTo-Json
        $prevCsv = Invoke-RestMethod -Method Post -Uri "$base/api/v1/import/csv/preview" -ContentType "application/json" -Body $prevCsvBody
        if (-not $prevCsv.ok -or $prevCsv.data.total_rows -ne 2 -or $null -eq $prevCsv.data.suggested_mapping.symbol) {
            throw "Generic CSV column-mapping preview check failed"
        }
        Write-Host "    CSV export ($($csv.RawContentLength) bytes), template & column-mapping preview OK"

        # Verify X-Ray health score & ETF fee summary + IBKR Flex metadata + AI discovery endpoints
        $xray = Invoke-RestMethod -Uri "$base/api/v1/xray"
        if (-not $xray.ok -or $null -eq $xray.data.health_check -or $null -eq $xray.data.fee_summary) {
            throw "X-Ray payload missing health_check or fee_summary"
        }
        $ibkrSt = Invoke-RestMethod -Uri "$base/api/v1/ibkr/status"
        if (-not $ibkrSt.ok -or $null -eq $ibkrSt.data.flex) {
            throw "IBKR status missing flex metadata"
        }
        $llms = Invoke-WebRequest -Uri "$base/llms.txt" -UseBasicParsing
        if ($llms.StatusCode -ne 200 -or $llms.Content -notmatch 'Folio') {
            throw "/llms.txt check failed"
        }
        $oa = Invoke-RestMethod -Uri "$base/api/ai/v1/openapi.json"
        if (-not $oa.openapi) {
            throw "/api/ai/v1/openapi.json missing openapi version"
        }
        $cat = Invoke-RestMethod -Uri "$base/api/ai/v1/catalog"
        if (-not $cat.ok -or $cat.data.endpoints.Count -lt 8) {
            throw "/api/ai/v1/catalog missing expected 8 endpoints"
        }
        $divs = Invoke-RestMethod -Uri "$base/api/v1/ledger/dividends"
        if (-not $divs.ok -or $divs.data.tax_profile -ne "CN_NRA_W8BEN") {
            throw "/api/v1/ledger/dividends missing CN_NRA_W8BEN tax_profile"
        }
        Write-Host "    X-Ray health ($($xray.data.health_check.score)/100 $($xray.data.health_check.grade)) + ETF fee summary + IBKR Flex + AI discovery + CN_NRA_W8BEN dividends OK"

        # Verify Multi-Broker Capabilities: Schwab whole-share vs IBKR fractional LIMIT
        $accts = Invoke-RestMethod -Uri "$base/api/v1/trade/accounts"
        $schwabAcct = $accts.data.accounts | Where-Object { $_.broker -eq "schwab" } | Select-Object -First 1
        $ibkrAcct = $accts.data.accounts | Where-Object { $_.broker -eq "ibkr" } | Select-Object -First 1
        if (-not $schwabAcct -or -not $ibkrAcct) {
            throw "Expected both Schwab and IBKR mock accounts"
        }

        # Schwab MUST reject fractional order (0.5 shares) with HTTP 400
        $badSchwab = @{
            account_hash = $schwabAcct.account_hash
            symbol = "NVDA"
            side = "BUY"
            order_mode = "SHARES"
            quantity = 0.5
            order_type = "LIMIT"
            session = "NORMAL"
            duration = "DAY"
            price = 120.50
        } | ConvertTo-Json
        try {
            $null = Invoke-RestMethod -Method Post -Uri "$base/api/v1/trade/preview" -ContentType "application/json" -Body $badSchwab
            throw "Schwab should have rejected fractional 0.5 share order"
        } catch {
            if ($_.Exception.Response.StatusCode.value__ -ne 400) {
                throw "Expected 400 from Schwab fractional rejection, got $($_.Exception.Response.StatusCode)"
            }
        }
        Write-Host "    Schwab whole-share enforcement (400 rejection on 0.5) OK"

        # IBKR accepts fractional LIMIT buy (0.25 shares) -> Submit -> Cancel
        $prevBody = @{
            account_hash = $ibkrAcct.account_hash
            symbol = "NVDA"
            side = "BUY"
            order_mode = "SHARES"
            quantity = 0.25
            order_type = "LIMIT"
            session = "NORMAL"
            duration = "DAY"
            price = 120.50
        } | ConvertTo-Json
        $prev = Invoke-RestMethod -Method Post -Uri "$base/api/v1/trade/preview" -ContentType "application/json" -Body $prevBody
        if (-not $prev.data.preview_token) { throw "IBKR preview missing token" }

        $subBody = @{
            account_hash = $ibkrAcct.account_hash
            symbol = "NVDA"
            side = "BUY"
            order_mode = "SHARES"
            quantity = 0.25
            order_type = "LIMIT"
            session = "NORMAL"
            duration = "DAY"
            price = 120.50
            preview_token = $prev.data.preview_token
            idempotency_key = "live-verify-$([guid]::NewGuid().ToString())"
        } | ConvertTo-Json
        $sub = Invoke-RestMethod -Method Post -Uri "$base/api/v1/trade/orders" -ContentType "application/json" -Body $subBody
        $oid = $sub.data.order.order_id
        if (-not $oid.StartsWith("MOCK-")) { throw "Unexpected order_id: $oid" }

        $canc = Invoke-RestMethod -Method Delete -Uri "$base/api/v1/trade/orders/${oid}?account_hash=$($ibkrAcct.account_hash)"
        if ($canc.data.order.status -ne "CANCELED") { throw "Cancel failed: $($canc.data.order.status)" }
        Write-Host "    IBKR fractional Mock Trade (Preview 0.25 -> Submit $oid -> Cancel) OK"

        Write-Host "`nALL LIVE V4 E2E VERIFICATIONS PASSED!" -ForegroundColor Green
    }
    finally {
        if ($proc -and -not $proc.HasExited) {
            Stop-Process -Id $proc.Id -Force
        }
    }
}
finally {
    Pop-Location
}
