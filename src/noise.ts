import { randomInt } from 'node:crypto';

/** Uniform integer in [0, n). Tests pass a seeded one. */
export type RandomInt = (n: number) => number;
const secure: RandomInt = (n) => randomInt(n);

// Exact sampling with integers only, following Canonne, Kamath and Steinke,
// "The Discrete Gaussian for Differential Privacy" (2020), Algorithms 1 and 2.
// Floating-point Laplace samplers leave gaps that can reveal the true value (Mironov 2012).

/** True with probability exp(-num/den), for 0 <= num/den <= 1. */
function bernoulliExp(num: number, den: number, rand: RandomInt): boolean {
  let k = 1;
  while (rand(den * k) < num) k++;
  return k % 2 === 1;
}

/** Integer noise with P(y) proportional to exp(-|y| * s / t), i.e. Laplace scale t/s. */
export function discreteLaplace(t: number, s: number, rand: RandomInt = secure): number {
  if (!Number.isSafeInteger(t) || !Number.isSafeInteger(s) || t < 1 || s < 1) throw new RangeError('scale must be a ratio of positive integers');
  for (;;) {
    const u = rand(t);
    if (!bernoulliExp(u, t, rand)) continue;
    let v = 0;
    while (bernoulliExp(1, 1, rand)) v++;
    const y = Math.floor((u + t * v) / s);
    const negative = rand(2) === 1;
    if (negative && y === 0) continue; // otherwise zero would be counted twice
    return negative ? -y : y;
  }
}
