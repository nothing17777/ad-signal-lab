import { causedPerDollar, market, PRICES } from './lib/game.js';
import { estimateLift } from './lib/incrementality.js';

const $ = (id) => document.getElementById(id), BUDGET = 12000, WEEKS = 4;
const NAMES = [['Retargeting', 'People who already visited the shop'], ['Search ads', 'People searching for the product'], ['Video ads', 'People watching short videos'], ['New shoppers', 'People who never heard of the shop']];
const worker = new Worker('worker.js', { type: 'module' });
const money = (n) => `$${Math.round(n).toLocaleString('en-US')}`, count = (n) => Math.round(n).toLocaleString('en-US');
let game, run = 0, seed = 1, busy = false;

const rows = NAMES.map(([name, about], i) => {
  const row = document.createElement('div'); row.className = 'campaign';
  row.innerHTML = `<div><label>${name}<output></output><input type="range" min="0" max="${BUDGET}" step="250"></label><small>${about}</small></div><div class="bars"></div>`;
  $('rows').append(row);
  const input = row.querySelector('input');
  input.addEventListener('input', () => { give(i, +input.value); drawSpend(); });
  return { input, out: row.querySelector('output'), bars: row.querySelector('.bars') };
});

// Moving one slider takes the money from the others in proportion.
function give(i, value) {
  const rest = game.spend.reduce((s, v, k) => (k === i ? s : s + v), 0), left = BUDGET - value;
  game.spend = game.spend.map((v, k) => (k === i ? value : rest ? (v / rest) * left : left / 3));
}
function drawSpend() { rows.forEach(({ input, out }, i) => { if (document.activeElement !== input || +input.value !== game.spend[i]) input.value = game.spend[i]; out.textContent = money(game.spend[i]); }); }

