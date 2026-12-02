import { test } from 'node:test';
import assert from 'node:assert/strict';
import { phi, projectRemaining, categoryOdds, expectedWins } from '../server/weekly.js';

const rates = (o = {}) => ({ fgm: 5, fga: 10, ftm: 2, fta: 3, tpm: 1, pts: 13, reb: 5, ast: 3, stl: 1, blk: 0.5, to: 1.5, ...o });
const zero = { fgm: 0, fga: 0, ftm: 0, fta: 0, tpm: 0, pts: 0, reb: 0, ast: 0, stl: 0, blk: 0, to: 0 };

test('normal CDF', () => {
  assert.ok(Math.abs(phi(0) - 0.5) < 1e-6);
  assert.ok(Math.abs(phi(1.96) - 0.975) < 1e-3);
  assert.ok(Math.abs(phi(-1) - 0.1587) < 1e-3);
});

test('at most 10 players count per day; IL/out players and date windows respected', () => {
  const games = { BOS: new Set(['d1', 'd2']) };
  const players = Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, team: 'BOS', avail: 1, rates: rates({ pts: 10 + i }) }));
  players.push({ id: 'il', team: 'BOS', avail: 0, rates: rates({ pts: 99 }) });
  players.push({ id: 'late', team: 'BOS', avail: 1, from: 'd2', rates: rates({ pts: 50 }) });
  const r = projectRemaining(players, games, ['d1', 'd2']);
  assert.equal(r.gamesUsed.get('il'), undefined);
  assert.equal(r.gamesUsed.get('late'), 1);
  assert.equal(r.gamesUsed.get('p0'), undefined);     // lowest value sits both nights
  const total = [...r.gamesUsed.values()].reduce((a, b) => a + b, 0);
  assert.equal(total, 20);
});

test('odds: bigger lead → higher win chance; fewer turnovers wins TO; no games left is decided', () => {
  const cur = { me: { ...zero, pts: 100, to: 10, fgm: 40, fga: 80 }, opp: { ...zero, pts: 90, to: 20, fgm: 30, fga: 80 } };
  const none = { mean: { ...zero }, vars: {} };
  const done = categoryOdds(cur, none, none);
  assert.equal(done.find(c => c.name === 'PTS').winProb, 1);
  assert.equal(done.find(c => c.name === 'TO').winProb, 1);
  assert.equal(done.find(c => c.name === 'FG%').winProb, 1);
  assert.equal(done.find(c => c.name === 'AST').winProb, 0.5);

  const games = { BOS: new Set(['d1', 'd2', 'd3']), DEN: new Set(['d1', 'd2', 'd3']) };
  const me = projectRemaining([{ id: 'a', team: 'BOS', avail: 1, rates: rates() }], games, ['d1', 'd2', 'd3']);
  const opp = projectRemaining([{ id: 'b', team: 'DEN', avail: 1, rates: rates({ pts: 20 }) }], games, ['d1', 'd2', 'd3']);
  const odds = categoryOdds({ me: { ...zero }, opp: { ...zero } }, me, opp);
  const pts = odds.find(c => c.name === 'PTS');
  assert.ok(pts.winProb < 0.5 && pts.winProb > 0);
  const e = expectedWins(odds);
  assert.ok(e > 0 && e < 9);
});

test('real stats get more weight as the season goes on', async () => {
  const { realWeight, ratesFor } = await import('../server/weekly.js');
  assert.equal(realWeight(1), 0);
  assert.ok(realWeight(2) > 0.2 && realWeight(2) < 0.35);
  assert.ok(realWeight(8) > realWeight(4));
  assert.ok(realWeight(30) <= 0.85);
  const espn = new Map([['test guy', { name: 'Test Guy', projected: true, pts: 10, reb: 5, ast: 2, stl: 1, blk: 1, tpm: 1, to: 1, fgm: 4, fga: 9, ftm: 1, fta: 2 }]]);
  const player = { name: 'Test Guy', stats: { '9004003': '8/16', '9007006': '2/2', '10': '2', '12': '20', '15': '9', '16': '2', '17': '1', '18': '1', '19': '1' } };
  assert.equal(ratesFor(player, espn, 0).rates.pts, 10);         // no games yet: projection only
  const half = ratesFor(player, espn, 0.5);
  assert.equal(half.rates.pts, 15);
  assert.equal(half.rates.reb, 7);
  assert.match(half.src, /50% this season/);
  assert.equal(ratesFor({ name: 'Nobody', stats: player.stats }, espn, 0.5).rates.pts, 20); // no projection: actual
  // Yahoo's games played beats the week estimate: 24 games → 75% actual
  assert.equal(ratesFor({ ...player, stats: { ...player.stats, '0': '24' } }, espn, 0.1).rates.pts, 17.5);
});

