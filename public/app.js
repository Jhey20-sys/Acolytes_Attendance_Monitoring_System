/* Altar Servers — Admin website
 * Talks to server.js. All data is shared between admins/secretaries and stored on the server.
 */
'use strict';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ORDINAL = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth'];
const STATUS = { P: 'Present', A: 'Absent', E: 'Excused' };

/* ---------------- Helpers ---------------- */
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
const todayStr = () => ymd(new Date());
const thisMonth = () => todayStr().slice(0, 7);
const niceDate = s => parse(s).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const longDate = s => parse(s).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
const monthLabel = m => new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const shiftMonth = (m, n) => { const d = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1); return ymd(d).slice(0, 7); };
const fmtTime = t => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}:${pad(m)} ${h >= 12 ? 'PM' : 'AM'}`; };
const fmtWhen = iso => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const massName = i => `${ORDINAL[i] || `#${i + 1}`} Mass`;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const shuffleArr = arr => { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };

/* ---------------- Server API ---------------- */
async function api(method, url, body) {
  const res = await fetch(url, {
    method, credentials: 'same-origin',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.startsWith('/api/auth')) showLogin('Your session ended. Please log in again.');
  if (!res.ok) { const err = new Error(data.error || `Request failed (${res.status})`); err.status = res.status; err.data = data; throw err; }
  return data;
}

/* ---------------- State ---------------- */
let state = null; // { version, servers, settings, schedules, attendance, submissions, notifications, leaders }
let me = null;

const ui = {
  tab: 'dashboard',
  dashMonth: thisMonth(),
  search: '', fParish: '', fRole: '', fStatus: '',
  editing: null,
  schParish: null, schEntry: null,
  attParish: null, attDate: todayStr(),
  logsOpen: false, logParish: null, logFrom: '', logTo: '',
  anRange: 'w12', anParish: '', anTable: false,
  repMonth: thisMonth(), repParish: '', repSort: 'name',
  meetId: null, meetParish: '', meetSearch: '', meetYear: todayStr().slice(0, 4),
  info: null, admins: null, appQr: null,
  shSkip: {}, // { parishId: [massIds left out of the next shuffle] }
};

let saveTimer = null;
let saving = Promise.resolve();
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveTimer = null; saving = saving.then(flush); }, 300);
}
async function flush() {
  const body = { version: state.version, servers: state.servers, settings: state.settings, schedules: state.schedules };
  try {
    const r = await api('PUT', '/api/state', body);
    state.version = r.version;
    // New servers get their QR code on the server — fetch it.
    if (state.servers.some(s => !s.code) && !saveTimer) state = { ...state, ...(await api('GET', '/api/state')) };
  } catch (e) {
    if (e.status === 409 && e.data.state) {
      state = e.data.state;
      toast('The data was changed elsewhere (e.g. a leader scan) — loaded the latest. Please redo your last change.');
      render();
    } else if (e.status !== 401) toast(`Not saved: ${e.message}`);
  }
}
window.addEventListener('beforeunload', e => { if (saveTimer) { flush(); e.preventDefault(); } });

/** Apply a full snapshot returned by the server (attendance/approval calls). */
function applySnapshot(s) { state = s; render(); }

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 3600);
}

/* ---------------- Data helpers ---------------- */
const parishes = () => state.settings.parishes;
const parishById = id => parishes().find(p => p.id === id);
const parishName = id => parishById(id)?.name || '—';
const byId = id => state.servers.find(a => a.id === id);
const nameOf = id => byId(id)?.name || '(removed)';
/** Lists of servers go by rank (Elders, Seniors, Juniors, then no role), and A to Z inside each rank. */
const rankOf = s => { const i = state.settings.roles.indexOf(s?.role); return i < 0 ? state.settings.roles.length : i; };
const byRank = (a, b) => rankOf(a) - rankOf(b) || a.name.localeCompare(b.name);
const sortedServers = list => [...(list || state.servers)].sort(byRank);
/** Server ids in the same order; ids of deleted servers go last. */
const sortedIds = ids => [...ids].sort((a, b) => rankOf(byId(a)) - rankOf(byId(b)) || nameOf(a).localeCompare(nameOf(b)));
/** Split a sorted list into [[rank name, items], …], without empty ranks. */
function rankGroups(items, serverOf = s => s) {
  return [...state.settings.roles, 'No role'].map((name, i) => [name, items.filter(x => rankOf(serverOf(x)) === i)]).filter(g => g[1].length);
}
const rankHead = (name, n) => `<h4 class="rank">${esc(name)} <span>${n}</span></h4>`;
/** <option>s for a server picker, under a heading per rank. */
const serverOptions = (list, label) => rankGroups(sortedServers(list)).map(([name, ss]) =>
  `<optgroup label="${esc(name)}">${ss.map(s => `<option value="${s.id}">${esc(label(s))}</option>`).join('')}</optgroup>`).join('');
const massIndex = (pid, mid) => (parishById(pid)?.masses || []).findIndex(m => m.id === mid);
function massLabel(pid, mid, withDay = true) {
  const p = parishById(pid);
  const i = massIndex(pid, mid);
  if (i < 0) return '(removed Mass)';
  const m = p.masses[i];
  return `${massName(i)}${withDay ? ` · ${DAY_NAMES[m.day]} ${fmtTime(m.time)}` : ''}`;
}
const keyOf = (date, pid, mid) => `${date}#${pid}#${mid}`;
const splitKey = k => { const [date, parish, mass] = k.split('#'); return { date, parish, mass }; };

function scheduleEntries(pid) {
  return [...(state.schedules[pid] || [])].sort((a, b) => a.from.localeCompare(b.from) || a.generatedAt.localeCompare(b.generatedAt));
}
function scheduleOn(pid, date) {
  const list = scheduleEntries(pid).filter(s => s.from <= date);
  return list[list.length - 1] || null;
}
const teamOf = (pid, mid, date) => scheduleOn(pid, date)?.teams?.[mid] || [];

function pendingList() {
  const out = [];
  for (const [key, rec] of Object.entries(state.attendance)) {
    for (const [id, r] of Object.entries(rec)) if (r.pending) out.push({ key, id, r, ...splitKey(key) });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** Present / Absent / Excused counts for a month (YYYY-MM), overall and per server. Pending records are not counted. */
function monthStats(month) {
  const tot = { P: 0, A: 0, E: 0 };
  const per = {};
  for (const [key, rec] of Object.entries(state.attendance)) {
    if (!key.startsWith(month)) continue;
    for (const [id, r] of Object.entries(rec)) {
      if (r.pending || !STATUS[r.s]) continue;
      tot[r.s]++;
      const p = per[id] || (per[id] = { P: 0, A: 0, E: 0 });
      p[r.s]++;
    }
  }
  return { tot, per };
}

/* Excuse rule: every N excuses count as 1 absence (Settings → Rules; 0 = excuses never count). */
const excuseRate = () => { const k = Number(state.settings.excusesPerAbsence); return Number.isFinite(k) ? k : 2; };
const countedAbsences = (a, e) => a + (excuseRate() > 0 ? Math.floor(e / excuseRate()) : 0);
function excuseRuleText() {
  const k = excuseRate();
  return k > 0 ? `${k === 1 ? 'every excuse counts' : `every ${k} excuses count`} as 1 absence` : 'excuses never count as absences';
}

/** The date of the 2nd meeting (e.g. 2nd Sunday) of a month. */
function secondMeeting(month) {
  const d = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1);
  while (d.getDay() !== Number(state.settings.meetingDay || 0)) d.setDate(d.getDate() + 1);
  d.setDate(d.getDate() + 7);
  return ymd(d);
}
function shuffleDue(pid) {
  const second = secondMeeting(thisMonth());
  if (todayStr() <= second) return false;
  return !scheduleEntries(pid).some(s => s.from > second || s.generatedAt.slice(0, 10) >= second);
}

/* ---------------- Team shuffle ---------------- */
/** Split `total` into whole numbers in proportion to `weights`, never above `caps` (largest remainder). */
function apportion(total, weights, caps) {
  const out = weights.map(() => 0);
  let left = total;
  while (left > 0) {
    const open = weights.map((w, i) => i).filter(i => out[i] < caps[i] && weights[i] > 0);
    if (!open.length) break;
    const wsum = open.reduce((a, i) => a + weights[i], 0);
    const exact = open.map(i => Math.min(caps[i] - out[i], (left * weights[i]) / wsum));
    const add = exact.map(Math.floor);
    let rest = Math.min(left, Math.round(exact.reduce((a, b) => a + b, 0))) - add.reduce((a, b) => a + b, 0);
    exact.map((e, k) => [e - add[k], k]).sort((x, y) => y[0] - x[0])
      .forEach(([, k]) => { if (rest > 0 && out[open[k]] + add[k] < caps[open[k]]) { add[k]++; rest--; } });
    const given = add.reduce((a, b) => a + b, 0);
    if (!given) { out[open[0]]++; left--; continue; }
    open.forEach((i, k) => { out[i] += add[k]; });
    left -= given;
  }
  return out;
}

/** How many servers each ticked Mass gets. Masses with a "need" number get it first; the others share the rest. */
function teamSizes(masses, poolSize) {
  const sized = masses.filter(m => m.size > 0), open = masses.filter(m => !(m.size > 0));
  const need = sized.reduce((a, m) => a + m.size, 0);
  if (poolSize >= need) {
    const rest = apportion(poolSize - need, open.map(() => 1), open.map(() => Infinity));
    return Object.fromEntries([...sized.map(m => [m.id, m.size]), ...open.map((m, i) => [m.id, rest[i]])]);
  }
  // Not enough people for every "need": share them out in proportion (blank Masses count as an average-size Mass).
  const avg = sized.length ? need / sized.length : 1;
  const got = apportion(poolSize, masses.map(m => m.size > 0 ? m.size : avg), masses.map(m => m.size > 0 ? m.size : Infinity));
  return Object.fromEntries(masses.map((m, i) => [m.id, got[i]]));
}

/**
 * Shuffle the active servers of one parish into teams, one team per ticked Mass.
 * A Mass with a "servers needed" number gets exactly that many (if there are enough people);
 * Masses without one share the rest evenly. If every Mass is full, the extra servers are left
 * out of this schedule. Elders, Seniors and Juniors are spread evenly over the teams, and
 * people are moved away from the team they had before as much as possible.
 * Returns the number of servers left out, or false if nothing was shuffled.
 */
function shuffleParish(pid, from, only) {
  const p = parishById(pid);
  if (!p.masses.length) { toast(`${p.name} has no Masses. Add them on this page first.`); return false; }
  const mids = p.masses.map(m => m.id).filter(id => !only || only.includes(id));
  if (!mids.length) { toast('Tick at least one Mass to shuffle into.'); return false; }
  const pool = state.servers.filter(s => s.active && s.parish === pid);
  if (!pool.length) { toast(`No active servers in ${p.name} yet.`); return false; }
  const prev = scheduleOn(pid, from);
  const prevTeam = {};
  if (prev) Object.entries(prev.teams).forEach(([mid, ids]) => ids.forEach(id => { prevTeam[id] = mid; }));
  const roles = state.settings.roles;
  const target = teamSizes(mids.map(id => { const m = p.masses.find(x => x.id === id); return { id, size: Number(m.size) || 0 }; }), pool.length);
  const totalCap = mids.reduce((n, id) => n + target[id], 0);

  let best = null;
  for (let attempt = 0; attempt < 60; attempt++) {
    let groups = [...roles.map(r => pool.filter(s => s.role === r)), pool.filter(s => !roles.includes(s.role))].map(g => shuffleArr([...g]));
    if (totalCap < pool.length) { // keep each role's share of the people who fit
      const keep = apportion(totalCap, groups.map(g => g.length), groups.map(g => g.length));
      groups = groups.map((g, i) => g.slice(0, keep[i]));
    }
    const ordered = groups.flat();
    const teams = Object.fromEntries(mids.map(m => [m, []]));
    const order = shuffleArr([...mids]);
    ordered.forEach(s => { // each person joins the Mass that is least full for its size, so every role is spread evenly
      let pick = null;
      for (const mid of order) {
        if (teams[mid].length >= target[mid]) continue;
        if (!pick || (teams[mid].length + 1) / target[mid] < (teams[pick].length + 1) / target[pick]) pick = mid;
      }
      teams[pick].push(s.id);
    });
    const score = Object.entries(teams).reduce((n, [mid, ids]) => n + ids.filter(id => prevTeam[id] === mid).length, 0);
    if (!best || score < best.score) best = { teams, score };
    if (score === 0 || (mids.length === 1 && totalCap >= pool.length)) break;
  }
  const list = (state.schedules[pid] || []).filter(s => s.from !== from);
  p.masses.forEach(m => { best.teams[m.id] = best.teams[m.id] || []; }); // unticked Masses get an empty team
  const entry = { id: uid(), from, generatedAt: new Date().toISOString(), teams: best.teams };
  list.push(entry);
  state.schedules[pid] = list;
  ui.schEntry = entry.id;
  save();
  return pool.length - Object.values(best.teams).flat().length;
}

/* ---------------- Icons ---------------- */
/** One icon from public/icons.svg. Decorative: the button's text or aria-label carries the meaning. */
const icon = name => `<svg class="icon" aria-hidden="true"><use href="/icons.svg#${name}"/></svg>`;

/* ---------------- Login ---------------- */
/* Friendly greeting based on the time of day on this device. */
function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

function showLogin(msg, needsSetup = false) {
  me = null; state = null;
  stopTimers();
  document.body.classList.add('logged-out');
  document.getElementById('userBox').innerHTML = '';
  document.getElementById('view').innerHTML = `
    <form class="card stack login-card${msg ? ' shake' : ''}" data-form="${needsSetup ? 'setup' : 'login'}">
      <div style="text-align:center">
        <img src="logo.png" alt="Altar Servers" width="104" height="104">
        <p class="greet-kicker">Peace be with you</p>
        <h2 style="margin-top:4px">${needsSetup ? 'Welcome' : greeting()}</h2>
        <p class="muted small">${needsSetup ? 'Create the first admin account.' : 'Mass leader? <a href="/app">Open the leader app</a>'}</p>
      </div>
      ${msg ? `<div class="msg-err">${esc(msg)}</div>` : ''}
      <div><label for="u">Username</label><input id="u" name="username" autocomplete="username" autocapitalize="none" required style="width:100%"></div>
      <div><label for="p">Password</label><input id="p" name="password" type="password" autocomplete="${needsSetup ? 'new-password' : 'current-password'}" required style="width:100%"></div>
      ${needsSetup ? '<div><label for="p2">Confirm password</label><input id="p2" name="password2" type="password" autocomplete="new-password" required style="width:100%"></div>' : ''}
      <button class="primary" type="submit">${needsSetup ? 'Create account' : 'Log in'}</button>
    </form>`;
  document.getElementById('u').focus();
}

async function boot() {
  try {
    const st = await api('GET', '/api/auth/status');
    if (st.needsSetup) return showLogin('', true);
    if (!st.user) return showLogin();
    me = st.user;
    state = await api('GET', '/api/state');
    document.body.classList.remove('logged-out');
    document.getElementById('userBox').innerHTML = `<span class="muted small userName">${esc(me)}</span> <button class="sm" data-action="logout">Log out</button>`;
    render();
    startPolling();
  } catch (e) {
    document.getElementById('view').innerHTML = `<div class="card empty">Can't reach the server.<br><br>Make sure it is running (<code>npm start</code>), then <button data-action="reload">try again</button>.</div>`;
  }
}

/* ---------------- Rendering ---------------- */
function render() {
  if (!state) return;
  if (!ui.schParish || !parishById(ui.schParish)) ui.schParish = parishes()[0]?.id || null;
  if (!ui.attParish || !parishById(ui.attParish)) ui.attParish = parishes()[0]?.id || null;
  document.getElementById('ministryName').textContent = state.settings.ministry;
  document.title = `${state.settings.ministry} — Admin`;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === ui.tab));
  const pend = pendingList().length;
  const badge = document.getElementById('pendingBadge');
  badge.hidden = !pend; badge.textContent = pend;
  const views = { dashboard: viewDashboard, analytics: viewAnalytics, roster: viewRoster, schedule: viewSchedule, attendance: viewAttendance, meetings: viewMeetings, approvals: viewApprovals, reports: viewReports, settings: viewSettings };
  const view = document.getElementById('view');
  view.innerHTML = views[ui.tab]();
  if (ui.tab === 'settings') loadSettingsExtras();
}

