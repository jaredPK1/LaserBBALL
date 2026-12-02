// This Week: projected category results for the current matchup, the
// opponent's scouting card from league history, and the free agents that add
// the most expected category wins (the league scores every category, so the
// goal is the most category wins per week, not 5 of 9).
import { yget, merge, each, parsePlayer, parseTeamInfo, myContext } from './yahoo.js';
import { gamesBetween, etDate, addDays, nbaTeam, normName } from './nba.js';
import { loadPool } from './espn.js';
import { CATS, yahooLine, roster, weekBounds, matchupBounds } from './gamenight.js';
import { storeConfigured, listJson } from './store.js';
import { injuryReport, RETURN_ODDS, RAMP } from './injuries.js';
import { computeValues, availability as durability } from '../src/draft/engine.js';

const ACTIVE_SLOTS = 10;   // PG,SG,G,SF,PF,F,C,C,Util,Util
const TEAMS = 8, ROUNDS = 13;
// Rest-of-season values use your build: assists punted
const ROS_WEIGHTS = { fg: 1, ft: 1, tpm: 1, pts: 1, reb: 1, ast: 0, stl: 1, blk: 1, to: 1 };
// Anyone ranked inside this is a rostered-caliber player in an 8-team, 13-round league
export const KEEP_RANK = TEAMS * ROUNDS + 6;
export const IL_SLOTS = new Set(['IL', 'IL+', 'IL+LT', 'NA']);
// Statuses Yahoo accepts in an IL slot (O and INJ; not GTD/DTD or suspensions)
export const IL_ELIGIBLE = new Set(['O', 'INJ', 'OUT']);
export const OUT = new Set(['O', 'INJ', 'OUT', 'SUSP', 'NA']);
const KEYS = ['fgm', 'fga', 'ftm', 'fta', 'tpm', 'pts', 'reb', 'ast', 'stl', 'blk', 'to'];

// ── Math ─────────────────────────────────────────────────────────────────────
const erf = x => { // Abramowitz-Stegun 7.1.26
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
};
export const phi = z => 0.5 * (1 + erf(z / Math.SQRT2));

// Rough single-game spread: ~40% of the mean plus a Poisson floor, which keeps
// low-volume stats like steals and blocks appropriately noisy
// vol: the player's own streakiness (1 = typical, from ESPN's recent splits)
export const gameVar = (m, vol = 1) => (0.4 * vol * m) ** 2 + m;

// Rank players for "who starts when more than 10 play tonight"
const startValue = r => r.pts + 1.2 * r.reb + 1.5 * r.ast + 3 * r.stl + 3 * r.blk + r.tpm - r.to;

// Sum of expected stats and variances over the days left, filling at most 10
// active slots per day with the most valuable available players (positions
// ignored). Each player: { id, rates, team, avail (0..1), from, until, vol,
// ramp: { games, factor } for a player coming back on a minutes limit }.
export function projectRemaining(players, gamesByTeam, dates) {
  const mean = Object.fromEntries(KEYS.map(k => [k, 0]));
  const vars = Object.fromEntries(KEYS.map(k => [k, 0]));
  const gamesUsed = new Map();
  const played = new Map();
  for (const d of dates) {
    const playing = players
      .filter(p => p.avail > 0 && (!p.from || d >= p.from) && (!p.until || d <= p.until) && gamesByTeam[p.team]?.has(d))
      .sort((a, b) => startValue(b.rates) - startValue(a.rates))
      .slice(0, ACTIVE_SLOTS);
    for (const p of playing) {
      gamesUsed.set(p.id, (gamesUsed.get(p.id) || 0) + p.avail);
      const n = played.get(p.id) || 0;
      played.set(p.id, n + 1);
      const f = p.ramp && n < p.ramp.games ? p.ramp.factor : 1;
      for (const k of KEYS) {
        const m = (p.rates[k] || 0) * f;
        mean[k] += p.avail * m;
        vars[k] += p.avail * gameVar(m, p.vol || 1);
      }
      // Shooting luck: makes vary binomially around the attempt volume
      for (const [mk, ak] of [['fgm', 'fga'], ['ftm', 'fta']]) {
        const a = (p.rates[ak] || 0) * f;
        const pct = a > 0 ? (p.rates[mk] || 0) * f / a : 0;
        vars[`${mk}_shot`] = (vars[`${mk}_shot`] || 0) + p.avail * a * pct * (1 - pct) * 1.5;
      }
    }
  }
  return { mean, vars, gamesUsed };
}