test('season rank follows real stats, not just the projection', async () => {
  const { rosOf } = await import('../server/weekly.js');
  const { computeValues } = await import('../src/draft/engine.js');
  // Every category gets worse with i, so value order = i order
  const line = (pts, stl, i = 0) => ({ pts, stl, reb: 9 - i * 0.04, ast: 3, blk: 1.5 - i * 0.008, tpm: 3 - i * 0.015, to: 1 + i * 0.005,
    fga: pts / 2.2, fgm: (pts / 2.2) * (0.52 - i * 0.0005), fta: 4 - i * 0.02, ftm: (4 - i * 0.02) * (0.85 - i * 0.0005) });
  const nm = i => `Guy ${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`;
  const pool = Array.from({ length: 150 }, (_, i) => ({ name: nm(i), ...line(25 - i * 0.12, 1.5 - i * 0.006, i), yahooRank: i + 1 }));
  const valued = computeValues(pool, { teams: 8, rounds: 13 });
  const { normName } = await import('../server/nba.js');
  const espn = new Map(valued.map(p => [normName(p.name), { ...p, rosValue: p.value, rosRank: p.valueRank }]));
  espn.score = valued.scorer;
  espn.values = valued.map(p => p.value);
  const proj = rosOf(nm(20), espn);
  assert.equal(proj.rosRank, 21);
  const cold = rosOf(nm(20), espn, line(10, 0.4, 140));      // playing far below his projection
  assert.ok(cold.rosRank > 100, String(cold.rosRank));
  const hot = rosOf(nm(120), espn, line(24, 1.5, 5));      // free agent playing like a starter
  assert.ok(hot.rosRank < 20, String(hot.rosRank));
});

test('league ripple: standings projection, rooting interest, free-agent value per team', async () => {
  const { projectStandings, rootingInterest } = await import('../server/league.js');
  const st = projectStandings([
    { key: 'me', wins: 10, losses: 8, ties: 0 }, { key: 'a', wins: 11, losses: 7, ties: 0 },
    { key: 'b', wins: 2, losses: 16, ties: 0 }, { key: 'c', wins: 9, losses: 9, ties: 0 },
  ], { me: 6, a: 3, b: 6, c: 3 });
  assert.equal(st[0].key, 'me');
  assert.equal(st.find(t => t.key === 'a').projL, 13);
  const root = rootingInterest([{ a: 'me', b: 'a' }, { a: 'b', b: 'c' }], st, 'me');
  assert.equal(root['b|c'].against, 'c');   // c is near you; b is far behind
  assert.equal(root['me|a'], undefined);
});

