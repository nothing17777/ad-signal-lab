/* Draws the exported results. No libraries and no network requests. */
'use strict';
const data = window.LAB_DATA;
const $ = (id) => document.getElementById(id);
const fmt = (n) => Math.round(n).toLocaleString('en-US');
const pct = (x) => `${(x * 100).toFixed(x < 0.1 ? 1 : 0)}%`;
const label = (campaign) => campaign.replace('cmp_', '');

/** Builds an SVG or HTML string; every value comes from data.js, never from a visitor. */
const tag = (name, attrs, body = '') =>
  `<${name} ${Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(' ')}>${body}</${name}>`;
const text = (x, y, body, attrs = {}) => tag('text', { x, y, ...attrs }, body);
const svg = (el, height, body, alt) => {
  el.innerHTML = tag('svg', { viewBox: `0 0 ${el.clientWidth} ${height}`, height, role: 'img', 'aria-label': alt }, body);
};
const tiles = (el, list) => {
  el.innerHTML = list.map(([name, value]) => `<div><dt>${name}</dt><dd>${value}</dd></div>`).join('');
};
const table = (el, head, rows) => {
  const row = (cells, cell) => `<tr>${cells.map((c) => `<${cell}>${c}</${cell}>`).join('')}</tr>`;
  el.innerHTML = `<thead>${row(head, 'th')}</thead><tbody>${rows.map((r) => row(r, 'td')).join('')}</tbody>`;
};

/** Horizontal bars with the label above each bar, so long names fit on a phone. */
function bars(el, items, alt) {
  const width = el.clientWidth;
  const max = Math.max(...items.map((i) => i.value));
  const body = items.map((item, i) => {
    const y = i * 42;
    const w = Math.max(2, (item.value / max) * width);
    return text(0, y + 13, item.name) + text(width, y + 13, fmt(item.value), { 'text-anchor': 'end', class: 'num' }) +
      tag('rect', { x: 0, y: y + 19, width: w, height: 14, rx: 3, class: `bar ${item.kind || ''}`, 'data-tip': item.tip });
  });
  svg(el, items.length * 42, body.join(''), alt);
}

function funnel() {
  const f = data.funnel;
  const t = f.totals;
  tiles($('intake'), [
    ['events received', fmt(t.received)],
    ['stored', fmt(t.accepted)],
    ['browser + server copies matched', fmt(t.matched_across_channels)],
    ['retries discarded', fmt(t.duplicates)],
    ['dropped by region policy', fmt(t.dropped_by_policy)],
    ['rejected as malformed', fmt(t.rejected)],
  ]);
  const names = { page_view: 'Visited a page', ad_view: 'Saw an ad', ad_click: 'Clicked an ad', add_to_cart: 'Added to cart', purchase: 'Bought' };
  bars($('stages'), f.stages.map((s) => ({ name: names[s.name], value: s.people, tip: `${fmt(s.people)} people\n${fmt(s.events)} events` })), 'People at each funnel step');
  const total = f.attributedClick + f.attributedView + f.unattributed;
  const part = (name, value, kind) => ({ name, value, kind, tip: `${fmt(value)} of ${fmt(total)} purchases (${pct(value / total)})` });
  bars($('credit'), [part('Credited to a click', f.attributedClick), part('Credited to a view only', f.attributedView, 'soft'), part('No ad credited', f.unattributed, 'none')], 'Purchases by attribution result');
}

function privacy() {
  const p = data.privacy;
  const slider = $('eps');
  const level = p.levels[slider.value];
  $('epsValue').textContent = `ε = ${level.epsilon}`;
  slider.setAttribute('aria-valuetext', `epsilon ${level.epsilon}`);
  tiles($('errors'), [
    ['average error in purchase counts', pct(level.countError)],
    ['average error in purchase value', pct(level.valueError)],
    [`results withheld (noisy count under ${p.minCount})`, pct(level.suppressed)],
  ]);
  table($('release'), ['campaign', 'true purchases', 'released', 'true value', 'released'], p.exact.map((e, i) => {
    const r = level.sample[i];
    return [label(e.campaign), fmt(e.count), r.count === null ? 'withheld' : fmt(r.count), `$${fmt(e.value)}`, r.valueDollars === null ? 'withheld' : `$${fmt(r.valueDollars)}`];
  }));
  curve(Number(slider.value));
}

