// RNGdledle: higher or lower, with RNGdle rolls.
//
// A roll lands in the centre and moves left; a second roll lands on the right.
// The player says whether the right roll is worth more or less EP than the
// left. Right (or a tie): the right card moves left and a new roll comes in.
// Wrong: a red X, then the end screen, which is the only place EP, rarity
// and badges are ever shown.
"use strict";

const DEBUG = new URLSearchParams(location.search).has("debug");
const MAX_ROLL = 1000000;          // rngdle rolls 0..1,000,000 inclusive
const MOVE_MS = 500;               // matches --move-ms in style.css
const BEAT_MS = 300;               // pause between a roll landing and moving on

/* ---- roll timings --------------------------------------------------------
   rngdle's reveal schedule (transcribed in CubityFirst/rngdle-ep-calculator),
   with every duration halved for a 2x faster roll. rngdle: scramble every
   100ms, first digit at 2000ms, gaps 1000 + 1000*(n/(d-1))^2, settle 500ms,
   finale pulse 700ms. Six digits land at 1000/1500/2020/2600/3280/4100ms. */
const SPEED = 1.5;
const SPIN_MS = 100 / SPEED;
const PRE_ROLL_MS = 2000 / SPEED;
const FINALE_MS = 700 / SPEED;
const digitGap = (n, d) => (d <= 1 ? 1000 : 1000 + 1000 * Math.pow(n / (d - 1), 2)) / SPEED;
const revealTimes = d => {
  const out = [PRE_ROLL_MS];
  for (let n = 1; n < d; n++) out.push(out[n - 1] + digitGap(n - 1, d));
  return out;
};
const slotsFor = numStr => Math.max(6, numStr.length);   // 1000000 gets 7

const sleep = ms => new Promise(r => setTimeout(r, ms));
const $ = id => document.getElementById(id);

/* ---- EP table ------------------------------------------------------------
   data/ep-table.bin.gz is the total EP of every number 0..1,000,000 as a
   little-endian Uint32Array, from CubityFirst/rngdle-ep-calculator (built
   from rngdle's own engine). GitHub Pages serves it as raw gzip; if a host
   decodes it in transit, the bytes arrive already inflated. */
async function fetchBytes(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.arrayBuffer();
}

// The bytes as a stream of chunks, inflated if they are still gzip.
function inflate(buf) {
  const head = new Uint8Array(buf, 0, 2);
  const stream = new Blob([buf]).stream();
  return head[0] === 0x1f && head[1] === 0x8b ? stream.pipeThrough(new DecompressionStream("gzip")) : stream;
}

async function loadTable() {
  const buf = await new Response(inflate(await fetchBytes("data/ep-table.bin.gz"))).arrayBuffer();
  const table = new Uint32Array(buf);
  if (table.length !== MAX_ROLL + 1) throw new Error(`EP table: ${table.length} entries, expected ${MAX_ROLL + 1}`);
  return table;
}

let ep = null;
const tableReady = loadTable().then(t => {
  ep = t;
  if (DEBUG) window.RNGdledle = { ep };
  return t;
});
tableReady.catch(err => console.error(err));

/* ---- end screen data -----------------------------------------------------
   Both built by tools/build-data.cjs from rngdle's own engine, and fetched in
   the background so they are ready by the time a game ends.
   data/badges.json          every badge's [label, ep], and rngdle's
                             SCORE_PERCENTILES as [score, percentile] pairs.
   data/scoring-table.bin.gz which badges score for every number: one bitset
                             row per badge, bit n set when number n scores it. */
const ROW_BYTES = Math.ceil((MAX_ROLL + 1) / 8);
const badgeData = fetch("data/badges.json").then(r => {
  if (!r.ok) throw new Error(`badges.json: HTTP ${r.status}`);
  return r.json();
});
const scoringBytes = fetchBytes("data/scoring-table.bin.gz");
badgeData.catch(err => console.error(err));
scoringBytes.catch(err => console.error(err));

