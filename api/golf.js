import { neon } from '@neondatabase/serverless';

const sql = neon(process.env.DATABASE_URL);

async function initDB() {
  await sql`CREATE TABLE IF NOT EXISTS players (id SERIAL PRIMARY KEY, name TEXT UNIQUE NOT NULL, quota INTEGER DEFAULT 18, active BOOLEAN DEFAULT true, season_points INTEGER DEFAULT 0)`;
  await sql`CREATE TABLE IF NOT EXISTS weeks (id SERIAL PRIMARY KEY, week_id BIGINT UNIQUE NOT NULL, label TEXT NOT NULL, status TEXT DEFAULT 'open', date TEXT NOT NULL)`;
  await sql`CREATE TABLE IF NOT EXISTS week_players (id SERIAL PRIMARY KEY, week_id BIGINT NOT NULL, player_name TEXT NOT NULL, quota INTEGER NOT NULL)`;
  await sql`CREATE TABLE IF NOT EXISTS scores (id SERIAL PRIMARY KEY, week_id BIGINT NOT NULL, player_name TEXT NOT NULL, holes INTEGER[] NOT NULL, total INTEGER NOT NULL, vs_quota INTEGER NOT NULL, quota INTEGER NOT NULL, date TEXT NOT NULL, UNIQUE(week_id, player_name))`;

  // New tables for winners, closest to pin, money
  await sql`CREATE TABLE IF NOT EXISTS week_results (
    id SERIAL PRIMARY KEY,
    week_id BIGINT UNIQUE NOT NULL,
    label TEXT NOT NULL,
    date TEXT NOT NULL,
    winner_name TEXT,
    winner_vs_quota INTEGER,
    winner_payout NUMERIC(10,2) DEFAULT 0,
    pin1_name TEXT,
    pin1_payout NUMERIC(10,2) DEFAULT 5,
    pin2_name TEXT,
    pin2_payout NUMERIC(10,2) DEFAULT 5,
    total_pot NUMERIC(10,2) DEFAULT 0,
    player_count INTEGER DEFAULT 0
  )`;

  await sql`CREATE TABLE IF NOT EXISTS money_leaders (
    id SERIAL PRIMARY KEY,
    player_name TEXT UNIQUE NOT NULL,
    total_earned NUMERIC(10,2) DEFAULT 0,
    weeks_won INTEGER DEFAULT 0,
    pin_wins INTEGER DEFAULT 0
  )`;

  // Scramble tables
  await sql`CREATE TABLE IF NOT EXISTS scramble_weeks (
    id SERIAL PRIMARY KEY,
    week_id BIGINT UNIQUE NOT NULL,
    label TEXT NOT NULL,
    date TEXT NOT NULL,
    status TEXT DEFAULT 'open',
    team_count INTEGER DEFAULT 4
  )`;

  await sql`CREATE TABLE IF NOT EXISTS scramble_teams (
    id SERIAL PRIMARY KEY,
    week_id BIGINT NOT NULL,
    team_number INTEGER NOT NULL,
    player_name TEXT NOT NULL,
    rating TEXT NOT NULL
  )`;

  await sql`CREATE TABLE IF NOT EXISTS scramble_scores (
    id SERIAL PRIMARY KEY,
    week_id BIGINT NOT NULL,
    team_number INTEGER NOT NULL,
    holes INTEGER[] NOT NULL,
    total INTEGER NOT NULL,
    UNIQUE(week_id, team_number)
  )`;

  await sql`CREATE TABLE IF NOT EXISTS scramble_results (
    id SERIAL PRIMARY KEY,
    week_id BIGINT UNIQUE NOT NULL,
    label TEXT NOT NULL,
    date TEXT NOT NULL,
    winning_team INTEGER,
    winning_players TEXT,
    winner_payout NUMERIC(10,2) DEFAULT 0,
    pin1_name TEXT,
    pin1_payout NUMERIC(10,2) DEFAULT 0,
    pin2_name TEXT,
    pin2_payout NUMERIC(10,2) DEFAULT 0,
    total_pot NUMERIC(10,2) DEFAULT 0,
    player_count INTEGER DEFAULT 0
  )`;

  const existing = await sql`SELECT COUNT(*) as count FROM players`;
  if (parseInt(existing[0].count) === 0) {
    await sql`INSERT INTO players (name, quota) VALUES ('Evan', 11), ('Matt Pierce', 16), ('Paul Doss', 12) ON CONFLICT DO NOTHING`;
  }
}

