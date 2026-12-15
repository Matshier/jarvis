# Zet je Jarvis-gegevens als geheimen in je GitHub-repo (ze worden niet getoond).
# Starten: voer dit bestand uit (het zoekt de gegevens in zijn eigen map).
$map = $PSScriptRoot
$cfgDir = Join-Path $env:USERPROFILE '.config\gh'
if (Test-Path $cfgDir) { $env:GH_CONFIG_DIR = $cfgDir }
$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
$repo = Read-Host 'Naam van je repo (bv. jouwnaam/jarvis)'
$c = Get-Content "$map\config.json" -Raw | ConvertFrom-Json
$geheimen = [ordered]@{
    JARVIS_API_ID         = "$($c.api_id)"
    JARVIS_API_HASH       = "$($c.api_hash)"
    JARVIS_BELLEN_NAAR    = "$($c.bellen_naar)"
    JARVIS_NAAM           = "$($c.naam)"
    JARVIS_AGENDA_URL     = "$($c.agenda_url)"
    JARVIS_LAT            = "$($c.lat)"
    JARVIS_LON            = "$($c.lon)"
    JARVIS_STANDAARD_TIJD = "$($c.standaard_tijd)"
    JARVIS_SESSIE         = (Get-Content "$map\sessie.txt" -Raw).Trim()
}
foreach ($naam in $geheimen.Keys) {
    $geheimen[$naam] | gh secret set $naam --repo $repo
    if ($?) { Write-Host "OK  $naam" } else { Write-Host "FOUT  $naam" }
}