test('morning report math: chance to win the week, categories changing hands', async () => {
  const { weekWinProb, changes, chartUrl } = await import('../server/report.js');
  const even = Array.from({ length: 9 }, () => ({ winProb: 0.5 }));
  assert.ok(Math.abs(weekWinProb(even) - 0.5) < 1e-9);
  assert.ok(weekWinProb(even.map((c, i) => ({ winProb: i < 5 ? 1 : 0 }))) > 0.999);
  assert.ok(weekWinProb(even.map((c, i) => ({ winProb: i < 4 ? 1 : 0 }))) < 1e-9);
  const prev = { expected: 4, cats: [{ name: 'STL', mine: 10, opp: 8, p: 0.6 }, { name: 'TO', mine: 20, opp: 25, p: 0.8 }, { name: 'BLK', mine: 5, opp: 5, p: 0.5 }] };
  const now = { expected: 4, cats: [{ name: 'STL', mine: 12, opp: 14, p: 0.4 }, { name: 'TO', mine: 30, opp: 26, p: 0.4 }, { name: 'BLK', mine: 7, opp: 5, p: 0.55 }] };
  const { flips, moves } = changes(prev, now);
  assert.deepEqual(flips.map(f => `${f.name}:${f.from}>${f.to}`), ['STL:me>opp', 'TO:me>opp', 'BLK:tie>me']); // fewer TO wins
  assert.deepEqual(moves.map(m => m.name), ['STL', 'TO']);
  assert.deepEqual(changes(null, now), { flips: [], moves: [] });
  const url = decodeURIComponent(chartUrl([{ date: '2026-11-16', winWeek: 0.3 }, { date: '2026-11-18', winWeek: 0.62 }], '2026-11-16'));
  assert.match(url, /"data":\[30,null,62,null,null,null,null\]/);
  assert.match(url, /\(v\) => v \+ "%"/);
});

test('playoff odds simulation: locked-in teams, coin flips, and the cut line', async () => {
  const { simulate } = await import('../server/odds.js');
  const st = ['a', 'b', 'c', 'd'].map((key, i) => ({ key, wins: [30, 20, 20, 0][i], losses: 0, ties: 0 }));
  const even = Array(9).fill(0.5);
  // b and c play twice, a far ahead, d far behind; 2 spots
  const games = [{ a: 'b', b: 'c', p: even }, { a: 'b', b: 'c', p: even }, { a: 'a', b: 'd', p: even }];
  const r = Object.fromEntries(simulate(st, games, { sims: 3000, spots: 2 }).map(x => [x.key, x]));
  assert.equal(r.a.playoffs, 1);
  assert.equal(r.d.playoffs, 0);
  assert.ok(Math.abs(r.b.playoffs - 0.5) < 0.06, String(r.b.playoffs));
  assert.ok(Math.abs(r.b.playoffs + r.c.playoffs - 1) < 1e-9);
  // A heavy favorite in every category wins out
  const fav = simulate(st, [{ a: 'b', b: 'c', p: Array(9).fill(0.95) }], { sims: 2000, spots: 2 });
  assert.ok(fav.find(x => x.key === 'b').playoffs > 0.95);
  // Same inputs, same answer
  assert.deepEqual(simulate(st, games, { sims: 500, spots: 2, seed: 3 }), simulate(st, games, { sims: 500, spots: 2, seed: 3 }));
});

test('rivalry history across seasons, matched by manager', async () => {
  const { rivalry, rivalryLine } = await import('../server/rivalry.js');
  const season = (year, a, b, weeks) => ({ season: year, teams: [{ teamKey: a, managerId: 'G1' }, { teamKey: b, managerId: 'G2' }, { teamKey: `${year}x`, managerId: 'G3' }], weeks });
  const m = (k1, k2, winners, extra = {}) => ({ teams: [k1, k2], winners, ...extra });
  const W = (a, b, t = 0) => ({ ...Object.fromEntries(Array.from({ length: a }, (_, i) => [`s${i}`, 'A'])), ...Object.fromEntries(Array.from({ length: b }, (_, i) => [`t${i}`, 'B'])), ...Object.fromEntries(Array.from({ length: t }, (_, i) => [`u${i}`, 'tie'])) });
  const fix = (w, a, b) => Object.fromEntries(Object.entries(w).map(([k, v]) => [k, v === 'A' ? a : v === 'B' ? b : v]));
  const seasons = [
    season(2023, 'a1', 'b1', [{ week: 3, matchups: [m('a1', 'b1', fix(W(6, 3), 'a1', 'b1')), m('a1', '2023x', {})] }]),
    // Team keys change every season; managers don't. Listed in either order.
    season(2024, 'a2', 'b2', [{ week: 9, matchups: [m('b2', 'a2', fix(W(5, 3, 1), 'b2', 'a2'))] }, { week: 20, matchups: [m('a2', 'b2', fix(W(5, 4), 'a2', 'b2'), { isPlayoffs: true })] }, { week: 21, matchups: [m('a2', 'b2', fix(W(9, 0), 'a2', 'b2'), { isConsolation: true })] }]),
  ];
  const r = rivalry(seasons, 'G1', 'G2');
  assert.deepEqual([r.catsA, r.catsB, r.catTies, r.winsA, r.winsB, r.meetings], [6 + 3 + 5, 3 + 5 + 4, 1, 2, 1, 3]);
  assert.equal(r.playoffs.length, 1);
  assert.match(rivalryLine(r, 'Shawn', 'JMAZ'), /^All-time: Shawn leads JMAZ 14-12 in categories \(2-1 in matchups, 1 playoff meeting\)\. Last time \(2024–25 wk 20\): Shawn 5-4\.$/);
  assert.match(rivalryLine(rivalry(seasons, 'G1', 'nobody'), 'A', 'B'), /First-ever meeting/);
});