// The scoring badges of each number, highest EP first. Reads the table as it
// inflates and keeps only the bytes it needs, rather than holding all 29 MB.
async function badgesFor(numbers) {
  const [buf, { badges }] = await Promise.all([scoringBytes, badgeData]);
  const uniq = [...new Set(numbers)];
  const want = [];
  for (let i = 0; i < badges.length; i++) for (const n of uniq) want.push([i * ROW_BYTES + (n >> 3), i, n]);
  want.sort((a, b) => a[0] - b[0]);
  const found = new Map(uniq.map(n => [n, []]));
  const reader = inflate(buf).getReader();
  let offset = 0, k = 0;
  while (k < want.length) {
    const { done, value } = await reader.read();
    if (done) break;
    while (k < want.length && want[k][0] < offset + value.length) {
      const [pos, i, n] = want[k++];
      if (value[pos - offset] & (1 << (n & 7))) found.get(n).push({ label: badges[i][0], ep: badges[i][1], emoji: badges[i][2] });
    }
    offset += value.length;
  }
  reader.cancel().catch(() => {});
  for (const list of found.values()) list.sort((a, b) => b.ep - a.ep);
  return found;
}

// rngdle's getPercentileForScore: the exact score's percentile, else the
// nearest score below it, else 0.
function percentileFor(score, points) {
  let lo = 0, hi = points.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] <= score) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found < 0 ? 0 : points[found][1];
}

// rngdle's getCardRarityTier (CARD_PERCENTILE_THRESHOLDS), formatPercentile
// and percentile colours.
const tierFor = p => p < 1 ? "trash" : p < 50 ? "common" : p < 75 ? "uncommon"
  : p < 90 ? "rare" : p < 95 ? "epic" : p < 99 ? "anomaly" : "mythic";
const formatPercentile = p => p >= 50 ? `Top ${Math.round(100 - p) || "<1"}%` : `Bottom ${Math.round(p) || "<1"}%`;
const percentileClass = p => p >= 95 ? "pct-yellow" : p >= 80 ? "pct-green"
  : p >= 50 ? "pct-emerald" : p >= 20 ? "pct-orange" : "pct-red";

// rngdle's getBadgeRarityTier (BADGE_RARITY_THRESHOLDS): a badge's rarity
// from its EP.
const badgeTierFor = ep => ep < 1e3 ? "common" : ep < 1e4 ? "uncommon" : ep < 1e5 ? "rare"
  : ep < 1e6 ? "epic" : ep < 1e7 ? "anomaly" : "mythic";

// The game's result, by how many rolls it lasted (the miss included).
const resultFor = rolls => rolls <= 2 ? "trash" : rolls <= 5 ? "common" : rolls <= 8 ? "uncommon"
  : rolls <= 10 ? "rare" : rolls <= 12 ? "epic" : rolls <= 15 ? "anomaly" : "mythic";

const fmt = n => n.toLocaleString("en-US");

/* ---- rolling a number ----------------------------------------------------
   Uniform over 0..MAX_ROLL. Kept on its own so it can become a date-seeded
   daily sequence later. */
function nextRoll() {
  const range = MAX_ROLL + 1;
  const limit = Math.floor(2 ** 32 / range) * range;   // rejection sampling: no modulo bias
  const a = new Uint32Array(1);
  do crypto.getRandomValues(a); while (a[0] >= limit);
  return a[0] % range;
}

/* ---- the card ------------------------------------------------------------
   Built once, then changed in place: rebuilding the spans every frame would
   restart their transitions and animations. */
const setClass = (node, cls) => { if (node.className !== cls) node.className = cls; };
const setText = (node, txt) => { if (node.textContent !== txt) node.textContent = txt; };

const TAGLINE = "One chance per day. Skill decides it all. How far will you go?";