// Win probability for each category given current totals + projected rest-of-week
export function categoryOdds(cur, me, opp) {
  return CATS.map(cat => {
    let mineNow, oppNow, mineEnd, oppEnd, sd, att = null;
    if (cat.pct) {
      const [mk, ak] = cat.pct;
      const mm = cur.me[mk] + me.mean[mk], ma = cur.me[ak] + me.mean[ak];
      const om = cur.opp[mk] + opp.mean[mk], oa = cur.opp[ak] + opp.mean[ak];
      mineNow = cur.me[ak] ? cur.me[mk] / cur.me[ak] : null;
      oppNow = cur.opp[ak] ? cur.opp[mk] / cur.opp[ak] : null;
      mineEnd = ma ? mm / ma : 0;
      att = ma;
      oppEnd = oa ? om / oa : 0;
      const sm = ma ? Math.sqrt(me.vars[`${mk}_shot`] || 0) / ma : 0;
      const so = oa ? Math.sqrt(opp.vars[`${mk}_shot`] || 0) / oa : 0;
      sd = Math.sqrt(sm ** 2 + so ** 2);
    } else {
      mineNow = cur.me[cat.k]; oppNow = cur.opp[cat.k];
      mineEnd = mineNow + me.mean[cat.k];
      oppEnd = oppNow + opp.mean[cat.k];
      sd = Math.sqrt((me.vars[cat.k] || 0) + (opp.vars[cat.k] || 0));
    }
    const edge = cat.low ? oppEnd - mineEnd : mineEnd - oppEnd;
    const p = sd > 1e-9 ? phi(edge / sd) : edge > 0 ? 1 : edge < 0 ? 0 : 0.5;
    return { id: cat.id, name: cat.name, low: !!cat.low, pct: !!cat.pct, mineNow, oppNow, mineEnd, oppEnd, winProb: p, verdict: verdict(p),
      k: cat.k || null, keys: cat.pct || null, sd, z: sd > 1e-9 ? edge / sd : null, att };
  });
}

// ── Game plan ────────────────────────────────────────────────────────────────
// Every category counts in the standings, so the goal is the most expected
// category wins. For each category: how much one more game of production
// moves its win chance (leverage), and whether more randomness helps (behind:
// a boom-or-bust night is your way back) or hurts (ahead: steady protects it).
const pdf = z => Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI);
// A typical starter's game, to put categories on one scale
const TYPICAL = { pts: 15, reb: 6, ast: 3.5, stl: 1, blk: 0.7, tpm: 1.7, to: 1.8, fgm: 5.6, fga: 12, ftm: 2.4, fta: 3 };

// Change in expected category wins from one game of this player
export function matchupValue(rates, cats, vol = 1) {
  let v = 0;
  for (const c of cats) {
    if (c.z == null || !(c.sd > 1e-9)) continue;
    const f = pdf(c.z);
    const varGain = -c.z * f / (2 * c.sd * c.sd); // per unit of added variance
    if (c.keys) {
      const [mk, ak] = c.keys;
      if (!c.att) continue;
      const m = rates[mk] || 0, a = rates[ak] || 0;
      v += f / c.sd * ((m - c.mineEnd * a) / c.att);
      const pct = a > 0 ? m / a : 0;
      v += varGain * (a * pct * (1 - pct) * 1.5) / (c.att * c.att);
    } else if (c.k) {
      const m = rates[c.k] || 0;
      v += f / c.sd * m * (c.low ? -1 : 1);
      v += varGain * gameVar(m, vol);
    }
  }
  return v;
}

