import type { Consent, IdKind } from './types.ts';

export interface Policy {
  region: string;
  note: string;
  consent_model: 'opt_in' | 'opt_out';
  without_consent: 'drop' | 'anonymous';
  allowed_identifiers: IdKind[];
  retention_days: number;
}

export const permits = (policy: Policy, consent: Consent): boolean =>
  policy.consent_model === 'opt_in' ? consent === 'granted' : consent !== 'denied';
