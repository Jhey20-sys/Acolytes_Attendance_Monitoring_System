/* Unit tests for the admin website's logic (public/app.js). Run: npm test */
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, sampleState } = require('./helpers/load-app');

const fresh = (opts) => { const t = loadApp(opts); t.app.state = sampleState(); return t; };
const plain = v => JSON.parse(JSON.stringify(v)); // vm objects → plain objects for deepEqual

describe('Helpers', () => {
  const { app } = loadApp();
  it('fmtTime converts 24-hour times to 12-hour AM/PM', () => {
    assert.equal(app.fmtTime('06:00'), '6:00 AM');
    assert.equal(app.fmtTime('12:30'), '12:30 PM');
    assert.equal(app.fmtTime('00:15'), '12:15 AM');
    assert.equal(app.fmtTime('16:05'), '4:05 PM');
  });
  it('massName gives ordinal Mass names', () => {
    assert.equal(app.massName(0), 'First Mass');
    assert.equal(app.massName(2), 'Third Mass');
    assert.equal(app.massName(9), '#10 Mass');
  });
  it('addDays crosses month and year boundaries', () => {
    assert.equal(app.addDays('2026-11-30', 1), '2026-12-01');
    assert.equal(app.addDays('2026-12-31', 1), '2027-01-01');
    assert.equal(app.addDays('2026-03-01', -1), '2026-02-28');
  });
  it('esc escapes HTML special characters', () => {
    assert.equal(app.esc(`<b>"Tom" & 'Jerry'</b>`), '&lt;b&gt;&quot;Tom&quot; &amp; &#39;Jerry&#39;&lt;/b&gt;');
    assert.equal(app.esc(null), '');
  });
  it('keyOf and splitKey round-trip an attendance key', () => {
    const k = app.keyOf('2026-11-15', 'agusan', 'm1');
    assert.equal(k, '2026-11-15#agusan#m1');
    assert.deepEqual(plain(app.splitKey(k)), { date: '2026-11-15', parish: 'agusan', mass: 'm1' });
  });
  it('secondMeeting finds the 2nd Sunday of the month', () => {
    const { app: a } = fresh();
    assert.equal(a.secondMeeting('2026-11'), '2026-11-08'); // Nov 1, 2026 is a Sunday
    assert.equal(a.secondMeeting('2026-12'), '2026-12-13');
  });
});

describe('CSV reading and writing', () => {
  const { app } = loadApp();
  it('parses quoted fields, escaped quotes and CRLF line endings', () => {
    const rows = app.parseCsv('Name,Note\r\n"Dela Cruz, Juan","He said ""hi"""\r\n');
    assert.deepEqual(plain(rows), [['Name', 'Note'], ['Dela Cruz, Juan', 'He said "hi"']]);
  });
  it('detects semicolon and tab delimiters (Excel regional settings)', () => {
    assert.deepEqual(plain(app.parseCsv('Name;Role\nAna;Juniors')), [['Name', 'Role'], ['Ana', 'Juniors']]);
    assert.deepEqual(plain(app.parseCsv('Name\tRole\nAna\tJuniors')), [['Name', 'Role'], ['Ana', 'Juniors']]);
  });
  it('strips a UTF-8 BOM, trims cells and skips blank rows', () => {
    assert.deepEqual(plain(app.parseCsv('﻿Name, Role \n\n , \n Ana , Juniors\n')), [['Name', 'Role'], ['Ana', 'Juniors']]);
  });
  it('toCsv quotes every cell, escapes quotes and adds a BOM for Excel', () => {
    assert.equal(app.toCsv([['a', 'b"c'], [1, null]]), '﻿"a","b""c"\r\n"1",""');
  });
});