export function gamePlan(cats) {
  const rows = cats.map(c => {
    let lev = 0;
    if (c.z != null && c.sd > 1e-9) {
      const shift = c.keys ? (c.att ? (TYPICAL[c.keys[1]] * 0.05) / c.att : 0) : TYPICAL[c.k] || 0;
      lev = pdf(c.z) / c.sd * shift;
    }
    return { name: c.name, p: c.winProb, leverage: Math.round(lev * 1000) / 1000, wantVariance: c.z != null && c.z < -0.25 && c.winProb > 0.08 };
  });
  const concede = rows.filter(r => r.p < 0.1).map(r => r.name);
  const locked = rows.filter(r => r.p > 0.9).map(r => r.name);
  const target = rows.filter(r => r.p >= 0.1 && r.p <= 0.9).sort((a, b) => b.leverage - a.leverage);
  const chase = rows.filter(r => r.wantVariance).map(r => r.name);
  const protect = rows.filter(r => r.p >= 0.6 && r.p <= 0.9).map(r => r.name);
  return { target, concede, locked, chase, protect };
}

const verdict = p => (p >= 0.85 ? 'locked' : p >= 0.6 ? 'leaning' : p > 0.4 ? 'swing' : p > 0.15 ? 'behind' : 'gone');
export const expectedWins = odds => odds.reduce((s, c) => s + c.winProb, 0);

// ── Data ─────────────────────────────────────────────────────────────────────
// ESPN projections by name, each with a rest-of-season value and rank
export async function espnRates() {
  try {
    const { players } = await loadPool({ query: { count: 500 } });
    const valued = computeValues(players.filter(p => p.hasStats), { teams: TEAMS, rounds: ROUNDS, weights: ROS_WEIGHTS });
    const m = new Map();
    for (const p of valued) m.set(normName(p.name), { ...p, rosValue: p.value, rosRank: p.valueRank });
    m.score = valued.scorer;
    m.values = valued.filter(p => p.value != null).map(p => p.value);
    // Typical fringe-roster line (ranks 130-200): what an unprojected player's
    // hot or cold start gets pulled toward
    const fringe = valued.filter(p => p.valueRank >= 130 && p.valueRank <= 200);
    if (fringe.length) m.baseline = Object.fromEntries(KEYS.map(k => [k, fringe.reduce((a, p) => a + (p[k] || 0), 0) / fringe.length]));
    return m;
  } catch { return new Map(); }
}

// Rest-of-season value and rank. Given the per-game rates actually used
// (projection blended with this season's stats), values those, so a player
// far off his projection is ranked on what he's really doing.
const COUNTING = KEYS;
export const rosOf = (name, espn, rates) => {
  const e = espn.get(normName(name));
  if (rates && espn.score && (rates.pts > 0 || rates.fga > 0)) {
    const a = e ? durability(e) : 1;
    const v = espn.score(Object.fromEntries(COUNTING.map(k => [k, (rates[k] || 0) * a])));
    const below = espn.values.findIndex(x => x < v);
    return { rosValue: v, rosRank: below === -1 ? espn.values.length + 1 : below + 1 };
  }
  return e ? { rosValue: e.rosValue, rosRank: e.rosRank } : { rosValue: null, rosRank: null };
};

// Per-game rates: ESPN's projection (updated in-season), else Yahoo's season average
// How much to trust this season's actual per-game stats over ESPN's
// projection: half-and-half at 8 games, capped so a hot month doesn't erase
// the projection entirely. By each player's games played when Yahoo gives
// it, else ~3.4 games per completed week.
const HALF_AT = 8, MAX_REAL = 0.85;
export const gamesWeight = games => (games > 0 ? Math.min(MAX_REAL, games / (games + HALF_AT)) : 0);
export function realWeight(currentWeek) {
  return gamesWeight(3.4 * Math.max(0, (Number(currentWeek) || 1) - 1));
}

// Per-game rates: ESPN projection blended with Yahoo's season average by
// weight w; either alone when the other is missing
// Shooting percentages settle slowly: pull a player's FG%/FT% toward his
// normal (projection, else a typical player) as if he'd taken this many more
// shots at that rate. A cold or hot shooting month moves him, but not all the way.
const PRIOR_ATTEMPTS = { fg: 250, ft: 120 };
const TYPICAL_PCT = { fg: 0.47, ft: 0.78 };
const gamesFromWeight = w => (w > 0 && w < 1 ? (HALF_AT * w) / (1 - w) : 0);