/* ----- Dashboard ----- */
/* Verse of the day, one per day in turn. World English Bible, Catholic edition (public domain, ebible.org). */
const VERSES = [
  ['Mark 10:45', 'For the Son of Man also came not to be served but to serve, and to give his life as a ransom for many.'],
  ['Psalm 100:2', 'Serve the LORD with gladness. Come before his presence with singing.'],
  ['Joshua 24:15', 'As for me and my house, we will serve the LORD.'],
  ['1 Peter 4:10', 'As each has received a gift, employ it in serving one another, as good managers of the grace of God in its various forms.'],
  ['Matthew 5:16', 'Let your light shine before men, that they may see your good works and glorify your Father who is in heaven.'],
  ['John 12:26', 'If anyone serves me, let him follow me. Where I am, there my servant will also be. If anyone serves me, the Father will honor him.'],
  ['Psalm 84:10', 'For a day in your courts is better than a thousand. I would rather be a doorkeeper in the house of my God, than to dwell in the tents of wickedness.'],
  ['1 Timothy 4:12', 'Let no man despise your youth; but be an example to those who believe, in word, in your way of life, in love, in spirit, in faith, and in purity.'],
  ['Galatians 5:13', 'Through love be servants to one another.'],
  ['Psalm 122:1', 'I was glad when they said to me, “Let’s go to the LORD’s house!”'],
  ['Matthew 18:20', 'For where two or three are gathered together in my name, there I am in the middle of them.'],
  ['1 Corinthians 15:58', 'Therefore, my beloved brothers, be steadfast, immovable, always abounding in the Lord’s work, because you know that your labor is not in vain in the Lord.'],
  ['Isaiah 6:8', 'I heard the Lord’s voice, saying, “Whom shall I send, and who will go for us?” Then I said, “Here I am. Send me!”'],
  ['Philippians 4:13', 'I can do all things through Christ who strengthens me.'],
  ['Psalm 43:4', 'Then I will go to the altar of God, to God, my exceeding joy. I will praise you on the harp, God, my God.'],
  ['John 13:14', 'If I then, the Lord and the Teacher, have washed your feet, you also ought to wash one another’s feet.'],
  ['Luke 16:10', 'He who is faithful in a very little is faithful also in much.'],
  ['Psalm 141:2', 'Let my prayer be set before you like incense; the lifting up of my hands like the evening sacrifice.'],
  ['John 6:35', 'Jesus said to them, “I am the bread of life. Whoever comes to me will not be hungry, and whoever believes in me will never be thirsty.”'],
  ['Romans 12:1', 'Therefore I urge you, brothers, by the mercies of God, to present your bodies a living sacrifice, holy, acceptable to God, which is your spiritual service.'],
  ['Matthew 11:28', 'Come to me, all you who labor and are heavily burdened, and I will give you rest.'],
  ['Psalm 27:4', 'One thing I have asked of the LORD, that I will seek after: that I may dwell in the LORD’s house all the days of my life, to see the LORD’s beauty, and to inquire in his temple.'],
  ['Hebrews 6:10', 'For God is not unrighteous, so as to forget your work and the labor of love which you showed toward his name, in that you served the saints, and still do serve them.'],
  ['1 John 3:18', 'My little children, let’s not love in word only, or with the tongue only, but in deed and truth.'],
  ['John 15:5', 'I am the vine. You are the branches. He who remains in me and I in him bears much fruit, for apart from me you can do nothing.'],
  ['Micah 6:8', 'He has shown you, O man, what is good. What does the LORD require of you, but to act justly, to love mercy, and to walk humbly with your God?'],
  ['1 Samuel 3:10', 'Speak; for your servant hears.'],
  ['Joshua 1:9', 'Haven’t I commanded you? Be strong and courageous. Don’t be afraid. Don’t be dismayed, for the LORD your God is with you wherever you go.'],
  ['Matthew 25:21', 'Well done, good and faithful servant. You have been faithful over a few things, I will set you over many things. Enter into the joy of your lord.'],
  ['Wisdom 3:9', 'Those who trust him will understand truth. The faithful will live with him in love, because grace and mercy are with his chosen ones.'],
  ['Psalm 118:24', 'This is the day that the LORD has made. We will rejoice and be glad in it!'],
];
/** The verse for a date (default: today on this device). Everyone sees the same one that day. */
function verseOf(d = new Date()) {
  return VERSES[Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5) % VERSES.length];
}
function verseCard() {
  const [ref, text] = verseOf();
  return `<figure class="verse no-print">
      <div class="verse-label">${icon('book')} Verse of the day</div>
      <blockquote>${esc(text)}</blockquote>
      <figcaption><b>${esc(ref)}</b> World English Bible</figcaption>
    </figure>`;
}

function viewDashboard() {
  const m = ui.dashMonth;
  const { tot } = monthStats(m);
  const active = state.servers.filter(s => s.active).length;
  const inactive = state.servers.length - active;
  const pend = pendingList();
  const unread = state.notifications.filter(n => !n.read).length;

  const reminders = [];
  parishes().forEach(p => { if (shuffleDue(p.id)) reminders.push(`<b>${esc(p.name)}</b> teams are due for reshuffling (the 2nd meeting of the month has passed).</span><button class="sm" data-action="goto-schedule" data-p="${p.id}">Go to schedule</button>`); });
  parishes().forEach(p => p.masses.forEach((ms, i) => {
    if (!state.leaders.some(l => l.parish === p.id && l.mass === ms.id)) reminders.push(`${esc(p.name)} ${massName(i)} has no leader account yet.</span><button class="sm" data-action="goto" data-tab="settings">Add one</button>`);
  }));
  if (pend.length) reminders.unshift(`<b>${pend.length}</b> attendance record${pend.length === 1 ? '' : 's'} waiting for approval.</span><button class="sm primary" data-action="goto" data-tab="approvals">Review</button>`);

  const months = Array.from({ length: 6 }, (_, i) => shiftMonth(m, i - 5));
  const perParish = parishes().map(p => {
    const ids = new Set(state.servers.filter(s => s.parish === p.id).map(s => s.id));
    const { per } = monthStats(m);
    const t = { P: 0, A: 0, E: 0 };
    Object.entries(per).forEach(([id, c]) => { if (ids.has(id)) { t.P += c.P; t.A += c.A; t.E += c.E; } });
    const act = state.servers.filter(s => s.parish === p.id && s.active).length;
    return { p, act, inact: ids.size - act, ...t };
  });

  return `
    <div class="section-head">
      <div><h2>${greeting()}, ${esc(me)}</h2>
        ${pend.length ? `<div class="muted small">${pend.length} awaiting approval</div>` : ''}</div>
      <div class="row">
        <button data-action="dash-month" data-d="-1" aria-label="Previous month" class="square">${icon('left')}</button>
        <input type="month" value="${m}" data-action="dash-month-set" aria-label="Month">
        <button data-action="dash-month" data-d="1" aria-label="Next month" class="square">${icon('right')}</button>
      </div>
    </div>
    ${verseCard()}
    <div class="stats">
      <div class="stat"><b>${active}</b><span>Active servers</span></div>
      <div class="stat ${inactive ? 'bad' : ''}"><b>${inactive}</b><span>Inactive servers</span></div>
      <div class="stat"><b>${tot.P}</b><span>Present, ${monthLabel(m)}</span></div>
      <div class="stat"><b>${tot.A}</b><span>Absent, ${monthLabel(m)}</span></div>
      <div class="stat"><b>${tot.E}</b><span>Excused, ${monthLabel(m)}</span></div>
      <div class="stat ${pend.length ? 'warn' : ''}"><b>${pend.length}</b><span>Waiting for approval</span></div>
    </div>
    ${reminders.length ? `<div class="card stack" style="margin-top:14px"><h3>To do</h3><ul class="todo">${reminders.map(r => `<li><span>${r}</li>`).join('')}</ul></div>` : ''}
    <div class="grid halves" style="margin-top:14px">
      <div class="card">
        <h3>By parish / chapel · ${monthLabel(m)}</h3>
        <div class="table-wrap"><table>
          <thead><tr><th>Parish</th><th class="num">Active</th><th class="num">Inactive</th><th class="num">Present</th><th class="num">Absent</th><th class="num">Excused</th></tr></thead>
          <tbody>${perParish.map(r => `<tr><td>${esc(r.p.name)}</td><td class="num">${r.act}</td><td class="num">${r.inact}</td><td class="num">${r.P}</td><td class="num">${r.A}</td><td class="num">${r.E}</td></tr>`).join('')}</tbody>
        </table></div>
      </div>
      <div class="card">
        <h3>Every month</h3>
        ${countsChart(months.map(monthPeriod))}
        <div class="table-wrap"><table>
          <thead><tr><th>Month</th><th class="num">Present</th><th class="num">Absent</th><th class="num">Excused</th></tr></thead>
          <tbody>${months.map(mm => { const t = monthStats(mm).tot; return `<tr${mm === m ? ' class="hl"' : ''}><td>${monthLabel(mm)}</td><td class="num">${t.P}</td><td class="num">${t.A}</td><td class="num">${t.E}</td></tr>`; }).join('')}</tbody>
        </table></div>
      </div>
    </div>
    <div class="card" style="margin-top:14px">
      <div class="row spread"><h3>Notifications ${unread ? `<span class="badge">${unread} new</span>` : ''}</h3>
        <div class="row">
          ${unread ? '<button class="sm" data-action="read-all">Mark all as read</button>' : ''}
          ${state.notifications.length > unread ? '<button class="sm" data-action="clear-read">Clear read</button>' : ''}
        </div></div>
      ${state.notifications.length ? `<ul class="list notif">${state.notifications.slice(0, 40).map(n => `<li class="${n.read ? '' : 'unread'}"><span><span class="dot ${esc(n.kind)}"></span>${esc(n.text)}</span><span class="muted small">${fmtWhen(n.at)}</span></li>`).join('')}</ul>`
        : '<p class="muted small">Leader submissions, approvals and status changes will show up here.</p>'}
    </div>`;
}

/* ----- Analytics ----- */
const SERIES = [{ k: 'P', name: 'Present', c: 1 }, { k: 'A', name: 'Absent', c: 2 }, { k: 'E', name: 'Excused', c: 3 }];
const RANGES = { w12: 'Last 12 weeks', m6: 'Last 6 months', m12: 'Last 12 months' };
const shortDate = s => parse(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const pct = v => (v == null ? '–' : `${Math.round(v)}%`);

const monthPeriod = m => ({ from: `${m}-01`, to: `${m}-31`, label: parse(`${m}-01`).toLocaleDateString('en-US', { month: 'short' }), full: monthLabel(m) });

/** The weeks (Sunday to Saturday) or months of a range, oldest first. back = 1 gives the same length just before it. */
function rangePeriods(range, today = todayStr(), back = 0) {
  const n = Number(range.slice(1));
  if (range[0] === 'm') return Array.from({ length: n }, (_, i) => monthPeriod(shiftMonth(today.slice(0, 7), i - n + 1 - back * n)));
  const sunday = addDays(today, -parse(today).getDay());
  return Array.from({ length: n }, (_, i) => {
    const from = addDays(sunday, 7 * (i - n + 1 - back * n)), to = addDays(from, 6);
    return { from, to, label: shortDate(from), full: `${shortDate(from)} – ${shortDate(to)}` };
  });
}

/** Counts between two dates (inclusive), by where the Mass was held. rate = Present out of all records, in %; null if none. */
function periodStats(from, to, parish = '', mass = '') {
  const t = { P: 0, A: 0, E: 0 };
  for (const [key, rec] of Object.entries(state.attendance)) {
    const k = splitKey(key);
    if (k.date < from || k.date > to || (parish && k.parish !== parish) || (mass && k.mass !== mass)) continue;
    for (const r of Object.values(rec)) if (!r.pending && STATUS[r.s]) t[r.s]++;
  }
  const total = t.P + t.A + t.E;
  return { ...t, total, rate: total ? (t.P / total) * 100 : null };
}

/** Round axis steps (0, 5, 10 …) that cover max, always whole numbers. */
function axisTicks(max) {
  const raw = Math.max(max, 1) / 4, mag = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 5, 10].map(x => x * mag).find(x => x >= raw));
  return Array.from({ length: Math.ceil(Math.max(max, 1) / step) + 1 }, (_, i) => i * step);
}

/**
 * Line graph. points: [{ label, full }], series: [{ name, c (color 1-3), values: [number|null] }].
 * null = no records: the line breaks there. Hovering, tapping or tabbing to a point shows its numbers.
 */