describe('Mass cell parsing (CSV "Mass" column)', () => {
  const { app } = loadApp();
  const cases = [
    ['1st Mass', { index: 0 }], ['Second Mass', { index: 1 }], ['3', { index: 2 }], ['m2', { index: 1 }],
    ['Mass 2', { index: 1 }], ['8:00 AM', { time: '08:00' }], ['8am', { time: '08:00' }],
    ['4:00 p.m.', { time: '16:00' }], ['16:00', { time: '16:00' }], ['12:00 AM', { time: '00:00' }],
    ['Sat 5:30 PM', { day: 6, time: '17:30' }], ['First Mass (Sunday 6:00 AM)', { day: 0, time: '06:00' }],
  ];
  for (const [input, expected] of cases) {
    it(`reads "${input}"`, () => assert.deepEqual(plain(app.parseMassCell(input)), expected));
  }
  it('returns null for empty or unreadable values', () => {
    assert.equal(app.parseMassCell(''), null);
    assert.equal(app.parseMassCell('whenever'), null);
    assert.equal(app.parseMassCell('9th Mass'), null); // only 8 Masses per parish are allowed
  });
});

describe('CSV import', () => {
  it('adds new servers with parish and role matched by name', () => {
    const { app } = fresh();
    app.importCsv('Name,Chapel,Role,Contact\nAna Lim,agusan,Elder,0917\nRico Tan,TABLON,juniors,');
    const s = plain(app.state.servers).map(x => [x.name, x.parish, x.role, x.contact, x.active]);
    assert.deepEqual(s, [['Ana Lim', 'agusan', 'Elders', '0917', true], ['Rico Tan', 'tablon', 'Juniors', '', true]]);
  });
  it('joins First / Middle / Last name columns', () => {
    const { app } = fresh();
    app.importCsv('First Name,Middle,Last Name,Parish\nJuan,A.,Dela Cruz,Agusan');
    assert.equal(app.state.servers[0].name, 'Juan A. Dela Cruz');
  });
  it('does not duplicate names already in the roster or repeated in the file', () => {
    const { app } = fresh();
    app.state.servers.push({ id: 'old', name: 'Juan Dela Cruz', parish: 'agusan', role: '', active: true });
    app.importCsv('Name,Parish,Role\njuan dela cruz,Agusan,Seniors\nAna,Agusan,Juniors\nANA,Agusan,Juniors');
    assert.deepEqual(plain(app.state.servers).map(x => x.name), ['Juan Dela Cruz', 'Ana']);
    assert.equal(app.state.servers[0].role, 'Seniors', 'missing role of an existing server is filled in');
  });
  it('puts servers on Mass teams by number, ordinal or time, effective today', () => {
    const { app } = fresh();
    app.importCsv('Name,Parish,Role,Mass\nA,Agusan,Elders,1st Mass\nB,Agusan,Seniors,2\nC,Agusan,Juniors,4:00 PM\nD,Tablon,Juniors,First');
    const id = n => app.state.servers.find(s => s.name === n).id;
    const ag = app.state.schedules.agusan[0];
    assert.equal(ag.from, app.ymd(new Date()));
    assert.deepEqual(plain(ag.teams), { m1: [id('A')], m2: [id('B')], m3: [id('C')] });
    assert.deepEqual(plain(app.state.schedules.tablon[0].teams), { m1: [id('D')] });
  });
  it('moves an existing team member and keeps servers not in the file on their team', () => {
    const { app } = fresh();
    app.state.servers.push({ id: 'x', name: 'Xavier', parish: 'agusan', role: 'Elders', active: true },
      { id: 'y', name: 'Yna', parish: 'agusan', role: 'Juniors', active: true });
    app.state.schedules.agusan = [{ id: 'e0', from: '2026-01-01', generatedAt: '2026-01-01T00:00:00Z', teams: { m1: ['x', 'y'], m2: [], m3: [] } }];
    app.importCsv('Name,Parish,Mass\nXavier,Agusan,3rd');
    const entries = app.state.schedules.agusan;
    assert.equal(entries.length, 2, 'the old schedule is kept as history');
    assert.deepEqual(plain(entries[0].teams), { m1: ['x', 'y'], m2: [], m3: [] }, 'history unchanged');
    assert.deepEqual(plain(entries[1].teams), { m1: ['y'], m2: [], m3: ['x'] });
  });
  it('creates missing chapels and Masses', () => {
    const { app } = fresh();
    app.importCsv('Name,Chapel,Mass\nKim,San Isidro Chapel,Saturday 5:00 PM\nLea,Agusan,4th Mass\nMia,Sta. Cruz,');
    const p = plain(app.state.settings.parishes);
    const si = p.find(x => x.name === 'San Isidro Chapel');
    assert.ok(si, 'new chapel created');
    assert.equal(si.id, 'san-isidro-chapel');
    assert.deepEqual(si.masses.map(m => [m.day, m.time]), [[6, '17:00']]);
    assert.equal(p.find(x => x.id === 'agusan').masses.length, 4, '4th Mass added to Agusan');
    assert.equal(p.find(x => x.name === 'Sta. Cruz').masses.length, 1, 'a chapel without a Mass gets one default Mass');
    for (const x of p) for (const m of x.masses) assert.match(m.id, /^[\w-]{1,20}$/, 'Mass ids pass the server\'s validation');
  });
  it('changes nothing when the admin cancels the confirmation', () => {
    const { app, log } = fresh({ confirm: false });
    const before = JSON.stringify(app.state);
    app.importCsv('Name,Chapel,Mass\nKim,New Chapel,1st');
    assert.equal(JSON.stringify(app.state), before);
    assert.equal(log.saves, 0);
    assert.equal(log.confirms.length, 1);
  });
  it('shows a clear summary before importing', () => {
    const { app, log } = fresh();
    app.importCsv('Name,Parish,Mass\nA,Agusan,1st\nB,Agusan,whenever\nC,,');
    const msg = log.confirms[0];
    assert.match(msg, /Add 3 new server/);
    assert.match(msg, /Put 1 server\(s\) on Mass teams in Agusan/);
    assert.match(msg, /1 Mass value\(s\) could not be read/);
    assert.match(msg, /1 row\(s\) have no parish/);
  });
  it('rejects a file without a Name column', () => {
    const { app, log } = fresh();
    app.importCsv('Parish,Role\nAgusan,Juniors');
    assert.equal(app.state.servers.length, 0);
    assert.match(log.toasts.at(-1), /Could not find a Name column/);
  });
});

