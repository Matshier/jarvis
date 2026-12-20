# Geeft het Jarvis-brein op Cloudflare een GitHub-sleutel, zodat het je gsm kan laten bellen
# (als je "bel me even" zegt, of als je pc in slaap valt).
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
$env:XDG_CONFIG_HOME = Join-Path $env:USERPROFILE ".config"
$env:WRANGLER_HIDE_BANNER = "true"

Write-Host ""
Write-Host "== GitHub-sleutel maken ==" -ForegroundColor Cyan
Write-Host "Je browser opent. Vul daar in:"
Write-Host "  - Token name:        Jarvis bellen"
Write-Host "  - Expiration:        No expiration (of zo lang mogelijk)"
Write-Host "  - Repository access: Only select repositories  ->  jarvis"
Write-Host "  - Permissions:       Repository permissions -> Actions -> Read and write"
Write-Host "Klik onderaan op 'Generate token' en kopieer de sleutel (begint met github_pat_)."
Start-Process "https://github.com/settings/personal-access-tokens/new"
Write-Host ""
$sleutel = Read-Host "Plak hier de sleutel (je ziet niets verschijnen, dat is normaal)" -AsSecureString
$tekst = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sleutel))
if (-not $tekst.StartsWith("github_pat_")) { Write-Host "Dat lijkt geen GitHub-sleutel. Probeer opnieuw." -ForegroundColor Red; exit 1 }

$tekst | cmd /c "npx wrangler secret put GITHUB_TOKEN"
Write-Host ""
Write-Host "Klaar! Jarvis kan je nu laten bellen." -ForegroundColor Green
