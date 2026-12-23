# Concepts behind this project

Status of products and APIs was checked on **22 December 2026**. These things change often; follow the links before relying on any of it.

## Web and app tracking
Measuring an ad means joining "this person saw or clicked an ad" with "this person later did something". On the web the join has often relied on cookies; a [third-party cookie](https://developer.mozilla.org/en-US/docs/Web/Privacy/Guides/Third-party_cookies) can follow someone across sites. Firefox, Safari and Brave restrict such tracking by default; Chrome, by the same MDN page, blocks third-party cookies only in Incognito or when the user turns that on. In iOS apps, tracking people across other companies' apps and sites requires permission through [App Tracking Transparency](https://developer.apple.com/documentation/apptrackingtransparency).

**Borrowed:** browser events with an anonymous ID and a consent state. **Not implemented:** cookies, pixels, SDKs or any code that runs on a real site.

## Server-side conversion APIs
The advertiser's server reports conversions directly to the ad platform, alongside the browser tag. Because both may report one purchase, platforms deduplicate. Meta, for example, [matches on event name plus event ID](https://developers.facebook.com/documentation/ads-commerce/conversions-api/deduplicate-pixel-and-server-events) within 48 hours.

**Borrowed:** that rule and window (`src/attribution.ts`, `dedupe`), batched server events, hashed contact details. **Different:** this project stores keyed hashes (HMAC). Real platform APIs generally specify their own normalisation and hashing so that both sides can match, so this code would not interoperate with them.

## SKAdNetwork and AdAttributionKit
Apple's systems for measuring app ads without identifying the user. The device decides which ad wins and sends a signed *postback* carrying no user or device data; how much detail it holds depends on a privacy threshold ("crowd anonymity"), and conversions fall into several time windows. Apple's [SKAdNetwork reference](https://developer.apple.com/documentation/storekit/skadnetwork) now says to use [AdAttributionKit](https://developer.apple.com/documentation/adattributionkit) (iOS 17.4 and later), which also covers alternative app marketplaces; the two interoperate.

**Borrowed:** the idea that low-volume results are withheld. **Not implemented:** postbacks, signatures, conversion values, or on-device attribution.

## Private Click Measurement (PCM)
WebKit's [proposal and implementation](https://webkit.org/blog/11529/introducing-private-click-measurement-pcm/) for click measurement: the browser keeps the click, limits it to an 8-bit source ID and 4-bit trigger value, and sends a report without user identifiers after a random delay of 24 to 48 hours.

**Borrowed:** nothing structurally; it shows a different way to protect privacy (few bits and delay, rather than noise added by a server).

## Mobile measurement partners (MMPs)
Independent companies whose SDKs and services attribute app installs and in-app events across many ad networks, for example as [AppsFlyer](https://www.appsflyer.com/glossary/mmp/) and [Adjust](https://adjust.com/glossary/mobile-measurement-partner-mmp/) describe them (vendor sources).

**Borrowed:** several data sources feeding one attribution step, each monitored separately. **Not implemented:** install attribution, deep links, fraud detection or network integrations.

## Privacy Sandbox: current status
- On 17 October 2025 Google [announced it would retire](https://privacysandbox.google.com/blog/update-on-plans-for-privacy-sandbox-technologies) Attribution Reporting (Chrome and Android), Topics, Protected Audience, Private Aggregation, Shared Storage, IP Protection and others.
- The [status page](https://privacysandbox.google.com/overview/status) (last updated 17 December 2026) lists Attribution Reporting, Topics and Protected Audience as **deprecated and removed from Chrome**, and as deprecated and *scheduled for removal* on Android.
- CHIPS, FedCM and Private State Tokens are still supported.
- Work on an interoperable web standard continues at the W3C as [Attribution Level 1](https://www.w3.org/TR/attribution/), a **Working Draft** (dated 9 November 2026), not a finished or universally shipped API. It has the browser send encrypted histogram reports to an aggregation service that adds differential-privacy noise, with privacy budgets.

**Borrowed:** bounded contributions, noisy aggregates and a privacy budget. **Not implemented:** anything in the browser, encryption, a separate trusted aggregation service, or any Sandbox API.

## Differential privacy
A release is ε-differentially private if adding or removing one person changes the probability of any output by at most a factor of e^ε. This project adds discrete Laplace noise sampled with integer arithmetic, following [Canonne, Kamath and Steinke](https://arxiv.org/abs/2004.00010), to avoid the floating-point leak described by [Mironov (2012)](https://www.microsoft.com/en-us/research/wp-content/uploads/2012/10/lsbs.pdf).

## Pseudonymisation
Hashed identifiers can still point to a person. The [European Data Protection Board's summary](https://edpb.europa.eu/system/files/2025-02/edpb_summary_202501_pseudonymisation_en.pdf) treats pseudonymised data as personal data.
