# Downloads the speech engines Jarvis uses into vendor/ (about 270 MB) and checks every download.
# Piper gives him his voice; Whisper turns speech into text. Both run entirely on this PC.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$vendor = Join-Path (Split-Path $PSScriptRoot -Parent) 'vendor'
$temp = Join-Path $vendor '_download'
$whisper = Join-Path $vendor 'whisper'
$piper = Join-Path $vendor 'piper'
New-Item -ItemType Directory -Force $temp, $whisper, $piper | Out-Null

function Get-Checked([string]$url, [string]$file, [string]$sha256) {
  if ((Test-Path $file) -and (Get-FileHash $file -Algorithm SHA256).Hash -eq $sha256) { Write-Host "  have  $(Split-Path $file -Leaf)"; return }
  Write-Host "  get   $(Split-Path $file -Leaf)"
  Invoke-WebRequest $url -OutFile $file -UseBasicParsing
  if ((Get-FileHash $file -Algorithm SHA256).Hash -ne $sha256) { Remove-Item $file; throw "Download does not match its checksum: $url" }
}

Write-Host 'Getting speech engines (about 270 MB, this can take a few minutes)...'
$zip = Join-Path $temp 'whisper.zip'
Get-Checked 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip' $zip 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b'
Expand-Archive $zip (Join-Path $temp 'whisper') -Force
$bin = Join-Path $temp 'whisper\Release'
Copy-Item (Join-Path $bin 'whisper-cli.exe'), (Join-Path $bin 'whisper.dll'), (Join-Path $bin 'ggml.dll'), (Join-Path $bin 'ggml-base.dll'), (Join-Path $bin 'ggml-cpu-*.dll') $whisper -Force
Get-Checked 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en-q5_1.bin' (Join-Path $whisper 'ggml-small.en-q5_1.bin') 'bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30'

$zip = Join-Path $temp 'piper.zip'
Get-Checked 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip' $zip 'f3c58906402b24f3a96d92145f58acba6d86c9b5db896d207f78dc80811efcea'
Expand-Archive $zip (Join-Path $temp 'piper') -Force
Copy-Item (Join-Path $temp 'piper\piper\*') $piper -Recurse -Force
$voice = 'https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/alan/medium/en_GB-alan-medium.onnx'
Get-Checked $voice (Join-Path $piper 'en_GB-alan-medium.onnx') '0a309668932205e762801f1efc2736cd4b0120329622adf62be09e56339d3330'
Get-Checked ($voice + '.json') (Join-Path $piper 'en_GB-alan-medium.onnx.json') 'c0f0d124e5895c00e7c03b35dcc8287f319a6998a365b182deb5c8e752ee8c1e'

Remove-Item $temp -Recurse -Force
Write-Host 'Done. Jarvis can hear and speak.'