function lineChart({ title, points, series, ticks, fmt = String }) {
  const n = points.length, top = ticks[ticks.length - 1];
  const y = v => 100 - (v / top) * 100;
  const x = i => ((i + .5) / n) * 100;
  const every = n > 6 ? 3 : 1;
  const paths = series.map(s => {
    let d = '', pen = false;
    s.values.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(i).toFixed(2)} ${y(v).toFixed(2)}`; pen = true; });
    return `<path class="c${s.c}" d="${d}"/>`;
  }).reverse().join('');
  const ends = series.map(s => ({ name: s.name, v: s.values[n - 1] })).filter(e => e.v != null).sort((a, b) => a.v - b.v);
  const apart = ends.every((e, i) => !i || y(ends[i - 1].v) - y(e.v) >= 11);
  const cols = points.map((p, i) => {
    const dots = series.map(s => {
      const v = s.values[i];
      if (v == null) return '';
      const alone = s.values[i - 1] == null && s.values[i + 1] == null;
      return `<i class="dot-pt c${s.c}${alone || i === n - 1 ? ' on' : ''}" style="top:${y(v).toFixed(2)}%"></i>`;
    }).reverse().join('');
    const say = series.map(s => `${s.name} ${s.values[i] == null ? 'no records' : fmt(s.values[i])}`).join(', ');
    return `<div class="pt${i >= n / 2 ? ' flip' : ''}" tabindex="0" role="img" aria-label="${esc(`${p.full}: ${say}`)}">${dots}
      <div class="tip"><span>${esc(p.full)}</span>${series.every(s => s.values[i] == null) ? '<div><b>No records</b></div>' : series.map(s => `<div><i class="key c${s.c}"></i><b>${s.values[i] == null ? 'No records' : fmt(s.values[i])}</b> ${esc(s.name)}</div>`).join('')}</div></div>`;
  }).join('');
  return `<figure class="chart" role="group" aria-label="${esc(title)}">
    ${series.length > 1 ? `<figcaption class="legend">${series.map(s => `<span><i class="key c${s.c}"></i>${esc(s.name)}</span>`).join('')}</figcaption>` : ''}
    <div class="plot${apart && ends.length ? (series.length > 1 ? ' has-ends' : ' has-end') : ''}">
      ${ticks.map(t => `<div class="gl" style="top:${y(t)}%"><span>${fmt(t)}</span></div>`).join('')}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${paths}</svg>
      <div class="pts">${cols}</div>
      ${apart ? ends.map(e => `<span class="end" style="top:${y(e.v).toFixed(2)}%">${series.length > 1 ? esc(e.name) : fmt(e.v)}</span>`).join('') : ''}
      <div class="xs" aria-hidden="true">${points.map((p, i) => `<span>${(n - 1 - i) % every ? '' : esc(p.label)}</span>`).join('')}</div>
    </div>
  </figure>`;
}

const NO_RECORDS = '<p class="muted small">No attendance records in this period yet. The graph fills in as leaders submit their Mass reports.</p>';

function countsChart(periods, parish = '') {
  const st = periods.map(p => periodStats(p.from, p.to, parish));
  if (!st.some(s => s.total)) return NO_RECORDS;
  return lineChart({
    title: 'Present, Absent and Excused over time', points: periods,
    series: SERIES.map(s => ({ ...s, values: st.map(t => (t.total ? t[s.k] : null)) })),
    ticks: axisTicks(Math.max(...st.flatMap(t => [t.P, t.A, t.E]))),
  });
}

function rateChart(periods, parish = '') {
  const st = periods.map(p => periodStats(p.from, p.to, parish));
  if (!st.some(s => s.total)) return NO_RECORDS;
  return lineChart({ title: 'Attendance rate over time', points: periods, series: [{ name: 'Attendance rate', c: 1, values: st.map(t => t.rate) }], ticks: [0, 25, 50, 75, 100], fmt: pct });
}

function rateBars(rows) {
  return `<ul class="bars">${rows.map(r => `<li>
    <div class="bar-label"><span>${esc(r.name)}</span><span class="muted small">${r.total ? `${r.P} present of ${r.total}` : 'No records'}</span></div>
    <div class="bar-line">${r.total ? `<i style="width:${r.rate.toFixed(1)}%"></i><b>${pct(r.rate)}</b>` : ''}</div></li>`).join('')}</ul>`;
}

function viewAnalytics() {
  if (ui.anParish && !parishById(ui.anParish)) ui.anParish = '';
  const periods = rangePeriods(ui.anRange), prev = rangePeriods(ui.anRange, todayStr(), 1);
  const from = periods[0].from, to = periods[periods.length - 1].to, pid = ui.anParish;
  const now = periodStats(from, to, pid), before = periodStats(prev[0].from, prev[prev.length - 1].to, pid);
  const diff = now.total && before.total ? Math.round(now.rate) - Math.round(before.rate) : null;
  const span = RANGES[ui.anRange].replace('Last ', '');
  const unit = ui.anRange[0] === 'w' ? 'week' : 'month';
  const p = pid && parishById(pid);
  const bars = p ? p.masses.map((m, i) => ({ name: `${massName(i)}, ${DAY_NAMES[m.day]} ${fmtTime(m.time)}`, ...periodStats(from, to, pid, m.id) }))
    : parishes().map(q => ({ name: q.name, ...periodStats(from, to, q.id) }));
  return `
    <div class="section-head">
      <div><h2>Analytics</h2><div class="muted small">Attendance rate is the share of records marked Present. Pending and archived records are not counted.</div></div>
      <div class="row">
        <select data-action="an-range" aria-label="Period">${Object.entries(RANGES).map(([k, v]) => `<option value="${k}" ${k === ui.anRange ? 'selected' : ''}>${v}</option>`).join('')}</select>
        <select data-action="an-parish" aria-label="Parish filter">${parishOptions(pid, 'All parishes')}</select>
      </div>
    </div>
    <div class="stats four">
      <div class="stat"><b>${pct(now.rate)}</b><span>Attendance rate${diff == null ? '' : diff ? `, ${diff > 0 ? 'up' : 'down'} ${Math.abs(diff)} point${Math.abs(diff) === 1 ? '' : 's'} from the ${span} before` : `, same as the ${span} before`}</span></div>
      <div class="stat"><b>${now.P}</b><span>Present</span></div>
      <div class="stat"><b>${now.A}</b><span>Absent</span></div>
      <div class="stat"><b>${now.E}</b><span>Excused</span></div>
    </div>
    <div class="card" style="margin-top:14px"><h3>Attendance rate by ${unit}</h3>${rateChart(periods, pid)}</div>
    <div class="grid halves" style="margin-top:14px">
      <div class="card"><h3>Present, Absent and Excused by ${unit}</h3>${countsChart(periods, pid)}</div>
      <div class="card"><h3>Attendance rate by ${p ? `Mass, ${esc(p.name)}` : 'parish / chapel'}</h3>${bars.length ? rateBars(bars) : '<p class="muted small">This parish has no Masses yet.</p>'}</div>
    </div>
    <details class="card" id="anTable" style="margin-top:14px" ${ui.anTable ? 'open' : ''}><summary>Show the numbers as a table</summary>
      <div class="table-wrap"><table>
        <thead><tr><th>${unit === 'week' ? 'Week' : 'Month'}</th><th class="num">Rate</th><th class="num">Present</th><th class="num">Absent</th><th class="num">Excused</th></tr></thead>
        <tbody>${[...periods].reverse().map(q => { const t = periodStats(q.from, q.to, pid); return `<tr><td>${esc(q.full)}</td><td class="num">${pct(t.rate)}</td><td class="num">${t.P}</td><td class="num">${t.A}</td><td class="num">${t.E}</td></tr>`; }).join('')}</tbody>
      </table></div></details>`;
}
document.addEventListener('toggle', e => { if (e.target.id === 'anTable') ui.anTable = e.target.open; }, true);

/* ----- Roster ----- */
const parishOptions = (sel, blank) => `${blank ? `<option value="">${blank}</option>` : ''}${parishes().map(p => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}`;
const roleOptions = (sel, blank) => `${blank ? `<option value="">${blank}</option>` : ''}${state.settings.roles.map(r => `<option ${r === sel ? 'selected' : ''}>${esc(r)}</option>`).join('')}`;

function rosterFiltered() {
  const q = ui.search.trim().toLowerCase();
  return sortedServers().filter(s => (!q || s.name.toLowerCase().includes(q))
    && (!ui.fParish || s.parish === ui.fParish) && (!ui.fRole || s.role === ui.fRole)
    && (!ui.fStatus || (ui.fStatus === 'active') === s.active));
}

function viewRoster() {
  const list = rosterFiltered();
  const active = state.servers.filter(s => s.active).length;
  return `
    <div class="section-head">
      <div><h2>Roster</h2><div class="muted small">${state.servers.length} servers · ${active} active · ${state.servers.length - active} inactive.
        Status changes automatically: ${state.settings.inactiveAfter} absences in a row makes a server inactive (${esc(excuseRuleText())}); being scanned again makes them active.</div></div>
      <div class="row">
        <button data-action="print-qr" ${list.length ? '' : 'disabled'}>${icon('print')} Print QR cards (${list.length})</button>
        <button data-action="export-roster">${icon('download')} Export CSV</button>
      </div>
    </div>
    <div class="grid roster-grid">
      <div class="stack">
        <form class="card stack" data-form="add">
          <h3>Add server</h3>
          <div><label for="nName">Complete name</label><input id="nName" name="name" required style="width:100%" placeholder="e.g. Juan A. Dela Cruz"></div>
          <div class="row">
            <div style="flex:1"><label for="nParish">Parish / chapel</label><select id="nParish" name="parish" required style="width:100%">${parishOptions(ui.fParish || '', '— Select —')}</select></div>
            <div style="flex:1"><label for="nRole">Role</label><select id="nRole" name="role" required style="width:100%">${roleOptions('', '— Select —')}</select></div>
          </div>
          <div><label for="nContact">Contact (optional)</label><input id="nContact" name="contact" style="width:100%"></div>
          <p class="muted small">Status is set to <b>Active</b> automatically. A personal QR card is created for printing.</p>
          <button class="primary" type="submit">Add server</button>
        </form>
        <div class="card stack">
          <h3>Import from CSV</h3>
          <p class="muted small">Columns: <b>Name</b> (or First Name / Last Name), <b>Parish</b> (or Chapel), <b>Role</b>, optional <b>Mass</b> and <b>Contact</b>.</p>
          <p class="muted small"><b>Mass</b> puts the server on that Mass's team in their chapel's schedule, starting today. Write it as <i>1st Mass</i>, <i>2</i>, <i>8:00 AM</i> or <i>Sunday 4:00 PM</i>. Names already in the roster are matched, not duplicated. New chapels and Masses are created automatically.</p>
          <div class="row">
            <label class="btn" style="margin:0; cursor:pointer">Choose CSV<input type="file" accept=".csv,text/csv,.txt" data-action="import-csv" hidden></label>
            <button class="sm" data-action="csv-template">${icon('download')} Template</button>
          </div>
        </div>
      </div>
      <div class="card">
        <div class="row" style="margin-bottom:8px">
          <input type="search" placeholder="Search name…" value="${esc(ui.search)}" data-action="search" style="flex:2; min-width:140px" aria-label="Search">
          <select data-action="f-parish" aria-label="Parish filter">${parishOptions(ui.fParish, 'All parishes')}</select>
          <select data-action="f-role" aria-label="Role filter">${roleOptions(ui.fRole, 'All roles')}</select>
          <select data-action="f-status" aria-label="Status filter">
            <option value="">Active &amp; inactive</option>
            <option value="active" ${ui.fStatus === 'active' ? 'selected' : ''}>Active only</option>
            <option value="inactive" ${ui.fStatus === 'inactive' ? 'selected' : ''}>Inactive only</option>
          </select>
        </div>
        ${list.length ? rankGroups(list).map(([name, ss]) => `${rankHead(name, ss.length)}<ul class="list">${ss.map(serverRow).join('')}</ul>`).join('') : `<div class="empty">${state.servers.length ? 'No matches.' : 'No servers yet. Add them on the left.'}</div>`}
      </div>
    </div>`;
}

function serverRow(s) {
  if (ui.editing === s.id) {
    return `<li><form class="row" data-form="edit" data-id="${s.id}" style="width:100%">
      <input name="name" value="${esc(s.name)}" required style="flex:2; min-width:160px" aria-label="Name">
      <select name="parish" aria-label="Parish">${parishOptions(s.parish)}</select>
      <select name="role" aria-label="Role">${roleOptions(s.role)}</select>
      <input name="contact" value="${esc(s.contact || '')}" placeholder="Contact" style="flex:1; min-width:110px" aria-label="Contact">
      <button class="primary sm" type="submit">Save</button>
      <button class="sm" type="button" data-action="cancel-edit">Cancel</button>
    </form></li>`;
  }
  return `<li class="${s.active ? '' : 'inactive'}">
    <div><div class="name">${esc(s.name)}</div>
      <div class="muted small">${esc(parishName(s.parish))} · <span class="pill ${s.active ? 'P' : 'A'}">${s.active ? 'Active' : 'Inactive'}</span>${!s.active && s.inactiveReason ? ` <span class="small">${esc(s.inactiveReason)}</span>` : ''}</div></div>
    <div class="row">
      <button class="sm" data-action="print-qr-one" data-id="${s.id}" title="Print this server's QR card">QR</button>
      <button class="sm" data-action="toggle-active" data-id="${s.id}">${s.active ? 'Set inactive' : 'Set active'}</button>
      <button class="sm" data-action="edit" data-id="${s.id}">Edit</button>
      <button class="sm danger" data-action="delete" data-id="${s.id}">Delete</button>
    </div>
  </li>`;
}

/* ----- Schedule (teams per Mass, shuffled per parish) ----- */
function viewSchedule() {
  const pid = ui.schParish;
  const p = parishById(pid);
  if (!p) return '<div class="card empty">Add a parish / chapel in Settings first.</div>';
  const entries = scheduleEntries(pid);
  let entry = entries.find(e => e.id === ui.schEntry) || scheduleOn(pid, todayStr()) || entries[entries.length - 1] || null;
  if (entry) ui.schEntry = entry.id;
  const second = secondMeeting(thisMonth());
  const suggested = todayStr() > second ? addDays(todayStr(), 1) : addDays(second, 1);
  const due = shuffleDue(pid);
  const skip = (ui.shSkip[pid] || []).filter(id => p.masses.some(m => m.id === id));

  let body;
  if (!entry) {
    body = `<div class="card empty">No teams for ${esc(p.name)} yet. Press <b>Shuffle ${esc(p.name)}</b> to make them.</div>`;
  } else {
    const assigned = new Set(Object.values(entry.teams).flat());
    const unassigned = sortedServers(state.servers.filter(s => s.active && s.parish === pid && !assigned.has(s.id)));
    body = `<div class="grid">${p.masses.map((m, i) => {
      const ids = sortedIds(entry.teams[m.id] || []);
      const leaders = state.leaders.filter(l => l.parish === pid && l.mass === m.id).map(l => l.username);
      const addOpts = serverOptions(state.servers.filter(s => s.active && !ids.includes(s.id)), s => `${s.name}${s.parish !== pid ? ` (${parishName(s.parish)})` : ''}`);
      return `<div class="card">
        <div class="mass-title"><span>${massName(i)}</span><span class="time">${DAY_NAMES[m.day]} ${fmtTime(m.time)}</span></div>
        <div class="muted small">Leader account: ${leaders.length ? leaders.map(esc).join(', ') : '<span style="color:var(--warn)">none</span>'} · ${ids.length}${m.size ? ` of ${m.size}` : ''} server${(m.size || ids.length) === 1 ? '' : 's'}${m.size && ids.length < m.size ? ' <span style="color:var(--warn)">(short)</span>' : ''}</div>
        ${rankGroups(ids, byId).map(([name, group]) => `${rankHead(name, group.length)}<ul class="team">
          ${group.map(id => { const s = byId(id); return `<li class="${s && !s.active ? 'off' : ''}"><span class="who">${esc(nameOf(id))}</span>
            <span class="move-pick" title="Move to another Mass">${icon('move')}<select data-action="move" data-entry="${entry.id}" data-from="${m.id}" data-id="${id}" aria-label="Move ${esc(nameOf(id))} to another Mass">
              <option value="">Move to…</option>${p.masses.filter(x => x.id !== m.id).map(x => `<option value="${x.id}">${massName(p.masses.indexOf(x))}</option>`).join('')}</select></span>
            <button title="Remove" aria-label="Remove ${esc(nameOf(id))}" data-action="unassign" data-entry="${entry.id}" data-mass="${m.id}" data-id="${id}">${icon('close')}</button></li>`; }).join('')}
        </ul>`).join('')}
        <div class="team-foot">
          ${addOpts ? `<select data-action="assign" data-entry="${entry.id}" data-mass="${m.id}" aria-label="Add server"><option value="">Add a server…</option>${addOpts}</select>` : ''}
          ${ids.length ? `<button class="sm ghost danger" data-action="del-team" data-mass="${m.id}" data-name="${esc(massName(i))}">Delete team</button>` : ''}
        </div>
      </div>`;
    }).join('')}</div>
    ${unassigned.length ? `<div class="card" style="margin-top:12px"><h3>Not in a team yet (${unassigned.length})</h3><p class="muted small">Added after the last shuffle. Use “Add a server” on a Mass above, or shuffle again.</p>
      ${rankGroups(unassigned).map(([name, ss]) => `${rankHead(name, ss.length)}<div class="load-list">${ss.map(s => `<span>${esc(s.name)}</span>`).join('')}</div>`).join('')}</div>` : ''}`;
  }

  return `
    <div class="print-only"><h2>${esc(state.settings.ministry)} — ${esc(p.name)} Altar Server Schedule</h2>${entry ? `<p>Effective ${longDate(entry.from)}</p>` : ''}</div>
    <div class="section-head no-print">
      <div><h2>Schedule</h2><div class="muted small">Each Mass has a team. Shuffle each parish after the 2nd meeting of the month (this month: ${niceDate(second)}).</div></div>
      <div class="pills">${parishes().map(x => `<button class="${x.id === pid ? 'on' : ''}" data-action="sch-parish" data-p="${x.id}">${esc(x.name)}${shuffleDue(x.id) ? ' (due)' : ''}</button>`).join('')}</div>
    </div>
    ${due ? `<div class="msg-warn no-print">${esc(p.name)} is due for a reshuffle — the 2nd meeting of the month (${niceDate(second)}) has passed.</div>` : ''}
    <div class="card stack no-print" style="margin-bottom:14px">
      <div><h3 style="margin:0">${esc(p.name)} Masses</h3>
        <div class="muted small">Add the Masses you need. Shuffling only puts servers into the <b>ticked</b> Masses; unticked ones get no team. Set <b>need</b> to the number of servers a Mass needs; leave it blank to share the rest evenly.</div></div>
      <div class="row">${p.masses.map((m, i) => `<span class="chip">
        <input type="checkbox" data-action="sh-include" data-p="${p.id}" data-m="${m.id}" ${skip.includes(m.id) ? '' : 'checked'} aria-label="Include ${massName(i)} in the shuffle">
        <b class="small">${massName(i)}</b>
        <select data-action="mass-day" data-p="${p.id}" data-m="${m.id}" aria-label="Day">${DAY_NAMES.map((d, di) => `<option value="${di}" ${di === m.day ? 'selected' : ''}>${d.slice(0, 3)}</option>`).join('')}</select>
        <input type="time" value="${m.time}" data-action="mass-time" data-p="${p.id}" data-m="${m.id}" aria-label="Time">
        <span class="need"><span class="small muted">need</span> <input type="number" min="0" max="50" value="${m.size || ''}" placeholder="any" data-action="mass-size" data-p="${p.id}" data-m="${m.id}" aria-label="Servers needed for ${massName(i)}" title="Servers needed (blank = share the rest evenly)" style="width:64px"></span>
        <button title="Remove this Mass" data-action="del-mass" data-p="${p.id}" data-m="${m.id}" aria-label="Remove this Mass">${icon('close')}</button></span>`).join('') || '<span class="muted small">No Masses yet.</span>'}
        <button class="sm" data-action="add-mass" data-p="${p.id}" ${p.masses.length >= 8 ? 'disabled' : ''}>+ Add Mass</button></div>
    </div>
    <div class="card row no-print" style="margin-bottom:14px; align-items:flex-end">
      <div><label for="shFrom">New teams start on</label><input id="shFrom" type="date" value="${suggested}"></div>
      <button class="primary" data-action="shuffle">${icon('shuffle')} Shuffle ${esc(p.name)}</button>
      ${entries.length ? `<div><label for="shEntry">Showing teams</label><select id="shEntry" data-action="sch-entry">${entries.map(e => `<option value="${e.id}" ${entry && e.id === entry.id ? 'selected' : ''}>from ${niceDate(e.from)}${scheduleOn(pid, todayStr())?.id === e.id ? ' (current)' : ''}</option>`).join('')}</select></div>` : ''}
    </div>
    ${entry ? `<div class="row no-print" style="margin-bottom:14px">
      <span class="muted small">Effective ${niceDate(entry.from)} · shuffled ${fmtWhen(entry.generatedAt)}</span>
      <button data-action="sch-image">Save image for Messenger</button>
      <button data-action="copy-schedule">Copy as text</button>
      <button data-action="print">${icon('print')} Print</button>
      <button data-action="print-team-qr">${icon('print')} Print team QR cards</button>
      <button class="danger" data-action="del-entry">Delete all teams</button>
    </div>` : ''}
    ${body}`;
}

function currentEntry() {
  return scheduleEntries(ui.schParish).find(e => e.id === ui.schEntry) || null;
}

function scheduleText(pid, entry) {
  const p = parishById(pid);
  let out = `✝ ${state.settings.ministry}\n${p.name.toUpperCase()} — ALTAR SERVER SCHEDULE\nEffective ${longDate(entry.from)}\n`;
  p.masses.forEach((m, i) => {
    const ids = sortedIds(entry.teams[m.id] || []);
    out += `\n${massName(i).toUpperCase()} · ${DAY_NAMES[m.day]} ${fmtTime(m.time)}\n`;
    out += ids.length ? rankGroups(ids, byId).map(([name, group]) => `${name}\n${group.map(id => `  • ${nameOf(id)}`).join('\n')}`).join('\n') : '  —';
    out += '\n';
  });
  out += '\nPlease bring your QR card. God bless your service! 🙏';
  return out;
}

/** Draw the schedule as a PNG image, ready to post in Messenger. */
async function scheduleImage(pid, entry) {
  const p = parishById(pid);
  const W = 1080, padX = 64, colW = (W - padX * 2 - 32) / 2, lineH = 46;
  const blocks = p.masses.map((m, i) => ({ title: `${massName(i)} · ${DAY_NAMES[m.day]} ${fmtTime(m.time)}`, groups: rankGroups(sortedIds(entry.teams[m.id] || []), byId) }));
  // each rank takes one line for its heading, then two names per line
  const blockH = b => 74 + Math.max(1, b.groups.reduce((n, [, ids]) => n + 1 + Math.ceil(ids.length / 2), 0)) * lineH + 24;
  const H = 300 + blocks.reduce((t, b) => t + blockH(b) + 24, 0) + 90;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const font = (w, s) => `${w} ${s}px "Hanken Grotesk", system-ui, "Segoe UI", Roboto, sans-serif`;
  const title = (w, s) => `${w} ${s}px "Hanken Grotesk", system-ui, "Segoe UI", Roboto, sans-serif`;
  try { await Promise.all([document.fonts.load(title(700, 56)), document.fonts.load(font(500, 30))]); } catch (e) { /* fall back to system fonts */ }
  g.fillStyle = '#f5f7fc'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#1b2c78'; g.fillRect(0, 0, W, 240);
  g.fillStyle = '#fbe162'; g.fillRect(0, 234, W, 6);
  g.fillStyle = '#fff'; g.beginPath(); g.roundRect ? g.roundRect(padX - 8, 44, 152, 152, 16) : g.rect(padX - 8, 44, 152, 152); g.fill(); // white tile so the crest's blue frame shows
  const logo = new Image();
  await new Promise(r => { logo.onload = r; logo.onerror = r; logo.src = 'logo.png'; });
  try { g.drawImage(logo, padX, 52, 136, 136); } catch (e) { /* no logo */ }
  g.fillStyle = '#fbe162'; g.font = title(700, 30); g.fillText(state.settings.ministry.toUpperCase(), padX + 164, 92);
  g.fillStyle = '#fff'; g.font = title(700, 56); g.fillText(`${p.name} Schedule`, padX + 164, 154);
  g.font = font(400, 30); g.fillText(`Effective ${longDate(entry.from)}`, padX + 164, 200);
  let y = 280;
  for (const b of blocks) {
    const h = blockH(b);
    g.fillStyle = '#ffffff'; g.strokeStyle = '#dce2f0'; g.lineWidth = 2;
    g.beginPath(); g.roundRect ? g.roundRect(padX - 16, y, W - padX * 2 + 32, h, 6) : g.rect(padX - 16, y, W - padX * 2 + 32, h); g.fill(); g.stroke();
    g.fillStyle = '#b5141b'; g.font = title(700, 32); g.fillText(b.title, padX + 12, y + 52);
    g.font = font(500, 30);
    if (!b.groups.length) { g.fillStyle = '#5a6382'; g.fillText('—', padX + 12, y + 74 + 30); }
    let line = 0;
    for (const [rank, ids] of b.groups) {
      g.fillStyle = '#1d4fa8'; g.font = title(700, 24); g.fillText(rank, padX + 12, y + 74 + line * lineH + 32);
      line++;
      g.fillStyle = '#161c33'; g.font = font(500, 30);
      ids.forEach((id, i) => {
        const full = nameOf(id);
        let name = full; while (g.measureText(name).width > colW - 30 && name.length > 4) name = name.slice(0, -2);
        if (name !== full) name += '…';
        g.fillText(name, padX + 12 + (i % 2) * (colW + 32), y + 74 + (line + Math.floor(i / 2)) * lineH + 30);
      });
      line += Math.ceil(ids.length / 2);
    }
    y += h + 24;
  }
  g.fillStyle = '#5a6382'; g.font = font(400, 26);
  g.fillText('Please bring your QR card. God bless your service!', padX, H - 44);
  return new Promise(r => c.toBlob(r, 'image/png'));
}

/* ----- Attendance ----- */
function viewAttendance() {
  const pid = ui.attParish;
  const p = parishById(pid);
  if (!p) return '<div class="card empty">Add a parish / chapel in Settings first.</div>';
  const date = ui.attDate;
  const dow = parse(date).getDay();
  const masses = p.masses.map((m, i) => ({ ...m, i })).filter(m => m.day === dow);
  const days = [...new Set(p.masses.map(m => DAY_NAMES[m.day]))];

  return `
    <div class="section-head">
      <div><h2>Attendance</h2><div class="muted small">${longDate(date)} · leader scans and submissions appear here automatically. You can change any mark.</div></div>
      <div class="row">
        <select data-action="att-parish" aria-label="Parish">${parishOptions(pid)}</select>
        <button data-action="att-day" data-d="-7" aria-label="Previous week" class="square">${icon('left2')}</button>
        <button data-action="att-day" data-d="-1" aria-label="Previous day" class="square">${icon('left')}</button>
        <input type="date" value="${date}" data-action="att-date" aria-label="Date">
        <button data-action="att-day" data-d="1" aria-label="Next day" class="square">${icon('right')}</button>
        <button data-action="att-day" data-d="7" aria-label="Next week" class="square">${icon('right2')}</button>
        <button data-action="logs-toggle" aria-expanded="${ui.logsOpen}">Archive / remove logs</button>
      </div>
    </div>
    ${ui.logsOpen ? logsPanel() : ''}
    ${masses.length ? `<div class="grid">${masses.map(m => attendanceCard(p, m, date)).join('')}</div>`
      : `<div class="card empty">${esc(p.name)} has no Mass on ${DAY_NAMES[dow]}. Masses are on: ${days.join(', ') || 'none — add them in Settings'}.</div>`}`;
}

/* ----- Attendance logs: archive / remove ----- */
/** Mass log keys (date#parish#mass) matching the panel's filter, in the active logs or in the archive. */
function logKeys(where) {
  const keys = where === 'archive' ? Object.keys(state.archiveIndex || {})
    : [...new Set([...Object.keys(state.attendance), ...Object.keys(state.submissions)])];
  return keys.filter(k => {
    const m = splitKey(k);
    return (!ui.logParish || m.parish === ui.logParish) && (!ui.logFrom || m.date >= ui.logFrom) && (!ui.logTo || m.date <= ui.logTo);
  }).sort();
}
function logFilterLabel() {
  const where = ui.logParish ? parishName(ui.logParish) : 'all parishes';
  if (ui.logFrom && ui.logFrom === ui.logTo) return `${where} on ${niceDate(ui.logFrom)}`;
  if (ui.logFrom || ui.logTo) return `${where}, ${ui.logFrom ? niceDate(ui.logFrom) : 'the first log'} to ${ui.logTo ? niceDate(ui.logTo) : 'the latest log'}`;
  return `${where}, all dates`;
}
function logsPanel() {
  const active = logKeys('active');
  const marks = active.reduce((n, k) => n + Object.keys(state.attendance[k] || {}).length, 0);
  const pending = active.reduce((n, k) => n + Object.values(state.attendance[k] || {}).filter(r => r.pending).length, 0);
  const archived = logKeys('archive');
  const archivedMarks = archived.reduce((n, k) => n + (state.archiveIndex[k] || 0), 0);
  const totalArchived = Object.keys(state.archiveIndex || {}).length;
  return `<div class="card stack" style="margin-bottom:16px">
    <div class="row" style="justify-content:space-between"><h3 style="margin:0">Archive or remove attendance logs</h3>
      <button class="sm" data-action="logs-toggle">Close</button></div>
    <p class="muted small">A log is one Mass on one date: its marks (Present / Absent / Excused) and the leader's submitted report.
      <b>Archive</b> moves logs out of Attendance, the Dashboard and Monthly Reports, but keeps them so you can download or restore them later.
      <b>Delete permanently</b> erases them.</p>
    <div class="row">
      <div><label for="logParish">Parish / chapel</label><select id="logParish" data-action="log-parish">${parishOptions(ui.logParish || '', 'All parishes')}</select></div>
      <div><label for="logFrom">From</label><input id="logFrom" type="date" value="${ui.logFrom}" data-action="log-from"></div>
      <div><label for="logTo">To</label><input id="logTo" type="date" value="${ui.logTo}" data-action="log-to"></div>
      <div style="align-self:flex-end" class="row">
        <button class="sm" data-action="log-day">This day (${niceDate(ui.attDate)})</button>
        <button class="sm" data-action="log-clear">All dates</button>
      </div>
    </div>
    <div class="muted small">Selected: <b>${esc(logFilterLabel())}</b> · ${active.length} Mass log(s), ${marks} mark(s)${pending ? ` · <span style="color:var(--warn)">${pending} waiting for approval</span>` : ''}</div>
    <div class="row">
      <button class="primary" data-action="logs-run" data-op="archive" ${active.length ? '' : 'disabled'}>Archive ${active.length} log(s)</button>
      <button class="danger" data-action="logs-run" data-op="delete" ${active.length ? '' : 'disabled'}>Delete permanently</button>
    </div>
    <hr style="border:none;border-top:1px solid var(--border);margin-bottom:0">
    <h4 style="margin:0">Archived logs</h4>
    ${totalArchived ? `<div class="muted small">${totalArchived} archived Mass log(s) in total · ${archived.length} match the selection above (${archivedMarks} mark(s)).</div>
      <div class="row">
        <button class="sm" data-action="logs-download">${icon('download')} Download archive (CSV)</button>
        <button class="sm" data-action="logs-run" data-op="restore" ${archived.length ? '' : 'disabled'}>Restore ${archived.length} selected</button>
        <button class="sm danger" data-action="logs-run" data-op="purge" ${archived.length ? '' : 'disabled'}>Delete ${archived.length} selected from archive</button>
      </div>` : '<div class="muted small">Nothing archived yet.</div>'}
  </div>`;
}

/** Turn archived logs into CSV rows. */
function archiveCsv(arch) {
  const keys = [...new Set([...Object.keys(arch.attendance), ...Object.keys(arch.submissions)])].sort();
  const rows = [['Date', 'Parish / Chapel', 'Mass', 'Name', 'Role', 'Mark', 'Pending approval', 'Reason', 'Recorded by', 'Report submitted by', 'Archived at']];
  for (const k of keys) {
    const { date, parish, mass } = splitKey(k);
    const sub = arch.submissions[k];
    const recs = Object.entries(arch.attendance[k] || {});
    const base = [date, parishName(parish), massLabel(parish, mass)];
    const tail = [sub ? `${sub.by} (${fmtWhen(sub.at)})` : '', arch.archivedAt[k] ? fmtWhen(arch.archivedAt[k]) : ''];
    if (!recs.length) rows.push([...base, '', '', '', '', '', '', ...tail]);
    for (const [id, r] of recs) rows.push([...base, nameOf(id), byId(id)?.role || '', STATUS[r.s] || r.s, r.pending ? 'Yes' : '', r.reason || '', r.by || '', ...tail]);
  }
  return toCsv(rows);
}

function attendanceCard(p, m, date) {
  const key = keyOf(date, p.id, m.id);
  const rec = state.attendance[key] || {};
  const team = teamOf(p.id, m.id, date);
  const ids = sortedIds(new Set([...team, ...Object.keys(rec)]));
  const sub = state.submissions[key];
  const others = serverOptions(state.servers.filter(s => !ids.includes(s.id)), s => `${s.name} (${parishName(s.parish)})`);
  return `<div class="card">
    <div class="mass-title"><span>${massName(m.i)}</span><span class="time">${fmtTime(m.time)}</span></div>
    <div class="muted small">${sub ? `Submitted by ${esc(sub.by)} · ${fmtWhen(sub.at)}` : 'Not submitted by the leader yet'}</div>
    <div style="margin-top:12px">
      ${ids.length ? rankGroups(ids, byId).map(([name, group]) => rankHead(name, group.length) + group.map(id => attRow(key, id, rec[id], !team.includes(id))).join('')).join('') : '<p class="muted small">No team for this date. Shuffle in Schedule.</p>'}
    </div>
    <div class="row" style="margin-top:10px">
      ${team.length ? `<button class="sm" data-action="rest-absent" data-key="${key}" data-ids="${team.join(',')}">Mark rest absent</button>` : ''}
      ${others ? `<select class="sm" data-action="add-other" data-key="${key}" aria-label="Add another server"><option value="">+ Another server served</option>${others}</select>` : ''}
    </div>
  </div>`;
}

function attRow(key, id, r, notOnTeam) {
  const tags = [];
  if (notOnTeam) tags.push('<span class="tag">not on team</span>');
  if (r?.pending) tags.push('<span class="tag warn">pending approval</span>');
  if (r?.via === 'qr') tags.push(`<span class="tag qr" title="Scanned by ${esc(r.by)}">QR ${new Date(r.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>`);
  if (r?.s === 'E') tags.push(`<span class="tag">${r.excuseType === 'before' ? 'excused in advance' : 'excused on the day'}</span>`);
  return `<div class="att-row">
    <span class="att-name">${esc(nameOf(id))} ${tags.join('')}
      ${r?.reason ? `<div class="muted small">“${esc(r.reason)}”${r.by ? ` — ${esc(r.by)}` : ''}</div>` : ''}</span>
    ${r?.pending ? `<span class="row"><button class="sm primary" data-action="approve" data-key="${key}" data-id="${id}">Approve</button><button class="sm danger" data-action="reject" data-key="${key}" data-id="${id}">Reject</button></span>`
      : `<span class="seg">${Object.keys(STATUS).map(k => `<button class="${k} ${r?.s === k ? 'on' : ''}" title="${STATUS[k]}" data-action="mark" data-key="${key}" data-id="${id}" data-s="${k}">${k}</button>`).join('')}</span>`}
  </div>`;
}

/* ----- General meetings (whole ministry; kept apart from Mass attendance) ----- */
const meetingsSorted = () => [...(state.meetings || [])].sort((a, b) => b.date.localeCompare(a.date) || b.created.localeCompare(a.created));
const meetingById = id => (state.meetings || []).find(m => m.id === id);

/** The latest meeting day (Settings → Rules) on or before today: the usual date for a new meeting. */
function lastMeetingDay() {
  let d = todayStr();
  while (parse(d).getDay() !== Number(state.settings.meetingDay || 0)) d = addDays(d, -1);
  return d;
}
function meetingCounts(m) {
  const c = { P: 0, A: 0, E: 0 };
  Object.values(m.records).forEach(r => { if (r.s in c) c[r.s]++; });
  return c;
}
/** Who is listed at a meeting: every active server, plus anyone already marked (e.g. now inactive). */
function meetingServers(m) {
  return sortedServers(state.servers.filter(s => s.active || m.records[s.id]));
}
/** Per-server meeting totals for a year ('YYYY'). */
function meetingYearStats(year) {
  const held = (state.meetings || []).filter(m => m.date.startsWith(year));
  const per = {};
  held.forEach(m => Object.entries(m.records).forEach(([id, r]) => {
    const p = per[id] || (per[id] = { P: 0, A: 0, E: 0 });
    if (r.s in p) p[r.s]++;
  }));
  return { held, per };
}
function meetingSummaryRows(year) {
  const { per } = meetingYearStats(year);
  return state.servers.filter(s => (s.active || per[s.id]) && (!ui.meetParish || s.parish === ui.meetParish))
    .map(s => { const c = per[s.id] || { P: 0, A: 0, E: 0 }; return { s, ...c, C: countedAbsences(c.A, c.E) }; })
    .sort((a, b) => b.C - a.C || a.s.name.localeCompare(b.s.name));
}

function viewMeetings() {
  const list = meetingsSorted();
  const m = list.find(x => x.id === ui.meetId) || list[0] || null;
  ui.meetId = m ? m.id : null;
  return `
    <div class="print-only"><h2>${esc(state.settings.ministry)} — ${m ? `${esc(m.title)}, ${longDate(m.date)}` : 'General Meetings'}</h2></div>
    <div class="section-head no-print">
      <div><h2>General Meetings</h2><div class="muted small">Attendance at the ministry's general meetings (all parishes and chapels). Kept apart from Mass attendance, so it doesn't change anyone's Active / Inactive status. Rule: ${esc(excuseRuleText())}.</div></div>
    </div>
    <form class="card row no-print" data-form="add-meeting" style="align-items:flex-end; margin-bottom:14px">
      <div><label for="mtDate">Meeting date</label><input id="mtDate" name="date" type="date" value="${lastMeetingDay()}" required></div>
      <div style="flex:1; min-width:180px"><label for="mtTitle">Title</label><input id="mtTitle" name="title" value="General Meeting" style="width:100%"></div>
      <button class="primary" type="submit">New meeting</button>
      ${list.length ? `<div><label for="mtPick">Showing</label><select id="mtPick" data-action="meet-pick">${list.map(x => `<option value="${x.id}" ${x === m ? 'selected' : ''}>${esc(niceDate(x.date))} — ${esc(x.title)}</option>`).join('')}</select></div>` : ''}
    </form>
    ${m ? meetingCard(m) : '<div class="card empty">No general meetings yet. Create one above, then mark who came.</div>'}
    ${meetingSummary()}`;
}

function meetingCard(m) {
  const c = meetingCounts(m);
  const everyone = meetingServers(m);
  const q = ui.meetSearch.trim().toLowerCase();
  const rows = everyone.filter(s => (!ui.meetParish || s.parish === ui.meetParish) && (!q || s.name.toLowerCase().includes(q)));
  const unmarked = everyone.filter(s => !m.records[s.id]).length;
  const rest = rows.filter(s => !m.records[s.id]).map(s => s.id);
  return `<div class="card stack" style="margin-bottom:14px">
    <div class="row spread">
      <div><h3 style="margin:0">${esc(m.title)}</h3><div class="muted small">${longDate(m.date)}${m.by ? ` · created by ${esc(m.by)}` : ''}</div></div>
      <div class="row no-print">
        <button class="sm" data-action="meet-edit">Rename / change date</button>
        <button class="sm" data-action="meet-csv">${icon('download')} CSV</button>
        <button class="sm" data-action="print">${icon('print')} Print</button>
        <button class="sm danger" data-action="meet-del">Delete meeting</button>
      </div>
    </div>
    <div class="stats four">
      <div class="stat"><b>${c.P}</b><span>Present</span></div>
      <div class="stat"><b>${c.A}</b><span>Absent</span></div>
      <div class="stat"><b>${c.E}</b><span>Excused</span></div>
      <div class="stat ${unmarked ? 'warn' : ''}"><b>${unmarked}</b><span>Not marked yet</span></div>
    </div>
    <form class="row no-print" data-form="meet-code">
      <input name="code" placeholder="Type or scan a QR card code, e.g. AB12CD34" autocomplete="off" autocapitalize="characters" style="flex:1; min-width:200px" aria-label="QR card code">
      <button type="submit">Mark present</button>
    </form>
    <div class="row no-print">
      <input type="search" placeholder="Search name…" value="${esc(ui.meetSearch)}" data-action="meet-search" style="flex:2; min-width:140px" aria-label="Search">
      <select data-action="meet-parish" aria-label="Parish filter">${parishOptions(ui.meetParish, 'All parishes')}</select>
      <button class="sm" data-action="meet-rest" data-ids="${rest.join(',')}" ${rest.length ? '' : 'disabled'}>Mark the rest absent (${rest.length})</button>
    </div>
    <div>${rows.length ? rankGroups(rows).map(([name, ss]) => rankHead(name, ss.length) + ss.map(s => meetRow(m, s)).join('')).join('') : `<p class="muted small">${state.servers.length ? 'No servers match.' : 'No servers yet. Add them in Roster.'}</p>`}</div>
  </div>`;
}

function meetRow(m, s) {
  const r = m.records[s.id];
  return `<div class="att-row">
    <span class="att-name">${esc(s.name)} <span class="muted small">${esc(parishName(s.parish))}</span>${s.active ? '' : '<span class="tag">inactive</span>'}${r?.via === 'qr' ? '<span class="tag qr">QR</span>' : ''}
      ${r?.reason ? `<div class="muted small">“${esc(r.reason)}”</div>` : ''}</span>
    <span class="seg">${Object.keys(STATUS).map(k => `<button class="${k} ${r?.s === k ? 'on' : ''}" title="${STATUS[k]}" data-action="meet-mark" data-id="${s.id}" data-s="${k}">${k}</button>`).join('')}</span>
  </div>`;
}

function meetingSummary() {
  const y = ui.meetYear;
  const { held } = meetingYearStats(y);
  const rows = meetingSummaryRows(y);
  const years = [...new Set([todayStr().slice(0, 4), ...(state.meetings || []).map(m => m.date.slice(0, 4))])].sort().reverse();
  return `<div class="card">
    <div class="row spread"><h3>Meeting attendance · ${esc(y)}${ui.meetParish ? ` · ${esc(parishName(ui.meetParish))}` : ''}</h3>
      <div class="row no-print">
        <select data-action="meet-year" aria-label="Year">${years.map(x => `<option ${x === y ? 'selected' : ''}>${x}</option>`).join('')}</select>
        <button class="sm" data-action="meet-sum-csv" ${rows.length ? '' : 'disabled'}>${icon('download')} CSV</button>
      </div></div>
    <p class="muted small">${held.length} meeting(s) held in ${esc(y)}. <b>Counted absences</b> = absences + 1 for ${excuseRate() > 0 ? `every ${excuseRate()} excuse${excuseRate() > 1 ? 's' : ''}` : 'no excuses (rule is off)'}. Most counted absences first.</p>
    ${held.length && rows.length ? `<div class="table-wrap"><table>
      <thead><tr><th>Name</th><th>Parish / Chapel</th><th>Role</th><th class="num">Present</th><th class="num">Absent</th><th class="num">Excused</th><th class="num">Counted absences</th></tr></thead>
      <tbody>${rows.map(r => `<tr><td>${esc(r.s.name)}</td><td>${esc(parishName(r.s.parish))}</td><td>${esc(r.s.role)}</td><td class="num">${r.P}</td><td class="num">${r.A}</td><td class="num">${r.E}</td><td class="num"><b>${r.C}</b></td></tr>`).join('')}</tbody>
    </table></div>` : ''}
  </div>`;
}

/* ----- Approvals ----- */
function viewApprovals() {
  const list = pendingList();
  return `
    <div class="section-head"><div><h2>Approvals</h2>
      <div class="muted small">Servers who served at a Mass they are not assigned to. The leader of that Mass wrote the reason. They count as Present only after an admin/secretary approves.</div></div>
      ${list.length > 1 ? '<button class="primary" data-action="approve-all">Approve all</button>' : ''}</div>
    ${list.length ? `<div class="card"><ul class="list">${list.map(x => {
      const s = byId(x.id);
      return `<li><div><div class="name">${esc(nameOf(x.id))} <span class="muted small">${esc(parishName(s?.parish))} · ${esc(s?.role || '')}</span></div>
        <div class="small">Served at <b>${esc(parishName(x.parish))} ${esc(massLabel(x.parish, x.mass))}</b>, ${niceDate(x.date)}</div>
        <div class="muted small">Reason: “${esc(x.r.reason)}” — noted by leader ${esc(x.r.by)} · ${fmtWhen(x.r.at)}</div></div>
        <div class="row"><button class="primary sm" data-action="approve" data-key="${x.key}" data-id="${x.id}">Approve (Present)</button>
          <button class="danger sm" data-action="reject" data-key="${x.key}" data-id="${x.id}">Reject</button></div></li>`;
    }).join('')}</ul></div>` : '<div class="card empty">Nothing is waiting for approval.</div>'}`;
}

/* ----- Monthly reports ----- */
function reportRows(month) {
  const { per } = monthStats(month);
  return state.servers.map(s => {
    const c = per[s.id] || { P: 0, A: 0, E: 0 };
    return { s, P: c.P, A: c.A, E: c.E, C: countedAbsences(c.A, c.E) };
  });
}
function sortRows(rows) {
  return rows.sort(ui.repSort === 'present' ? (a, b) => b.P - a.P || a.A - b.A || a.s.name.localeCompare(b.s.name) : (a, b) => byRank(a.s, b.s));
}

function reportTable(title, rows) {
  const row = r => `<tr><td>${esc(r.s.name)}</td><td>${esc(parishName(r.s.parish))}</td><td>${esc(r.s.role)}</td><td class="num">${r.P}</td><td class="num">${r.A}</td><td class="num">${r.E}</td><td class="num"><b>${r.C}</b></td></tr>`;
  // "Most present first" ranks everyone together; the normal order is one group per rank
  const body = ui.repSort === 'present' ? rows.map(row).join('')
    : rankGroups(rows, r => r.s).map(([name, rs]) => `<tr class="rank-row"><th colspan="7" scope="rowgroup">${esc(name)} <span>${rs.length}</span></th></tr>${rs.map(row).join('')}`).join('');
  const t = rows.reduce((x, r) => ({ P: x.P + r.P, A: x.A + r.A, E: x.E + r.E, C: x.C + r.C }), { P: 0, A: 0, E: 0, C: 0 });
  return `<h4>${title} (${rows.length})</h4>
    ${rows.length ? `<div class="table-wrap"><table>
      <thead><tr><th>Name</th><th>Parish / Chapel</th><th>Role in ministry</th><th class="num">Present</th><th class="num">Absent</th><th class="num">Excuses</th><th class="num" title="Absences, where ${esc(excuseRuleText())}">Counted absences</th></tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr><th colspan="3">Total</th><th class="num">${t.P}</th><th class="num">${t.A}</th><th class="num">${t.E}</th><th class="num">${t.C}</th></tr></tfoot>
    </table></div>` : '<p class="muted small">None.</p>'}`;
}

function viewReports() {
  const m = ui.repMonth;
  const rows = reportRows(m);
  const shown = parishes().filter(p => !ui.repParish || p.id === ui.repParish);
  return `
    <div class="print-only"><h2>${esc(state.settings.ministry)} — Monthly Report</h2><p>${monthLabel(m)}</p></div>
    <div class="section-head no-print">
      <div><h2>Monthly Reports</h2><div class="muted small">Summary of active &amp; inactive servers per parish. For big occasions, sort by “Most present” to choose servers.
        <b>Counted absences</b>: ${esc(excuseRuleText())}.</div></div>
      <div class="row">
        <input type="month" value="${m}" data-action="rep-month" aria-label="Month">
        <select data-action="rep-parish" aria-label="Parish">${parishOptions(ui.repParish, 'All parishes')}</select>
        <select data-action="rep-sort" aria-label="Sort"><option value="name">By rank, then name</option><option value="present" ${ui.repSort === 'present' ? 'selected' : ''}>Most present first</option></select>
        <button data-action="print">${icon('print')} Print</button>
        <button data-action="export-report">${icon('download')} CSV</button>
      </div>
    </div>
    ${shown.map(p => {
      const pr = rows.filter(r => r.s.parish === p.id);
      return `<div class="card report-card" style="margin-bottom:14px">
        <div class="row spread"><h3>${esc(p.name)} · ${monthLabel(m)}</h3>
          <span class="muted small">${pr.filter(r => r.s.active).length} active · ${pr.filter(r => !r.s.active).length} inactive</span></div>
        ${reportTable('Active servers', sortRows(pr.filter(r => r.s.active)))}
        ${reportTable('Inactive servers', sortRows(pr.filter(r => !r.s.active)))}
      </div>`;
    }).join('')}
    ${!ui.repParish && rows.some(r => !parishById(r.s.parish)) ? `<div class="card">${reportTable('No parish set', sortRows(rows.filter(r => !parishById(r.s.parish))))}</div>` : ''}`;
}

/* ----- Settings ----- */
function viewSettings() {
  const st = state.settings;
  const massOpts = parishes().flatMap(p => p.masses.map((m, i) => `<option value="${p.id}|${m.id}">${esc(p.name)} — ${massName(i)} (${DAY_NAMES[m.day]} ${fmtTime(m.time)})</option>`)).join('');
  return `
    <div class="section-head"><div><h2>Settings</h2></div></div>
    <div class="stack">
      <div class="card stack">
        <div><label for="ministry">Ministry name</label><input id="ministry" value="${esc(st.ministry)}" data-action="ministry" style="width:100%; max-width:420px"></div>
      </div>

      <div class="card stack">
        <h3>Parishes / chapels and their Masses</h3>
        <p class="muted small">Each Mass gets its own team when you shuffle (you can also add Masses and choose which ones to shuffle on the Schedule page), and its own leader account for the mobile app.</p>
        ${parishes().map(p => `<div class="parish-cfg">
          <div class="row"><input value="${esc(p.name)}" data-action="parish-name" data-p="${p.id}" aria-label="Parish name" style="font-weight:600">
            <button class="sm" data-action="add-mass" data-p="${p.id}" ${p.masses.length >= 8 ? 'disabled' : ''}>+ Mass</button>
            <button class="sm danger" data-action="del-parish" data-p="${p.id}">Remove</button></div>
          <div class="row" style="margin-top:8px">${p.masses.map((m, i) => `<span class="chip">
            <b class="small">${massName(i)}</b>
            <select data-action="mass-day" data-p="${p.id}" data-m="${m.id}" aria-label="Day">${DAY_NAMES.map((d, di) => `<option value="${di}" ${di === m.day ? 'selected' : ''}>${d.slice(0, 3)}</option>`).join('')}</select>
            <input type="time" value="${m.time}" data-action="mass-time" data-p="${p.id}" data-m="${m.id}" aria-label="Time">
            <button title="Remove this Mass" data-action="del-mass" data-p="${p.id}" data-m="${m.id}" aria-label="Remove this Mass">${icon('close')}</button></span>`).join('') || '<span class="muted small">No Masses yet.</span>'}</div>
        </div>`).join('')}
        <div><button data-action="add-parish">+ Add parish / chapel</button></div>
      </div>

      <div class="card stack">
        <h3>Mass leader accounts (mobile app)</h3>
        <p class="muted small">Leaders log in on their phone at <b>${esc(ui.info ? `${ui.info.baseUrl}/app` : '/app')}</b> and scan the servers' QR cards.</p>
        <div class="row" style="align-items:flex-start">
          <div class="qr-box small-qr" id="appQr">${ui.appQr || '<span class="muted small">…</span>'}</div>
          <ul class="list" style="flex:1; min-width:260px">${state.leaders.length ? state.leaders.map(l => `<li><span><b>${esc(l.username)}</b> <span class="muted small">${esc(parishName(l.parish))} — ${esc(massLabel(l.parish, l.mass))}</span></span>
            <span class="row"><button class="sm" data-action="leader-pw" data-u="${esc(l.username)}">New password</button><button class="sm danger" data-action="del-leader" data-u="${esc(l.username)}">Remove</button></span></li>`).join('') : '<li class="muted">No leader accounts yet.</li>'}</ul>
        </div>
        <form class="row" data-form="add-leader" style="align-items:flex-end">
          <div><label for="lU">Username</label><input id="lU" name="username" required autocomplete="off" placeholder="e.g. 2ndmass" autocapitalize="none"></div>
          <div><label for="lP">Password (8+ characters)</label><input id="lP" name="password" type="text" minlength="8" required autocomplete="off"></div>
          <div><label for="lM">For which Mass</label><select id="lM" name="mass" required>${massOpts}</select></div>
          <button type="submit">Add leader</button>
        </form>
      </div>

      <div class="card stack">
        <h3>Rules</h3>
        <label style="color:var(--text)"><input type="checkbox" data-action="manual-pick" ${st.allowManualPick ? 'checked' : ''}>
          Allow leaders to choose servers from a list (“multiple choices”) instead of scanning. <span class="muted">Leave OFF so servers must bring their QR card.</span></label>
        <div class="row" style="align-items:flex-end">
          <div><label for="inAfter">Absences in a row before Inactive</label><input id="inAfter" type="number" min="1" max="20" value="${st.inactiveAfter}" data-action="inactive-after" style="width:110px"></div>
          <div><label for="exPer">Excuses that count as 1 absence (0 = never)</label><input id="exPer" type="number" min="0" max="10" value="${excuseRate()}" data-action="excuses-per-absence" style="width:110px"></div>
          <div><label for="meetDay">Meeting day (shuffle after the 2nd one each month)</label><select id="meetDay" data-action="meeting-day">${DAY_NAMES.map((d, i) => `<option value="${i}" ${i === Number(st.meetingDay) ? 'selected' : ''}>${d}</option>`).join('')}</select></div>
          <div><label for="tz">Time zone</label><input id="tz" value="${esc(st.timezone || '')}" data-action="tz" placeholder="Asia/Manila" style="width:170px"></div>
        </div>
      </div>

      <div class="card stack">
        <h3>Link used in QR codes</h3>
        <p class="muted small">Phones must be able to open this address. On the church Wi-Fi it's this computer's network address; if you host the system online, put the website address here.
          <b>Re-print QR cards after changing it.</b></p>
        <div><label for="publicUrl">Public address (leave blank to detect automatically)</label>
          <input id="publicUrl" placeholder="${esc(ui.info?.lan?.[0] || 'https://your-site.example.com')}" value="${esc(st.publicUrl || '')}" data-action="public-url" style="width:100%; max-width:420px"></div>
        <div class="muted small">Currently using: <b>${esc(ui.info?.baseUrl || '…')}</b></div>
      </div>

      <div class="card stack">
        <h3>Admin / secretary accounts</h3>
        <div id="adminsBox"><span class="muted small">Loading…</span></div>
        <form class="row" data-form="add-admin" style="align-items:flex-end">
          <div><label for="aU">New username</label><input id="aU" name="username" required autocomplete="off" autocapitalize="none"></div>
          <div><label for="aP">Password (8+ characters)</label><input id="aP" name="password" type="password" minlength="8" required autocomplete="new-password"></div>
          <button type="submit">Add admin</button>
        </form>
        <form class="row" data-form="change-pw" style="align-items:flex-end">
          <div><label for="cpC">Your current password</label><input id="cpC" name="current" type="password" required autocomplete="current-password"></div>
          <div><label for="cpN">New password</label><input id="cpN" name="password" type="password" minlength="8" required autocomplete="new-password"></div>
          <button type="submit">Change my password</button>
        </form>
      </div>

      <div class="card stack">
        <h3>Backup &amp; data</h3>
        <p class="muted small">Everything is stored on the server in <code>data/db.json</code>. Export a backup regularly.</p>
        <div class="row">
          <button data-action="export-json">${icon('download')} Export backup</button>
          <label class="btn" style="margin:0; cursor:pointer">${icon('upload')} Import backup<input type="file" accept="application/json,.json" data-action="import-json" hidden></label>
          <button class="danger" data-action="reset">Erase all ministry data</button>
        </div>
      </div>
    </div>`;
}

async function loadSettingsExtras() {
  try {
    if (!ui.info) { ui.info = await api('GET', '/api/info'); if (ui.tab === 'settings') return render(); }
    if (!ui.appQr) {
      const r = await api('GET', `/api/qr/text?text=${encodeURIComponent(`${ui.info.baseUrl}/app`)}`);
      ui.appQr = r.svg;
      const b = document.getElementById('appQr'); if (b) b.innerHTML = r.svg;
    }
    const r = await api('GET', '/api/admins');
    const box = document.getElementById('adminsBox');
    if (box) box.innerHTML = `<ul class="list">${r.admins.map(a => `<li><span><b>${esc(a.username)}</b>${a.username === r.me ? ' <span class="tag">you</span>' : ''}</span>
      ${a.username !== r.me ? `<button class="sm danger" data-action="del-admin" data-u="${esc(a.username)}">Remove</button>` : ''}</li>`).join('')}</ul>`;
  } catch (e) { /* shown elsewhere */ }
}

/* ---------------- Printing QR cards ---------------- */
async function printQrCards(ids, title) {
  if (!ids.length) return toast('No servers to print.');
  const w = window.open('', '_blank');
  if (!w) return toast('Allow pop-ups to print.');
  w.document.write('<p style="font-family:sans-serif">Preparing QR cards…</p>');
  try {
    const { qr } = await api('POST', '/api/qr/servers', { ids });
    const logo = `${location.origin}/logo.png`;
    const cards = ids.map(id => {
      const s = byId(id);
      if (!s || !qr[id]) return '';
      return `<div class="card"><div class="top"><img src="${logo}" alt=""><div><b>${esc(state.settings.ministry)}</b><span>Altar Server ID</span></div></div>
        <div class="qr">${qr[id]}</div>
        <div class="nm">${esc(s.name)}</div><div class="meta">${esc(parishName(s.parish))} · ${esc(s.role || '')}</div><div class="code">${esc(s.code)}</div></div>`;
    }).join('');
    w.document.open();
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
      body{font-family:system-ui,sans-serif;margin:0;padding:12px;color:#000}
      .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
      .card{border:1.5px dashed #999;border-radius:10px;padding:10px;text-align:center;break-inside:avoid}
      .top{display:flex;gap:8px;align-items:center;text-align:left;border-bottom:2px solid #1b2c78;padding-bottom:6px;margin-bottom:6px}
      .top img{width:34px;height:34px}.top b{display:block;font-size:11px}.top span{font-size:10px;color:#b5141b;font-weight:700;text-transform:uppercase}
      .qr svg{width:150px;height:150px}.nm{font-weight:700;font-size:14px}.meta{font-size:12px}.code{font-family:monospace;font-size:11px;color:#555;letter-spacing:1px}
      h1{font-size:16px;margin:0 0 8px}@media print{h1{display:none}body{padding:0}}
    </style></head><body><h1>${esc(title)} — cut along the dashed lines</h1><div class="grid">${cards}</div></body></html>`);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 500);
  } catch (e) { w.close(); toast(e.message); }
}

/* ---------------- CSV ---------------- */
function download(filename, content, type) {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const csvCell = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
const toCsv = rows => '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n');

async function readTextFile(file) {
  const buf = await file.arrayBuffer();
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { return new TextDecoder('windows-1252').decode(buf); }
}
function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const firstLine = text.split(/\r?\n/)[0] || '';
  const delim = [',', ';', '\t'].map(d => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; } else field += c; }
    else if (c === '"') q = true;
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.map(r => r.map(s => s.trim())).filter(r => r.some(Boolean));
}
const COLS = {
  name: ['name', 'fullname', 'completename', 'servername', 'acolyte'],
  first: ['firstname', 'first', 'givenname'], middle: ['middlename', 'middle', 'mi'], last: ['lastname', 'last', 'surname'],
  parish: ['parish', 'chapel', 'parishchapel', 'parishorchapel'], role: ['role', 'roleinministry', 'level', 'rank'],
  mass: ['mass', 'massschedule', 'schedule', 'masstime', 'team', 'assignedmass'],
  contact: ['contact', 'contactno', 'contactnumber', 'phone', 'mobile', 'cellphone', 'email'],
};

