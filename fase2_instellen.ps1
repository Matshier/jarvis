# Fase 2 instellen: Gmail en het adres van je school.
# Je gegevens gaan rechtstreeks naar je eigen Cloudflare-brein (als geheim). Ze komen niet op GitHub.
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "chatbot")
$env:XDG_CONFIG_HOME = Join-Path $env:USERPROFILE ".config"
$env:WRANGLER_HIDE_BANNER = "true"

function Zet-Geheim($naam, $waarde) {
    $waarde | cmd /c "npx wrangler secret put $naam" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Opslaan van $naam lukte niet." }
    Write-Host "  $naam opgeslagen." -ForegroundColor DarkGray
}

Write-Host ""
Write-Host "  J.A.R.V.I.S. - fase 2 instellen" -ForegroundColor Cyan

# ---------------------------------------------------------------- Gmail
Write-Host ""
Write-Host "== 1. Gmail ==" -ForegroundColor Cyan
$doe = Read-Host "Gmail koppelen? (j/n)"
if ($doe -match "^j") {
    Write-Host ""
    Write-Host "Je hebt een 'app-wachtwoord' nodig (NIET je gewone wachtwoord):"
    Write-Host "  1. Zorg dat 'Verificatie in 2 stappen' aan staat in je Google-account."
    Write-Host "  2. Je browser opent de pagina App-wachtwoorden."
    Write-Host "  3. Naam: Jarvis  ->  Maken  ->  kopieer de code van 16 letters."
    Start-Process "https://myaccount.google.com/apppasswords"
    Write-Host ""
    $adres = Read-Host "Je Gmail-adres"
    $ww = Read-Host "Plak het app-wachtwoord (je ziet niets verschijnen, dat is normaal)" -AsSecureString
    $wwTekst = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($ww)) -replace "\s", ""
    if ($wwTekst.Length -ne 16) { Write-Host "Een app-wachtwoord heeft 16 letters; dit lijkt niet te kloppen. Gmail overgeslagen." -ForegroundColor Red }
    else {
        Zet-Geheim "GMAIL_ADRES" $adres.Trim()
        Zet-Geheim "GMAIL_WACHTWOORD" $wwTekst
        Write-Host "Gmail gekoppeld (Jarvis kan alleen LEZEN, niets versturen of verwijderen)." -ForegroundColor Green
    }
    $wwTekst = $null
}

# ---------------------------------------------------------------- school
Write-Host ""
Write-Host "== 2. School (fietstijd) ==" -ForegroundColor Cyan
$doe = Read-Host "Adres van je school instellen? (j/n)"
if ($doe -match "^j") {
    while ($true) {
        $adres = Read-Host "Adres of naam van je school (bv. 'Kerkstraat 1, Kapellen' of 'Sint-Jozefscollege Hoevenen')"
        $url = "https://nominatim.openstreetmap.org/search?format=json&limit=3&countrycodes=be,nl&q=" + [uri]::EscapeDataString($adres)
        $res = Invoke-RestMethod $url -Headers @{ "User-Agent" = "jarvis-instellen" }
        if (-not $res) { Write-Host "Niets gevonden, probeer het iets anders te schrijven." -ForegroundColor Yellow; continue }
        $i = 1
        foreach ($r in $res) { Write-Host "  $i. $($r.display_name)"; $i++ }
        $keuze = Read-Host "Welke is het? (1-$($res.Count), of n om opnieuw te zoeken)"
        if ($keuze -match "^\d+$" -and [int]$keuze -ge 1 -and [int]$keuze -le $res.Count) {
            $plek = @($res)[[int]$keuze - 1]
            $naam = Read-Host "Korte naam voor de school (bv. 'school' of 'het college')"
            if (-not $naam) { $naam = "school" }
            Zet-Geheim "SCHOOL_LAT" ([string]$plek.lat)
            Zet-Geheim "SCHOOL_LON" ([string]$plek.lon)
            Zet-Geheim "SCHOOL_NAAM" $naam
            Write-Host "School ingesteld." -ForegroundColor Green
            break
        }
    }
}

Write-Host ""
Write-Host "Klaar! Test het: stuur in Telegram naar je Jarvis-bot 'heb ik nieuwe mails?' of 'hoe lang fiets ik naar school?'." -ForegroundColor Green
Write-Host "Siri instellen: stuur /siri naar je Jarvis-bot in Telegram." -ForegroundColor Green
