// Simulates one week off the main thread so the page stays responsive on phones.
import { runWeek } from './lib/game.js';
import { policies } from './lib/policies.js';
onmessage = ({ data }) => {
  const yours = runWeek(data.seed, data.campaigns, data.spend, data.holdout, policies);
  // A second advertiser in the same market who only looks at credited sales.
  const rival = runWeek(data.seed + 500_000, data.campaigns, data.rivalSpend, 0, policies);
  postMessage({ run: data.run, yours, rival });
};