// A card comes with its own Generate button underneath (onGenerate runs when
// it is pressed), and the very first one with the tagline above that. With
// no onGenerate the card has no button: a restored roll that already landed.
function createCard(pos, onGenerate, { tagline = false } = {}) {
  const slot = document.createElement("div");
  slot.className = `slot at-${pos} entering`;
  slot.innerHTML =
    '<div class="card"><div class="sheen"></div><div class="shimmer"></div><div class="digits"></div></div>' +
    (onGenerate ? '<div class="under"><button class="btn generate" type="button">Generate</button></div>' : "");
  $("stage").appendChild(slot);
  const under = slot.querySelector(".under"), button = slot.querySelector(".generate");
  const view = { slot, card: slot.firstElementChild, row: slot.querySelector(".digits"), button, spans: [], number: null, idle: true };
  if (tagline) under.prepend(el("p", "tagline", TAGLINE));
  button?.addEventListener("click", () => {
    if (button.classList.contains("used")) return;
    button.classList.add("used");
    under.classList.add("used");
    button.disabled = true;
    setTimeout(() => under.remove(), 300);
    onGenerate(view);
  }, { once: true });
  // Waiting for the player to press Roll: rngdle's "??????", no glow.
  paintCard(view, Array.from({ length: 6 }, () => ({ char: "?", blank: false, revealed: false, settled: false })), false);
  void slot.offsetHeight;                 // flush so the fade-in transition runs
  slot.classList.remove("entering");
  return view;
}

// A card whose roll has already landed, shown as it finished (no animation).
function landedCard(pos, number) {
  const view = createCard(pos, null);
  view.number = number;
  view.idle = false;
  const target = String(number), slots = slotsFor(target), pad = slots - target.length;
  paintCard(view, Array.from({ length: slots }, (_, i) => ({
    char: i < pad ? "" : target[i - pad], blank: i < pad, revealed: true, settled: false,
  })), false);
  return view;
}

function moveCard(view, pos) {
  view.slot.classList.remove("at-center", "at-left", "at-right");
  view.slot.classList.add(`at-${pos}`);
}

function removeCard(view) {
  view.slot.classList.add("gone");
  setTimeout(() => view.slot.remove(), MOVE_MS);
}

// digits: [{char, blank, revealed, settled}]
function paintCard(view, digits, pulsing) {
  const spinning = digits.some(d => !d.revealed);
  const anyRevealed = digits.some(d => d.revealed && !d.blank);
  setClass(view.card, ["card",
    view.idle ? "idle" : "",
    spinning ? "spinning" : "",
    pulsing ? "pulsing" : "",
    !spinning && !pulsing && anyRevealed ? "breathing" : "",
  ].filter(Boolean).join(" "));

  const shown = digits.filter(d => !(d.blank && d.revealed)).length;
  const size = shown <= 3 ? " s3" : shown === 4 ? " s4" : shown === 5 ? " s5" : "";
  // Once every digit is in, the number grows a little, as on rngdle.
  setClass(view.row, `digits${size}${spinning ? "" : " landed"}`);

  while (view.spans.length < digits.length) {
    const s = document.createElement("span");
    view.row.appendChild(s);
    view.spans.push(s);
  }
  digits.forEach((d, i) => {
    const cls = ["digit"];
    if (!d.revealed) cls.push("spin");
    if (d.blank && d.revealed) cls.push("blank");
    if (d.settled) cls.push("settle");
    setClass(view.spans[i], cls.join(" "));
    setText(view.spans[i], d.blank && d.revealed ? " " : d.char);
  });
}

// Plays the scramble-and-reveal; resolves once the finale pulse is over.
function animateRoll(view, number) {
  view.number = number;
  view.idle = false;
  const target = String(number);
  const slots = slotsFor(target);
  const pad = slots - target.length;
  const scramble = Array(slots).fill("?");
  let revealed = 0, settledIdx = -1, pulsing = false;

  const digits = () => scramble.map((s, i) => {
    const blank = i < pad, done = i < revealed;
    return { char: done ? (blank ? "" : target[i - pad]) : s, blank, revealed: done, settled: i === settledIdx };
  });
  const paint = () => paintCard(view, digits(), pulsing);
  const rescramble = () => { for (let i = revealed; i < slots; i++) scramble[i] = String(Math.floor(Math.random() * 10)); };

  paint();
  return new Promise(resolve => {
    const spinner = setInterval(() => { rescramble(); paint(); }, SPIN_MS);
    revealTimes(slots).forEach((t, i) => setTimeout(() => {
      revealed = i + 1;
      settledIdx = i;
      if (revealed === slots) { clearInterval(spinner); pulsing = true; }
      paint();
      if (revealed === slots) setTimeout(() => { pulsing = false; paint(); resolve(); }, FINALE_MS);
    }, t));
  });
}