// Rebuilds money_leaders entirely from week_results + scramble_results — prevents any double counting
async function rebuildMoneyLeaders() {
  const results = await sql`SELECT * FROM week_results`;
  const scrambleResults = await sql`SELECT * FROM scramble_results`;
  const totals = {};

  for (const r of results) {
    if (r.winner_name) {
      const names = r.winner_name.split(/ & | and /i).map(n => n.trim());
      const share = Number(r.winner_payout) / names.length;
      for (const name of names) {
        if (!totals[name]) totals[name] = { earned: 0, wins: 0, pins: 0 };
        totals[name].earned += share;
        totals[name].wins += 1;
      }
    }
    if (r.pin1_name) {
      if (!totals[r.pin1_name]) totals[r.pin1_name] = { earned: 0, wins: 0, pins: 0 };
      totals[r.pin1_name].earned += Number(r.pin1_payout);
      totals[r.pin1_name].pins += 1;
    }
    if (r.pin2_name) {
      if (!totals[r.pin2_name]) totals[r.pin2_name] = { earned: 0, wins: 0, pins: 0 };
      totals[r.pin2_name].earned += Number(r.pin2_payout);
      totals[r.pin2_name].pins += 1;
    }
  }

  for (const r of scrambleResults) {
    if (r.winning_players) {
      const names = r.winning_players.split(',').map(n => n.trim());
      const share = Number(r.winner_payout) / names.length;
      for (const name of names) {
        if (!totals[name]) totals[name] = { earned: 0, wins: 0, pins: 0 };
        totals[name].earned += share;
        totals[name].wins += 1;
      }
    }
    if (r.pin1_name) {
      if (!totals[r.pin1_name]) totals[r.pin1_name] = { earned: 0, wins: 0, pins: 0 };
      totals[r.pin1_name].earned += Number(r.pin1_payout);
      totals[r.pin1_name].pins += 1;
    }
    if (r.pin2_name) {
      if (!totals[r.pin2_name]) totals[r.pin2_name] = { earned: 0, wins: 0, pins: 0 };
      totals[r.pin2_name].earned += Number(r.pin2_payout);
      totals[r.pin2_name].pins += 1;
    }
  }

  await sql`DELETE FROM money_leaders`;
  for (const [name, data] of Object.entries(totals)) {
    await sql`INSERT INTO money_leaders (player_name, total_earned, weeks_won, pin_wins)
      VALUES (${name}, ${Math.round(data.earned * 100) / 100}, ${data.wins}, ${data.pins})`;
  }
}
function calcQuotaChange(vsQuota) {
  const abs = Math.abs(vsQuota);
  if (abs === 0) return 0;
  const direction = vsQuota > 0 ? -1 : 1; // positive = did well = quota goes down (harder)
  if (abs >= 5) return direction * 2;
  return direction * 1;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  try {
    await initDB();
    const { action } = req.query;

    if (action === 'getActiveWeek') {
      const weeks = await sql`SELECT * FROM weeks WHERE status = 'open' LIMIT 1`;
      if (!weeks.length) return res.json(null);
      const w = weeks[0];
      const players = await sql`SELECT * FROM week_players WHERE week_id = ${w.week_id}`;
      return res.json({ weekID: w.week_id, label: w.label, date: w.date, players: players.map(p => ({ name: p.player_name, quota: p.quota })) });
    }

    if (action === 'getPlayers') {
      const players = await sql`SELECT * FROM players WHERE active = true ORDER BY name`;
      return res.json(players.map(p => ({ name: p.name, quota: p.quota, seasonPoints: p.season_points })));
    }

    if (action === 'getLeaderboard') {
      const players = await sql`SELECT * FROM players WHERE active = true ORDER BY season_points DESC`;
      const activeWeek = await sql`SELECT * FROM weeks WHERE status = 'open' LIMIT 1`;
      let weeklyBoard = [], aw = null;
      if (activeWeek.length) {
        aw = activeWeek[0];
        const wp = await sql`SELECT * FROM week_players WHERE week_id = ${aw.week_id}`;
        aw.players = wp.map(p => ({ name: p.player_name, quota: p.quota }));
        const scores = await sql`SELECT * FROM scores WHERE week_id = ${aw.week_id} ORDER BY vs_quota DESC`;
        weeklyBoard = scores.map(s => ({ playerName: s.player_name, total: s.total, vsQuota: s.vs_quota, quota: s.quota }));
      }
      const allScores = await sql`SELECT * FROM scores`;
      const seasonBoard = players.map(p => ({ name: p.name, seasonPoints: p.season_points, weeksPlayed: allScores.filter(s => s.player_name === p.name).length }));
      const closedWeeks = await sql`SELECT * FROM weeks WHERE status = 'closed' ORDER BY week_id DESC`;
      const pastWeeks = [];
      for (const w of closedWeeks) {
        const wScores = await sql`SELECT * FROM scores WHERE week_id = ${w.week_id} ORDER BY vs_quota DESC`;
        pastWeeks.push({ label: w.label, scores: wScores.map(s => ({ playerName: s.player_name, vsQuota: s.vs_quota })) });
      }
      return res.json({ weeklyBoard, seasonBoard, activeWeek: aw ? { weekID: aw.week_id, label: aw.label, players: aw.players } : null, pastWeeks });
    }

    if (action === 'getScore') {
      const { weekID, playerName } = req.query;
      const scores = await sql`SELECT * FROM scores WHERE week_id = ${weekID} AND player_name = ${playerName}`;
      if (!scores.length) return res.json(null);
      return res.json({ holes: scores[0].holes, total: scores[0].total, vsQuota: scores[0].vs_quota });
    }

    if (action === 'getWinners') {
      const results = await sql`SELECT * FROM week_results ORDER BY week_id DESC`;
      const money = await sql`SELECT * FROM money_leaders ORDER BY total_earned DESC`;
      return res.json({ results, money });
    }

    if (action === 'recalculateMoney') {
      await rebuildMoneyLeaders();
      return res.json({ success: true });
    }

    if (action === 'getClosedWeeks') {
      const weeks = await sql`SELECT week_id, label, date FROM weeks WHERE status = 'closed' ORDER BY week_id DESC`;
      return res.json(weeks);
    }

    if (action === 'getActiveScramble') {
      const week = await sql`SELECT * FROM scramble_weeks WHERE status = 'open' LIMIT 1`;
      if (!week.length) return res.json(null);
      const teams = await sql`SELECT * FROM scramble_teams WHERE week_id = ${week[0].week_id} ORDER BY team_number, rating`;
      const scores = await sql`SELECT * FROM scramble_scores WHERE week_id = ${week[0].week_id}`;
      return res.json({ week: week[0], teams, scores });
    }

    if (req.method === 'POST') {
      const body = req.body;

      if (action === 'submitScore') {
        const { weekID, playerName, holes } = body;
        const total = holes.reduce((s, v) => s + v, 0);
        const wp = await sql`SELECT quota FROM week_players WHERE week_id = ${weekID} AND player_name = ${playerName}`;
        const quota = wp.length ? wp[0].quota : 18;
        const vsQuota = total - quota;
        const date = new Date().toLocaleDateString();
        await sql`INSERT INTO scores (week_id, player_name, holes, total, vs_quota, quota, date) VALUES (${weekID}, ${playerName}, ${holes}, ${total}, ${vsQuota}, ${quota}, ${date}) ON CONFLICT (week_id, player_name) DO UPDATE SET holes=${holes}, total=${total}, vs_quota=${vsQuota}, date=${date}`;
        const allScores = await sql`SELECT vs_quota FROM scores WHERE player_name = ${playerName}`;
        const seasonTotal = allScores.reduce((s, r) => s + r.vs_quota, 0);
        await sql`UPDATE players SET season_points = ${seasonTotal} WHERE name = ${playerName}`;
        return res.json({ success: true, total, vsQuota, quota });
      }

      if (action === 'openWeek') {
        const { password, label, players } = body;
        if (password !== process.env.ADMIN_PASSWORD) return res.json({ error: 'Invalid password' });
        if (label === '__test__') return res.json({ success: true });
        await sql`UPDATE weeks SET status = 'closed' WHERE status = 'open'`;
        const weekID = Date.now();
        const date = new Date().toLocaleDateString();
        await sql`INSERT INTO weeks (week_id, label, status, date) VALUES (${weekID}, ${label}, 'open', ${date})`;
        for (const p of players) { await sql`INSERT INTO week_players (week_id, player_name, quota) VALUES (${weekID}, ${p.name}, ${p.quota})`; }
        return res.json({ success: true, weekID });
      }

      if (action === 'closeWeek') {
        const { password, pin1, pin2 } = body;
        if (password !== process.env.ADMIN_PASSWORD) return res.json({ error: 'Invalid password' });

        // Get active week
        const activeWeeks = await sql`SELECT * FROM weeks WHERE status = 'open' LIMIT 1`;
        if (!activeWeeks.length) return res.json({ error: 'No active week' });
        const week = activeWeeks[0];

        // Get all scores for this week
        const scores = await sql`SELECT * FROM scores WHERE week_id = ${week.week_id} ORDER BY vs_quota DESC`;
        const playerCount = scores.length;
        const totalPot = playerCount * 20;
        const pinPayout = Math.round(totalPot * 0.25);
        const winnerPot = Math.round(totalPot * 0.50);

        // Find winners — split pot if tie
        const topScore = scores.length ? scores[0].vs_quota : null;
        const winners = scores.filter(s => s.vs_quota === topScore);
        const splitPayout = winners.length ? Math.floor((winnerPot / winners.length) * 100) / 100 : 0;

        // Save week result — store all winner names joined if tie
        const winnerNames = winners.map(w => w.player_name).join(' & ');
        const date = new Date().toLocaleDateString();
        await sql`INSERT INTO week_results (week_id, label, date, winner_name, winner_vs_quota, winner_payout, pin1_name, pin1_payout, pin2_name, pin2_payout, total_pot, player_count)
          VALUES (${week.week_id}, ${week.label}, ${date},
            ${winners.length ? winnerNames : null},
            ${topScore},
            ${splitPayout},
            ${pin1 || null}, ${pin1 ? pinPayout : 0},
            ${pin2 || null}, ${pin2 ? pinPayout : 0},
            ${totalPot}, ${playerCount})
          ON CONFLICT (week_id) DO UPDATE SET
            winner_name=${winners.length ? winnerNames : null},
            winner_vs_quota=${topScore},
            winner_payout=${splitPayout},
            pin1_name=${pin1 || null}, pin1_payout=${pin1 ? pinPayout : 0},
            pin2_name=${pin2 || null}, pin2_payout=${pin2 ? pinPayout : 0},
            total_pot=${totalPot}, player_count=${playerCount}`;

        // Update money leaders — full rebuild prevents double counting
        await rebuildMoneyLeaders();

        // Auto-adjust quotas for all players who submitted scores
        const weekPlayers = await sql`SELECT * FROM week_players WHERE week_id = ${week.week_id}`;
        for (const wp of weekPlayers) {
          const playerScore = scores.find(s => s.player_name === wp.player_name);
          if (playerScore) {
            const change = calcQuotaChange(playerScore.vs_quota);
            const newQuota = wp.quota + change;
            await sql`UPDATE players SET quota = ${newQuota} WHERE name = ${wp.player_name}`;
          }
          // No score = no quota change
        }

        // Close the week
        await sql`UPDATE weeks SET status = 'closed' WHERE status = 'open'`;
        return res.json({ success: true, winner: winner ? winner.player_name : null, pot: totalPot });
      }

      if (action === 'savePlayers') {
        const { password, players } = body;
        if (password !== process.env.ADMIN_PASSWORD) return res.json({ error: 'Invalid password' });
        for (const p of players) { await sql`INSERT INTO players (name, quota, active, season_points) VALUES (${p.name}, ${p.quota}, true, ${p.seasonPoints || 0}) ON CONFLICT (name) DO UPDATE SET quota=${p.quota}`; }
        return res.json({ success: true });
      }

      if (action === 'updateQuota') {
        const { password, weekID, playerName, quota } = body;
        if (password !== process.env.ADMIN_PASSWORD) return res.json({ error: 'Invalid password' });
        await sql`UPDATE week_players SET quota = ${quota} WHERE week_id = ${weekID} AND player_name = ${playerName}`;
        return res.json({ success: true });
      }

      if (action === 'resetSeason') {
        const { password } = body;
        if (password !== process.env.ADMIN_PASSWORD) return res.json({ error: 'Invalid password' });
        await sql`UPDATE players SET season_points = 0`;
        await sql`DELETE FROM scores`;
        await sql`DELETE FROM week_results`;
        await sql`DELETE FROM money_leaders`;
        await sql`UPDATE weeks SET status = 'closed' WHERE status = 'open'`;
        return res.json({ success: true });
      }

      if (action === 'setWeekResult') {
        const { password, weekID, winnerName, pin1, pin2 } = body;
        if (password !== process.env.ADMIN_PASSWORD) return res.json({ error: 'Invalid password' });

        // Get scores for that week
        const scores = await sql`SELECT * FROM scores WHERE week_id = ${weekID} ORDER BY vs_quota DESC`;
        const playerCount = scores.length;
        const totalPot = playerCount * 20;
        const pinPayout = Math.round(totalPot * 0.25);
        const winnerPot = Math.round(totalPot * 0.50);

        // Find winner by name or use top scorer
        const winnerScore = winnerName
          ? scores.find(s => s.player_name === winnerName)
          : scores[0];

        const date = new Date().toLocaleDateString();
        const weekRow = await sql`SELECT * FROM weeks WHERE week_id = ${weekID} LIMIT 1`;
        const label = weekRow.length ? weekRow[0].label : '';

        await sql`INSERT INTO week_results (week_id, label, date, winner_name, winner_vs_quota, winner_payout, pin1_name, pin1_payout, pin2_name, pin2_payout, total_pot, player_count)
          VALUES (${weekID}, ${label}, ${date},
            ${winnerScore ? winnerScore.player_name : winnerName},
            ${winnerScore ? winnerScore.vs_quota : null},
            ${winnerPot},
            ${pin1 || null}, ${pin1 ? pinPayout : 0},
            ${pin2 || null}, ${pin2 ? pinPayout : 0},
            ${totalPot}, ${playerCount})
          ON CONFLICT (week_id) DO UPDATE SET
            winner_name=${winnerScore ? winnerScore.player_name : winnerName},
            winner_vs_quota=${winnerScore ? winnerScore.vs_quota : null},
            winner_payout=${winnerPot},
            pin1_name=${pin1 || null}, pin1_payout=${pin1 ? pinPayout : 0},
            pin2_name=${pin2 || null}, pin2_payout=${pin2 ? pinPayout : 0},
            total_pot=${totalPot}, player_count=${playerCount}`;

        // Rebuild money leaders cleanly
        await rebuildMoneyLeaders();

        return res.json({ success: true });
      }

      if (action === 'addPlayer') {
        const { password, name, quota } = body;
        if (password !== process.env.ADMIN_PASSWORD) return res.json({ error: 'Invalid password' });
        await sql`INSERT INTO players (name, quota) VALUES (${name}, ${quota || 18}) ON CONFLICT DO NOTHING`;
        return res.json({ success: true });
      }

      if (action === 'removePlayer') {
        const { password, name } = body;
        if (password !== process.env.ADMIN_PASSWORD) return res.json({ error: 'Invalid password' });
        await sql`UPDATE players SET active = false WHERE name = ${name}`;
        return res.json({ success: true });
      }

      // ── SCRAMBLE ENDPOINTS ────────────────────────────────
      if (action === 'openScramble') {
        const { password, label, teamCount, players } = body;
        if (password !== process.env.ADMIN_PASSWORD) return res.json({ error: 'Invalid password' });
        const weekID = Date.now();
        const date = new Date().toLocaleDateString();
        await sql`INSERT INTO scramble_weeks (week_id, label, date, status, team_count) VALUES (${weekID}, ${label}, ${date}, 'open', ${teamCount})`;

        // Auto-assign ratings based on season points, then distribute into teams
        const sorted = [...players].sort((a, b) => b.seasonPoints - a.seasonPoints);
        const ratings = ['A','B','C','D'];
        const perTier = Math.ceil(sorted.length / 4);
        sorted.forEach((p, i) => { p.rating = ratings[Math.min(Math.floor(i / perTier), 3)]; });

        // Snake draft into teams for balance: A picks team 1,2,3,4 — B picks 4,3,2,1 etc.
        const teams = Array.from({ length: teamCount }, () => []);
        let direction = 1, teamIdx = 0;
        for (const p of sorted) {
          teams[teamIdx].push(p);
          teamIdx += direction;
          if (teamIdx >= teamCount) { teamIdx = teamCount - 1; direction = -1; }
          else if (teamIdx < 0) { teamIdx = 0; direction = 1; }
        }

        for (let t = 0; t < teams.length; t++) {
          for (const p of teams[t]) {
            await sql`INSERT INTO scramble_teams (week_id, team_number, player_name, rating) VALUES (${weekID}, ${t + 1}, ${p.name}, ${p.rating})`;
          }
        }
        return res.json({ success: true, weekID });
      }

      if (action === 'getScramble') {
        const weekID = req.query.weekID || body?.weekID;
        const week = await sql`SELECT * FROM scramble_weeks WHERE week_id = ${weekID} LIMIT 1`;
        if (!week.length) return res.json(null);
        const teams = await sql`SELECT * FROM scramble_teams WHERE week_id = ${weekID} ORDER BY team_number, rating`;
        const scores = await sql`SELECT * FROM scramble_scores WHERE week_id = ${weekID}`;
        return res.json({ week: week[0], teams, scores });
      }

      if (action === 'getActiveScramble') {
        const week = await sql`SELECT * FROM scramble_weeks WHERE status = 'open' LIMIT 1`;
        if (!week.length) return res.json(null);
        const teams = await sql`SELECT * FROM scramble_teams WHERE week_id = ${week[0].week_id} ORDER BY team_number, rating`;
        const scores = await sql`SELECT * FROM scramble_scores WHERE week_id = ${week[0].week_id}`;
        return res.json({ week: week[0], teams, scores });
      }

      if (action === 'updateScrambleTeams') {
        const { password, weekID, teams } = body;
        if (password !== process.env.ADMIN_PASSWORD) return res.json({ error: 'Invalid password' });
        await sql`DELETE FROM scramble_teams WHERE week_id = ${weekID}`;
        for (const p of teams) {
          await sql`INSERT INTO scramble_teams (week_id, team_number, player_name, rating) VALUES (${weekID}, ${p.teamNumber}, ${p.name}, ${p.rating})`;
        }
        return res.json({ success: true });
      }

      if (action === 'submitScrambleScore') {
        const { weekID, teamNumber, holes } = body;
        const total = holes.reduce((s, v) => s + v, 0);
        await sql`INSERT INTO scramble_scores (week_id, team_number, holes, total) VALUES (${weekID}, ${teamNumber}, ${holes}, ${total}) ON CONFLICT (week_id, team_number) DO UPDATE SET holes=${holes}, total=${total}`;
        return res.json({ success: true, total });
      }

      if (action === 'closeScramble') {
        const { password, pin1, pin2 } = body;
        if (password !== process.env.ADMIN_PASSWORD) return res.json({ error: 'Invalid password' });

        const activeScramble = await sql`SELECT * FROM scramble_weeks WHERE status = 'open' LIMIT 1`;
        if (!activeScramble.length) return res.json({ error: 'No active scramble' });
        const week = activeScramble[0];

        const scores = await sql`SELECT * FROM scramble_scores WHERE week_id = ${week.week_id} ORDER BY total ASC`;
        const allPlayers = await sql`SELECT * FROM scramble_teams WHERE week_id = ${week.week_id}`;
        const playerCount = allPlayers.length;
        const totalPot = playerCount * 20;
        const pinPayout = Math.round(totalPot * 0.25);
        const winnerPot = Math.round(totalPot * 0.50);

        // Lowest score wins in scramble
        const winningTeam = scores.length ? scores[0].team_number : null;
        const winningPlayers = winningTeam
          ? allPlayers.filter(p => p.team_number === winningTeam).map(p => p.player_name).join(',')
          : '';

        const date = new Date().toLocaleDateString();
        await sql`INSERT INTO scramble_results (week_id, label, date, winning_team, winning_players, winner_payout, pin1_name, pin1_payout, pin2_name, pin2_payout, total_pot, player_count)
          VALUES (${week.week_id}, ${week.label}, ${date}, ${winningTeam}, ${winningPlayers}, ${winnerPot},
            ${pin1 || null}, ${pin1 ? pinPayout : 0},
            ${pin2 || null}, ${pin2 ? pinPayout : 0},
            ${totalPot}, ${playerCount})
          ON CONFLICT (week_id) DO UPDATE SET
            winning_team=${winningTeam}, winning_players=${winningPlayers}, winner_payout=${winnerPot},
            pin1_name=${pin1 || null}, pin1_payout=${pin1 ? pinPayout : 0},
            pin2_name=${pin2 || null}, pin2_payout=${pin2 ? pinPayout : 0},
            total_pot=${totalPot}, player_count=${playerCount}`;

        await sql`UPDATE scramble_weeks SET status = 'closed' WHERE week_id = ${week.week_id}`;
        await rebuildMoneyLeaders();
        return res.json({ success: true, winningTeam, pot: totalPot });
      }
      // ── END SCRAMBLE ──────────────────────────────────────
    }
    return res.status(400).json({ error: 'Unknown action' });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: err.message });
  }
}
