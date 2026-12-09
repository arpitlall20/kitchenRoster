// Turns a week's shifts into plain text and HTML for messages and emails.
'use strict';
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const pad = (n) => String(n).padStart(2, '0');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function t12(t) { if (!t) return ''; let [h, m] = t.split(':').map(Number); const ap = h < 12 ? 'am' : 'pm'; h = h % 12 || 12; return h + (m ? ':' + pad(m) : '') + ap; }
function cell(c) { if (!c) return ''; if (c.k === 'off') return 'Off'; if (c.k === 'leave') return 'Leave'; return t12(c.s) + '–' + t12(c.e) + (c.s2 ? ' & ' + t12(c.s2) + '–' + t12(c.e2) : ''); }
function dayDate(week, i) { const [y, m, d] = week.split('-').map(Number); const x = new Date(y, m - 1, d + i); return x.getDate() + ' ' + x.toLocaleString('en-AU', { month: 'short' }); }
function weekTitle(week) { const [y, m, d] = week.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); }
function detail(c) { return cell(c) + (c.st ? ' (' + c.st + ')' : '') + (c.n ? ' - ' + c.n : ''); }

function personLine(s, shifts) {
  const row = shifts[s.id] || {};
  const parts = DAYS.map((d, i) => { const c = row[i]; return !c || c.k === 'off' ? null : d + ' ' + detail(c); }).filter(Boolean);
  return s.name + ': ' + (parts.length ? parts.join(', ') : 'no shifts this week');
}

function rosterText(shifts, week, people, kitchen, link) {
  const lines = [`${kitchen} roster`, `Week of ${weekTitle(week)}`, '', ...people.map((s) => personLine(s, shifts)), ''];
  if (link) lines.push('Roster online: ' + link);
  lines.push('Any problems with your shifts, let me know as soon as you can.');
  return lines.join('\n');
}

function personText(s, shifts, week, people, kitchen, link) {
  const row = shifts[s.id] || {};
  const mine = DAYS.map((d, i) => { const c = row[i]; return c && c.k !== 'off' ? `  ${LONG[i]} ${dayDate(week, i)}: ${detail(c)}` : null; }).filter(Boolean);
  return [`Hi ${s.name},`, '', `Your shifts for the week of ${weekTitle(week)}:`, ...(mine.length ? mine : ['  No shifts this week.']), '', '---', rosterText(shifts, week, people, kitchen, link)].join('\n');
}

function rosterHtml(s, shifts, week, people, kitchen, link) {
  const row = shifts[s.id] || {};
  const mine = DAYS.map((d, i) => { const c = row[i]; return c && c.k !== 'off' ? `<tr><td style="padding:6px 12px 6px 0"><b>${LONG[i]}</b> ${dayDate(week, i)}</td><td style="padding:6px 0">${esc(detail(c))}</td></tr>` : ''; }).join('');
  const th = 'style="text-align:left;padding:6px 8px;border-bottom:2px solid #c8341b;font-size:13px"';
  const td = 'style="padding:6px 8px;border-bottom:1px solid #e2e7ea;font-size:13px;white-space:nowrap"';
  const grid = `<table style="border-collapse:collapse;margin-top:8px"><tr><th ${th}>Staff</th>${DAYS.map((d, i) => `<th ${th}>${d} ${dayDate(week, i)}</th>`).join('')}</tr>` +
    people.map((p) => `<tr${p.id === s.id ? ' style="background:#fdeee9"' : ''}><td ${td}><b>${esc(p.name)}</b></td>${DAYS.map((d, i) => { const c = (shifts[p.id] || {})[i]; return `<td ${td}>${c ? esc(cell(c)) + (c.st ? '<br><span style="color:#5d656c">' + esc(c.st) + '</span>' : '') : ''}</td>`; }).join('')}</tr>`).join('') + '</table>';
  return `<div style="font-family:Arial,sans-serif;color:#17191b;max-width:760px">
<div style="background:#c8341b;color:#fff;padding:16px 20px;border-radius:10px 10px 0 0"><div style="font-size:13px;opacity:.85">${esc(kitchen)}</div><div style="font-size:22px;font-weight:bold">Roster for the week of ${esc(weekTitle(week))}</div></div>
<div style="padding:16px 20px;border:1px solid #e2e7ea;border-top:0;border-radius:0 0 10px 10px">
<p>Hi ${esc(s.name)}, here are your shifts:</p>
${mine ? `<table style="border-collapse:collapse">${mine}</table>` : '<p>No shifts this week.</p>'}
<p style="margin-top:20px;font-weight:bold">Full team roster</p><div style="overflow-x:auto">${grid}</div>
${link ? `<p style="margin-top:16px"><a href="${esc(link)}" style="color:#c8341b">Open your roster</a> to see it online or ask to swap or drop a shift.</p>` : ''}
<p style="color:#5d656c;font-size:13px">Any problems with your shifts, let your manager know as soon as you can.</p></div></div>`;
}

// Short text for SMS or WhatsApp: just this person's shifts and their link.
function smsText(s, shifts, week, kitchen, link) {
  const row = shifts[s.id] || {};
  const [y, m, d] = week.split('-').map(Number);
  const wk = new Date(y, m - 1, d).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
  const parts = DAYS.map((x, i) => { const c = row[i]; return c && c.k !== 'off' ? x + ' ' + cell(c) + (c.st ? ' ' + c.st : '') : null; }).filter(Boolean);
  return `${kitchen} roster, week of ${wk}. Hi ${s.name}, your shifts: ${parts.length ? parts.join(', ') : 'none this week'}.` + (link ? ` Roster and swap requests: ${link}` : '');
}

function dayLabel(week, i) { return LONG[i] + ' ' + dayDate(week, i); }

module.exports = { rosterText, personText, rosterHtml, smsText, dayLabel, cell, t12, weekTitle };
