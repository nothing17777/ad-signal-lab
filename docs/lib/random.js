// Generated from src/random.ts by npm run site. Do not edit.
// Seeded randomness for synthetic data and tests. Never used for privacy noise in production paths.

                                   // [0, 1)

export function mulberry32(seed        )         {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const intBelow = (random        ) => (n        ) => Math.floor(random() * n);
export const exponential = (random        , mean        ) => -mean * Math.log(1 - random());

export function poisson(random        , mean        )         {
  // A normal approximation is good enough for large means and much faster.
  if (mean > 50) {
    const normal = Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    return Math.max(0, Math.round(mean + Math.sqrt(mean) * normal));
  }
  const limit = Math.exp(-mean);
  let k = 0;
  for (let product = random(); product > limit; product *= random()) k++;
  return k;
}