test('trade desk keeps only win-wins, once per deal', async () => {
  const { tradeDesk } = await import('../server/monday.js');
  const r = (o) => ({ fgm: 6, fga: 13, ftm: 2, fta: 2.6, tpm: 1.5, pts: 15, reb: 5, ast: 3, stl: 1, blk: 0.6, to: 1.5, ...o });
  const pl = (name, o) => ({ key: name, name, rates: r(o), avail: 1, durability: 1, rosValue: 1 });
  const team = (k, special) => ({ key: k, name: k, manager: k, players: [...Array.from({ length: 7 }, (_, i) => pl(`${k}${i}`, {})), ...special] });
  const rosters = [
    team('bigs', ['A', 'B', 'C'].map(x => pl(`Big ${x}`, { reb: 12, blk: 2, tpm: 0 }))),
    team('shooters', ['A', 'B', 'C'].map(x => pl(`Shooter ${x}`, { tpm: 4, reb: 3, blk: 0.2 }))),
    team('x', []), team('y', []),
  ];
  const deals = tradeDesk(rosters, 10);
  assert.ok(deals.length > 0);
  for (const d of deals) assert.ok(d.winWin && d.myGain > 0 && d.theirGain > 0.02, JSON.stringify(d));
  const ids = deals.map(d => [d.from.key, d.partner.key].sort().join('|') + [...d.give, d.get].sort().join('|'));
  assert.equal(new Set(ids).size, ids.length);
});

test('rankings: shooting slumps and unprojected hot starts are pulled toward normal', async () => {
  const { ratesFor, shrinkShooting } = await import('../server/weekly.js');
  // Naz-like: projected .470 FG / .750 FT, shooting .403 / .670 on volume over 15 games
  const proj = { name: 'Big Shooter', projected: true, pts: 17, reb: 8, ast: 2.5, stl: 1, blk: 0.7, tpm: 2.5, to: 2.3, fgm: 7.5, fga: 16, ftm: 1.9, fta: 2.5 };
  const espn = new Map([['big shooter', proj]]);
  const slump = { name: 'Big Shooter', stats: { '0': '15', '9004003': '6.56/16.28', '9007006': '1.7/2.54', '10': '2.5', '12': '17.4', '15': '8', '16': '2.5', '17': '1', '18': '0.7', '19': '2.3' } };
  const r = ratesFor(slump, espn, 0).rates;
  const fg = r.fgm / r.fga, ft = r.ftm / r.fta;
  assert.ok(fg > 0.42 && fg < 0.46, String(fg));   // between the slump (.403) and normal (.469)
  assert.ok(ft > 0.70 && ft < 0.75, String(ft));
  // A big sample barely moves; a tiny one moves almost all the way to normal
  const big = shrinkShooting({ fgm: 4, fga: 10 }, { fgm: 4, fga: 10 }, { fgm: 5, fga: 10 }, 200);
  assert.ok(Math.abs(big.fgm / big.fga - 0.4) < 0.025);
  const tiny = shrinkShooting({ fgm: 9, fga: 10 }, { fgm: 9, fga: 10 }, { fgm: 5, fga: 10 }, 2);
  assert.ok(tiny.fgm / tiny.fga < 0.55);

  // Larsson-like: no ESPN projection, hot .882 FT and 1.4 STL over ~10 games:
  // blended with a typical fringe line instead of taken at face value
  const pool = new Map();
  pool.baseline = { pts: 10, reb: 4, ast: 2, stl: 0.8, blk: 0.4, tpm: 1.2, to: 1.2, fgm: 3.8, fga: 8.3, ftm: 1.5, fta: 2 };
  const hot = { name: 'Hot Rookie', stats: { '0': '10', '9004003': '4.4/9', '9007006': '1.5/1.7', '10': '1.5', '12': '11.5', '15': '3.3', '16': '3.5', '17': '1.4', '18': '0.1', '19': '2.1' } };
  const h = ratesFor(hot, pool, 0);
  assert.match(h.src, /no projection/);
  assert.ok(h.rates.stl < 1.4 && h.rates.stl > 0.8, String(h.rates.stl));
  assert.ok(h.rates.ftm / h.rates.fta < 0.85, String(h.rates.ftm / h.rates.fta));
  // Without a baseline (e.g. ESPN down) it falls back to the raw average
  assert.equal(ratesFor(hot, new Map(), 0).rates.pts, 11.5);
});