/**
 * Read a Mass cell such as "1st Mass", "Second", "2", "8:00 AM", "Sunday 4:00 PM" or "16:00".
 * Returns { index } (0-based Mass number), and/or { day, time } when a time is given.
 */
function parseMassCell(v) {
  const s = String(v || '').toLowerCase().trim();
  if (!s) return null;
  const out = {};
  const day = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].findIndex(d => new RegExp(`\\b${d}`).test(s));
  if (day >= 0) out.day = day;
  const t = s.match(/(\d{1,2})(?:[:.](\d{2}))?\s*([ap])\.?\s*m\b\.?/) || s.match(/(\d{1,2})[:.](\d{2})/);
  if (t) {
    let h = Number(t[1]); const m = Number(t[2] || 0);
    if (t[3] === 'p' && h < 12) h += 12;
    if (t[3] === 'a' && h === 12) h = 0;
    if (h < 24 && m < 60) out.time = `${pad(h)}:${pad(m)}`;
  }
  if (!out.time) {
    const words = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth'];
    const w = words.findIndex(x => s.includes(x));
    const n = s.match(/(?:^|\bm|\bmass\s*#?\s*)(\d)(?:st|nd|rd|th)?\b/) || s.match(/\b(\d)(?:st|nd|rd|th)?\b/);
    if (w >= 0) out.index = w; else if (n) out.index = Number(n[1]) - 1;
    if (out.index !== undefined && (out.index < 0 || out.index > 7)) delete out.index;
  }
  return out.time || out.index !== undefined ? out : null;
}

/**
 * Import servers from a CSV. Columns: Name (or First/Middle/Last), Parish/Chapel, Role, optional Mass, optional Contact.
 * - New names are added to the roster; names already in the roster are matched (not duplicated).
 * - Chapels and Masses that don't exist yet are created.
 * - When a Mass column is present, each server is placed on that Mass's team in their chapel's schedule
 *   (effective today). Servers not listed in the file keep their current team.
 */
function importCsv(text) {
  const rows = parseCsv(text);
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const map = {};
  (rows[0] || []).forEach((h, i) => { for (const [k, names] of Object.entries(COLS)) if (map[k] === undefined && names.includes(norm(h).replace(/[0-9]/g, ''))) map[k] = i; });
  if (map.name === undefined && map.first === undefined) return toast('Could not find a Name column in the first row.');
  const get = (r, k) => (map[k] !== undefined ? (r[map[k]] || '').trim() : '');
  const findRole = v => state.settings.roles.find(r => norm(r) === norm(v) || norm(r) === `${norm(v)}s`) || '';

  // Work on copies so nothing changes unless the admin confirms.
  const parishList = JSON.parse(JSON.stringify(parishes()));
  const newParishes = [], newMasses = [];
  const findParish = v => parishList.find(p => norm(p.name) === norm(v) || p.id === norm(v));
  function parishFor(v) {
    if (!v) return null;
    let p = findParish(v);
    if (!p) {
      let id = v.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'parish';
      while (parishList.some(x => x.id === id)) id += '-2';
      p = { id, name: v.replace(/\s+/g, ' ').trim().slice(0, 60), masses: [] };
      parishList.push(p); newParishes.push(p.name);
    }
    return p;
  }
  function massFor(p, cell) {
    const m = parseMassCell(cell);
    if (!m) return null;
    let found;
    if (m.time) found = p.masses.find(x => x.time === m.time && (m.day === undefined || x.day === m.day));
    else found = p.masses[m.index];
    if (found) return found.id;
    if (p.masses.length >= 8) return null;
    if (m.time) {
      const nm = { id: `m${uid()}`, day: m.day ?? p.masses[0]?.day ?? 0, time: m.time };
      p.masses.push(nm); newMasses.push(`${p.name} ${DAY_NAMES[nm.day]} ${fmtTime(nm.time)}`);
      return nm.id;
    }
    while (p.masses.length <= m.index) {
      const last = p.masses[p.masses.length - 1];
      const nm = { id: `m${uid()}${p.masses.length}`, day: last ? last.day : 0, time: last ? last.time : '07:00' };
      p.masses.push(nm); newMasses.push(`${p.name} ${massName(p.masses.length - 1)} (set its time in Settings)`);
    }
    return p.masses[m.index].id;
  }

  const byName = new Map(state.servers.map(s => [s.name.toLowerCase(), s]));
  const add = [], fill = [], seen = new Set();
  const assign = {}; // parishId -> { serverId: massId }
  let unknownMass = 0, noParish = 0;
  for (const r of rows.slice(1)) {
    const name = (get(r, 'name') || [get(r, 'first'), get(r, 'middle'), get(r, 'last')].filter(Boolean).join(' ')).replace(/\s+/g, ' ').trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const p = parishFor(get(r, 'parish'));
    if (!p) noParish++;
    const role = findRole(get(r, 'role'));
    let s = byName.get(name.toLowerCase());
    if (!s) {
      s = { id: uid(), name: name.slice(0, 100), parish: p?.id || '', role, contact: get(r, 'contact'), active: true, since: todayStr() };
      add.push(s);
    } else if ((!s.parish && p) || (!s.role && role)) {
      fill.push({ s, parish: s.parish || p?.id || '', role: s.role || role });
    }
    if (map.mass !== undefined && get(r, 'mass')) {
      const mp = p || parishList.find(x => x.id === s.parish);
      const mid = mp && massFor(mp, get(r, 'mass'));
      if (mid) (assign[mp.id] = assign[mp.id] || {})[s.id] = mid; else unknownMass++;
    }
  }

  parishList.forEach(p => { if (!p.masses.length) p.masses.push({ id: `m${uid()}`, day: 0, time: '07:00' }); });
  const assigned = Object.values(assign).reduce((n, a) => n + Object.keys(a).length, 0);
  if (!add.length && !fill.length && !assigned) return toast('Nothing to import: no new names or Mass assignments found.');
  const lines = [];
  if (add.length) lines.push(`• Add ${add.length} new server(s)`);
  const matched = seen.size - add.length;
  if (matched) lines.push(`• ${matched} name(s) already in the roster are matched, not duplicated${fill.length ? ` (${fill.length} get a missing parish/role filled in)` : ''}`);
  if (newParishes.length) lines.push(`• Create parish / chapel: ${newParishes.join(', ')}`);
  if (newMasses.length) lines.push(`• Create Mass: ${newMasses.join('; ')}`);
  if (assigned) lines.push(`• Put ${assigned} server(s) on Mass teams in ${Object.keys(assign).map(id => parishList.find(p => p.id === id).name).join(', ')} (schedule effective today, ${niceDate(todayStr())})`);
  if (noParish) lines.push(`• ${noParish} row(s) have no parish / chapel; set it later with Edit`);
  if (unknownMass) lines.push(`• ${unknownMass} Mass value(s) could not be read; those servers are not put on a team`);
  if (!confirm(`Import this CSV?\n\n${lines.join('\n')}`)) return;

  state.settings.parishes = parishList;
  state.servers.push(...add);
  fill.forEach(f => { f.s.parish = f.parish; f.s.role = f.role; });
  const today = todayStr();
  for (const [pid, a] of Object.entries(assign)) {
    const p = parishList.find(x => x.id === pid);
    const list = state.schedules[pid] || [];
    let entry = list.find(e => e.from === today);
    if (!entry) {
      const cur = scheduleOn(pid, today);
      entry = { id: uid(), from: today, generatedAt: new Date().toISOString(), teams: JSON.parse(JSON.stringify(cur?.teams || {})) };
      list.push(entry);
    }
    p.masses.forEach(m => { entry.teams[m.id] = entry.teams[m.id] || []; });
    for (const [sid, mid] of Object.entries(a)) {
      Object.keys(entry.teams).forEach(k => { entry.teams[k] = entry.teams[k].filter(id => id !== sid); });
      entry.teams[mid].push(sid);
    }
    state.schedules[pid] = list;
    if (ui.schParish === pid) ui.schEntry = entry.id;
  }
  save(); render();
  toast(`Imported: ${add.length} new server(s)${assigned ? `, ${assigned} placed on Mass teams` : ''}.`);
}

/* ---------------- Polling: leader scans & submissions show up live ---------------- */
let pollTimer = null;
function stopTimers() { clearInterval(pollTimer); pollTimer = null; }
function startPolling() {
  stopTimers();
  pollTimer = setInterval(async () => {
    if (document.hidden || saveTimer || !state) return;
    try {
      const s = await api('GET', '/api/state');
      if (saveTimer || !state) return;
      const changed = s.version !== state.version || JSON.stringify(s.attendance) !== JSON.stringify(state.attendance) || s.notifications.length !== state.notifications.length || JSON.stringify(s.leaders) !== JSON.stringify(state.leaders) || JSON.stringify(s.meetings) !== JSON.stringify(state.meetings);
      if (!changed) return;
      state = s;
      const typing = document.activeElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName);
      if (!typing) { const y = window.scrollY; render(); window.scrollTo(0, y); }
    } catch (e) { /* offline; try again */ }
  }, 6000);
}

