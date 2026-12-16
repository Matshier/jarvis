# Zet de Jarvis-chatbot online op Cloudflare en koppelt hem aan je Telegram-bot.
# Starten: powershell -ExecutionPolicy Bypass -File instellen.ps1   (vanuit de chatbot-map)
Set-Location $PSScriptRoot
$env:XDG_CONFIG_HOME = Join-Path $env:USERPROFILE '.config'
function Stop-Script($tekst) { Write-Host "FOUT: $tekst" -ForegroundColor Red; exit 1 }

Write-Host "`n== 1. Inloggen bij Cloudflare (je browser opent) ==" -ForegroundColor Cyan
$wie = cmd /c "npx wrangler whoami 2>&1" | Out-String
if ($wie -match 'not authenticated|Not logged in') {
    npx wrangler login
    $wie = cmd /c "npx wrangler whoami 2>&1" | Out-String
    if ($wie -match 'not authenticated|Not logged in') { Stop-Script 'Inloggen bij Cloudflare is niet gelukt.' }
}
Write-Host 'OK  ingelogd bij Cloudflare'

Write-Host "`n== 2. Geheugen voor gesprekken aanmaken ==" -ForegroundColor Cyan
$toml = Get-Content wrangler.toml -Raw
if ($toml -match 'VUL_IN') {
    $uit = cmd /c "npx wrangler kv namespace create GESPREK 2>&1" | Out-String
    $id = [regex]::Match($uit, '[0-9a-f]{32}').Value
    if (-not $id) { Write-Host $uit; Stop-Script 'Kon het geheugen niet aanmaken.' }
    ($toml -replace 'VUL_IN', $id) | Set-Content wrangler.toml -NoNewline
}
Write-Host 'OK  geheugen'

Write-Host "`n== 3. Jarvis online zetten ==" -ForegroundColor Cyan
Write-Host "(Vraagt Cloudflare om een 'workers.dev subdomain'? Typ dan een naam, bv. je gebruikersnaam, en Enter.)"
npx wrangler deploy
$deployUit = cmd /c "npx wrangler deploy 2>&1" | Out-String
$url = [regex]::Match($deployUit, 'https://[\w.-]+\.workers\.dev').Value
if (-not $url) { Write-Host $deployUit; Stop-Script 'Kon het adres van Jarvis niet vinden.' }
Write-Host "OK  Jarvis staat op $url"

Write-Host "`n== 4. Geheime gegevens instellen ==" -ForegroundColor Cyan
$c = Get-Content (Join-Path $PSScriptRoot '..\config.json') -Raw | ConvertFrom-Json
$tokenVeilig = Read-Host 'Plak het token van @BotFather (je ziet niets, dat hoort zo)' -AsSecureString
$token = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($tokenVeilig)).Trim()
$geheim = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 40 | ForEach-Object { [char]$_ })
$geheimen = [ordered]@{
    BOT_TOKEN      = $token
    WEBHOOK_SECRET = $geheim
    AGENDA_URL     = "$($c.agenda_url)"
    ALLOWED_USER   = "$($c.bellen_naar)"
    NAAM           = "$($c.naam)"
    LAT            = "$($c.lat)"
    LON            = "$($c.lon)"
}
foreach ($n in $geheimen.Keys) {
    $geheimen[$n] | cmd /c "npx wrangler secret put $n >nul 2>&1"
    if ($LASTEXITCODE -eq 0) { Write-Host "OK  $n" } else { Write-Host "FOUT  $n" -ForegroundColor Red }
}

Write-Host "`n== 5. Telegram koppelen ==" -ForegroundColor Cyan
$r = Invoke-RestMethod "https://api.telegram.org/bot$token/setWebhook" -Method Post -Body @{
    url = "$url/telegram"; secret_token = $geheim; allowed_updates = '["message"]'; drop_pending_updates = 'true'
}
if ($r.ok) { Write-Host 'OK  Telegram stuurt berichten nu naar Jarvis' } else { Write-Host "FOUT  $($r.description)" -ForegroundColor Red }
Invoke-RestMethod "https://api.telegram.org/bot$token/setMyCommands" -Method Post -ContentType 'application/json' -Body (@{
    commands = @(@{ command = 'reset'; description = 'Nieuw gesprek beginnen' })
} | ConvertTo-Json -Depth 4) | Out-Null
$bot = (Invoke-RestMethod "https://api.telegram.org/bot$token/getMe").result.username
Write-Host "`nKlaar! Open Telegram met je hoofdaccount en stuur @$bot een bericht." -ForegroundColor Green
