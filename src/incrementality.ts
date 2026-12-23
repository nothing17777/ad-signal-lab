export interface Arm {
  users: number;
  converters: number;
}

export interface Lift {
  treatmentRate: number;
  holdoutRate: number;
  incremental: number; // converters caused by the campaign among the treated
  low: number; // 95% interval
  high: number;
}

/**
 * Difference in conversion rate between randomly assigned groups. Everyone assigned
 * is counted, shown an ad or not; filtering on exposure would undo the randomisation.
 */
export function estimateLift(treatment: Arm, holdout: Arm): Lift {
  if (!treatment.users || !holdout.users) throw new RangeError('both groups need users');
  const pt = treatment.converters / treatment.users;
  const ph = holdout.converters / holdout.users;
  const se = Math.sqrt((pt * (1 - pt)) / treatment.users + (ph * (1 - ph)) / holdout.users);
  const scale = treatment.users;
  return {
    treatmentRate: pt,
    holdoutRate: ph,
    incremental: (pt - ph) * scale,
    low: (pt - ph - 1.96 * se) * scale,
    high: (pt - ph + 1.96 * se) * scale,
  };
}
