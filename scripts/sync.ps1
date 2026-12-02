<#
.SYNOPSIS
    Sync repository updates to the installed Antigravity plugin and reload the MCP server.
.DESCRIPTION
    - Syncs plugin.json, assets/, rules/, skills/ (plus server/ & ui/ unless in dev-linked mode)
      into ~/.gemini/config/plugins/voice-coach
    - Pass -BuildUI to rebuild ui/app.html from ui-src/ before syncing
    - Pass -InstallDeps to reinstall requirements.txt into the plugin .venv
    - Automatically calls RefreshMcpServers if ANTIGRAVITY_LS_ADDRESS is available
#>
param(
    [switch]$BuildUI,
    [switch]$InstallDeps
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$PluginDir = Join-Path $env:USERPROFILE ".gemini\config\plugins\voice-coach"

if (-not (Test-Path $PluginDir)) {
    throw "Plugin directory not found at '$PluginDir'. Run .\scripts\install.ps1 -DevMode first."
}

if ($BuildUI) {
    Write-Host "[1/3] Rebuilding ui/app.html from ui-src..." -ForegroundColor Cyan
    node (Join-Path $RepoRoot "ui-src\build.mjs")
}

if ($InstallDeps) {
    Write-Host "[1.5/3] Updating Python dependencies..." -ForegroundColor Cyan
    & (Join-Path $PluginDir ".venv\Scripts\pip.exe") install -r (Join-Path $RepoRoot "requirements.txt")
}

Write-Host "[2/3] Syncing plugin metadata (plugin.json, assets, rules, skills)..." -ForegroundColor Cyan
Copy-Item (Join-Path $RepoRoot "plugin.json") (Join-Path $PluginDir "plugin.json") -Force
foreach ($sub in @("assets", "rules", "skills")) {
    $dst = Join-Path $PluginDir $sub
    if (Test-Path $dst) { Remove-Item $dst -Recurse -Force }
    Copy-Item (Join-Path $RepoRoot $sub) $dst -Recurse -Force
}

# If not running in DevMode, also copy server/ and ui/
$mcpCfgPath = Join-Path $PluginDir "mcp_config.json"
$isDevLinked = (Test-Path $mcpCfgPath) -and ((Get-Content $mcpCfgPath -Raw) -match "VOICE_COACH_APP_HTML")
if (-not $isDevLinked) {
    foreach ($sub in @("server", "ui")) {
        $dst = Join-Path $PluginDir $sub
        if (Test-Path $dst) { Remove-Item $dst -Recurse -Force }
        Copy-Item (Join-Path $RepoRoot $sub) $dst -Recurse -Force
    }
}

Write-Host "[3/3] Reloading MCP server..." -ForegroundColor Cyan
if ($env:ANTIGRAVITY_LS_ADDRESS -and $env:ANTIGRAVITY_CSRF_TOKEN) {
    $headers = @{
        "Content-Type" = "application/json"
        "x-codeium-csrf-token" = $env:ANTIGRAVITY_CSRF_TOKEN
    }
    Invoke-RestMethod `
        -Uri "http://$($env:ANTIGRAVITY_LS_ADDRESS)/exa.language_server_pb.LanguageServerService/RefreshMcpServers" `
        -Method Post `
        -Headers $headers `
        -Body '{"serverName":"voice-coach_voice-coach"}' | Out-Null
    Write-Host "Synced and reloaded voice-coach_voice-coach!" -ForegroundColor Green
} else {
    Write-Host "Files synced! Restart 'voice-coach_voice-coach' in Antigravity -> MCP Servers if you changed Python code." -ForegroundColor Green
}
