// Generated from src/consent.ts by npm run site. Do not edit.











export const permits = (policy        , consent         )          =>
  policy.consent_model === 'opt_in' ? consent === 'granted' : consent !== 'denied';
