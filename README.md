# THUNDERBORN: The Wrath of Thor

A 3D third-person action game in the browser (Three.js r160, no build step, no asset files).

## Run
```bash
cd /home/rohit/Documents/thor_game
python3 -m http.server 8000
# open http://localhost:8000  (needs internet once for the Three.js CDN + fonts)
```
ES modules don't load from `file://`, so a local server is required.

## Controls
WASD move · Shift sprint · Space jump · Mouse look (click to lock) · Wheel zoom
LMB 3-hit hammer combo · RMB throw / recall Mjölnir · E Lightning Call · Q Thunder Slam
R Wrath of Asgard (full Thunder) · C / Alt dodge roll · Esc pause

Debug: `?autostart` skips the menu and pointer lock; `window.__game` is exposed in the console.
Full design: see `SPEC.md`.

## Asset credits (all CC0)
- Character bodies, outfits, animations: [Quaternius](https://quaternius.com) (CC0)
- HDRI sky, textures, rocks/trees/ferns: [Poly Haven](https://polyhaven.com) (CC0)
