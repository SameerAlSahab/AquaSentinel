#!/usr/bin/env bash
# Download Chart.js and Leaflet into frontend/vendor for fully offline demos.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p frontend/vendor/leaflet/images
curl -fsSL -o frontend/vendor/chart.umd.js https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.js
curl -fsSL -o frontend/vendor/leaflet/leaflet.js https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js
curl -fsSL -o frontend/vendor/leaflet/leaflet.css https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css
for img in layers.png layers-2x.png marker-icon.png marker-icon-2x.png marker-shadow.png; do
  curl -fsSL -o "frontend/vendor/leaflet/images/$img" "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/images/$img"
done
echo "Vendored front-end libraries into frontend/vendor/"
