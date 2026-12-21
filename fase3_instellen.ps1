# Fase 3 instellen: je LSC-lampen koppelen aan Jarvis (via het gratis Tuya-ontwikkelaarsplatform).
# LSC Smart Connect (Action) werkt met Tuya. Je sleutels gaan rechtstreeks naar je Cloudflare-brein als geheim.
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "chatbot")
$env:XDG_CONFIG_HOME = Join-Path $env:USERPROFILE ".config"
$env:WRANGLER_HIDE_BANNER = "true"

function Zet-Geheim($naam, $waarde) {
    $waarde | cmd /c "npx wrangler secret put $naam" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Opslaan van $naam lukte niet." }
    Write-Host "  $naam opgeslagen." -ForegroundColor DarkGray
}
function Wacht { Read-Host "  Druk Enter als dat gelukt is" | Out-Null }

Write-Host ""
Write-Host "  J.A.R.V.I.S. - LSC-lampen koppelen (10 minuten, eenmalig)" -ForegroundColor Cyan
Write-Host ""
Write-Host "STAP 1 - Account op het Tuya-platform" -ForegroundColor Cyan
Write-Host "  Je browser opent iot.tuya.com. Maak een gratis account (kies 'Belgium' als land)."
Write-Host "  Vraagt hij naar je soort account/bedrijf: kies 'Skip this step' of 'Individual developer'."
Start-Process "https://iot.tuya.com/"
Wacht

Write-Host ""
Write-Host "STAP 2 - Cloud-project maken" -ForegroundColor Cyan
Write-Host "  Links: Cloud -> Development -> Create Cloud Project"
Write-Host "    Project Name: Jarvis"
Write-Host "    Industry: Smart Home    Development Method: Smart Home"
Write-Host "    Data Center: Central Europe   (BELANGRIJK)"
Write-Host "  Klik Create. Bij 'Authorize API Services' laat je de standaard staan en klik je Authorize."
Write-Host "  Controleer daarna in je project bij 'Service API' dat 'IoT Core' en 'Smart Home Basic Service' erbij staan"
Write-Host "  (zo niet: Go to Authorize -> aanvinken -> Free trial / Authorize)."
Wacht

Write-Host ""
Write-Host "STAP 3 - Je LSC-app koppelen" -ForegroundColor Cyan
Write-Host "  In je project: tabblad Devices -> Link App Account -> Add App Account."
Write-Host "  Er verschijnt een QR-code."
Write-Host "  Open op je gsm de app LSC Smart Connect -> tab 'Ik' (Me) -> scan-icoon rechtsboven -> scan de QR-code -> Bevestigen."
Write-Host "  Kies 'Automatic Link'. Je lampen verschijnen nu in de lijst op de website."
Write-Host ""
Write-Host "  Lukt scannen niet in de LSC-app? Installeer dan 'Smart Life', voeg je lampen daar toe" -ForegroundColor Yellow
Write-Host "  (lamp 3x aan/uit zetten tot ze knippert) en scan de QR-code met Smart Life." -ForegroundColor Yellow
Wacht

Write-Host ""
Write-Host "STAP 4 - Sleutels overnemen" -ForegroundColor Cyan
Write-Host "  Tabblad Overview van je project: daar staan 'Access ID/Client ID' en 'Access Secret/Client Secret'."
$id = (Read-Host "  Plak de Access ID").Trim()
$geheim = Read-Host "  Plak de Access Secret (je ziet niets verschijnen, dat is normaal)" -AsSecureString
$geheimTekst = ([Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($geheim))).Trim()

Zet-Geheim "TUYA_ID" $id
Zet-Geheim "TUYA_SECRET" $geheimTekst
Zet-Geheim "TUYA_REGIO" "eu"
$geheimTekst = $null

Write-Host ""
Write-Host "Testen..." -ForegroundColor Cyan
Start-Sleep 5
$cfg = Get-Content (Join-Path $PSScriptRoot "config.json") -Raw | ConvertFrom-Json
$basis = $cfg.vraag_url -replace "/vraag$", ""
try {
    $r = Invoke-RestMethod "$basis/vraag" -Method Post -Headers @{ "X-Jarvis-Secret" = $cfg.vraag_secret } `
        -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes('{"vraag":"welke lampen heb ik?","bron":"telegram"}'))
    Write-Host ("Jarvis: " + $r.antwoord) -ForegroundColor Green
} catch {
    Write-Host "Test mislukt: $($_.Exception.Message)" -ForegroundColor Red
}
Write-Host ""
Write-Host "Probeer nu: 'Jarvis, zet de lampen op blauw' of 'doe het licht uit' (pc, Telegram, Siri of telefoon)." -ForegroundColor Green
Write-Host "Let op: het gratis Tuya-project moet je af en toe verlengen (je krijgt dan een mail van Tuya: klik 'Extend')." -ForegroundColor Yellow