describe('Team shuffle', () => {
  function withServers(n, roles = ['Elders', 'Seniors', 'Juniors']) {
    const t = fresh();
    for (let i = 0; i < n; i++) t.app.state.servers.push({ id: `s${i}`, name: `S${i}`, parish: 'agusan', role: roles[i % roles.length], active: true });
    return t;
  }
  it('puts every active server on exactly one team, with balanced team sizes', () => {
    const { app } = withServers(14);
    assert.equal(app.shuffleParish('agusan', '2026-11-16'), 0, 'nobody left out');
    const teams = Object.values(plain(app.state.schedules.agusan[0].teams));
    const all = teams.flat();
    assert.equal(all.length, 14);
    assert.equal(new Set(all).size, 14);
    const sizes = teams.map(t => t.length);
    assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1, `sizes ${sizes}`);
  });
  it('spreads each role evenly over the Masses', () => {
    const { app } = withServers(9);
    app.shuffleParish('agusan', '2026-11-16');
    const role = id => app.state.servers.find(s => s.id === id).role;
    for (const team of Object.values(app.state.schedules.agusan[0].teams)) {
      assert.deepEqual(plain(team.map(role)).sort(), ['Elders', 'Juniors', 'Seniors']);
    }
  });
  it('leaves out inactive servers and servers of other parishes', () => {
    const { app } = withServers(6);
    app.state.servers[0].active = false;
    app.state.servers.push({ id: 'other', name: 'Other', parish: 'tablon', role: 'Juniors', active: true });
    app.shuffleParish('agusan', '2026-11-16');
    const all = Object.values(app.state.schedules.agusan[0].teams).flat();
    assert.ok(!all.includes('s0') && !all.includes('other'));
    assert.equal(all.length, 5);
  });
  it('moves people off their previous team', () => {
    const { app } = withServers(6);
    app.shuffleParish('agusan', '2026-10-01');
    const first = plain(app.state.schedules.agusan[0].teams);
    app.shuffleParish('agusan', '2026-11-16');
    const second = plain(app.state.schedules.agusan.find(e => e.from === '2026-11-16').teams);
    const stayed = Object.entries(second).reduce((n, [m, ids]) => n + ids.filter(id => first[m].includes(id)).length, 0);
    assert.equal(stayed, 0);
  });
  it('gives each Mass the number of servers it needs, and the blank ones share the rest', () => {
    const { app } = withServers(20);
    const [m1, m2, m3] = app.state.settings.parishes.find(p => p.id === 'agusan').masses;
    m1.size = 6; m2.size = 4;
    assert.equal(app.shuffleParish('agusan', '2026-11-16'), 0);
    const t = plain(app.state.schedules.agusan[0].teams);
    assert.deepEqual([t[m1.id].length, t[m2.id].length, t[m3.id].length], [6, 4, 10]);
  });
  it('leaves extra servers out when every Mass is full, and still spreads the roles', () => {
    const { app } = withServers(18);
    const masses = app.state.settings.parishes.find(p => p.id === 'agusan').masses;
    masses.forEach(m => { m.size = 3; });
    assert.equal(app.shuffleParish('agusan', '2026-11-16'), 9);
    const role = id => app.state.servers.find(s => s.id === id).role;
    for (const team of Object.values(app.state.schedules.agusan[0].teams)) {
      assert.deepEqual(plain(team.map(role)).sort(), ['Elders', 'Juniors', 'Seniors']);
    }
  });
  it('only fills the ticked Masses', () => {
    const { app } = withServers(9);
    const [m1, m2, m3] = app.state.settings.parishes.find(p => p.id === 'agusan').masses;
    app.shuffleParish('agusan', '2026-11-16', [m1.id, m3.id]);
    const t = plain(app.state.schedules.agusan[0].teams);
    assert.equal(t[m2.id].length, 0);
    assert.equal(t[m1.id].length + t[m3.id].length, 9);
  });
  it('refuses to shuffle a parish without active servers', () => {
    const { app, log } = fresh();
    assert.equal(app.shuffleParish('puerto', '2026-11-16'), false);
    assert.match(log.toasts.at(-1), /No active servers/);
  });
});

