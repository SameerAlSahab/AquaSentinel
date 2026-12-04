# Bundled front-end libraries

These files are included so the dashboard needs no CDN for its libraries:

    chart.umd.js              Chart.js 4.4.1 (MIT, see chart.LICENSE.md)
    leaflet/leaflet.js        Leaflet 1.9.4 (BSD-2-Clause, see leaflet/LICENSE)
    leaflet/leaflet.css
    leaflet/images/*.png

The UI loads them from here first. If they are missing it tries jsDelivr, then unpkg, then cdnjs.
To re-download them from jsDelivr: `bash scripts/vendor_frontend.sh` (or `scripts/vendor_frontend.ps1`).

Map background tiles always come from the internet. `js/tiles.js` lists the free, key-less providers
and switches to the next one when a provider is blocked. Without any tiles the area outlines are
still drawn on a plain grid.
