# Test: laat Jarvis je nu meteen bellen.
#   .\test_bellen.ps1              -> keuzemenu
#   .\test_bellen.ps1 ochtend      -> ochtendbriefing (zoals elke ochtend)
#   .\test_bellen.ps1 verder       -> "bel me even": zonder briefing, verder praten
#   .\test_bellen.ps1 melding      -> waarschuwing (zoals bij slaapstand)
#   .\test_bellen.ps1 lokaal       -> bellen vanaf deze pc in plaats van via GitHub
param([string]$Soort = "")

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
$env:GH_CONFIG_DIR = Join-Path $env:USERPROFILE ".config\gh"
$repo = "Matshier/jarvis"

$gh = (Get-Command gh -ErrorAction SilentlyContinue).Source
if (-not $gh) {
    $gh = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\GitHub.cli*\bin\gh.exe", "$env:ProgramFiles\GitHub CLI\gh.exe" -ErrorAction SilentlyContinue |
        Select-Object -First 1 -ExpandProperty FullName
}

if (-not $Soort) {
    Write-Host ""
    Write-Host "  J.A.R.V.I.S. - testoproep" -ForegroundColor Cyan
    Write-Host ""
    Write-Host "  1  Ochtendbriefing      (goeiemorgen, weer, agenda, daarna vragen)"
    Write-Host "  2  Verder praten        (zoals 'bel me even' op de pc)"
    Write-Host "  3  Melding              (zoals 'je pc is in slaapmodus')"
    Write-Host "  4  Lokaal vanaf deze pc (sneller, zie je alles live)"
    Write-Host ""
    $keuze = Read-Host "  Kies 1-4"
    $Soort = @{ "1" = "ochtend"; "2" = "verder"; "3" = "melding"; "4" = "lokaal" }[$keuze]
    if (-not $Soort) { Write-Host "Onbekende keuze." -ForegroundColor Red; exit 1 }
}

if ($Soort -eq "lokaal") {
    Write-Host "Jarvis belt je nu vanaf deze pc..." -ForegroundColor Green
    & ".\.venv\Scripts\python.exe" jarvis.py bel
    exit
}

if (-not $gh) { Write-Host "GitHub CLI (gh) niet gevonden. Kies 4 (lokaal) of installeer: winget install GitHub.cli" -ForegroundColor Red; exit 1 }

$velden = switch ($Soort) {
    "ochtend" { @("-f", "nu_bellen=true", "-f", "modus=bel") }
    "verder"  { @("-f", "nu_bellen=true", "-f", "modus=verder") }
    "melding" { @("-f", "nu_bellen=true", "-f", "modus=melding", "-f", "tekst=Dit is een testmelding van Jarvis. Er is niets aan de hand.") }
    default   { Write-Host "Onbekende soort: $Soort (kies ochtend, verder, melding of lokaal)" -ForegroundColor Red; exit 1 }
}

& $gh workflow run jarvis.yml -R $repo @velden
if ($LASTEXITCODE -ne 0) { Write-Host "Starten lukte niet. Ben je ingelogd? Probeer: gh auth login" -ForegroundColor Red; exit 1 }
Write-Host ""
Write-Host "Gestart! Over 1 a 2 minuten belt Jarvis je ($Soort)." -ForegroundColor Green
Start-Sleep -Seconds 6
$id = & $gh run list -R $repo -w jarvis.yml -L 1 --json databaseId --jq ".[0].databaseId"
Write-Host "Live volgen (Ctrl+C om te stoppen met kijken, de oproep gaat gewoon door):"
& $gh run watch $id -R $repo --exit-status
Write-Host ""
Write-Host "Wat Jarvis deed:" -ForegroundColor Cyan
& $gh run view $id -R $repo --log | Select-String -Pattern "Bellen|\] |Niet gelukt|Jij:|Error|Traceback" |
    ForEach-Object { ($_.Line -split "Z ", 2)[-1] } | Select-Object -Last 25