function bar(kind, value, scale, range) {
  const x = (v) => Math.max(0, Math.min(100, (v / scale) * 100));
  const lines = range ? `<line x1="${x(range[0])}%" x2="${x(range[1])}%" y1="10" y2="10"/>` : '';
  return `<div class="bar ${kind}"><svg aria-hidden="true"><rect width="${x(value)}%" height="20"/>${lines}</svg><b>${value < 0 ? '−' : ''}${Math.abs(value).toFixed(0)}</b></div>`;
}
function measured(i) {
  const t = game.total[i], per = 1000 / t.spend;
  if (!t.spend) return null;
  const lift = t.held.users && t.treated.users ? estimateLift(t.treated, t.held) : null;
  // The estimate only covers weeks with a test group, so divide by what those weeks cost.
  const testPer = t.testSpend ? 1000 / t.testSpend : 0;
  return { credit: t.credited * per, lift: lift && { value: lift.incremental * testPer, low: lift.low * testPer, high: lift.high * testPer }, truth: t.caused * per };
}
function draw() {
  const done = game.week >= WEEKS, all = game.total.map((_, i) => measured(i));
  const scale = Math.max(40, ...all.flatMap((m) => (m ? [m.credit, m.truth * 1.1, (m.lift?.value ?? 0) * 1.25] : [])));
  rows.forEach(({ bars, input }, i) => {
    const m = all[i];
    bars.innerHTML = !m ? `<p>${game.week ? 'No money spent here yet.' : 'No results yet.'}</p>` : bar('credit', m.credit, scale) + (m.lift ? bar('test', m.lift.value, scale, [m.lift.low, m.lift.high]) : '') + (done ? bar('truth', m.truth, scale) : '');
    input.disabled = done;
  });
  $('n-week').textContent = done ? 'Done' : `${game.week + 1} of ${WEEKS}`;
  $('n-spent').textContent = money(game.week * BUDGET); $('n-credit').textContent = count(game.total.reduce((s, t) => s + t.credited, 0)); $('n-people').textContent = count(game.people);
  $('run').textContent = done ? 'Play a new market' : `Run week ${game.week + 1}`;
  $('key-truth').hidden = $('result').hidden = !done; $('hold').disabled = $('even').disabled = done;
  if (!game.week) $('status').textContent = 'Choose where the money goes, then run the first week.';
  else if (!done) $('status').textContent = +$('hold').value || all.some((m) => m?.lift) ? 'Move the money toward what the test group says, then run the next week.' : 'You only see credited sales. Add a test group to see what the ads caused.';
  else finish();
}
function finish() {
  const worth = game.campaigns.map((c, i) => causedPerDollar(c, PRICES[i])), best = Math.max(...worth);
  const plans = [['You', game.yours, 'you'], ['Trusting the credit', game.rival, ''], ['Best possible plan', best * BUDGET * WEEKS, '']];
  $('race').innerHTML = plans.map(([name, value, kind]) => `<div class="${kind}"><span>${name}</span><svg aria-hidden="true"><rect width="${(value / plans[2][1]) * 100}%" height="28"/></svg><b>${count(value)}</b></div>`).join('');
  const gap = Math.round((game.yours / game.rival - 1) * 100), winner = NAMES[worth.indexOf(best)][0];
  $('status').textContent = `${winner} worked best. ` + (gap > 0 ? `You caused ${gap}% more sales than an advertiser who trusted the credit.` : gap < 0 ? `An advertiser who trusted the credit caused ${Math.round((game.rival / game.yours - 1) * 100)}% more sales than you.` : 'You tied with an advertiser who trusted the credit.');
}
function start(marketSeed) {
  run += 1; busy = false; $('run').disabled = false;
  const arm = () => ({ users: 0, converters: 0 });
  game = { campaigns: market(marketSeed), spend: Array(4).fill(BUDGET / 4), rivalSpend: Array(4).fill(BUDGET / 4), week: 0, people: 0, yours: 0, rival: 0, rivalCredit: Array(4).fill(0), rivalTotal: Array(4).fill(0), total: NAMES.map(() => ({ spend: 0, testSpend: 0, credited: 0, caused: 0, treated: arm(), held: arm() })) };
  drawSpend(); draw();
}
$('run').addEventListener('click', () => {
  if (game.week >= WEEKS) { start(1 + Math.floor(Math.random() * 1e9)); scrollTo({ top: 0, behavior: 'smooth' }); return; }
  if (busy) return;
  busy = true; $('run').disabled = true; $('run').textContent = 'Shoppers are shopping…';
  game.sent = { spend: [...game.spend], holdout: $('hold').value / 100 };
  worker.postMessage({ run, seed: seed++, campaigns: game.campaigns, spend: game.sent.spend, holdout: game.sent.holdout, rivalSpend: game.rivalSpend });
});
worker.onmessage = ({ data }) => {
  if (data.run !== run) return;
  const { spend, holdout } = game.sent, worth = game.campaigns.map((c, i) => causedPerDollar(c, PRICES[i]));
  data.yours.forEach((r, i) => {
    const t = game.total[i];
    t.spend += spend[i]; t.credited += r.credited; t.caused += r.caused; game.people += Math.round(spend[i] / PRICES[i]);
    if (holdout) { t.testSpend += spend[i]; for (const k of ['treated', 'held']) { t[k].users += r[k].users; t[k].converters += r[k].converters; } }
    game.yours += spend[i] * worth[i] * (1 - holdout);
    game.rival += game.rivalSpend[i] * worth[i];
    game.rivalCredit[i] += data.rival[i].credited; game.rivalTotal[i] += game.rivalSpend[i];
  });
  // The rival splits next week's money by credited sales per dollar.
  const rate = game.rivalCredit.map((c, i) => c / game.rivalTotal[i]), sum = rate.reduce((a, b) => a + b, 0);
  game.rivalSpend = rate.map((v) => (v / sum) * BUDGET);
  game.week += 1; busy = false; $('run').disabled = false; draw();
};
worker.onerror = () => { $('status').textContent = 'This browser could not start the simulation. Please try a newer one.'; };
$('hold').addEventListener('input', () => { $('o-hold').textContent = `${$('hold').value}%`; });
$('even').addEventListener('click', () => { game.spend = Array(4).fill(BUDGET / 4); drawSpend(); });
$('fresh').addEventListener('click', () => start(1 + Math.floor(Math.random() * 1e9)));
start(0);
