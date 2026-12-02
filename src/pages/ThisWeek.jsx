import { useEffect, useState } from 'react';
import { getWeek, getStreamers } from '../api/yahoo';
import PageHeader from '../components/PageHeader';
import AlertsCard from '../components/AlertsCard';
import ReviewCard from '../components/ReviewCard';
import WinChart from '../components/WinChart';

const VERDICT = {
  locked: ['Locked', 'tag-green'],
  leaning: ['Leaning yours', 'tag-green'],
  swing: ['Swing', 'tag-gold'],
  behind: ['Behind', 'tag-red'],
  gone: ['Gone', 'tag-red'],
};

const fmt = (c, v) => (v == null ? '–' : c.pct ? v.toFixed(3).replace(/^0/, '') : Math.round(v));
const pctStr = p => `${Math.round(p * 100)}%`;
const dayLabel = ymd => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const seasonLabel = s => `${s}–${String(Number(s) + 1).slice(2)}`;

export default function ThisWeek() {
  const [week, setWeek] = useState(null);
  const [streams, setStreams] = useState(null);
  const [error, setError] = useState(null);
  const [streamError, setStreamError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const refreshAdds = () => {
    setRefreshing(true); setStreamError(null);
    getStreamers().then(r => setStreams(r.data)).catch(e => setStreamError(e.response?.data?.error || e.message)).finally(() => setRefreshing(false));
  };

  useEffect(() => {
    let live = true;
    getWeek().then(r => live && setWeek(r.data)).catch(e => live && setError(e.response?.data?.error || e.message));
    getStreamers().then(r => live && setStreams(r.data)).catch(e => live && setStreamError(e.response?.data?.error || e.message));
    return () => { live = false; };
  }, []);

  if (error) {
    return (
      <div>
        <PageHeader title="This Week" />
        <AlertsCard />
        <div className="error-state"><h3>Couldn’t load this week</h3><p>{error}</p></div>
      </div>
    );
  }
  if (!week) {
    return (
      <div>
        <PageHeader title="This Week" subtitle="Projecting your matchup…" />
        <div className="loading-container">{Array.from({ length: 9 }, (_, i) => <div key={i} className="skeleton skeleton-row" />)}</div>
      </div>
    );
  }

  const cats = week.categories;
  const swing = cats.filter(c => c.verdict === 'swing' || c.verdict === 'leaning' || c.verdict === 'behind')
    .sort((a, b) => Math.abs(a.winProb - 0.5) - Math.abs(b.winProb - 0.5));
  const sc = week.scouting;
  const started = cats.some(c => (c.mineNow || 0) > 0 || (c.oppNow || 0) > 0);

  return (
    <div>
      <PageHeader
        title="This Week"
        subtitle={`Week ${week.week} · ${dayLabel(week.start)} – ${dayLabel(week.end)} · vs ${week.opp?.name || 'no opponent'}`}
      />

      <AlertsCard />
      <ReviewCard />

      <div className="tw-head card">
        <div>
          <div className="tw-big">{week.expectedWins.toFixed(1)} <span>of 9</span></div>
          <div className="meta">projected category wins this week (each one counts in the standings)</div>
        </div>
        {swing.length > 0 && (
          <div className="tw-focus">
            <div className="meta">WHERE YOUR MOVES MATTER</div>
            <div>{swing.slice(0, 3).map(c => <span key={c.id} className="tag tag-gold">{c.name} {pctStr(c.winProb)}</span>)}</div>
          </div>
        )}
      </div>

      <WinChart categories={cats} />

      <div className="table-wrap">
        <table className="gn-cats tw-cats">
          <thead>
            <tr><th>Cat</th><th>Win chance</th><th>You proj.</th><th>Them proj.</th>{started && <><th>You now</th><th>Them now</th></>}</tr>
          </thead>
          <tbody>
            {cats.map(c => {
              const [label, cls] = VERDICT[c.verdict];
              return (
                <tr key={c.id} className={c.verdict === 'swing' ? 'gn-close' : ''}>
                  <td className="stat">{c.name}</td>
                  <td className="stat tw-odds">
                    <b>{pctStr(c.winProb)}</b> <span className={`tag ${cls}`}>{label}</span>
                    <span className="tw-bar"><i style={{ width: pctStr(c.winProb) }} /></span>
                  </td>
                  <td className="stat">{fmt(c, c.mineEnd)}</td>
                  <td className="stat">{fmt(c, c.oppEnd)}</td>
                  {started && <><td className="stat">{fmt(c, c.mineNow)}</td><td className="stat">{fmt(c, c.oppNow)}</td></>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="meta" style={{ margin: '6px 0 20px' }}>
        Projects from {dayLabel(week.projectingFrom)} to {dayLabel(week.end)}: everyone’s games left, at most 10 starters a day. Per-game rates: {week.actualWeight > 0 ? `${Math.round(week.actualWeight * 100)}% this season’s actual stats, ${100 - Math.round(week.actualWeight * 100)}% ESPN projection` : 'ESPN projections (actual stats blend in from week 2)'}.
        {week.unrated?.length > 0 && ` No stats yet for ${week.unrated.join(', ')}.`}
      </p>

      {week.plan && <GamePlan plan={week.plan} players={week.players} />}

      {week.opp && (
        <section className="card">
          <h3>Scouting: {week.opp.manager || week.opp.name}</h3>
          {!sc ? <p className="settings-note">No league history for this manager yet.</p> : (
            <>
              <p className="settings-note">
                {sc.seasons.map(s => `${seasonLabel(s.season)}: ${ordinal(s.rank)}`).join(' · ')}
                {' · '}{Math.round(sc.seasons.reduce((a, s) => a + s.moves, 0) / sc.seasons.length)} moves a season
              </p>
              {sc.weak.length > 0 && <p><b>Usually loses:</b> {sc.weak.map(n => <span key={n} className="tag tag-green">{n} {pctStr(sc.catWin[n])}</span>)}</p>}
              {sc.strong.length > 0 && <p><b>Usually wins:</b> {sc.strong.map(n => <span key={n} className="tag tag-red">{n} {pctStr(sc.catWin[n])}</span>)}</p>}
              <p className="meta">Their regular-season category win rates across past seasons of this league.</p>
            </>
          )}
        </section>
      )}

      <section className="card">
        <div className="tw-addshead">
          <h3>Best adds this week</h3>
          <button className="btn btn-ghost btn-sm" onClick={refreshAdds} disabled={refreshing}>{refreshing ? 'Refreshing…' : 'Refresh'}</button>
        </div>
        {streams?.asOf && <p className="meta">Free agents as of {new Date(streams.asOf).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}. Players get picked up fast, so refresh before adding.</p>}
        {streamError ? <p className="settings-verdict settings-err">{streamError}</p>
          : !streams ? <p className="meta">Ranking free agents…</p> : (
            <>
              <p className="settings-note">
                {streams.addsUsed != null && <><b>{streams.addsUsed} of {streams.addsLimit} adds used</b> this week. </>}
                Ranked by how many extra category wins each one adds this week, playing from {dayLabel(streams.addsStartPlaying)}
                {streams.drop ? <> if you drop <b>{streams.drop.name}</b>{streams.drop.rosRank ? ` (#${streams.drop.rosRank} rest of season)` : ''}</> : ''}.
              </p>
              {streams.drop?.allKeepers && (
                <p className="notice action">Everyone on your roster is worth keeping. Only make an add marked <b>Keeper</b>, or move an injured player to IL first.</p>
              )}
              {streams.streamers.length === 0 && <p className="meta">No free agents with stats found.</p>}
              <div className="tw-streams">
                {streams.streamers.map((p, i) => (
                  <div key={p.name} className={`tw-stream ${p.gain <= 0.005 ? 'dim' : ''}`}>
                    <div className="tw-srow">
                      <span className="tw-rank">{i + 1}</span>
                      <b>{p.name}</b>
                      <span className="meta">{p.team} · {p.pos}</span>
                      {p.status && <span className="tag tag-gold">{p.status}</span>}
                      {p.keeper ? <span className="tag tag-green">Keeper</span> : <span className="tag">1-week stream</span>}
                      <span className="tw-gain">{p.gain >= 0 ? '+' : ''}{p.gain.toFixed(2)} cats</span>
                    </div>
                    <div className="tw-sline meta">
                      {p.gamesLeft} game{p.gamesLeft === 1 ? '' : 's'} left · {p.perGame.pts.toFixed(1)} pts · {p.perGame.reb.toFixed(1)} reb · {p.perGame.blk.toFixed(1)} blk · {p.perGame.stl.toFixed(1)} stl · {p.perGame.tpm.toFixed(1)} 3pm
                      {p.perGame.fgPct != null && ` · ${p.perGame.fgPct.toFixed(3).replace(/^0/, '')} FG`}
                    </div>
                    {Object.keys(p.catGain).length > 0 && (
                      <div>{Object.entries(p.catGain).map(([k, v]) => <span key={k} className={`tag ${v > 0 ? 'tag-green' : 'tag-red'}`}>{k} {v > 0 ? '+' : ''}{v}%</span>)}</div>
                    )}
                  </div>
                ))}
              </div>
              {streams.dropOptions?.length > 0 && (
                <details className="tw-drops">
                  <summary>Who can I drop?</summary>
                  <p className="settings-note">Rest-of-season rank among all players for your build (assists punted), from this season’s real stats blended with ESPN’s projection, with shooting slumps and hot streaks pulled back toward normal. Top {8 * 13 + 6} = worth keeping in an 8-team league. The suggested drop also weighs how likely he is to be claimed off waivers, his playoff schedule, whether his role is growing, and whether he’s your only player at a position.</p>
                  <div className="table-wrap">
                    <table className="gn-cats">
                      <thead><tr><th>Player</th><th>Advice</th><th>Season rank</th><th>Rostered</th><th>Playoff games</th><th>This week</th></tr></thead>
                      <tbody>
                        {streams.dropOptions.map(o => (
                          <tr key={o.name}>
                            <td className="stat">
                              {o.name}{o.status ? ` (${o.status})` : ''}
                              {o.flags?.length > 0 && <div className="drop-flags">{o.flags.map(f => <div key={f} className="meta">• {f}</div>)}</div>}
                            </td>
                            <td className="stat"><span className={`tag ${o.advice === 'Droppable' ? 'tag-gold' : o.advice === 'Move to IL' ? 'tag-red' : o.advice === 'Shop first' ? 'tag-gold' : 'tag-green'}`}>{o.advice}</span></td>
                            <td className="stat">{o.rosRank ? `#${o.rosRank}` : '–'}</td>
                            <td className="stat">{o.owned != null ? `${Math.round(o.owned)}%` : '–'}</td>
                            <td className="stat">{o.playoffGames != null ? `${o.playoffGames}${o.playoffAvg ? ` / ${o.playoffAvg.toFixed(1)}` : ''}` : '–'}</td>
                            <td className="stat">−{o.weekCost.toFixed(2)} cats</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="meta">Shop first = droppable, but enough managers roster him that someone might trade for him. Playoff games = his games in weeks 19–21 / the average team’s.</p>
                </details>
              )}
              <p className="meta">Checked {streams.considered} free agents: the top overall plus the best available centers and power forwards.</p>
            </>
          )}
      </section>
    </div>
  );
}

// What to chase, what to let go, and when randomness is your friend
function GamePlan({ plan, players }) {
  const mine = (players?.me || []).filter(p => !['IL', 'IL+', 'IL+LT', 'NA'].includes(p.slot) || p.returnDate);
  const ranked = [...mine].filter(p => p.matchValue != null).sort((a, b) => b.matchValue - a.matchValue);
  const back = mine.filter(p => p.returnDate);
  const tag = v => (v >= 1.2 ? <span className="tag tag-gold">Boom/bust</span> : v <= 0.85 ? <span className="tag">Steady</span> : null);
  return (
    <section className="card">
      <h3>Game plan</h3>
      <p>
        {plan.target.length > 0 && <><b>Chase:</b> {plan.target.slice(0, 4).map(t => <span key={t.name} className="tag tag-gold">{t.name} {Math.round(t.p * 100)}%</span>)} </>}
        {plan.concede.length > 0 && <><b>Concede:</b> {plan.concede.map(n => <span key={n} className="tag tag-red">{n}</span>)} </>}
        {plan.locked.length > 0 && <><b>Safe:</b> {plan.locked.map(n => <span key={n} className="tag tag-green">{n}</span>)}</>}
      </p>
      <p className="settings-note">
        Chase = where one more good game moves the odds most, in order. Conceded categories are too far gone to be worth chasing:
        ignore them when picking adds and starts.
        {plan.chase.length > 0 && <> You’re <b>behind in {plan.chase.join(', ')}</b>: boom-or-bust players give you a shot there.</>}
        {plan.protect.length > 0 && <> You’re <b>ahead in {plan.protect.join(', ')}</b>: steady players protect that.</>}
      </p>
      {back.length > 0 && (
        <p className="notice action">
          <b>Coming back:</b> {back.map(p => `${p.name} (~${dayLabel(p.returnDate)})`).join(', ')}. Projected from that date at 75% for his first 3 games (minutes limit), with some risk the date slips. Activate him when he’s cleared.
        </p>
      )}
      {ranked.length > 0 && (
        <div className="table-wrap">
          <table className="gn-cats">
            <thead><tr><th>Your player</th><th>Value per game this matchup</th><th>Style</th></tr></thead>
            <tbody>
              {ranked.map(p => (
                <tr key={p.name}>
                  <td className="stat">{p.name}{p.status ? ` (${p.status})` : ''}</td>
                  <td className="stat">{p.matchValue >= 0 ? '+' : ''}{(p.matchValue * 100).toFixed(1)}</td>
                  <td className="stat">{tag(p.vol)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="meta">Value = hundredths of a category win from one game of his, given where every category stands now, including whether his streakiness helps or hurts. The lineup setter starts by this during the matchup.</p>
    </section>
  );
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}