describe('Archive / remove attendance logs (panel logic)', () => {
  function withLogs() {
    const t = fresh();
    const s = t.app.state;
    s.servers.push({ id: 'a', name: 'Ana', parish: 'agusan', role: 'Elders', active: true });
    s.attendance = {
      '2026-10-04#agusan#m1': { a: { s: 'P' } },
      '2026-11-01#agusan#m1': { a: { s: 'A' } },
      '2026-11-01#tablon#m1': { a: { s: 'P', pending: true } },
    };
    s.submissions = { '2026-11-08#agusan#m2': { by: '2ndmass', at: '2026-11-08T02:00:00Z' } };
    s.archiveIndex = { '2026-09-06#agusan#m1': 1 };
    return t;
  }
  it('selects logs by parish and inclusive date range, including submitted reports without marks', () => {
    const { app } = withLogs();
    Object.assign(app.ui, { logParish: 'agusan', logFrom: '2026-11-01', logTo: '2026-11-08' });
    assert.deepEqual(plain(app.logKeys('active')), ['2026-11-01#agusan#m1', '2026-11-08#agusan#m2']);
    Object.assign(app.ui, { logParish: '', logFrom: '', logTo: '' });
    assert.equal(app.logKeys('active').length, 4);
    assert.deepEqual(plain(app.logKeys('archive')), ['2026-09-06#agusan#m1']);
  });
  it('describes the selection in plain words', () => {
    const { app } = withLogs();
    Object.assign(app.ui, { logParish: 'agusan', logFrom: '2026-11-01', logTo: '2026-11-01' });
    assert.match(app.logFilterLabel(), /^Agusan on /);
    Object.assign(app.ui, { logParish: '', logFrom: '', logTo: '' });
    assert.equal(app.logFilterLabel(), 'all parishes, all dates');
  });
  it('shows counts and warns about records waiting for approval', () => {
    const { app } = withLogs();
    Object.assign(app.ui, { logParish: '', logFrom: '2026-11-01', logTo: '2026-11-30' });
    const html = app.logsPanel();
    assert.match(html, /3 Mass log\(s\), 2 mark\(s\)/);
    assert.match(html, /1 waiting for approval/);
    assert.match(html, /Archive 3 log\(s\)/);
    assert.match(html, /1 archived Mass log\(s\) in total/);
  });
  it('downloads the archive as CSV, one row per mark', () => {
    const { app } = withLogs();
    const csv = app.archiveCsv({
      attendance: { '2026-09-06#agusan#m1': { a: { s: 'E', reason: 'Sick', by: '1stmass' } } },
      submissions: { '2026-09-06#agusan#m1': { by: '1stmass', at: '2026-09-06T01:00:00Z' } },
      archivedAt: { '2026-09-06#agusan#m1': '2026-11-15T04:00:00Z' },
    });
    const lines = csv.replace(/^﻿/, '').split('\r\n');
    assert.equal(lines.length, 2);
    assert.match(lines[0], /^"Date","Parish \/ Chapel","Mass","Name"/);
    assert.match(lines[1], /^"2026-09-06","Agusan","First Mass · Sunday 6:00 AM","Ana","Elders","Excused","","Sick","1stmass"/);
  });
});