export function shrinkShooting(rates, real, prior, games) {
  const out = { ...rates };
  for (const [m, a, key] of [['fgm', 'fga', 'fg'], ['ftm', 'fta', 'ft']]) {
    if (!out[a]) continue;
    const normal = prior?.[a] ? prior[m] / prior[a] : TYPICAL_PCT[key];
    const att = (real[a] || 0) * games, made = (real[m] || 0) * games;
    out[m] = out[a] * ((made + PRIOR_ATTEMPTS[key] * normal) / (att + PRIOR_ATTEMPTS[key]));
  }
  return out;
}

// Per-game rates: ESPN projection blended with this season's average by
// weight w (from games played), shooting pulled toward normal. Players ESPN
// doesn't project are blended with a typical fringe-roster line instead, so a
// hot start on a small sample isn't taken at face value.
export function ratesFor(p, espn, wWeek = 0) {
  const e = espn.get(normName(p.name));
  const y = yahooLine(p.stats || {});
  const gp = Number(p.stats?.['0']) || 0;
  const w = gp ? gamesWeight(gp) : wWeek;
  const games = gp || gamesFromWeight(w);
  const hasReal = y.pts > 0 || y.fga > 0;
  const blend = base => Object.fromEntries(KEYS.map(k => [k, (1 - w) * (base[k] || 0) + w * (y[k] || 0)]));
  if (e && hasReal && w > 0) {
    return { src: `${Math.round(w * 100)}% this season`, rates: shrinkShooting(blend(e), y, e, games) };
  }
  if (e) return { src: e.projected ? 'projection' : 'last season', rates: Object.fromEntries(KEYS.map(k => [k, e[k] || 0])) };
  if (hasReal && espn.baseline && w > 0) {
    return { src: `${Math.round(w * 100)}% this season (no projection)`, rates: shrinkShooting(blend(espn.baseline), y, null, games) };
  }
  return { src: hasReal ? 'season avg' : 'none', rates: Object.fromEntries(KEYS.map(k => [k, y[k] || 0])) };
}

export const availability = (p) => (IL_SLOTS.has(p.slot) || OUT.has(p.status) ? 0 : p.status === 'GTD' || p.status === 'DTD' ? 0.6 : 1);

export function datesBetween(a, b) {
  const out = [];
  for (let d = a; d <= b; d = addDays(d, 1)) out.push(d);
  return out;
}

export function teamGames(games) {
  const by = {};
  for (const g of games) for (const t of [g.home, g.away]) (by[t] ||= new Set()).add(g.date);
  return by;
}

export const nick = teamNode => merge(teamNode?.[0] || [])?.managers?.[0]?.manager?.nickname || null;

// Scouting from stored league history: each manager's category win rate (regular season)
let histCache = null;
export async function managerProfiles() {
  if (!storeConfigured()) return {};
  if (histCache && Date.now() - histCache.t < 3600_000) return histCache.v;
  const docs = (await listJson('hist:').catch(() => [])).map(r => r.doc).filter(d => d?.teams);
  const prof = {};
  for (const s of docs) {
    const owner = new Map(s.teams.map(t => [t.teamKey, t.nickname]));
    for (const t of s.teams) {
      const p = (prof[t.nickname] ||= { nickname: t.nickname, seasons: [], cats: {} });
      p.seasons.push({ season: s.season, rank: Number(t.rank), moves: Number(t.moves) || 0, trades: Number(t.trades) || 0 });
    }
    for (const w of s.weeks || []) {
      for (const m of w.matchups || []) {
        if (m.isPlayoffs || m.isConsolation) continue;
        for (const tk of m.teams || []) {
          const p = prof[owner.get(tk)];
          if (!p) continue;
          for (const [stat, win] of Object.entries(m.winners || {})) {
            const c = (p.cats[stat] ||= { w: 0, n: 0 });
            c.n += 1;
            c.w += win === tk ? 1 : win === 'tie' ? 0.5 : 0;
          }
        }
      }
    }
  }
  for (const p of Object.values(prof)) {
    p.seasons.sort((a, b) => Number(a.season) - Number(b.season));
    p.catWin = Object.fromEntries(CATS.map(c => [c.name, p.cats[c.id]?.n ? p.cats[c.id].w / p.cats[c.id].n : null]));
    delete p.cats;
    p.weak = CATS.filter(c => p.catWin[c.name] != null && p.catWin[c.name] < 0.4).map(c => c.name);
    p.strong = CATS.filter(c => p.catWin[c.name] != null && p.catWin[c.name] > 0.62).map(c => c.name);
  }
  histCache = { t: Date.now(), v: prof };
  return prof;
}