function curve(selected) {
  const el = $('curve');
  const levels = data.privacy.levels;
  const width = el.clientWidth;
  const left = 40, right = width - 8, top = 22, bottom = 190;
  const x = (i) => left + 10 + (i / (levels.length - 1)) * (right - left - 20);
  const y = (v) => bottom - Math.min(v, 1) * (bottom - top);
  let body = '';
  for (const v of [0, 0.25, 0.5, 0.75, 1]) body += tag('line', { x1: left, x2: right, y1: y(v), y2: y(v), class: 'axis' }) + text(left - 6, y(v) + 4, pct(v).replace('.0', ''), { 'text-anchor': 'end', class: 'dim' });
  levels.forEach((l, i) => (body += text(x(i), bottom + 18, l.epsilon, { 'text-anchor': 'middle', class: 'dim' })));
  body += text(right, bottom + 36, 'ε', { 'text-anchor': 'end', class: 'dim' });
  body += tag('line', { x1: x(selected), x2: x(selected), y1: top, y2: bottom, class: 'limit' });
  for (const [key, cls] of [['valueError', 'dashed'], ['countError', '']]) {
    body += tag('polyline', { points: levels.map((l, i) => `${x(i)},${y(l[key])}`).join(' '), class: `line ${cls}` });
    body += tag('circle', { cx: x(selected), cy: y(levels[selected][key]), r: 5, class: 'dot' });
  }
  body += text(x(1) + 8, y(levels[1].valueError) - 6, 'value (dashed)') + text(right, y(levels.at(-1).countError) + 12, 'count (solid)', { 'text-anchor': 'end' });
  levels.forEach((l, i) => (body += tag('rect', { x: x(i) - 16, y: top, width: 32, height: bottom - top, class: 'hit', 'data-tip': `ε = ${l.epsilon}\ncount error ${pct(l.countError)}\nvalue error ${pct(l.valueError)}` })));
  svg(el, bottom + 42, body, 'Error falls as epsilon grows');
}

const FAULTS = {
  stops: ['A partner stops sending', 'Share of the usual volume that is missing'],
  double_send: ['A partner sends everything twice', 'Share of events that are duplicates'],
  time_zone: ['A time zone slips 7 hours', 'Minutes the typical delay has moved'],
  lost_identifiers: ['Identifiers go missing', 'Drop in share of purchases matched to a visitor'],
  renamed_field: ['A field gets renamed', 'Share of events with unexpected shape'],
};

function health() {
  $('panels').innerHTML = data.health.panels.map((p) => {
    const [title, measure] = FAULTS[p.fault];
    const delay = p.alertHour === null ? 'Not detected.' : `Alert ${p.alertHour - p.faultHour + 1} h after the fault began.`;
    return `<figure><figcaption><b>${title}</b>${p.source}: ${measure.toLowerCase()}. ${delay}</figcaption><div></div></figure>`;
  }).join('');
  data.health.panels.forEach((p, n) => {
    const el = $('panels').children[n].lastElementChild;
    const width = el.clientWidth;
    const bottom = 100, top = 14;
    const max = Math.max(...p.scores, p.rule.threshold * 1.25);
    const x = (hour) => ((hour - p.from) / (p.to - p.from - 1)) * width;
    const y = (v) => bottom - (Math.max(0, v) / max) * (bottom - top);
    let body = tag('line', { x1: 0, x2: width, y1: bottom, y2: bottom, class: 'axis' });
    body += tag('line', { x1: 0, x2: width, y1: y(p.rule.threshold), y2: y(p.rule.threshold), class: 'limit' });
    body += text(0, y(p.rule.threshold) - 5, `alert above ${p.rule.threshold}`, { class: 'dim' });
    body += tag('polyline', { points: p.scores.map((v, i) => `${x(p.from + i)},${y(v)}`).join(' '), class: 'line' });
    body += tag('line', { x1: x(p.faultHour), x2: x(p.faultHour), y1: top - 6, y2: bottom, class: 'fault' });
    body += text(x(p.faultHour) - 6, top - 2, 'fault', { 'text-anchor': 'end', class: 'dim' });
    if (p.alertHour !== null) body += tag('circle', { cx: x(p.alertHour), cy: y(p.scores[p.alertHour - p.from]), r: 6, class: 'alert', 'data-tip': `alert, day ${Math.floor(p.alertHour / 24) + 1}, ${p.alertHour % 24}:00` });
    for (const day of [8, 10, 12, 14]) body += text(x((day - 1) * 24), bottom + 16, `day ${day}`, { class: 'dim' });
    svg(el, bottom + 22, body, FAULTS[p.fault][0]);
  });
  const names = { volume: 'stops sending', duplicates: 'sends twice', lateness: 'time zone slips', match: 'identifiers lost', schema: 'field renamed' };
  table($('detection'), ['fault', 'caught within 48 h', 'typical hours', 'slowest', 'false alarms a week, per feed'],
    data.health.table.map((r) => [names[r.monitor], `${r.detected} of ${r.faults}`, r.medianHours, r.maxHours, r.falsePerWeek.toFixed(3)]));
}

