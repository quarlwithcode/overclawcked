/**
 * ⚡🦀 OverClawck — Dashboard
 */

export function getDashboardHTML(port: number): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>OverClawck — AI Agent Job Queue</title>
<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600;700&family=DM+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
  :root {
    --bg-primary: #0a0b0f; --bg-secondary: #12141c; --bg-card: #181a24; --bg-hover: #1e2030;
    --border: #2a2d3e; --text-primary: #e8eaf0; --text-secondary: #8b8fa3; --text-muted: #5c5f73;
    --accent: #a855f7; --accent-glow: rgba(168,85,247,0.15);
    --green: #34d399; --green-dim: rgba(52,211,153,0.15);
    --blue: #60a5fa; --blue-dim: rgba(96,165,250,0.15);
    --red: #f87171; --red-dim: rgba(248,113,113,0.15);
    --yellow: #fbbf24; --yellow-dim: rgba(251,191,36,0.15);
    --orange: #fb923c; --orange-dim: rgba(251,146,60,0.15);
    --radius: 8px; --radius-lg: 12px;
  }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: 'DM Sans', sans-serif; background: var(--bg-primary); color: var(--text-primary); min-height: 100vh; }
  .header { background: var(--bg-secondary); border-bottom: 1px solid var(--border); padding: 16px 32px; display: flex; align-items: center; justify-content: space-between; position: sticky; top: 0; z-index: 100; }
  .logo { font-family: 'JetBrains Mono', monospace; font-size: 20px; font-weight: 700; color: var(--accent); display: flex; align-items: center; gap: 10px; }
  .logo-sub { font-size: 11px; font-weight: 400; color: var(--text-muted); font-family: 'DM Sans', sans-serif; }
  .header-right { display: flex; align-items: center; gap: 12px; }
  .engine-btn { padding: 8px 18px; border-radius: var(--radius); font-family: 'DM Sans', sans-serif; font-size: 13px; font-weight: 600; cursor: pointer; border: none; color: #fff; transition: opacity 0.2s; }
  .engine-btn:hover { opacity: 0.85; }
  .engine-start { background: var(--green); }
  .engine-stop { background: var(--red); }
  .refresh-btn { background: var(--accent); color: #fff; border: none; padding: 8px 18px; border-radius: var(--radius); font-family: 'DM Sans', sans-serif; font-size: 13px; font-weight: 600; cursor: pointer; }
  .main { padding: 28px 32px; max-width: 1400px; margin: 0 auto; }
  .stats-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 16px; margin-bottom: 28px; }
  .stat-card { background: var(--bg-card); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 18px 20px; }
  .stat-label { font-size: 11px; font-weight: 500; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 4px; }
  .stat-value { font-family: 'JetBrains Mono', monospace; font-size: 26px; font-weight: 700; }
  .stat-sub { font-size: 11px; color: var(--text-secondary); margin-top: 2px; }
  .engine-banner { border-radius: var(--radius-lg); padding: 18px 24px; margin-bottom: 28px; display: flex; align-items: center; justify-content: space-between; }
  .engine-on { background: linear-gradient(135deg, rgba(52,211,153,0.08), rgba(168,85,247,0.06)); border: 1px solid rgba(52,211,153,0.2); }
  .engine-off { background: linear-gradient(135deg, rgba(248,113,113,0.08), rgba(251,191,36,0.06)); border: 1px solid rgba(248,113,113,0.2); }
  .engine-status { font-size: 16px; font-weight: 600; }
  .section { margin-bottom: 28px; }
  .section-title { font-size: 15px; font-weight: 600; margin-bottom: 14px; }
  .table-wrap { background: var(--bg-card); border: 1px solid var(--border); border-radius: var(--radius-lg); overflow: hidden; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; padding: 10px 14px; font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px; color: var(--text-muted); background: var(--bg-secondary); border-bottom: 1px solid var(--border); }
  td { padding: 12px 14px; font-size: 13px; border-bottom: 1px solid var(--border); color: var(--text-secondary); }
  tr:last-child td { border-bottom: none; }
  tr:hover td { background: var(--bg-hover); }
  .cell-mono { font-family: 'JetBrains Mono', monospace; font-size: 11px; }
  .cell-name { color: var(--text-primary); font-weight: 500; max-width: 250px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .badge { display: inline-block; padding: 2px 10px; border-radius: 20px; font-size: 10px; font-weight: 600; }
  .badge-queued { background: var(--blue-dim); color: var(--blue); }
  .badge-scheduled { background: var(--yellow-dim); color: var(--yellow); }
  .badge-running { background: var(--accent-glow); color: var(--accent); }
  .badge-retrying { background: var(--orange-dim); color: var(--orange); }
  .badge-diagnosing { background: var(--orange-dim); color: var(--orange); }
  .badge-completed { background: var(--green-dim); color: var(--green); }
  .badge-failed { background: var(--red-dim); color: var(--red); }
  .badge-paused { background: var(--yellow-dim); color: var(--yellow); }
  .badge-cancelled { background: rgba(100,100,100,0.15); color: var(--text-muted); }
  .badge-priority { font-size: 9px; padding: 1px 8px; }
  .badge-critical { background: var(--red-dim); color: var(--red); }
  .badge-high { background: var(--orange-dim); color: var(--orange); }
  .badge-medium { background: var(--blue-dim); color: var(--blue); }
  .badge-low { background: rgba(100,100,100,0.15); color: var(--text-muted); }
  .action-btn { background: none; border: 1px solid var(--border); color: var(--text-secondary); padding: 3px 10px; border-radius: 4px; font-size: 10px; cursor: pointer; font-family: 'DM Sans', sans-serif; }
  .action-btn:hover { background: var(--bg-hover); color: var(--text-primary); }
  .empty { text-align: center; padding: 50px 20px; color: var(--text-muted); }
  .empty-icon { font-size: 40px; margin-bottom: 12px; }
  .empty-title { font-size: 16px; font-weight: 600; color: var(--text-secondary); margin-bottom: 6px; }
  .loading { display: flex; align-items: center; justify-content: center; padding: 60px; color: var(--text-muted); }
  .pulse { animation: pulse 1.5s infinite; }
  @keyframes pulse { 0%,100% { opacity:1; } 50% { opacity:0.4; } }
  @media (max-width: 900px) { .stats-grid { grid-template-columns: repeat(2, 1fr); } }
</style>
</head>
<body>
<div class="header">
  <div class="logo"><span>⚡</span><span>OverClawck</span><span class="logo-sub">Job Queue Engine</span></div>
  <div class="header-right">
    <button class="engine-btn" id="engineBtn" onclick="toggleEngine()">Loading...</button>
    <button class="refresh-btn" onclick="loadData()">Refresh</button>
  </div>
</div>
<div class="main" id="app"><div class="loading"><span class="pulse">⚡ Loading OverClawck...</span></div></div>
<script>
const API = '/api';
let data = null;
let engineRunning = false;

async function loadData() {
  try {
    const [statsRes, runRes, healthRes, jobsRes] = await Promise.all([
      fetch(API + '/stats').then(r => r.json()),
      fetch(API + '/running').then(r => r.json()),
      fetch(API + '/health').then(r => r.json()),
      fetch(API + '/jobs?limit=50').then(r => r.json()),
    ]);
    engineRunning = healthRes.engine_running;
    data = { stats: statsRes, running: runRes, jobs: jobsRes };
    render();
  } catch(e) {
    document.getElementById('app').innerHTML = '<div class="empty"><div class="empty-icon">⚡</div><div class="empty-title">OverClawck is starting...</div></div>';
  }
}

async function toggleEngine() {
  const action = engineRunning ? 'stop' : 'start';
  await fetch(API + '/engine/' + action, { method: 'POST' });
  loadData();
}

async function jobAction(id, action) {
  await fetch(API + '/jobs/' + id + '/' + action, { method: 'POST' });
  loadData();
}

function render() {
  if (!data) return;
  const s = data.stats;
  const r = data.running;
  const jobs = data.jobs;
  const app = document.getElementById('app');

  const eBtn = document.getElementById('engineBtn');
  if (engineRunning) { eBtn.textContent = 'Stop Engine'; eBtn.className = 'engine-btn engine-stop'; }
  else { eBtn.textContent = 'Start Engine'; eBtn.className = 'engine-btn engine-start'; }

  const bannerClass = engineRunning ? 'engine-on' : 'engine-off';
  const bannerText = engineRunning
    ? '<span style="color:var(--green)">🟢 Engine RUNNING</span> — processing jobs autonomously'
    : '<span style="color:var(--red)">🔴 Engine STOPPED</span> — jobs are queued but not executing';

  const statsHTML = \`
    <div class="engine-banner \${bannerClass}"><div class="engine-status">\${bannerText}</div></div>
    <div class="stats-grid">
      <div class="stat-card"><div class="stat-label">Queued</div><div class="stat-value" style="color:var(--blue)">\${s.queued}</div><div class="stat-sub">\${s.scheduled} scheduled</div></div>
      <div class="stat-card"><div class="stat-label">Running</div><div class="stat-value" style="color:var(--accent)">\${s.running}</div><div class="stat-sub">of \${s.total_jobs} total</div></div>
      <div class="stat-card"><div class="stat-label">Completed</div><div class="stat-value" style="color:var(--green)">\${s.completed}</div></div>
      <div class="stat-card"><div class="stat-label">Failed</div><div class="stat-value" style="color:var(--red)">\${s.failed}</div><div class="stat-sub">\${s.paused} paused</div></div>
      <div class="stat-card"><div class="stat-label">Cost Today</div><div class="stat-value">$\${s.cost_today.toFixed(2)}</div><div class="stat-sub">$\${s.total_cost_usd.toFixed(2)} total</div></div>
    </div>\`;

  const runningHTML = r.length > 0 ? \`
    <div class="section"><div class="section-title">⏱️ Running Now</div>
    <div class="table-wrap"><table><thead><tr><th>Name</th><th>Runtime</th><th>Priority</th><th>Client</th><th>Started</th><th>Retries</th></tr></thead><tbody>
    \${r.map(j => \`<tr>
      <td class="cell-name">\${esc(j.name)}</td>
      <td class="cell-mono">\${j.runtime}</td>
      <td><span class="badge badge-priority badge-\${j.priority}">\${j.priority}</span></td>
      <td>\${esc(j.client)}</td>
      <td class="cell-mono">\${j.started_at ? timeSince(j.started_at) : '-'}</td>
      <td class="cell-mono">\${j.retry_count}/\${j.max_retries} + \${j.diagnose_count}/\${j.max_diagnose_retries}</td>
    </tr>\`).join('')}
    </tbody></table></div></div>\` : '';

  const jobRows = jobs.map(j => \`<tr>
    <td class="cell-mono" style="font-size:10px">\${j.id.substring(0,8)}</td>
    <td class="cell-name">\${esc(j.name)}</td>
    <td><span class="badge badge-\${j.status}">\${j.status}</span></td>
    <td><span class="badge badge-priority badge-\${j.priority}">\${j.priority}</span></td>
    <td class="cell-mono">\${j.runtime}</td>
    <td>\${esc(j.client)}</td>
    <td class="cell-mono">\${j.created_at ? j.created_at.split('T')[0] : '-'}</td>
    <td>
      \${j.status === 'queued' || j.status === 'running' ? '<button class="action-btn" onclick="jobAction(\\\'' + j.id + '\\\\', \\\\'pause\\\\')">Pause</button>' : ''}
      \${j.status === 'paused' ? '<button class="action-btn" onclick="jobAction(\\\'' + j.id + '\\\\', \\\\'resume\\\\')">Resume</button>' : ''}
      \${!['completed','failed','cancelled'].includes(j.status) ? '<button class="action-btn" onclick="jobAction(\\\'' + j.id + '\\\\', \\\\'cancel\\\\')">Cancel</button>' : ''}
    </td>
  </tr>\`).join('');

  const jobsHTML = jobs.length > 0 ? \`
    <div class="section"><div class="section-title">📋 All Jobs</div>
    <div class="table-wrap"><table><thead><tr><th>ID</th><th>Name</th><th>Status</th><th>Priority</th><th>Runtime</th><th>Client</th><th>Created</th><th>Actions</th></tr></thead>
    <tbody>\${jobRows}</tbody></table></div></div>\`
    : '<div class="empty"><div class="empty-icon">📋</div><div class="empty-title">No jobs yet</div><div>Queue a job via MCP or the API</div></div>';

  app.innerHTML = statsHTML + runningHTML + jobsHTML;
}

function timeSince(iso) {
  const ms = Date.now() - new Date(iso).getTime();
  const min = Math.round(ms / 60000);
  if (min < 1) return '<1m';
  if (min < 60) return min + 'm ago';
  return Math.floor(min/60) + 'h ' + (min%60) + 'm ago';
}
function esc(s) { if (!s) return ''; const d=document.createElement('div'); d.textContent=s; return d.innerHTML; }

loadData();
setInterval(loadData, 10000);
</script>
</body></html>`;
}
