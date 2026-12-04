# Download Chart.js and Leaflet into frontend/vendor for fully offline demos (Windows PowerShell).
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")
New-Item -ItemType Directory -Force -Path "frontend/vendor/leaflet/images" | Out-Null
Invoke-WebRequest "https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.js" -OutFile "frontend/vendor/chart.umd.js"
Invoke-WebRequest "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js" -OutFile "frontend/vendor/leaflet/leaflet.js"
Invoke-WebRequest "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css" -OutFile "frontend/vendor/leaflet/leaflet.css"
foreach ($img in @("layers.png", "layers-2x.png", "marker-icon.png", "marker-icon-2x.png", "marker-shadow.png")) {
  Invoke-WebRequest "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/images/$img" -OutFile "frontend/vendor/leaflet/images/$img"
}
Write-Host "Vendored front-end libraries into frontend/vendor/"
