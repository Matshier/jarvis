param([string]$Uit = "dist")
# Bouwt JarvisPC.exe (één bestand) dat je op elke Windows-pc kan zetten.
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
$py = Join-Path $PSScriptRoot "..\.venv\Scripts\python.exe"
$modellen = & $py -c "import openwakeword,os;print(os.path.join(os.path.dirname(openwakeword.__file__),'resources','models'))"
New-Item -ItemType Directory -Force modellen | Out-Null
foreach ($m in "hey_jarvis_v0.1.onnx","melspectrogram.onnx","embedding_model.onnx") { Copy-Item (Join-Path $modellen $m) modellen -Force }
# Brug naar de eufy-deurbel: alles in één bestand
Push-Location eufy; npm ci --ignore-scripts --no-audit --no-fund | Out-Null; npm run -s bouw; Pop-Location
# Handherkenning (MediaPipe van Google, gratis): één keer ophalen
if (-not (Test-Path ui\mp\hand_landmarker.task)) {
  New-Item -ItemType Directory -Force ui\mp\wasm | Out-Null
  $mp = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0"
  Invoke-WebRequest "$mp/vision_bundle.mjs" -OutFile ui\mp\vision_bundle.js -UseBasicParsing
  foreach ($w in "vision_wasm_module_internal.js","vision_wasm_module_internal.wasm") { Invoke-WebRequest "$mp/wasm/$w" -OutFile ui\mp\wasm\$w -UseBasicParsing }
  Invoke-WebRequest "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task" -OutFile ui\mp\hand_landmarker.task -UseBasicParsing
}
& $py -c "import jarvis_pc,base64;open('icoon.png','wb').write(base64.b64decode(jarvis_pc.icoon_png(256)))"
& $py -c "from PIL import Image;Image.open('icoon.png').save('icoon.ico',sizes=[(16,16),(32,32),(48,48),(256,256)])"
& $py -m PyInstaller --noconfirm --distpath $Uit --onefile --windowed --name JarvisPC --icon icoon.ico `
  --add-data "modellen;modellen" --add-data "ui;ui" --add-data "eufy\brug_klaar.mjs;eufy" `
  --collect-data openwakeword --collect-binaries onnxruntime `
  --hidden-import pycaw.pycaw --hidden-import comtypes.stream --hidden-import pystray._win32 --hidden-import clr --collect-all webview --collect-submodules pychromecast --collect-submodules zeroconf --collect-all youtube_transcript_api --collect-submodules tinytuya --hidden-import mss.windows `
  --exclude-module tflite_runtime --exclude-module torch --exclude-module matplotlib `
  jarvis_pc.py
Write-Host "Klaar: $PSScriptRoot\$Uit\JarvisPC.exe" -ForegroundColor Green