test('extended two-week matchup: real dates, chart length, mid-matchup Monday', async () => {
  const { matchupBounds, matchupDays, isExtended, extendedNote, endLabel } = await import('../server/gamenight.js');
  const { chartUrl } = await import('../server/report.js');
  const { midMatchup } = await import('../server/monday.js');
  const nba = { start: '2026-11-30', end: '2026-12-06' };
  const b = matchupBounds({ week_start: '2026-11-30', week_end: '2026-12-13' }, nba);
  assert.deepEqual(b, { start: '2026-11-30', end: '2026-12-13' });
  assert.deepEqual(matchupBounds({}, nba), nba);
  assert.equal(matchupDays(b), 14);
  assert.ok(isExtended(b) && !isExtended(nba));
  assert.match(extendedNote(b, 7), /Nov 30 – Dec 13 \(2 weeks\)/);
  assert.equal(extendedNote(nba, 7), null);
  assert.equal(endLabel(b), 'Dec 13');
  assert.equal(endLabel(nba), 'Sunday');
  const labels = JSON.parse(decodeURIComponent(chartUrl([], b.start, b.end).split('&c=')[1]).replace('(v) => v + "%"', '0')).data.labels;
  assert.equal(labels.length, 14);
  // Dec 7 is inside the matchup; Nov 30 (its first day) and a normal Monday are not
  assert.equal(midMatchup({ ...b }, '2026-12-07'), true);
  assert.equal(midMatchup({ start: '2026-11-30' }, '2026-12-07'), true); // stored before the fix, no end
  assert.equal(midMatchup({ ...b }, '2026-11-30'), false);
  assert.equal(midMatchup({ start: '2026-12-14', end: '2026-12-20' }, '2026-12-14'), false);
  assert.equal(midMatchup({ start: '2026-12-14', end: '2026-12-20' }, '2026-12-17'), false);
});

