// Fetches Strava runs and writes running.json for the mathewjk.com widget.
// Runs in GitHub Actions (Node 20+, no dependencies).
// Needs env: STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET, STRAVA_REFRESH_TOKEN

import { writeFileSync } from "node:fs";

const { STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET, STRAVA_REFRESH_TOKEN } = process.env;
if (!STRAVA_CLIENT_ID || !STRAVA_CLIENT_SECRET || !STRAVA_REFRESH_TOKEN) {
  console.error("Missing Strava secrets.");
  process.exit(1);
}

const OUT = process.argv[2] || "running.json";
const DEDUPE_WINDOW_MS = 10 * 60 * 1000; // runs starting within 10 min = same run

const STAGES = [
  { name: "UAE",   route: "E11, Ghuwaifat to Ras Al Khaimah", km: 558.4 },
  { name: "India", route: "Kanyakumari to Kashmir",           km: 3214 },
  { name: "World", route: "Once around the equator",          km: 40075 },
];

// 1. Access token
const tokenRes = await fetch("https://www.strava.com/oauth/token", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    client_id: STRAVA_CLIENT_ID,
    client_secret: STRAVA_CLIENT_SECRET,
    grant_type: "refresh_token",
    refresh_token: STRAVA_REFRESH_TOKEN,
  }),
});
if (!tokenRes.ok) throw new Error(`Token refresh failed: ${tokenRes.status}`);
const token = await tokenRes.json();
if (token.refresh_token && token.refresh_token !== STRAVA_REFRESH_TOKEN) {
  console.warn("::warning::Strava issued a new refresh token. Update the STRAVA_REFRESH_TOKEN secret.");
}

// 2. All activities (200 per page)
const activities = [];
for (let page = 1; ; page++) {
  const r = await fetch(
    `https://www.strava.com/api/v3/athlete/activities?per_page=200&page=${page}`,
    { headers: { Authorization: `Bearer ${token.access_token}` } }
  );
  if (!r.ok) throw new Error(`Activities fetch failed: ${r.status}`);
  const batch = await r.json();
  activities.push(...batch);
  if (batch.length < 200) break;
}

// 3. Runs only, oldest first, then dedupe (keep the longer of near-simultaneous pairs)
const runs = activities
  .filter(a => ["Run", "TrailRun", "VirtualRun"].includes(a.sport_type) && a.distance > 0)
  .map(a => ({ t: new Date(a.start_date).getTime(), km: a.distance / 1000, secs: a.moving_time, date: a.start_date_local.slice(0, 10) }))
  .sort((a, b) => a.t - b.t);

const kept = [];
for (const r of runs) {
  const last = kept[kept.length - 1];
  if (last && r.t - last.t <= DEDUPE_WINDOW_MS) {
    if (r.km > last.km) kept[kept.length - 1] = r;
  } else kept.push(r);
}

// 4. Stats
const year = new Date().getUTCFullYear();
const thisYear = kept.filter(r => r.date.startsWith(String(year)));
const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const pace = (secs, km) => {
  const s = Math.round(secs / km);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

const allTimeKm = kept.reduce((s, r) => s + r.km, 0);
const last = kept[kept.length - 1];

let cum = 0, stage = null, stageStart = 0;
for (const s of STAGES) {
  if (allTimeKm < cum + s.km) { stage = s; stageStart = cum; break; }
  cum += s.km;
}
if (!stage) { stage = STAGES[STAGES.length - 1]; stageStart = cum - stage.km; } // finished everything
const intoStage = allTimeKm - stageStart;

const out = {
  updated: new Date().toISOString(),
  yearKm: round(thisYear.reduce((s, r) => s + r.km, 0)),
  yearRuns: thisYear.length,
  longestKm: round(Math.max(0, ...kept.map(r => r.km))),
  lastRun: last ? { km: round(last.km, 2), pace: pace(last.secs, last.km), date: last.date } : null,
  allTimeKm: round(allTimeKm),
  stage: {
    name: stage.name,
    route: stage.route,
    pct: round(Math.min(100, (intoStage / stage.km) * 100)),
    kmLeft: round(Math.max(0, stage.km - intoStage)),
    completed: STAGES.slice(0, STAGES.indexOf(stage)).map(s => s.name),
  },
};

writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
console.log(out);