/* ---- saved progress ------------------------------------------------------
   One run per UTC day. The run is saved at every step, in this browser, under
   its UTC date: each number the moment it is rolled (before it is revealed),
   each right guess, and the miss. So reloading, or going to the About page
   and back, resumes the run where it was rather than rolling anew, and a day
   already played opens on its end screen. Lifetime EP is the sum of every
   finished run, banked once, at the miss.

   localStorage "rngdledle": { lifetime, days: { "2026-12-24": { rolls: [...],
   correct, done, total } } }. ?debug keeps its own store and never limits. */
const STORE_KEY = DEBUG ? "rngdledle-debug" : "rngdledle";
const utcDay = (d = new Date()) => d.toISOString().slice(0, 10);

function loadStore() {
  let st = null;
  try { st = JSON.parse(localStorage.getItem(STORE_KEY)); } catch { /* unreadable: start over */ }
  if (!st || typeof st !== "object") st = {};
  st.days = st.days && typeof st.days === "object" ? st.days : {};
  st.lifetime = Number(st.lifetime) || 0;
  return st;
}
let store = loadStore();
const saveStore = () => {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch { /* private mode: not kept */ }
};

let today = utcDay();
let run = DEBUG ? null : store.days[today] || null;    // this day's run, once it starts

/* ---- game ----------------------------------------------------------------
   Every roll waits for the player to press the Generate button under its
   card. Lower / Higher sit at the bottom and only work when a guess is due. */
let left = null, right = null, guessing = false, over = false;

function setGuessing(on) {
  guessing = on && !over;
  $("lower").disabled = $("higher").disabled = !guessing;
}

function logRoll(side, n) {
  if (DEBUG) tableReady.then(t => console.log(`[${side}] ${n}: ${t[n].toLocaleString()} EP`));
}

// The first roll lands in the centre, then moves left to make room.
async function rollFirst(view) {
  // Re-check: another tab may have played today, or the day may have turned.
  today = utcDay();
  if (!DEBUG) {
    store = loadStore();
    if (store.days[today]) { location.reload(); return; }
  }
  const n = nextRoll();
  run = { rolls: [n], correct: 0, done: false };
  store.days[today] = run;
  saveStore();
  logRoll("first", n);
  await animateRoll(view, n);
  await sleep(BEAT_MS);
  moveCard(view, "left");
  await sleep(MOVE_MS);
  right = createCard("right", rollRight);
}

async function rollRight(view) {
  const n = nextRoll();
  run.rolls.push(n);
  saveStore();
  logRoll("right", n);
  await animateRoll(view, n);
  await tableReady;
  setGuessing(true);
}

async function guess(dir) {
  if (!guessing || !ep) return;
  setGuessing(false);
  const a = ep[left.number], b = ep[right.number];
  const correct = a === b || (dir === "higher" ? b > a : b < a);   // a tie passes
  if (DEBUG) console.log(`guess ${dir}: ${b.toLocaleString()} vs ${a.toLocaleString()} -> ${correct ? "correct" : "wrong"}`);
  if (!correct) return endGame();

  run.correct++;
  saveStore();
  removeCard(left);
  moveCard(right, "left");
  left = right;
  await sleep(MOVE_MS);
  right = createCard("right", rollRight);
}