test('moneyball: volatility, injury returns with a minutes ramp, matchup leverage, game plan', async () => {
  const { volatility } = await import('../server/espn.js');
  const { parseInjuries } = await import('../server/injuries.js');
  const { returning, matchupValue, gamePlan, categoryOdds } = await import('../server/weekly.js');
  // Volatility: short windows that sit on the season average = steady; wild swings = boom/bust
  const season = { 0: 20, 6: 6, 17: 2, 2: 1, 1: 1, 42: 20 };
  const steady = volatility({ season, l7: { 0: 20.5, 6: 6, 17: 2, 2: 1, 1: 1, 42: 3 }, l15: { 0: 19.8, 6: 6.1, 17: 2, 2: 1, 1: 1, 42: 7 } });
  const wild = volatility({ season, l7: { 0: 31, 6: 2, 17: 5, 2: 3, 1: 0, 42: 3 }, l15: { 0: 12, 6: 10, 17: 0.5, 2: 0, 1: 2.5, 42: 7 } });
  assert.ok(steady < 1 && wild > 1.3, `${steady} ${wild}`);
  assert.equal(volatility({ season: { 0: 20, 42: 3 } }), null); // too few games

  // ESPN injury feed → return date; out player inside the window counts from then, ramped
  const inj = parseInjuries({ injuries: [{ injuries: [{ athlete: { displayName: 'Kawhi Leonard' }, status: 'Out', details: { returnDate: '2026-12-04' }, shortComment: 'back' }] }] });
  const k = returning({ name: 'Kawhi Leonard', slot: 'IL', status: 'O' }, inj, '2026-12-02', '2026-12-13');
  assert.equal(k.from, '2026-12-04');
  assert.ok(k.avail < 1 && k.ramp.games === 3 && k.ramp.factor < 1);
  assert.deepEqual(returning({ name: 'Kawhi Leonard', slot: 'IL', status: 'O' }, inj, '2026-12-02', '2026-12-03'), {}); // back after the matchup
  assert.deepEqual(returning({ name: 'Healthy Guy', slot: 'PG', status: '' }, inj, '2026-12-02', '2026-12-13'), {});

  // Ramp: first games back produce less
  const { projectRemaining } = await import('../server/weekly.js');
  const g = { LAC: new Set(['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07']) };
  const full = projectRemaining([{ id: 'k', team: 'LAC', avail: 1, rates: rates() }], g, [...g.LAC]);
  const ramped = projectRemaining([{ id: 'k', team: 'LAC', avail: 1, rates: rates(), ramp: { games: 3, factor: 0.75 } }], g, [...g.LAC]);
  assert.ok(Math.abs(ramped.mean.pts - full.mean.pts * (1 + 3 * 0.75) / 4) < 1e-9);

  // Leverage: close in steals, way ahead in points, way behind in FT% (both teams' rest-of-week ~equal)
  const cur = { me: { ...zero, fgm: 200, fga: 420, ftm: 60, fta: 100, pts: 900, stl: 30, reb: 200, blk: 20, tpm: 60, ast: 100, to: 70 },
    opp: { ...zero, fgm: 200, fga: 420, ftm: 85, fta: 100, pts: 600, stl: 30, reb: 200, blk: 20, tpm: 60, ast: 100, to: 70 } };
  const team = Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, team: 'LAC', avail: 1, rates: rates() }));
  const odds = categoryOdds(cur, projectRemaining(team, g, [...g.LAC]), projectRemaining(team, g, [...g.LAC]));
  const plan = gamePlan(odds);
  assert.ok(plan.locked.includes('PTS'));
  assert.ok(plan.concede.includes('FT%'));
  assert.ok(plan.target.some(t => t.name === 'STL'));
  // A steals specialist beats a pure scorer here; a brick-laying FT shooter isn't punished (FT% conceded)
  const stealer = matchupValue(rates({ pts: 6, stl: 2.5 }), odds);
  const scorer = matchupValue(rates({ pts: 30, stl: 0.2 }), odds);
  assert.ok(stealer > scorer, `${stealer} vs ${scorer}`);
  const bricks = matchupValue(rates({ ftm: 1, fta: 6 }), odds);
  assert.ok(Math.abs(bricks - matchupValue(rates(), odds)) < 0.01);
  // Behind in a live category: a streakier player with the same average is worth more
  const behind = categoryOdds({ me: { ...cur.me, stl: 24 }, opp: cur.opp }, projectRemaining(team, g, [...g.LAC]), projectRemaining(team, g, [...g.LAC]));
  assert.ok(gamePlan(behind).chase.includes('STL'));
  assert.ok(matchupValue(rates({ stl: 2 }), behind, 1.5) > matchupValue(rates({ stl: 2 }), behind, 1));
});
