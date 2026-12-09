// Expected return dates from ESPN's public NBA injury report, and how a
// returning player is projected: return dates slip, and players usually come
// back on a minutes limit for a few games.
import { fetchRetry } from './net.js';
import { normName } from './nba.js';

const URL = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/injuries';
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (HoopIntel)', Accept: 'application/json' };
const ymd = s => (/^\d{4}-\d{2}-\d{2}/.test(String(s || '')) ? String(s).slice(0, 10) : null);

// Return slips: chance he's actually back on the listed date's games
export const RETURN_ODDS = 0.75;
// First games back: share of his usual production (minutes limit)
export const RAMP = { games: 3, factor: 0.75 };

export function parseInjuries(json) {
  const out = new Map();
  for (const team of json?.injuries || []) {
    for (const it of team.injuries || []) {
      const name = it.athlete?.displayName || it.athlete?.fullName;
      if (!name) continue;
      out.set(normName(name), {
        name,
        status: it.status || it.details?.fantasyStatus?.description || null,
        returnDate: ymd(it.details?.returnDate),
        note: it.shortComment || null,
        updated: ymd(it.date),
      });
    }
  }
  return out;
}

let cache = null;
export async function injuryReport() {
  if (cache && Date.now() - cache.t < 30 * 60_000) return cache.v;
  try {
    const r = await fetchRetry(URL, { headers: HEADERS });
    if (!r.ok) throw new Error(`ESPN injuries ${r.status}`);
    const v = parseInjuries(await r.json());
    cache = { t: Date.now(), v };
    return v;
  } catch {
    return cache?.v || new Map();
  }
}

// Public: the report as JSON (for the app and for checking the feed)
export async function injuriesRoute() {
  const m = await injuryReport();
  return { count: m.size, players: [...m.values()].sort((a, b) => (a.returnDate || '9').localeCompare(b.returnDate || '9')) };
}
