// Builds the end screen's data from CubityFirst/rngdle-ep-calculator, which
// vendors rngdle's own badge engine. Run it whenever that repo updates:
//
//   node tools/build-data.cjs <path to rngdle-ep-calculator>
//
// Writes:
//   data/ep-table.bin.gz       copied as-is: EP of every number 0..1,000,000,
//                              little-endian Uint32.
//   data/scoring-table.bin.gz  which badges SCORE for every number (after
//                              rngdle's family supersession), one bitset row per
//                              badge: bit n of row i is set when number n scores
//                              badge i. Rows are ceil(1000001 / 8) bytes. Badge
//                              order is the order of data/badges.json.
//   data/badges.json           { badges: [[label, ep, emoji], ...], percentiles:
//                              [[score, percentile], ...] (rngdle's
//                              SCORE_PERCENTILES, sorted by score) }.
//
// Before writing anything it checks, for every number, that the engine's total
// equals the EP table and equals the sum of the scoring badges written here.
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const zlib = require("zlib");

const repo = process.argv[2];
if (!repo) { console.error("usage: node tools/build-data.cjs <path to rngdle-ep-calculator>"); process.exit(1); }
const SITE = path.join(repo, "site");
const OUT = path.join(__dirname, "..", "data");
const N = 1000001;
const ROWB = Math.ceil(N / 8);

const ctx = vm.createContext({ console });
ctx.globalThis = ctx;
vm.runInContext(fs.readFileSync(path.join(SITE, "vendor/rngdle-engine.js"), "utf8"), ctx);
const { ENGINE, BADGES } = vm.runInContext(
  fs.readFileSync(path.join(SITE, "engine-shim.js"), "utf8") + ";({ ENGINE, BADGES })", ctx);

const defs = BADGES.BADGE_DEFINITIONS;
const index = new Map(defs.map((b, i) => [b.id, i]));
const badges = defs.map(b => {
  const info = ENGINE.getBadgeInfo(b.id);
  return [info.label, info.score, info.emoji || "\u2728"];
});

const epGz = fs.readFileSync(path.join(SITE, "ep-table.bin.gz"));
const epBuf = zlib.gunzipSync(epGz);
const ep = new Uint32Array(epBuf.buffer, epBuf.byteOffset, epBuf.length / 4);
if (ep.length !== N) throw new Error(`ep-table has ${ep.length} entries`);

const bits = new Uint8Array(defs.length * ROWB);
const started = Date.now();
for (let n = 0; n < N; n++) {
  const r = ENGINE.analyzeNumber(n);
  let sum = 0;
  for (const id of r.scoringBadges) {
    const i = index.get(id);
    if (i === undefined) throw new Error(`${n} scores ${id}, which BADGE_DEFINITIONS does not list`);
    bits[i * ROWB + (n >> 3)] |= 1 << (n & 7);
    sum += badges[i][1];
  }
  if (sum !== r.totalScore) throw new Error(`${n}: scoring badges sum to ${sum}, engine says ${r.totalScore}`);
  if (ep[n] !== r.totalScore) throw new Error(`${n}: ep-table says ${ep[n]}, engine says ${r.totalScore}`);
  if (n % 100000 === 0) process.stdout.write(`\r  ${(n / N * 100).toFixed(0)}%`);
}
process.stdout.write("\r");

const percentiles = Object.entries(scorePercentiles())
  .map(([s, p]) => [Number(s), p]).sort((a, b) => a[0] - b[0]);
// Spot-check the lookup against the engine's own.
for (const s of [0, 1759, 2000, 5005875, 139927162]) {
  if (cardPercentile(s) !== ENGINE.getPercentileForScore(s)) throw new Error(`percentile lookup differs at ${s}`);
}

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, "ep-table.bin.gz"), epGz);
fs.writeFileSync(path.join(OUT, "scoring-table.bin.gz"), zlib.gzipSync(Buffer.from(bits.buffer), { level: 9 }));
fs.writeFileSync(path.join(OUT, "badges.json"), JSON.stringify({ badges, percentiles }) + "\n");
const kb = f => (fs.statSync(path.join(OUT, f)).size / 1024).toFixed(0);
console.log(`checked ${N.toLocaleString()} numbers in ${((Date.now() - started) / 1000).toFixed(0)}s`);
console.log(`scoring-table.bin.gz ${kb("scoring-table.bin.gz")} KB, badges.json ${kb("badges.json")} KB (${badges.length} badges, ${percentiles.length} percentile points)`);

// rngdle's SCORE_PERCENTILES is not exported by name, so find it through the
// module that defines getPercentileForScore: it is the object whose keys are
// scores and whose values are percentiles, and the engine reads it as
// `i.SCORE_PERCENTILES`. Every module namespace the shim built is searched.
function scorePercentiles() {
  for (const args of ctx.TURBOPACK) {
    for (let i = 0; i < args.length; i++) {
      if (typeof args[i] !== "function") continue;
      const m = /"SCORE_PERCENTILES",0,(\{[^}]*\})/.exec(String(args[i]));
      if (m) return vm.runInNewContext(`(${m[1]})`);
    }
  }
  throw new Error("SCORE_PERCENTILES not found");
}

// Same lookup as the page (app.js cardPercentile) and as rngdle's
// getPercentileForScore: an exact key, else the highest key below, else 0.
function cardPercentile(score) {
  let lo = 0, hi = percentiles.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (percentiles[mid][0] <= score) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found < 0 ? 0 : percentiles[found][1];
}