// Pick up today's run where it was left.
function restore() {
  if (!run) { left = createCard("center", rollFirst, { tagline: true }); return; }
  if (run.done) { reopenEnd(); return; }
  const n = run.rolls.length;
  if (n === run.correct + 1) {                         // waiting on the next roll
    left = landedCard("left", run.rolls[n - 1]);
    right = createCard("right", rollRight);
  } else {                                             // waiting on a guess
    left = landedCard("left", run.rolls[n - 2]);
    right = landedCard("right", run.rolls[n - 1]);
    tableReady.then(() => setGuessing(true));
  }
}

/* ---- the miss and the end screen ----------------------------------------- */
const MISS_MS = 1300;              // the X draws, pops, and holds this long

async function endGame() {
  over = true;
  setGuessing(false);
  // Bank the run straight away, before any animation, so it counts exactly
  // once even if the page is closed mid-X.
  const total = run.rolls.reduce((sum, n) => sum + ep[n], 0);
  const before = store.lifetime;
  run.done = true;
  run.total = total;
  store.lifetime = before + total;
  saveStore();
  const results = buildResults(run.rolls);   // reads the badge table while the X plays
  results.catch(err => console.error(err));
  await playMiss();
  showEnd(await results, { lifetimeBefore: before });
}

// A day already played: straight to its end screen, as it finished.
async function reopenEnd() {
  over = true;
  $("stage").hidden = $("controls").hidden = true;
  await tableReady;
  showEnd(await buildResults(run.rolls), { instant: true });
}

// The X runs corner to corner across the whole window, inside a margin. The
// SVG is drawn in pixels so the strokes keep their width on any shape of
// screen; pathLength="100" keeps the draw-on animation independent of size.
function sizeMiss() {
  const svg = $("miss").querySelector("svg");
  const w = innerWidth, h = innerHeight, m = Math.max(24, Math.min(w, h) * 0.06);
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  const [a, b] = svg.querySelectorAll("path");
  a.setAttribute("d", `M${m} ${m} L${w - m} ${h - m}`);
  b.setAttribute("d", `M${w - m} ${m} L${m} ${h - m}`);
  svg.style.setProperty("--stroke", `${Math.max(14, Math.min(w, h) * 0.05)}px`);
}
addEventListener("resize", () => { if (!$("miss").hidden) sizeMiss(); });

async function playMiss() {
  right.slot.classList.add("wrong");
  const miss = $("miss");
  sizeMiss();
  miss.hidden = false;
  void miss.offsetHeight;          // flush so the fade and the strokes run
  miss.classList.add("show");
  await sleep(MISS_MS);
}