describe('Monthly statistics', () => {
  it('counts Present / Absent / Excused per month and ignores pending records', () => {
    const { app } = fresh();
    app.state.attendance = {
      '2026-11-01#agusan#m1': { a: { s: 'P' }, b: { s: 'A' }, c: { s: 'E' }, d: { s: 'P', pending: true } },
      '2026-11-08#agusan#m1': { a: { s: 'P' }, b: { s: 'A' } },
      '2026-10-25#agusan#m1': { a: { s: 'A' } },
    };
    const { tot, per } = plain(app.monthStats('2026-11'));
    assert.deepEqual(tot, { P: 2, A: 2, E: 1 });
    assert.deepEqual(per.a, { P: 2, A: 0, E: 0 });
    assert.equal(per.d, undefined);
  });
});

describe('Analytics', () => {
  it('splits a range into weeks (Sunday to Saturday) or months, and the period before it', () => {
    const { app } = fresh();
    const w = plain(app.rangePeriods('w12', '2026-12-30'));
    assert.equal(w.length, 12);
    assert.deepEqual([w[11].from, w[11].to, w[0].from], ['2026-12-27', '2027-01-02', '2026-10-11']);
    assert.equal(plain(app.rangePeriods('w12', '2026-12-30', 1))[11].to, '2026-10-10');
    const m = plain(app.rangePeriods('m6', '2026-02-15'));
    assert.deepEqual([m[0].from, m[5].from], ['2025-09-01', '2026-02-01']);
  });
  it('works out counts and the attendance rate, by parish and Mass, without pending records', () => {
    const { app } = fresh();
    app.state.attendance = {
      '2026-11-01#agusan#m1': { a: { s: 'P' }, b: { s: 'P' }, c: { s: 'A' }, d: { s: 'P', pending: true } },
      '2026-11-07#tablon#m1': { e: { s: 'E' } },
      '2026-11-08#agusan#m2': { a: { s: 'A' } },
    };
    assert.deepEqual(plain(app.periodStats('2026-11-01', '2026-11-07')), { P: 2, A: 1, E: 1, total: 4, rate: 50 });
    assert.equal(app.periodStats('2026-11-01', '2026-11-30', 'agusan').total, 4);
    assert.equal(app.periodStats('2026-11-01', '2026-11-30', 'agusan', 'm2').rate, 0);
    assert.equal(app.periodStats('2026-12-01', '2026-12-31').rate, null);
  });
  it('uses round whole-number axis steps that cover the highest value', () => {
    const { app } = fresh();
    for (const max of [0, 1, 3, 4, 7, 23, 100, 101, 999]) {
      const t = plain(app.axisTicks(max));
      assert.ok(t[t.length - 1] >= max && t.length <= 6 && t.every(Number.isInteger), `${max}: ${t}`);
    }
  });
  it('breaks the line where there are no records', () => {
    const { app } = fresh();
    const points = ['a', 'b', 'c', 'd'].map(l => ({ label: l, full: l }));
    const html = app.lineChart({ title: 't', points, series: [{ name: 'Rate', c: 1, values: [50, null, 60, 70] }], ticks: [0, 100] });
    assert.equal(/ d="([^"]*)"/.exec(html)[1].match(/M/g).length, 2);
    assert.doesNotMatch(html, /NaN|undefined/);
  });
  it('shows a period without records as a gap, not as zero', () => {
    const { app } = fresh();
    const [now, , before] = plain(app.rangePeriods('w12')).reverse();
    app.state.attendance = { [`${now.from}#agusan#m1`]: { a: { s: 'P' } }, [`${before.from}#agusan#m1`]: { a: { s: 'P' } } };
    for (const [, d] of app.viewAnalytics().matchAll(/<path class="c\d" d="([^"]*)"/g)) assert.equal(d.match(/M/g).length, 2);
  });
  it('shows the page with and without records, and escapes parish names', () => {
    const { app } = fresh();
    assert.match(app.viewAnalytics(), /No attendance records in this period yet/);
    app.state.settings.parishes[0].name = '<b>X</b>';
    app.state.attendance = { [`${app.ymd(new Date())}#agusan#m1`]: { a: { s: 'P' } } };
    for (const pid of ['', 'agusan']) {
      app.ui.anParish = pid;
      const html = app.viewAnalytics();
      assert.match(html, /100%/);
      assert.doesNotMatch(html, /<b>X<\/b>|NaN|undefined/);
    }
  });
});