function lift() {
  const el = $('liftChart');
  const width = el.clientWidth;
  const rows = data.lift;
  const min = Math.min(0, ...rows.map((r) => r.low));
  const max = Math.max(...rows.map((r) => Math.max(r.attributed, r.high)));
  const x = (v) => ((v - min) / (max - min)) * (width - 52);
  let body = '';
  rows.forEach((r, i) => {
    const top = i * 104;
    const bar = (value, dy, cls, what) =>
      tag('rect', { x: x(0), y: top + dy, width: Math.max(2, x(value) - x(0)), height: 16, rx: 3, class: `bar ${cls}`, 'data-tip': `${label(r.campaign)}: ${fmt(value)} ${what}` }) +
      text(x(value) + 6, top + dy + 13, fmt(value), { class: 'num' });
    const mid = top + 74;
    body += text(x(0), top + 14, label(r.campaign), { 'font-weight': 600 });
    body += bar(r.attributed, 22, '', 'people credited') + bar(r.trueIncremental, 40, 'caused', 'truly caused');
    body += tag('line', { x1: x(r.low), x2: x(r.high), y1: mid, y2: mid, class: 'whisker' });
    for (const end of [r.low, r.high]) body += tag('line', { x1: x(end), x2: x(end), y1: mid - 5, y2: mid + 5, class: 'whisker' });
    body += tag('circle', { cx: x(r.incremental), cy: mid, r: 5, class: 'point', 'data-tip': `estimate ${fmt(r.incremental)}\n95% interval ${fmt(r.low)} to ${fmt(r.high)}` });
  });
  body += tag('line', { x1: x(0), x2: x(0), y1: 20, y2: rows.length * 104 - 20, class: 'axis' });
  svg(el, rows.length * 104, body, 'Credited, truly caused and estimated buyers per campaign');
  table($('liftTable'), ['campaign', 'credited', 'truly caused', 'estimate', '95% interval'],
    rows.map((r) => [label(r.campaign), fmt(r.attributed), fmt(r.trueIncremental), fmt(r.incremental), `${fmt(r.low)} to ${fmt(r.high)}`]));
}

const draw = () => [funnel, privacy, health, lift].forEach((f) => f());

const slider = $('eps');
slider.max = data.privacy.levels.length - 1;
slider.value = data.privacy.levels.findIndex((l) => l.epsilon === 1);
slider.addEventListener('input', privacy);

const tip = $('tip');
document.addEventListener('pointermove', showTip);
document.addEventListener('pointerdown', showTip);
function showTip(event) {
  const message = event.target.dataset?.tip;
  tip.hidden = !message;
  if (!message) return;
  tip.textContent = message;
  tip.style.left = `${Math.min(event.clientX + 12, window.innerWidth - tip.offsetWidth - 8)}px`;
  tip.style.top = `${event.clientY + 14}px`;
}

let lastWidth = window.innerWidth;
window.addEventListener('resize', () => {
  if (window.innerWidth === lastWidth) return; // phones resize vertically while scrolling
  lastWidth = window.innerWidth;
  draw();
});
draw();
