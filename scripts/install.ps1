<#
.SYNOPSIS
    One-click installer for the Voice Coach Antigravity MCP App plugin (Windows).
.DESCRIPTION
    Installs Voice Coach into ~/.gemini/config/plugins/voice-coach (a real directory, as required
    by Antigravity's plugin scanner), creates an isolated Python .venv, installs requirements.txt,
    and writes local mcp_config.json.

    Pass -DevMode if you are developing inside this repository: mcp_config.json will execute
    server/main.py and load ui/app.html directly from your repo folder!
#>
param(
    [switch]$DevMode,
    [switch]$BuildUI
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$PluginDir = Join-Path $env:USERPROFILE ".gemini\config\plugins\voice-coach"

Write-Host "[1/4] Preparing plugin directory -> $PluginDir" -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $PluginDir | Out-Null

# Sync static plugin files
Copy-Item (Join-Path $RepoRoot "plugin.json") (Join-Path $PluginDir "plugin.json") -Force
foreach ($sub in @("assets", "rules", "skills")) {
    $dst = Join-Path $PluginDir $sub
    if (Test-Path $dst) { Remove-Item $dst -Recurse -Force }
    Copy-Item (Join-Path $RepoRoot $sub) $dst -Recurse -Force
}

if (-not $DevMode) {
    foreach ($sub in @("server", "ui")) {
        $dst = Join-Path $PluginDir $sub
        if (Test-Path $dst) { Remove-Item $dst -Recurse -Force }
        Copy-Item (Join-Path $RepoRoot $sub) $dst -Recurse -Force
    }
}

if ($BuildUI) {
    Write-Host "[1.5/4] Building MCP App UI bundle..." -ForegroundColor Cyan
    Push-Location (Join-Path $RepoRoot "ui-src")
    try {
        if (-not (Test-Path "node_modules")) {
            npm install
        }
        npm run build
    } finally {
        Pop-Location
    }
    if (-not $DevMode) {
        Copy-Item (Join-Path $RepoRoot "ui\app.html") (Join-Path $PluginDir "ui\app.html") -Force
    }
}

$VenvDir = Join-Path $PluginDir ".venv"
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"
$VenvPip = Join-Path $VenvDir "Scripts\pip.exe"

Write-Host "[2/4] Setting up Python virtual environment..." -ForegroundColor Cyan
if (-not (Test-Path $VenvPython)) {
    python -m venv $VenvDir
}
& $VenvPip install -r (Join-Path $RepoRoot "requirements.txt")

Write-Host "[3/4] Writing mcp_config.json..." -ForegroundColor Cyan
$PluginPosix = $PluginDir -replace '\\', '/'
$RepoPosix = $RepoRoot -replace '\\', '/'

$ServerEntry = if ($DevMode) { "$RepoPosix/server/main.py" } else { "$PluginPosix/server/main.py" }
$EnvBlock = if ($DevMode) {
    @"
      "env": {
        "VOICE_COACH_APP_HTML": "$RepoPosix/ui/app.html"
      },
"@
} else {
    ""
}

$McpConfig = @"
{
  "mcpServers": {
    "voice-coach": {
      "command": "$PluginPosix/.venv/Scripts/python.exe",
      "args": [
        "$ServerEntry",
        "--data-dir",
        "$PluginPosix/data"
      ],
$EnvBlock      "tools": {
        "speak_bilingual": {
          "eager": true
        },
        "get_latest_recording": {
          "eager": true
        },
        "open_voice_studio": {
          "eager": true
        }
      }
    }
  }
}
"@
[System.IO.File]::WriteAllText((Join-Path $PluginDir "mcp_config.json"), $McpConfig, (New-Object System.Text.UTF8Encoding $false))

Write-Host "[4/4] Installed Voice Coach successfully!" -ForegroundColor Green
if ($DevMode) {
    Write-Host "      DevMode active: server/main.py and ui/app.html run directly from $RepoRoot."
}
Write-Host "      If Antigravity is running, run scripts\sync.ps1 or refresh 'voice-coach_voice-coach' in MCP Servers."