/* ---------------- Actions ---------------- */
async function serverCall(method, url, body) {
  try { applySnapshot(await api(method, url, body)); } catch (e) { toast(e.message); }
}

document.addEventListener('click', async e => {
  const tabBtn = e.target.closest('#tabs button');
  if (tabBtn && state) { ui.tab = tabBtn.dataset.tab; ui.editing = null; render(); window.scrollTo(0, 0); return; }
  const el = e.target.closest('button[data-action]');
  if (!el) return;
  const { action } = el.dataset;

  if (action === 'reload') { location.reload(); return; }
  if (action === 'logout') {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; await flush(); }
    await api('POST', '/api/auth/logout').catch(() => {});
    showLogin();
    return;
  }
  if (!state) return;

  switch (action) {
    case 'goto': ui.tab = el.dataset.tab; break;
    case 'goto-schedule': ui.tab = 'schedule'; ui.schParish = el.dataset.p; ui.schEntry = null; break;
    case 'dash-month': ui.dashMonth = shiftMonth(ui.dashMonth, Number(el.dataset.d)); break;
    case 'read-all': return serverCall('POST', '/api/notifications/read');
    case 'clear-read':
      if (!confirm('Clear all notifications that have been read? This cannot be undone.')) return;
      return serverCall('POST', '/api/notifications/clear');

    /* roster */
    case 'print-qr': printQrCards(rosterFiltered().map(s => s.id), 'Altar Server QR cards'); return;
    case 'print-qr-one': printQrCards([el.dataset.id], `QR card — ${nameOf(el.dataset.id)}`); return;
    case 'toggle-active': {
      const s = byId(el.dataset.id);
      s.active = !s.active; s.since = todayStr(); s.inactiveReason = s.active ? '' : 'Set by admin';
      save(); break;
    }
    case 'edit': ui.editing = el.dataset.id; break;
    case 'cancel-edit': ui.editing = null; break;
    case 'delete': {
      const s = byId(el.dataset.id);
      if (!confirm(`Delete ${s.name}?\n\nTheir attendance history will show “(removed)”. Tip: set them Inactive instead to keep their name in reports.`)) return;
      state.servers = state.servers.filter(x => x.id !== s.id);
      Object.values(state.schedules).forEach(list => list.forEach(en => Object.keys(en.teams).forEach(m => { en.teams[m] = en.teams[m].filter(id => id !== s.id); })));
      save(); break;
    }
    case 'export-roster':
      download(`roster-${todayStr()}.csv`, toCsv([['Name', 'Parish', 'Role', 'Status', 'Contact', 'QR code'],
        ...sortedServers().map(s => [s.name, parishName(s.parish), s.role, s.active ? 'Active' : 'Inactive', s.contact || '', s.code])]), 'text/csv');
      return;
    case 'csv-template': {
      const p = parishes()[0], q = parishes()[1] || p;
      const mass = (pp, i) => { const m = pp?.masses[i] || pp?.masses[0]; return m ? `${massName(pp.masses.indexOf(m))} (${DAY_NAMES[m.day]} ${fmtTime(m.time)})` : '1st Mass'; };
      download('roster-template.csv', toCsv([['Name', 'Parish', 'Role', 'Mass', 'Contact'],
        ['Juan Dela Cruz', p?.name || 'Agusan', 'Seniors', mass(p, 0), '09171234567'],
        ['Maria Santos', p?.name || 'Agusan', 'Juniors', mass(p, 1), ''],
        ['Paolo Reyes', q?.name || 'Tablon', 'Elders', mass(q, 0), '']]), 'text/csv');
      return;
    }

    /* schedule */
    case 'sch-parish': ui.schParish = el.dataset.p; ui.schEntry = null; break;
    case 'shuffle': {
      const from = document.getElementById('shFrom').value || todayStr();
      const p = parishById(ui.schParish);
      if ((state.schedules[p.id] || []).some(s => s.from === from) && !confirm(`Teams starting ${niceDate(from)} already exist for ${p.name}. Replace them?`)) return;
      const skip = ui.shSkip[p.id] || [];
      const left = shuffleParish(p.id, from, p.masses.map(m => m.id).filter(id => !skip.includes(id)));
      if (left !== false) toast(`${p.name} shuffled. Teams start ${niceDate(from)}.${left ? ` ${left} server(s) left out because the Masses are full.` : ''}`);
      break;
    }
    case 'unassign': {
      const en = currentEntry();
      en.teams[el.dataset.mass] = en.teams[el.dataset.mass].filter(id => id !== el.dataset.id);
      save(); break;
    }
    case 'del-team': {
      const en = currentEntry();
      const n = (en?.teams[el.dataset.mass] || []).length;
      if (!en || !n || !confirm(`Delete the ${el.dataset.name} team (${n} server(s)) for ${parishName(ui.schParish)}, starting ${niceDate(en.from)}?\n\nThe servers are not deleted. They move to "Not in a team yet". The other Masses' teams stay as they are.`)) return;
      en.teams[el.dataset.mass] = [];
      toast(`${el.dataset.name} team deleted.`);
      save(); break;
    }
    case 'del-entry': {
      const en = currentEntry();
      if (!en || !confirm(`Delete the ${parishName(ui.schParish)} teams that start ${niceDate(en.from)}?`)) return;
      state.schedules[ui.schParish] = state.schedules[ui.schParish].filter(x => x.id !== en.id);
      ui.schEntry = null; save(); break;
    }
    case 'print': window.print(); return;
    case 'copy-schedule': {
      const text = scheduleText(ui.schParish, currentEntry());
      (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject())
        .then(() => toast('Copied — paste it in Messenger.'))
        .catch(() => download(`schedule-${parishName(ui.schParish)}.txt`, text, 'text/plain'));
      return;
    }
    case 'sch-image': {
      const en = currentEntry();
      const blob = await scheduleImage(ui.schParish, en);
      const name = `${parishName(ui.schParish)}-schedule-${en.from}.png`;
      const file = new File([blob], name, { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        navigator.share({ files: [file], title: name }).catch(() => download(name, blob));
      } else { download(name, blob); toast('Image saved — post it in the Messenger group.'); }
      return;
    }
    case 'print-team-qr': {
      const en = currentEntry();
      const p = parishById(ui.schParish);
      printQrCards(p.masses.flatMap(m => sortedIds(en.teams[m.id] || [])), `${p.name} team QR cards`);
      return;
    }

    /* attendance */
    case 'att-day': ui.attDate = addDays(ui.attDate, Number(el.dataset.d)); break;
    case 'logs-toggle':
      ui.logsOpen = !ui.logsOpen;
      if (ui.logsOpen && ui.logParish === null) { ui.logParish = ui.attParish; ui.logFrom = ui.logTo = ui.attDate; }
      break;
    case 'log-day': ui.logParish = ui.attParish; ui.logFrom = ui.logTo = ui.attDate; break;
    case 'log-clear': ui.logFrom = ''; ui.logTo = ''; break;
    case 'logs-run': {
      const op = el.dataset.op;
      const keys = logKeys(op === 'archive' || op === 'delete' ? 'active' : 'archive');
      if (!keys.length) return toast('No logs match the selection.');
      const pending = op === 'archive' || op === 'delete'
        ? keys.reduce((n, k) => n + Object.values(state.attendance[k] || {}).filter(r => r.pending).length, 0) : 0;
      const what = `${keys.length} Mass log(s) for ${logFilterLabel()}`;
      const msg = {
        archive: `Archive ${what}?\n\nThey leave Attendance, the Dashboard and Monthly Reports, but are kept. You can download or restore them later.`,
        delete: `Permanently delete ${what}?\n\nThis erases the marks and the leaders' submitted reports. It cannot be undone. Consider "Archive" instead.`,
        restore: `Restore ${what} from the archive?\n\nThey come back to Attendance, the Dashboard and Monthly Reports.`,
        purge: `Permanently delete ${what} from the archive?\n\nThis cannot be undone. Download the archive first if you want a copy.`,
      }[op] + (pending ? `\n\n${pending} record(s) are still waiting for approval and will leave the Approvals list.` : '');
      if (!confirm(msg)) return;
      if ((op === 'delete' || op === 'purge') && !confirm(`Last check: permanently delete ${keys.length} Mass log(s)?`)) return;
      try {
        const r = await api('POST', '/api/logs', { action: op, parish: ui.logParish || '', from: ui.logFrom, to: ui.logTo });
        applySnapshot(r);
        toast({ archive: 'Archived', delete: 'Deleted', restore: 'Restored', purge: 'Deleted from archive' }[op] + `: ${r.changed} Mass log(s).`);
      } catch (err) { toast(err.message); }
      return;
    }
    case 'logs-download': {
      try {
        const arch = await api('GET', '/api/logs/archive');
        download(`attendance-archive-${todayStr()}.csv`, archiveCsv(arch), 'text/csv');
      } catch (err) { toast(err.message); }
      return;
    }
    case 'mark': {
      const { key, id, s } = el.dataset;
      const cur = state.attendance[key]?.[id];
      return serverCall('PATCH', '/api/attendance', { key, id, value: cur?.s === s ? null : { s } });
    }
    case 'rest-absent': {
      const { key } = el.dataset;
      const rec = state.attendance[key] || {};
      const todo = el.dataset.ids.split(',').filter(id => id && !rec[id]);
      if (!todo.length) return toast('Everyone is already marked.');
      for (const id of todo) await api('PATCH', '/api/attendance', { key, id, value: { s: 'A' } }).catch(() => {});
      state = await api('GET', '/api/state');
      break;
    }
    case 'approve':
    case 'reject':
      return serverCall('POST', '/api/approve', { key: el.dataset.key, id: el.dataset.id, approve: action === 'approve' });
    case 'approve-all': {
      if (!confirm('Approve all waiting records as Present?')) return;
      for (const x of pendingList()) await api('POST', '/api/approve', { key: x.key, id: x.id, approve: true }).catch(() => {});
      state = await api('GET', '/api/state');
      toast('All approved.');
      break;
    }

    /* general meetings */
    case 'meet-mark': {
      const m = meetingById(ui.meetId);
      if (!m) return;
      const { id, s } = el.dataset;
      const cur = m.records[id]?.s;
      let reason;
      if (s === 'E' && cur !== 'E') {
        reason = prompt(`Reason for ${nameOf(id)}'s excuse (optional):`, '');
        if (reason === null) return; // cancelled
      }
      try { applySnapshot(await api('POST', `/api/meetings/${m.id}/mark`, { ids: [id], s: cur === s ? null : s, reason })); } catch (err) { toast(err.message); }
      return;
    }
    case 'meet-rest': {
      const m = meetingById(ui.meetId);
      const ids = (el.dataset.ids || '').split(',').filter(Boolean);
      if (!m || !ids.length) return;
      if (!confirm(`Mark ${ids.length} server(s) who are not marked yet as Absent from "${m.title}"?`)) return;
      try { applySnapshot(await api('POST', `/api/meetings/${m.id}/mark`, { ids, s: 'A', onlyUnmarked: true })); } catch (err) { toast(err.message); }
      return;
    }
    case 'meet-edit': {
      const m = meetingById(ui.meetId);
      if (!m) return;
      const title = prompt('Meeting title:', m.title);
      if (title === null) return;
      const date = prompt('Meeting date (YYYY-MM-DD):', m.date);
      if (date === null) return;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date.trim())) return toast('Write the date like 2026-12-13.');
      try { applySnapshot(await api('PATCH', `/api/meetings/${m.id}`, { title, date: date.trim() })); } catch (err) { toast(err.message); }
      return;
    }
    case 'meet-del': {
      const m = meetingById(ui.meetId);
      if (!m) return;
      const n = Object.keys(m.records).length;
      if (!confirm(`Delete "${m.title}" (${niceDate(m.date)})${n ? ` and its ${n} attendance mark(s)` : ''}? This cannot be undone.`)) return;
      try { ui.meetId = null; applySnapshot(await api('DELETE', `/api/meetings/${m.id}`)); toast('Meeting deleted.'); } catch (err) { toast(err.message); }
      return;
    }
    case 'meet-csv': {
      const m = meetingById(ui.meetId);
      if (!m) return;
      download(`meeting-${m.date}.csv`, toCsv([['Meeting', 'Date', 'Name', 'Parish / Chapel', 'Role', 'Mark', 'Reason'],
        ...meetingServers(m).map(s => { const r = m.records[s.id]; return [m.title, m.date, s.name, parishName(s.parish), s.role, r ? STATUS[r.s] : 'Not marked', r?.reason || '']; })]), 'text/csv');
      return;
    }
    case 'meet-sum-csv':
      download(`meeting-attendance-${ui.meetYear}.csv`, toCsv([['Year', 'Name', 'Parish / Chapel', 'Role', 'Status', 'Present', 'Absent', 'Excused', 'Counted absences'],
        ...meetingSummaryRows(ui.meetYear).map(r => [ui.meetYear, r.s.name, parishName(r.s.parish), r.s.role, r.s.active ? 'Active' : 'Inactive', r.P, r.A, r.E, r.C])]), 'text/csv');
      return;

    /* reports */
    case 'export-report': {
      const rows = reportRows(ui.repMonth).filter(r => !ui.repParish || r.s.parish === ui.repParish);
      download(`monthly-report-${ui.repMonth}.csv`, toCsv([['Month', 'Parish / Chapel', 'Status', 'Name', 'Role in ministry', 'Present', 'Absent', 'Excuses', 'Counted absences'],
        ...sortRows(rows).sort((a, b) => parishName(a.s.parish).localeCompare(parishName(b.s.parish)) || (b.s.active - a.s.active))
          .map(r => [monthLabel(ui.repMonth), parishName(r.s.parish), r.s.active ? 'Active' : 'Inactive', r.s.name, r.s.role, r.P, r.A, r.E, r.C])]), 'text/csv');
      return;
    }

    /* settings */
    case 'add-parish': {
      const name = (prompt('Name of the parish / chapel:') || '').trim();
      if (!name) return;
      let id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'parish';
      while (parishById(id)) id += '-2';
      parishes().push({ id, name, masses: [{ id: `m${uid()}`, day: 0, time: '07:00' }] });
      save(); break;
    }
    case 'del-parish': {
      const p = parishById(el.dataset.p);
      const n = state.servers.filter(s => s.parish === p.id).length;
      if (n) return toast(`${p.name} still has ${n} server(s). Move them to another parish first.`);
      if (!confirm(`Remove ${p.name}?`)) return;
      state.settings.parishes = parishes().filter(x => x.id !== p.id);
      delete state.schedules[p.id];
      save(); break;
    }
    case 'add-mass': {
      const p = parishById(el.dataset.p);
      const last = p.masses[p.masses.length - 1];
      p.masses.push({ id: `m${uid()}`, day: last ? last.day : 0, time: last ? last.time : '07:00' });
      save(); break;
    }
    case 'del-mass': {
      const p = parishById(el.dataset.p);
      const mid = el.dataset.m;
      const lead = state.leaders.filter(l => l.parish === p.id && l.mass === mid).map(l => l.username);
      if (!confirm(`Remove ${p.name} ${massLabel(p.id, mid)}?${lead.length ? `\n\nLeader account(s) ${lead.join(', ')} will stop working until you link them to another Mass.` : ''}\nAttendance already recorded is kept.`)) return;
      p.masses = p.masses.filter(m => m.id !== mid);
      (state.schedules[p.id] || []).forEach(en => { delete en.teams[mid]; });
      save(); break;
    }
    case 'leader-pw': {
      const pw = prompt(`New password for ${el.dataset.u} (8+ characters):`);
      if (!pw) return;
      try { const r = await api('PATCH', `/api/leaders/${encodeURIComponent(el.dataset.u)}`, { password: pw }); state.leaders = r.leaders; toast('Password changed.'); } catch (err) { toast(err.message); }
      return;
    }
    case 'del-leader': {
      if (!confirm(`Remove leader account "${el.dataset.u}"?`)) return;
      try { const r = await api('DELETE', `/api/leaders/${encodeURIComponent(el.dataset.u)}`); state.leaders = r.leaders; } catch (err) { toast(err.message); }
      break;
    }
    case 'del-admin':
      if (!confirm(`Remove admin "${el.dataset.u}"?`)) return;
      try { await api('DELETE', `/api/admins/${encodeURIComponent(el.dataset.u)}`); toast('Admin removed.'); } catch (err) { toast(err.message); }
      loadSettingsExtras();
      return;
    case 'export-json': {
      const { servers, settings, schedules, attendance, submissions, meetings } = state;
      let archive;
      try { archive = await api('GET', '/api/logs/archive'); } catch (err) { return toast(`Backup not made: ${err.message}`); }
      download(`altar-servers-backup-${todayStr()}.json`, JSON.stringify({ servers, settings, schedules, attendance, submissions, archive, meetings }, null, 2), 'application/json');
      return;
    }
    case 'reset':
      if (!confirm('Erase ALL servers, schedules, attendance and general meetings? Accounts and parishes are kept. This cannot be undone.')) return;
      if (!confirm('Are you really sure? Export a backup first if unsure.')) return;
      return serverCall('PUT', '/api/import', { servers: [], settings: state.settings, schedules: {}, attendance: {}, submissions: {} });
    default: return;
  }
  render();
});