// Everything the end screen shows, per roll and in total.
async function buildResults(rolls) {
  await tableReady;
  const [{ percentiles }, found] = await Promise.all([badgeData, badgesFor(rolls)]);
  const list = rolls.map(n => {
    const score = ep[n];
    const p = percentileFor(score, percentiles);
    const badges = found.get(n);
    if (DEBUG && badges.reduce((s, b) => s + b.ep, 0) !== score) console.warn(`badges for ${n} do not add up to ${score}`);
    return { number: n, score, percentile: p, tier: tierFor(p), badges };
  });
  return { rolls: list, total: list.reduce((s, r) => s + r.score, 0), result: resultFor(list.length) };
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

// One roll on the end screen: rngdle's finished card, rank row and EP pill,
// then its badges: emoji in a box coloured by the badge's rarity, title, EP.
function rollColumn(r) {
  const col = el("div", `end-roll tier-${r.tier} enter`);
  const card = el("div", "card");
  card.append(el("div", "sheen"), el("div", "shimmer"), el("div", "digits", String(r.number)));
  const rank = el("div", "rank-row");
  rank.append(el("span", "pill", r.tier), el("span", "dot", "•"), el("span", `pct ${percentileClass(r.percentile)}`, formatPercentile(r.percentile)));
  const badges = el("div", "badges");
  for (const b of r.badges) {
    const row = el("div", "badge");
    // Some badges' icons are several emoji (rngdle's ➖➖➖ for a run): smaller.
    const multi = [...graphemes.segment(b.emoji)].length > 1 ? " multi" : "";
    const icon = el("span", `badge-icon tier-${badgeTierFor(b.ep)}${multi}`, b.emoji);
    row.append(icon, el("span", "badge-label", b.label), el("span", "badge-ep", `+${fmt(b.ep)} EP`));
    badges.append(row);
  }
  if (!r.badges.length) badges.append(el("div", "no-badges", "No badges"));
  col.append(card, rank, el("span", "ep-pill", `${fmt(r.score)} EP`), badges);
  return col;
}

// What lies between two rolls, by their real EP: the left one is >= or <=
// the right one (= on a tie).
const relation = (a, b) => a === b ? "=" : a > b ? "\u2265" : "\u2264";

// End screen timings: rngdle's card entrance pace, slowed 1.5x.
const END_SLOW = 1.5;
const REVEAL_MS = 550 * END_SLOW, CMP_MS = 250 * END_SLOW, END_FADE_MS = 400 * END_SLOW;
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

// The camera over the row of rolls: a critically damped spring easing the
// scroll position toward a goal, so the pan never starts or stops with a jerk.
// During the reveal the goal is a steady ramp (see planPan), so the row pans
// at one constant speed past rolls and comparators alike. It lets go as soon
// as the player scrolls the row themselves.
const CAMERA_SMOOTH = 0.6;         // seconds the spring takes to (roughly) catch up
const FOLLOW_PAD = 32;             // px kept clear to the right of the newest node

function camera(strip) {
  let pos = strip.scrollLeft, vel = 0, last = performance.now(), active = true, raf = 0;
  let goal = () => pos;
  const release = () => { active = false; cancelAnimationFrame(raf); };
  for (const ev of ["wheel", "pointerdown", "touchstart"]) strip.addEventListener(ev, release, { passive: true, once: true });
  const clamp = x => Math.max(0, Math.min(strip.scrollWidth - strip.clientWidth, x));
  const step = now => {
    if (!active) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const target = clamp(goal(now));
    const omega = 2 / CAMERA_SMOOTH, x = omega * dt, decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const change = pos - target, temp = (vel + omega * change) * dt;
    vel = (vel - omega * temp) * decay;
    pos = target + (change + temp) * decay;
    strip.scrollLeft = pos;
    raf = requestAnimationFrame(step);
  };
  const jump = x => { if (active) { pos = clamp(x); vel = 0; strip.scrollLeft = pos; } };
  if (!calm) raf = requestAnimationFrame(step);
  return {
    // Pan along x = c + v * (time since t0), v in px per ms.
    ramp: (v, c, t0) => { goal = now => c + v * (now - t0); },
    // Reduced motion: no pan, just keep the newest node in view.
    follow: node => { if (calm) jump(Math.max(pos, node.offsetLeft + node.offsetWidth + FOLLOW_PAD - strip.clientWidth)); },
    // Bring a node into view if it is not already, centring it.
    show: node => {
      const l = node.offsetLeft, r = l + node.offsetWidth;
      if (l >= strip.scrollLeft && r <= strip.scrollLeft + strip.clientWidth) return;
      const x = l + node.offsetWidth / 2 - strip.clientWidth / 2;
      if (calm) jump(x); else goal = () => x;
    },
    release,
  };
}

// One steady pan for the whole reveal. Node i appears at time t[i] and needs
// the camera at least at want[i] by then. The speed is the average from the
// first node that needs any pan to the last, and the ramp is shifted forward
// just enough that it is never behind a node when it appears (plus the lag the
// spring adds following a ramp, CAMERA_SMOOTH * v).
function planPan(nodes, delays, strip) {
  const points = [];
  let t = 0;
  nodes.forEach((node, i) => {
    points.push([t, node.offsetLeft + node.offsetWidth + FOLLOW_PAD - strip.clientWidth]);
    t += delays[i];
  });
  const need = points.filter(([, x]) => x > 0);
  if (!need.length) return null;                       // the whole row fits: no pan
  const [t1, x1] = need[0], [t2, x2] = points[points.length - 1];
  const v = t2 > t1 ? (x2 - x1) / (t2 - t1) : 0;
  if (v <= 0) return { v: 0, c: x2 };
  const c = Math.max(...need.map(([ti, x]) => x - v * ti)) + v * CAMERA_SMOOTH * 1000;
  return { v, c };
}

/* ---- share ----------------------------------------------------------------
   The Share button copies a text result, in the spirit of rngdle's own:

   RNGdledle 🎲 12/24/2026

   🟧 ANOMALY • 13 Rolls

   229 >= 892034 >= ...
   Best Roll: 229 • 🟧 ANOMALY • Top 1.1%

   200,000 Total EP
   https://balllightning37.github.io/rngdledle */
const SHARE_URL = "https://balllightning37.github.io/rngdledle";
const SQUARE = { trash: "\u{1F7EB}", common: "\u2B1C", uncommon: "\u{1F7E9}", rare: "\u{1F7E6}",
  epic: "\u{1F7EA}", anomaly: "\u{1F7E7}", mythic: "\u{1F7E5}" };   // rngdle's RARITY_SQUARE
const shareRelation = (a, b) => a === b ? "=" : a > b ? ">=" : "<=";
// Like formatPercentile, to one decimal place.
const sharePercentile = p => {
  const v = p >= 50 ? 100 - p : p;
  return `${p >= 50 ? "Top" : "Bottom"} ${v < 0.05 ? "<0.1" : v.toFixed(1)}%`;
};
// The run's UTC day, "2026-12-24", as 12/24/2026.
const shareDate = day => { const [y, m, d] = day.split("-"); return `${+m}/${+d}/${y}`; };
const bestIndex = list => list.reduce((b, r, i) => (r.score > list[b].score ? i : b), 0);

function shareText(res) {
  const list = res.rolls, best = list[bestIndex(list)];
  const chain = list.map((r, i) => (i ? `${shareRelation(list[i - 1].score, r.score)} ` : "") + r.number).join(" ");
  return [
    `RNGdledle \u{1F3B2} ${shareDate(res.day)}`,
    "",
    `${SQUARE[res.result]} ${res.result.toUpperCase()} \u2022 ${list.length} Rolls`,
    "",
    chain,
    `Best Roll: ${best.number} \u2022 ${SQUARE[best.tier]} ${best.tier.toUpperCase()} \u2022 ${sharePercentile(best.percentile)}`,
    "",
    `${fmt(res.total)} Total EP`,
    SHARE_URL,
  ].join("\n");
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // No async clipboard (an insecure origin, or an older browser): the old way.
    const area = el("textarea");
    area.value = text;
    area.style.cssText = "position:fixed;opacity:0;pointer-events:none";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}

let shareResults = null, shareTimer = 0;
$("share").addEventListener("click", async () => {
  if (!shareResults) return;
  const ok = await copyText(shareText(shareResults));
  $("share-label").textContent = ok ? "Copied!" : "Copy failed";
  clearTimeout(shareTimer);
  shareTimer = setTimeout(() => { $("share-label").textContent = "Share"; }, 2000);
});

/* ---- lifetime EP and the next roll -------------------------------------- */
const LIFETIME_DELAY_MS = 1000, LIFETIME_MS = 1500, FLOAT_MS = 1500;
const power2Out = p => 1 - Math.pow(1 - p, 3);

// rngdle's lifetime row: counts up from the old total by the run's EP over
// 1.5s with power2.out, while +N floats up off it.
function showLifetime(before, after, animate) {
  const num = $("lifetime-num");
  num.textContent = fmt(animate ? before : after);
  if (!animate || after === before) return;
  setTimeout(() => {
    const gain = el("span", "gain", `+${fmt(after - before)}`);
    $("lifetime").append(gain);
    setTimeout(() => gain.remove(), FLOAT_MS);
    const t0 = performance.now();
    const frame = now => {
      const p = Math.min(1, (now - t0) / LIFETIME_MS);
      num.textContent = fmt(Math.round(before + (after - before) * power2Out(p)));
      if (p < 1) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }, LIFETIME_DELAY_MS);
}

// Time left until the next UTC midnight, when a new run unlocks.
function startCountdown() {
  const box = $("countdown");
  const tick = () => {
    const now = new Date();
    const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    const total = Math.max(0, Math.floor((next - now) / 1000));
    if (total === 0 || utcDay(now) !== today) {
      box.replaceChildren(Object.assign(el("a", "", "Ready!"), { href: "./" }));
      clearInterval(timer);
      return;
    }
    const h = Math.floor(total / 3600), m = Math.floor(total % 3600 / 60), sec = total % 60;
    box.textContent = `${h}h ${String(m).padStart(2, "0")}m ${String(sec).padStart(2, "0")}s`;
  };
  const timer = setInterval(tick, 1000);
  tick();
}

// opts.instant: a day already played, shown finished with no animation.
// opts.lifetimeBefore: the lifetime total before this run, to count up from.
async function showEnd(res, { instant = false, lifetimeBefore = store.lifetime } = {}) {
  res.day = today;
  shareResults = res;
  $("end-rolls").textContent = fmt(res.rolls.length);
  $("end-ep").textContent = fmt(res.total);
  const result = $("end-result");
  result.textContent = res.result;
  result.parentElement.className = `stat tier-${res.result}`;
  startCountdown();

  // Lay the whole row out first, every roll and comparator invisible but
  // taking its final space, so nothing shifts as they appear and the first
  // roll shows up exactly where it ends up (centred if the row fits).
  const list = $("end-rolls-list"), strip = $("end-strip");
  const nodes = [];
  res.rolls.forEach((r, i) => {
    if (i > 0) {
      const last = i === res.rolls.length - 1;            // the guess that missed
      nodes.push(el("div", `cmp enter${last ? " miss" : ""}`, relation(res.rolls[i - 1].score, r.score)));
    }
    nodes.push(rollColumn(r));
  });
  list.replaceChildren(...nodes);
  const bestCol = list.querySelectorAll(".end-roll")[bestIndex(res.rolls)];
  const tag = el("div", "best enter", "\u2605 Best roll");
  const end = $("end");

  if (instant) {
    end.classList.add("instant");
    end.hidden = false;
    for (const node of nodes) node.classList.add("in");
    bestCol.append(tag);
    tag.classList.add("in");
    end.classList.add("show");
    showLifetime(store.lifetime, store.lifetime, false);
    return;
  }

  // The game fades away under the X, then the X and the end screen cross over.
  for (const id of ["stage", "controls"]) $(id).classList.add("fade-out");
  end.hidden = false;
  void end.offsetHeight;
  end.classList.add("show");
  $("miss").classList.remove("show");
  strip.scrollLeft = 0;
  showLifetime(lifetimeBefore, store.lifetime, true);
  const cam = camera(strip);
  await sleep(END_FADE_MS);
  for (const id of ["stage", "controls", "miss"]) $(id).hidden = true;

  // The rolls come in one at a time, left to right, with >= / <= between,
  // while the camera pans along at one steady speed.
  const delays = nodes.map(node => (node.classList.contains("cmp") ? CMP_MS : REVEAL_MS));
  const pan = planPan(nodes, delays, strip);
  if (pan) cam.ramp(pan.v, pan.c, performance.now());
  for (const [i, node] of nodes.entries()) {
    node.classList.add("in");
    cam.follow(node);
    await sleep(delays[i]);
  }

  // Last, the best roll gets its crown, and the camera goes back to it if the
  // row has scrolled past.
  bestCol.append(tag);
  cam.show(bestCol);
  void tag.offsetHeight;
  tag.classList.add("in");
}

$("lower").addEventListener("click", () => guess("lower"));
$("higher").addEventListener("click", () => guess("higher"));
restore();
