# Reserve-brein voor Jarvis: een gratis Groq-sleutel.
# Is het gratis Cloudflare-tegoed van de dag op, dan denkt Jarvis verder via Groq (ook gratis).
# Je sleutel gaat rechtstreeks naar je Cloudflare-brein als geheim; hij komt nergens anders te staan.
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "chatbot")
$env:XDG_CONFIG_HOME = Join-Path $env:USERPROFILE ".config"
$env:WRANGLER_HIDE_BANNER = "true"

Write-Host ""
Write-Host "  J.A.R.V.I.S. - reserve-brein (Groq, gratis, 2 minuten)" -ForegroundColor Cyan
Write-Host ""
Write-Host "STAP 1 - Je browser opent console.groq.com/keys."
Write-Host "  Log in (bv. met Google) en klik 'Create API Key'. Naam: Jarvis. Kopieer de sleutel (begint met gsk_)."
Start-Process "https://console.groq.com/keys"
Write-Host ""
$veilig = Read-Host "STAP 2 - Plak hier je sleutel (je ziet hem niet, dat is normaal)" -AsSecureString
$sleutel = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($veilig)).Trim()
if (-not $sleutel.StartsWith("gsk_")) { throw "Dat lijkt geen Groq-sleutel (die begint met gsk_)." }

# Even testen of de sleutel werkt
try {
    Invoke-RestMethod "https://api.groq.com/openai/v1/models" -Headers @{ Authorization = "Bearer $sleutel" } | Out-Null
} catch { throw "Groq aanvaardt de sleutel niet. Kopieer hem opnieuw en probeer nog eens." }

$sleutel | cmd /c "npx wrangler secret put GROQ_KEY" | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Opslaan lukte niet." }
$sleutel = $null
Write-Host ""
Write-Host "  Klaar! Is mijn Cloudflare-tegoed op, dan denk ik verder via Groq." -ForegroundColor Green
Read-Host "  Druk Enter om af te sluiten" | Out-Null
