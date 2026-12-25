# RNGdledle

Higher or lower, with [RNGdle](https://www.rngdle.com/) rolls. Press Generate under a card to roll it: the first number lands on the left, the next on the right, then say whether the new roll is worth more or less EP than the last. A tie counts as correct. Guess right and you roll again; guess wrong and the game is over: a red X, then the end screen with every roll's EP, rarity, percentile and badges.

Result tiers by number of rolls (the miss included): Trash 2, Common 3-5, Uncommon 6-8, Rare 9-10, Epic 11-12, Anomaly 13-15, Mythic 16+.

One run per day: a new one unlocks at midnight UTC. The run is saved in the browser at every step, so reloading resumes it, and a finished day reopens on its end screen. Every run's EP is added to your Lifetime EP, also kept in the browser (localStorage key `rngdledle`).

Not affiliated with RNGdle.

## Run it

It is a static site with no build step, but it fetches a data file, so serve it rather than opening it from disk:

    python -m http.server 8000

Then go to http://localhost:8000. Add `?debug` to log each roll's number and EP to the console (`RNGdledle.ep[n]` is the whole table). Debug mode also ignores the daily limit and keeps its own saved data (`rngdledle-debug`), so you can play as often as you like without touching your real run.

## Deploy

Push to a GitHub repository and turn on GitHub Pages for the branch root. All paths are relative, so it works at `<user>.github.io/<repo>/`.

## Files

| File | What it is |
|---|---|
| `index.html` | The game |
| `about.html` | The About page |
| `style.css` | The number card (RNGdle's neutral card in plain CSS) and the buttons |
| `app.js` | Rolling, the reveal animation and the game loop |
| `data/ep-table.bin.gz` | Total EP of every number 0..1,000,000, a gzipped little-endian `Uint32Array` |
| `data/scoring-table.bin.gz` | Which badges score for every number (after family supersession), one bitset row per badge |
| `data/badges.json` | Each badge's label and EP, and RNGdle's score-to-percentile table |
| `tools/build-data.cjs` | Rebuilds the three data files from a clone of rngdle-ep-calculator: `node tools/build-data.cjs <path>`. It checks every number against RNGdle's engine before writing |

## Credits

- [RNGdle](https://www.rngdle.com/), the game this is built on.
- The EP table, the badge data (built from RNGdle's own engine, which it vendors) and the transcribed roll timings come from [CubityFirst/rngdle-ep-calculator](https://github.com/CubityFirst/rngdle-ep-calculator).