// A player who's out now but has an expected return date inside the matchup
// counts from that date: discounted for the date slipping, and at reduced
// production for his first games back (minutes limit). Assumes you'll
// activate him from IL when he's back.
export function returning(p, injuries, from, end) {
  if (availability(p) > 0) return {};
  const inj = injuries?.get?.(normName(p.name));
  // Parked on IL but no longer listed as out: ready to activate tomorrow
  const back = inj?.returnDate || (IL_SLOTS.has(p.slot) && !OUT.has(p.status) && !inj ? addDays(etDate(), 1) : null);
  if (!back || back > end) return {};
  return { avail: RETURN_ODDS, from: back > from ? back : from, ramp: RAMP, returnDate: back };
}

// Everything both endpoints need about this week's matchup
async function weekState(req, res) {
  const ctx = await myContext(req, res);
  if (!ctx.teamKey) throw Object.assign(new Error('Could not find your team in this league'), { status: 404 });
  const week = Number(req.query.week) || ctx.currentWeek;
  const today = etDate();
  const [matchupData, nbaWeek, espn, injuries] = await Promise.all([
    yget(req, res, `team/${ctx.teamKey}/matchups;weeks=${week}`),
    weekBounds(req, res, week),
    espnRates(),
    injuryReport(),
  ]);
  const mt = merge(matchupData.fantasy_content.team.slice(1));
  const matchup = each(mt.matchups, 'matchup')[0] || {};
  const bounds = matchupBounds(matchup, nbaWeek);
  const nodes = each(merge(matchup['0'] ? matchup['0'] : matchup).teams, 'team');
  const teams = nodes.map(parseTeamInfo);
  const me = teams.find(t => t.key === ctx.teamKey) || teams[0];
  const opp = teams.find(t => t.key !== ctx.teamKey) || null;
  const oppNick = opp ? nick(nodes[teams.indexOf(opp)]) : null;

  // Before the week starts project all of it; once games are live, start
  // tomorrow after 7pm ET (tonight's stats are already in the totals)
  const etHour = Number(new Date().toLocaleString('en-US', { timeZone: 'America/New_York', hour: 'numeric', hour12: false }));
  const fromQ = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : null;
  const startDay = fromQ || (today < bounds.start ? bounds.start : etHour >= 19 ? addDays(today, 1) : today);
  const rosterDate = today < bounds.start ? bounds.start : today;
  const [myRoster, oppRoster, games] = await Promise.all([
    roster(req, res, ctx.teamKey, rosterDate),
    opp ? roster(req, res, opp.key, rosterDate) : [],
    startDay <= bounds.end ? gamesBetween(startDay, bounds.end) : [],
  ]);
  const w = realWeight(ctx.currentWeek);
  const toPlayer = (p, extra = {}) => {
    const r = ratesFor(p, espn, w);
    return { id: p.key, name: p.name, team: nbaTeam(p.team), pos: p.displayPos || p.pos?.join(','), posList: p.pos || [], stats: p.stats, slot: p.slot, status: p.status, rates: r.rates, src: r.src, avail: availability(p), vol: espn.get(normName(p.name))?.vol || 1, ...returning(p, injuries, startDay, bounds.end), ...extra };
  };
  return {
    ctx, week, bounds, today, startDay, espn, w,
    dates: startDay <= bounds.end ? datesBetween(startDay, bounds.end) : [],
    gamesByTeam: teamGames(games),
    me, opp, oppNick,
    cur: { me: yahooLine(me?.stats || {}), opp: yahooLine(opp?.stats || {}) },
    mine: myRoster.map(p => toPlayer(p)),
    theirs: oppRoster.map(p => toPlayer(p)),
  };
}