describe('Excuse rule (2 excuses = 1 absence)', () => {
  it('counts every 2 excuses as 1 absence by default, rounding down', () => {
    const { app } = fresh();
    assert.equal(app.countedAbsences(0, 1), 0);
    assert.equal(app.countedAbsences(0, 2), 1);
    assert.equal(app.countedAbsences(1, 3), 2);
    assert.equal(app.countedAbsences(2, 5), 4);
    assert.match(app.excuseRuleText(), /every 2 excuses count as 1 absence/);
  });
  it('follows the setting, and 0 turns the rule off', () => {
    const { app } = fresh();
    app.state.settings.excusesPerAbsence = 3;
    assert.equal(app.countedAbsences(1, 6), 3);
    app.state.settings.excusesPerAbsence = 0;
    assert.equal(app.countedAbsences(1, 6), 1);
    assert.match(app.excuseRuleText(), /never count/);
  });
  it('adds a "Counted absences" column to the monthly report', () => {
    const { app } = fresh();
    app.state.servers = [{ id: 'a', name: 'Ana', parish: 'agusan', role: 'Juniors', active: true }];
    app.state.attendance = {
      '2026-11-01#agusan#m1': { a: { s: 'E' } }, '2026-11-08#agusan#m1': { a: { s: 'E' } },
      '2026-11-15#agusan#m1': { a: { s: 'A' } }, '2026-11-22#agusan#m1': { a: { s: 'E' } },
    };
    const row = app.reportRows('2026-11')[0];
    assert.deepEqual([row.A, row.E, row.C], [1, 3, 2]);
    app.ui.repMonth = '2026-11';
    assert.match(app.viewReports(), /Counted absences/);
  });
});