document.addEventListener('change', e => {
  const el = e.target;
  const { action } = el.dataset;
  if (!action || !state) return;
  const st = state.settings;
  switch (action) {
    case 'an-range': ui.anRange = el.value; break;
    case 'an-parish': ui.anParish = el.value; break;
    case 'dash-month-set': if (!el.value) return; ui.dashMonth = el.value; break;
    case 'f-parish': ui.fParish = el.value; break;
    case 'f-role': ui.fRole = el.value; break;
    case 'f-status': ui.fStatus = el.value; break;
    case 'import-csv': {
      const f = el.files[0];
      if (f) readTextFile(f).then(importCsv).catch(() => toast('Could not read that file.'));
      return;
    }
    case 'sch-entry': ui.schEntry = el.value; break;
    case 'sh-include': {
      const skip = new Set(ui.shSkip[el.dataset.p] || []);
      if (el.checked) skip.delete(el.dataset.m); else skip.add(el.dataset.m);
      ui.shSkip[el.dataset.p] = [...skip];
      return;
    }
    case 'assign': {
      if (!el.value) return;
      const en = currentEntry();
      Object.keys(en.teams).forEach(m => { en.teams[m] = en.teams[m].filter(id => id !== el.value); });
      (en.teams[el.dataset.mass] = en.teams[el.dataset.mass] || []).push(el.value);
      save(); break;
    }
    case 'move': {
      if (!el.value) return;
      const en = currentEntry();
      en.teams[el.dataset.from] = en.teams[el.dataset.from].filter(id => id !== el.dataset.id);
      (en.teams[el.value] = en.teams[el.value] || []).push(el.dataset.id);
      save(); break;
    }
    case 'att-parish': ui.attParish = el.value; break;
    case 'log-parish': ui.logParish = el.value; break;
    case 'log-from': ui.logFrom = el.value; break;
    case 'log-to': ui.logTo = el.value; break;
    case 'att-date': if (!el.value) return; ui.attDate = el.value; break;
    case 'add-other':
      if (!el.value) return;
      serverCall('PATCH', '/api/attendance', { key: el.dataset.key, id: el.value, value: { s: 'P', reason: 'Added by admin' } });
      return;
    case 'rep-month': if (!el.value) return; ui.repMonth = el.value; break;
    case 'rep-parish': ui.repParish = el.value; break;
    case 'rep-sort': ui.repSort = el.value; break;
    case 'ministry': st.ministry = el.value.trim() || 'Altar Servers Ministry'; save(); break;
    case 'parish-name': { const p = parishById(el.dataset.p); p.name = el.value.trim() || p.name; save(); break; }
    case 'mass-day': { const m = parishById(el.dataset.p).masses.find(x => x.id === el.dataset.m); m.day = Number(el.value); save(); break; }
    case 'mass-size': { const m = parishById(el.dataset.p).masses.find(x => x.id === el.dataset.m); m.size = Math.max(0, Math.min(50, Math.round(Number(el.value) || 0))); save(); break; }
    case 'mass-time': { const m = parishById(el.dataset.p).masses.find(x => x.id === el.dataset.m); if (el.value) m.time = el.value; save(); return; }
    case 'manual-pick': st.allowManualPick = el.checked; save(); toast(el.checked ? 'Leaders can now choose names from a list.' : 'Leaders must scan QR cards.'); return;
    case 'inactive-after': st.inactiveAfter = Math.max(1, Math.min(20, Number(el.value) || 3)); save(); return;
    case 'excuses-per-absence': {
      const k = Number(el.value);
      st.excusesPerAbsence = Number.isFinite(k) && el.value !== '' ? Math.max(0, Math.min(10, Math.round(k))) : 2;
      save(); toast(`Saved: ${excuseRuleText()}.`);
      break;
    }
    case 'meet-pick': ui.meetId = el.value; break;
    case 'meet-parish': ui.meetParish = el.value; break;
    case 'meet-year': ui.meetYear = el.value; break;
    case 'meeting-day': st.meetingDay = Number(el.value); save(); return;
    case 'tz': {
      const tz = el.value.trim();
      try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch (err) { toast('Unknown time zone. Example: Asia/Manila'); return; }
      st.timezone = tz; save(); toast('Time zone saved.');
      return;
    }
    case 'public-url':
      st.publicUrl = el.value.trim(); save();
      setTimeout(() => api('GET', '/api/info').then(r => { ui.info = r; ui.appQr = null; render(); }), 700);
      return;
    case 'import-json': {
      const f = el.files[0];
      if (!f) return;
      f.text().then(async txt => {
        const data = JSON.parse(txt);
        if (!Array.isArray(data.servers)) throw new Error('bad');
        if (!confirm('Replace all current ministry data with this backup?')) return;
        applySnapshot(await api('PUT', '/api/import', data));
        toast('Backup imported.');
      }).catch(() => toast('That file is not a valid backup.'));
      return;
    }
    default: return;
  }
  render();
});

