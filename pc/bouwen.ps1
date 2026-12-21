# Bouwt JarvisPC.exe (één bestand) dat je op elke Windows-pc kan zetten.
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
$py = Join-Path $PSScriptRoot "..\.venv\Scripts\python.exe"
$modellen = & $py -c "import openwakeword,os;print(os.path.join(os.path.dirname(openwakeword.__file__),'resources','models'))"
New-Item -ItemType Directory -Force modellen | Out-Null
foreach ($m in "hey_jarvis_v0.1.onnx","melspectrogram.onnx","embedding_model.onnx") { Copy-Item (Join-Path $modellen $m) modellen -Force }
& $py -c "import jarvis_pc,base64;open('icoon.png','wb').write(base64.b64decode(jarvis_pc.icoon_png(256)))"
& $py -c "from PIL import Image;Image.open('icoon.png').save('icoon.ico',sizes=[(16,16),(32,32),(48,48),(256,256)])"
& $py -m PyInstaller --noconfirm --onefile --windowed --name JarvisPC --icon icoon.ico `
  --add-data "modellen;modellen" --add-data "ui;ui" `
  --collect-data openwakeword --collect-binaries onnxruntime `
  --hidden-import pycaw.pycaw --hidden-import comtypes.stream --hidden-import pystray._win32 --hidden-import clr --collect-all webview --collect-submodules pychromecast --collect-submodules zeroconf `
  --exclude-module tflite_runtime --exclude-module torch --exclude-module matplotlib `
  jarvis_pc.py
Write-Host "Klaar: $PSScriptRoot\dist\JarvisPC.exe" -ForegroundColor Green
