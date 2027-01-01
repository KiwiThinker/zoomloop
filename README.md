# ZoomLoop

Original snap-track toy-car racing game (three.js, static site). Build orange tracks from snap-on pieces, then race a die-cast-style car through loops, boosters and jumps. Level 4 "Orbit Hop" is a space level: launch off a ramp and coast under Newtonian gravity (a = G·M/r², semi-implicit Euler, fixed 1/120 s step) to land on a target pad.

## v3: circuits, Split / Merge, overpasses

- **Closed circuits**: if the last piece lands back on the Start (same spot, direction and height), the track is a circuit (🔁 in the builder). No Finish needed: the car laps continuously and the race ends after 3 laps (lap counter shown). A Finish piece can still be the last piece of a circuit.
- **Split ⋎ / Merge ⋏ pieces** (keys **Y** / **M**): a Split divides the road into two parallel lanes in the same grid cells; a Merge joins them again. Pieces between them (straights, curves, ramps, boosters) are built twin-lane; loops, jumps and the Finish must go after the Merge. While racing, pick the lane for the next split with **← / →** (or the Left/Right lane buttons on touch); otherwise the car alternates lanes each time. The inside lane of a curve is shorter, so it's a real shortcut. Dropping a Split into the middle of a track adds its Merge automatically; deleting either one deletes the pair (undo brings both back).
- **Overpasses / figure-eights**: track can cross over or under itself at a different height (Ramp Up / Ramp Down; five levels 0–4). Example figure-eight: Start, Straight, Straight, Ramp Up, Curve L, Curve L, Straight, Curve L, Straight, Ramp Down, Curve R, Straight, Straight, Curve R, Straight, Curve R.
- **Pillars** under raised track stop on top of any lower track below them (they only reach the ground when nothing is underneath). Loops stand on a side post and axle so the support never pierces the loop's road.

## v4: AI racers
- Race against **1 to 7 AI cars** (default 3). Pick the number with the **− N AI +** selector in the top bar; changing it restarts the race. The road is wider so cars can pass freely side by side.
- **Steer** sideways with **← →** or **A D**, or hold the **Steer left / Steer right** touch buttons. The same keys still pick the lane at ⋎ splits. Cars bump gently when they touch.
- AI rivals have their own pace, take inside lines, overtake slower cars (including you) and choose split lanes. Everyone starts on a staggered two-column grid, with you on the back row.
- A **Pos** badge and a standings strip show the live order. The finish overlay lists every racer's place and time, with Play Again, Next level and Build.
- All v3 features still work: circuits and laps, Split/Merge, overpasses, loops, jumps, boosters, and Level 4 Orbit Hop.
- Test: `node tools/v4test.mjs` (AI counts 1, 5 and 7, steering, standings, circuits, split/merge, Orbit Hop) alongside the earlier tests.

- Live at https://zoomloop.grok.me/ (published from Grok chat Build mode; the live copy also has a Grok-added share card, favicon and banner)
- Run: `python3 -m http.server 8765` in this folder, open http://localhost:8765/
- Code: `src/track.js` (pieces, grid snap, path), `src/physics.js` (car + orbit physics), `src/render.js` (scene, meshes, car), `src/space.js` (space level), `src/main.js` (modes, input, HUD), `src/audio.js` (synth sfx), `src/levels.js` (starter tracks)
- Test: `node tools/playtest.mjs`, `node tools/edittest.mjs`, `node tools/v3test.mjs` (circuits, split/merge, figure-eight, pillars). They need the server on :8765 and playwright-core, and write screenshots to previews/

## v5: fair passing, wider track, build-view navigation
- AI motor top speed is capped at the player's (100%). An AI car just ahead of the player eases its pace by up to 7%.
- **Slipstream**: a car close behind another gets up to +5% acceleration and top speed. Draft lines and a **SLIPSTREAM** tag show it for the player.
- AI cars hold their line or give room when another car is passing them.
- The road and the twin lanes are about 17% wider.
- **Build view**: left-drag rotates; right-drag, Shift+drag or a two-finger drag pans; W A S D and ↑ ↓ pan; ← → still select pieces. Wheel or pinch (or + / −) zooms much further out. Buttons: **Fit track** (F), **Top view** (T), **Go to selected** (G). Tap the minimap to move the view there.
- Test: `node tools/v5test.mjs`.
