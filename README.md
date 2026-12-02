# ZoomLoop

Original snap-track toy-car racing game (three.js, static site). Build orange tracks from snap-on pieces, then race a die-cast-style car through loops, boosters and jumps. Level 4 "Orbit Hop" is a space level: launch off a ramp and coast under Newtonian gravity (a = G·M/r², semi-implicit Euler, fixed 1/120 s step) to land on a target pad.

- Live at https://zoomloop.grok.me/ (published from Grok chat Build mode; the live copy also has a Grok-added share card, favicon and banner)
- Run: `python3 -m http.server 8765` in this folder, open http://localhost:8765/
- Code: `src/track.js` (pieces, grid snap, path), `src/physics.js` (car + orbit physics), `src/render.js` (scene, meshes, car), `src/space.js` (space level), `src/main.js` (modes, input, HUD), `src/audio.js` (synth sfx), `src/levels.js` (starter tracks)
- Test: `node tools/playtest.mjs` (needs the server on :8765 and playwright-core; writes screenshots to previews/)