// ── Endpoints ────────────────────────────────────────────────────────────────
export async function weekProjection(req, res) {
  const st = await weekState(req, res);
  const meProj = projectRemaining(st.mine, st.gamesByTeam, st.dates);
  const oppProj = projectRemaining(st.theirs, st.gamesByTeam, st.dates);
  const odds = categoryOdds(st.cur, meProj, oppProj);
  const profiles = await managerProfiles().catch(() => ({}));
  const scout = st.oppNick ? profiles[st.oppNick] || null : null;
  const players = (list, proj) => list.map(p => ({
    name: p.name, team: p.team, pos: p.pos, slot: p.slot, status: p.status, src: p.src,
    vol: p.vol, returnDate: p.returnDate || null,
    matchValue: Math.round(matchupValue(p.rates, odds, p.vol) * 1000) / 1000,
    gamesLeft: st.dates.filter(d => st.gamesByTeam[p.team]?.has(d)).length,
    gamesCounted: Math.round((proj.gamesUsed.get(p.id) || 0) * 10) / 10,
  }));
  return {
    week: st.week, start: st.bounds.start, end: st.bounds.end, projectingFrom: st.startDay, actualWeight: st.w,
    me: { name: st.me?.name, key: st.me?.key }, opp: st.opp ? { name: st.opp.name, manager: st.oppNick, key: st.opp.key } : null,
    categories: odds,
    expectedWins: expectedWins(odds),
    plan: gamePlan(odds),
    scouting: scout,
    players: { me: players(st.mine, meProj), opp: players(st.theirs, oppProj) },
    unrated: [...st.mine, ...st.theirs].filter(p => p.src === 'none').map(p => p.name),
  };
}

// Current category odds and the matchup window, for the lineup setter
export async function liveOdds(req, res) {
  const st = await weekState(req, res);
  const odds = categoryOdds(st.cur, projectRemaining(st.mine, st.gamesByTeam, st.dates), projectRemaining(st.theirs, st.gamesByTeam, st.dates));
  return { start: st.bounds.start, end: st.bounds.end, odds, espn: st.espn, w: st.w };
}

// Adds made this week, from Yahoo's team metadata (null if Yahoo doesn't say)
export async function addsUsed(req, res, teamKey) {
  try {
    const data = await yget(req, res, `team/${teamKey}`);
    const ra = merge(data.fantasy_content.team[0] || data.fantasy_content.team).roster_adds;
    const v = Number(ra?.value);
    return Number.isFinite(v) ? v : null;
  } catch { return null; }
}

export async function freeAgents(req, res, lk) {
  const STATS = 'stats;type=average_season';
  const paths = [
    `league/${lk}/players;status=FA;sort=OR;count=25/${STATS}`,
    `league/${lk}/players;status=FA;sort=OR;count=25;start=25/${STATS}`,
    `league/${lk}/players;status=FA;position=C;sort=OR;count=25/${STATS}`,
    `league/${lk}/players;status=FA;position=PF;sort=OR;count=25/${STATS}`,
  ];
  const seen = new Map();
  const results = await Promise.all(paths.map(p => yget(req, res, p).catch(() => null)));
  for (const data of results) {
    if (!data) continue;
    for (const node of each(merge(data.fantasy_content.league).players, 'player')) {
      const p = parsePlayer(node);
      if (p.key && !seen.has(p.key)) seen.set(p.key, p);
    }
  }
  return [...seen.values()];
}

