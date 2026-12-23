import { emptyHour, type Observations } from './quality.ts';
import { exponential, mulberry32, poisson } from './random.ts';

// Hourly statistics for three feeds, with ordinary noise and optional injected faults.

export const SOURCES = [
  { name: 'web-shop', perHour: 120 },
  { name: 'shop-server', perHour: 50 },
  { name: 'partner-crm', perHour: 14 }, // small feeds are the hard case
] as const;

export const FAULTS = ['stops', 'double_send', 'time_zone', 'lost_identifiers', 'renamed_field'] as const;
export type Fault = (typeof FAULTS)[number];

export const FAULT_MONITOR = {
  stops: 'volume',
  double_send: 'duplicates',
  time_zone: 'lateness',
  lost_identifiers: 'match',
  renamed_field: 'schema',
} as const;

export interface Injection {
  source: string;
  fault: Fault;
  startHour: number;
}

export function simulateFeeds(seed: number, days: number, injection?: Injection): Observations {
  const random = mulberry32(seed);
  const binomial = (n: number, p: number) => {
    let k = 0;
    for (let i = 0; i < n; i++) if (random() < p) k++;
    return k;
  };
  const out: Observations = new Map();
  for (const source of SOURCES) {
    const hours = new Map();
    out.set(source.name, hours);
    let dayFactor = 1;
    for (let hour = 0; hour < days * 24; hour++) {
      if (hour % 24 === 0) dayFactor = Math.exp(0.15 * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random()));
      const daily = 1 + 0.7 * Math.sin(((hour % 24) - 9) * (Math.PI / 12));
      const weekend = hour % 168 >= 120 ? 0.75 : 1;
      let events = poisson(random, source.perHour * daily * weekend * dayFactor);
      // Benign trouble that a good monitor should mostly ignore.
      const retryStorm = random() < 0.004;
      const backlog = random() < 0.006 ? 10 + random() * 80 : 0; // minutes
      const fault = injection && injection.source === source.name && hour >= injection.startHour ? injection.fault : undefined;
      if (fault === 'stops') events = 0;

      const s = emptyHour();
      s.events = events;
      s.duplicates = binomial(events, retryStorm ? 0.3 : 0.03);
      s.drifted = binomial(events, fault === 'renamed_field' ? 0.6 : 0.005);
      const stored = Math.max(0, events - s.duplicates - s.drifted);
      for (let i = 0; i < stored; i++) {
        const minutes = exponential(random, 2) + backlog + (fault === 'time_zone' ? 7 * 60 : 0);
        s.lags.push(minutes * 60_000);
      }
      s.conversions = binomial(stored, 0.3);
      s.matched = binomial(s.conversions, fault === 'lost_identifiers' ? 0.15 : 0.7);
      if (fault === 'double_send') {
        s.duplicates += s.events;
        s.events *= 2;
      }
      hours.set(hour, s);
    }
  }
  return out;
}