describe('General meetings', () => {
  const meeting = (id, date, records) => ({ id, date, title: 'General Meeting', notes: '', created: `${date}T10:00:00Z`, by: 'admin', records });
  it('totals each server\'s meetings for a year, with counted absences, most absences first', () => {
    const { app } = fresh();
    app.state.servers = [
      { id: 'a', name: 'Ana', parish: 'agusan', role: 'Juniors', active: true },
      { id: 'b', name: 'Ben', parish: 'tablon', role: 'Seniors', active: true },
      { id: 'c', name: 'Carl', parish: 'agusan', role: 'Elders', active: false }, // inactive, never marked → left out
    ];
    app.state.meetings = [
      meeting('m1', '2026-01-11', { a: { s: 'P' }, b: { s: 'E' } }),
      meeting('m2', '2026-02-08', { a: { s: 'P' }, b: { s: 'E' } }),
      meeting('m3', '2026-03-08', { a: { s: 'A' }, b: { s: 'A' } }),
      meeting('m0', '2025-12-14', { a: { s: 'A' } }), // other year
    ];
    assert.equal(app.meetingYearStats('2026').held.length, 3);
    const rows = plain(app.meetingSummaryRows('2026')).map(r => [r.s.name, r.P, r.A, r.E, r.C]);
    assert.deepEqual(rows, [['Ben', 0, 1, 2, 2], ['Ana', 2, 1, 0, 1]]);
    app.ui.meetParish = 'agusan';
    assert.deepEqual(plain(app.meetingSummaryRows('2026')).map(r => r.s.name), ['Ana']);
  });
  it('suggests the latest meeting day on or before today for a new meeting', () => {
    const { app } = fresh();
    const d = app.lastMeetingDay();
    assert.equal(new Date(`${d}T12:00:00`).getDay(), 0); // meetingDay 0 = Sunday
    assert.ok(d <= app.ymd(new Date()));
  });
  it('renders the tab with the meeting, the QR code box and the yearly summary', () => {
    const { app } = fresh();
    app.state.servers = [{ id: 'a', name: 'Ana', parish: 'agusan', role: 'Juniors', active: true }];
    app.state.meetings = [meeting('m1', '2026-01-11', { a: { s: 'P' } })];
    const html = app.viewMeetings();
    assert.match(html, /General Meetings/);
    assert.match(html, /data-form="meet-code"/);
    assert.match(html, /Meeting attendance/);
    assert.equal(app.ui.meetId, 'm1');
    assert.match(fresh().app.viewMeetings(), /No general meetings yet/);
  });
});

describe('verse of the day', () => it('stays the same all day, changes the next day, and every verse gets a turn', () => {
  const { app } = loadApp();
  const day = (n, h = 0) => app.verseOf(new Date(2026, 11, 1 + n, h));
  assert.deepEqual(day(0, 0), day(0, 23));
  assert.notDeepEqual(day(0), day(1));
  assert.equal(new Set(app.VERSES.map((_, n) => day(n)[0])).size, app.VERSES.length); // also crosses into the new year
  for (const [ref, text] of app.VERSES) assert.ok(/\d+:\d+$/.test(ref) && text, ref);
}));

describe('servers grouped by rank', () => {
  function mixed() {
    const { app } = fresh();
    app.state.servers = [['Zed', 'Juniors'], ['Ana', 'Juniors'], ['Yen', 'Elders'], ['Noel', ''], ['Bea', 'Elders'], ['Carl', 'Seniors']]
      .map(([name, role]) => ({ id: name, name, parish: 'agusan', role, active: true }));
    return app;
  }
  const order = ['Elders', 'Bea', 'Yen', 'Seniors', 'Carl', 'Juniors', 'Ana', 'Zed', 'No role', 'Noel'];
  const inOrder = (text, words) => words.reduce((from, w) => { const i = text.indexOf(w, from); assert.ok(i >= 0, `${w} is missing or out of order`); return i + w.length; }, 0);

  it('sorts by rank, then A to Z, with no role last', () => {
    assert.deepEqual(plain(mixed().sortedServers()).map(s => s.name), ['Bea', 'Yen', 'Carl', 'Ana', 'Zed', 'Noel']);
  });
  it('shows the groups in the roster, attendance, schedule text, meetings and reports', () => {
    const app = mixed();
    const team = app.state.servers.map(s => s.id);
    const html = app.viewRoster();
    inOrder(html.slice(html.indexOf('class="rank"')), order);
    const p = app.state.settings.parishes[0];
    app.state.schedules = { agusan: [{ id: 'e', from: '2026-01-01', generatedAt: '', teams: { [p.masses[0].id]: team } }] };
    inOrder(app.attendanceCard(p, { ...p.masses[0], i: 0 }, '2026-01-04'), order);
    inOrder(app.scheduleText('agusan', app.state.schedules.agusan[0]), order);
    app.state.meetings = [{ id: 'm', date: '2026-01-11', title: 'M', created: '', records: {} }];
    const meet = app.viewMeetings();
    inOrder(meet.slice(meet.indexOf('class="rank"')), order);
    const rep = app.viewReports();
    inOrder(rep.slice(rep.indexOf('rank-row')), order);
    app.ui.repSort = 'present';
    assert.doesNotMatch(app.viewReports(), /rank-row/); // "most present first" ranks everyone together
  });
});
