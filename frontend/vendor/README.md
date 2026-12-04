# Optional offline front-end libraries

The UI loads Chart.js and Leaflet from this folder first and falls back to the jsDelivr CDN.
For a venue without internet, run once while online:

    bash scripts/vendor_frontend.sh        # macOS / Linux / Git Bash
    powershell -File scripts/vendor_frontend.ps1   # Windows PowerShell

Expected files after vendoring:

    frontend/vendor/chart.umd.js
    frontend/vendor/leaflet/leaflet.js
    frontend/vendor/leaflet/leaflet.css
    frontend/vendor/leaflet/images/*.png

Without these files and without internet the UI still works: charts are replaced by a notice
(every value is also shown in a table) and the map falls back to a schematic SVG. Map tiles
(CARTO dark basemap) always need internet; DMA polygons are drawn regardless.