export async function weekStreamers(req, res, { limit = 15 } = {}) {
  const st = await weekState(req, res);
  const oppProj = projectRemaining(st.theirs, st.gamesByTeam, st.dates);
  const evalRoster = list => expectedWins(categoryOdds(st.cur, projectRemaining(list, st.gamesByTeam, st.dates), oppProj));
  const base = evalRoster(st.mine);

  // Adds take effect tomorrow; the dropped player still counts today
  const tomorrow = addDays(st.today, 1);
  const addFrom = st.startDay > tomorrow ? st.startDay : tomorrow;
  // Who to drop: never someone worth keeping all season. Among droppable
  // players, pick the lowest rest-of-season value; this week's cost is shown
  // alongside. Injured players are better moved to IL than dropped.
  const options = st.mine.filter(p => !IL_SLOTS.has(p.slot)).map(p => {
    const ros = rosOf(p.name, st.espn, p.rates);
    const keeper = ros.rosRank == null || ros.rosRank <= KEEP_RANK;
    return {
      p, ...ros, keeper,
      injured: OUT.has(p.status),
      ilEligible: IL_ELIGIBLE.has(p.status),
      weekCost: base - evalRoster(st.mine.map(x => (x.id === p.id ? { ...x, until: addDays(addFrom, -1) } : x))),
    };
  });
  // Rostered %, playoff schedule, role trend, position coverage (each optional)
  const { swapSignals, adjustedValue, OWNED_STICKY } = await import('./swap.js');
  const signals = await swapSignals(req, res, st.ctx.leagueKey, st.mine).catch(() => new Map());
  for (const o of options) { o.sig = signals.get(o.p.id) || null; o.adj = adjustedValue(o.rosValue, o.sig); }
  options.sort((a, b) => a.adj - b.adj);
  // Lowest adjusted value first (harder to replace, busier playoffs, bigger
  // role, only one at his position = keep)
  const pool = options.filter(o => !o.keeper && !o.ilEligible);
  const pick = pool[0] || options.find(o => !o.ilEligible) || null;
  const drop = pick?.p || null;
  const withDrop = st.mine.map(x => (drop && x.id === drop.id ? { ...x, until: addDays(addFrom, -1) } : x));

  const fas = (await freeAgents(req, res, st.ctx.leagueKey))
    .filter(p => !OUT.has(p.status))
    .map(p => {
      const r = ratesFor(p, st.espn, st.w);
      return { id: p.key, name: p.name, team: nbaTeam(p.team), pos: p.displayPos, status: p.status, rates: r.rates, src: r.src, avail: availability(p), from: addFrom, ...rosOf(p.name, st.espn, r.rates) };
    })
    .filter(p => p.src !== 'none');

  const oddsBase = categoryOdds(st.cur, projectRemaining(st.mine, st.gamesByTeam, st.dates), oppProj);
  const ranked = fas.map(fa => {
    const oddsAfter = categoryOdds(st.cur, projectRemaining([...withDrop, fa], st.gamesByTeam, st.dates), oppProj);
    const after = expectedWins(oddsAfter);
    const catGain = {};
    oddsAfter.forEach((c, i) => { const d = c.winProb - oddsBase[i].winProb; if (Math.abs(d) >= 0.02) catGain[c.name] = Math.round(d * 100); });
    return {
      name: fa.name, team: fa.team, pos: fa.pos, status: fa.status, src: fa.src,
      gamesLeft: st.dates.filter(d => d >= addFrom && st.gamesByTeam[fa.team]?.has(d)).length,
      perGame: { pts: fa.rates.pts, reb: fa.rates.reb, ast: fa.rates.ast, stl: fa.rates.stl, blk: fa.rates.blk, tpm: fa.rates.tpm, to: fa.rates.to,
        fgPct: fa.rates.fga ? fa.rates.fgm / fa.rates.fga : null, ftPct: fa.rates.fta ? fa.rates.ftm / fa.rates.fta : null },
      gain: after - base,
      catGain,
      rosRank: fa.rosRank,
      // Better than the player you'd drop for the rest of the season → keep him
      keeper: fa.rosValue != null && (pick?.rosValue == null ? false : fa.rosValue > pick.rosValue),
    };
  }).sort((a, b) => b.gain - a.gain);

  const adds = await addsUsed(req, res, st.ctx.teamKey);
  return {
    asOf: new Date().toISOString(),
    week: st.week, end: st.bounds.end, addsStartPlaying: addFrom,
    baseline: base,
    addsUsed: adds, addsLimit: 4,
    drop: drop ? { name: drop.name, pos: drop.pos, rosRank: pick.rosRank, weekCost: pick.weekCost, allKeepers: !pool.length } : null,
    dropOptions: options.map(o => ({
      name: o.p.name, pos: o.p.pos, status: o.p.status, rosRank: o.rosRank, keeper: o.keeper, injured: o.injured, weekCost: o.weekCost,
      advice: o.ilEligible ? 'Move to IL' : o.keeper ? (o.injured ? 'Keep (bench)' : 'Keep') : o.sig?.owned >= OWNED_STICKY ? 'Shop first' : 'Droppable',
      owned: o.sig?.owned ?? null, playoffGames: o.sig?.playoffGames ?? null, playoffAvg: o.sig?.playoffAvg ?? null,
      trend: o.sig?.trend ?? null, flags: o.sig?.flags || [],
    })),
    streamers: ranked.slice(0, limit),
    considered: fas.length,
  };
}