document.addEventListener('input', e => {
  const action = e.target.dataset.action;
  if (action !== 'search' && action !== 'meet-search') return;
  if (action === 'search') ui.search = e.target.value; else ui.meetSearch = e.target.value;
  const pos = e.target.selectionStart;
  render();
  const box = document.querySelector(`[data-action="${action}"]`);
  box.focus(); box.setSelectionRange(pos, pos);
});

document.addEventListener('submit', async e => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  const fd = new FormData(form);
  const kind = form.dataset.form;

  if (kind === 'login' || kind === 'setup') {
    const username = fd.get('username').trim();
    const password = fd.get('password');
    if (kind === 'setup' && password !== fd.get('password2')) return showLogin('Passwords do not match.', true);
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>';
    try { await api('POST', kind === 'setup' ? '/api/auth/setup' : '/api/auth/login', { username, password }); boot(); }
    catch (err) { showLogin(err.message, kind === 'setup'); }
    return;
  }
  if (kind === 'add-admin') {
    try { await api('POST', '/api/admins', { username: fd.get('username'), password: fd.get('password') }); form.reset(); toast('Admin added.'); loadSettingsExtras(); }
    catch (err) { toast(err.message); }
    return;
  }
  if (kind === 'change-pw') {
    try { await api('POST', '/api/me/password', { current: fd.get('current'), password: fd.get('password') }); form.reset(); toast('Password changed.'); }
    catch (err) { toast(err.message); }
    return;
  }
  if (kind === 'add-meeting') {
    const date = fd.get('date');
    const title = String(fd.get('title') || '').trim() || 'General Meeting';
    const same = (state.meetings || []).find(m => m.date === date && m.title.toLowerCase() === title.toLowerCase());
    if (same) { ui.meetId = same.id; render(); return toast(`"${title}" on ${niceDate(date)} already exists — showing it.`); }
    try {
      const r = await api('POST', '/api/meetings', { date, title });
      ui.meetId = r.meeting; ui.meetSearch = '';
      applySnapshot(r);
      toast(`${title} (${niceDate(date)}) created. Mark who came.`);
    } catch (err) { toast(err.message); }
    return;
  }
  if (kind === 'meet-code') {
    const input = form.querySelector('input[name=code]');
    const code = String(fd.get('code') || '').trim();
    if (!code || !ui.meetId) return;
    try {
      const r = await api('POST', `/api/meetings/${ui.meetId}/mark`, { code, s: 'P' });
      applySnapshot(r);
      toast(`${r.server?.name || 'Server'} — Present`);
    } catch (err) { toast(err.message); }
    const box = document.querySelector('form[data-form="meet-code"] input[name=code]') || input;
    box.value = ''; box.focus(); // ready for the next card (handheld scanners type the code + Enter)
    return;
  }
  if (kind === 'add-leader') {
    const [parish, mass] = String(fd.get('mass') || '').split('|');
    try {
      const r = await api('POST', '/api/leaders', { username: fd.get('username'), password: fd.get('password'), parish, mass });
      state.leaders = r.leaders; toast('Leader account added.'); render();
    } catch (err) { toast(err.message); }
    return;
  }

  const exists = n => state.servers.some(a => a.name.toLowerCase() === n.toLowerCase());
  if (kind === 'add') {
    const name = fd.get('name').trim().replace(/\s+/g, ' ');
    if (!name) return;
    if (exists(name) && !confirm(`${name} is already on the roster. Add anyway?`)) return;
    state.servers.push({ id: uid(), name, parish: fd.get('parish'), role: fd.get('role'), contact: fd.get('contact').trim(), active: true, since: todayStr() });
    ui.fParish = fd.get('parish');
    save(); render();
    document.getElementById('nName').focus();
    toast(`${name} added — Active. Print their QR card with the “QR” button.`);
  } else if (kind === 'edit') {
    const s = byId(form.dataset.id);
    s.name = fd.get('name').trim() || s.name;
    s.parish = fd.get('parish'); s.role = fd.get('role'); s.contact = fd.get('contact').trim();
    ui.editing = null;
    save(); render();
  }
});

boot();
