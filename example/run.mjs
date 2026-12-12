import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { diffHtmlObservations, extractHtmlObservations, RULE_VERSION }
  from '../src/diff.mjs';

const phases = ['before', 'candidate', 'retest'];
const controls = ['store', 'url', 'market', 'consent', 'session', 'browser', 'mode', 'checkpoint'];
const scope = {
  synthetic: true, ruleVersion: RULE_VERSION, releaseDecision: 'open',
  runtimeConsent: 'unobserved', requests: 'unobserved', providerReceipt: 'unobserved',
  deduplication: 'unobserved'
};
const hold = reason => ({ ...scope, status: 'inconclusive', reason });

export function readExample() {
  const read = name => readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8');
  return {
    ...JSON.parse(read('evidence.json')),
    html: Object.fromEntries(phases.map(p => [p, read(p + '.html')]))
  };
}

// A closed exercise. The manifest declares conditions. An HTML label cannot grant permission.
export function replay({ scenario, captures, html } = {}) {
  if (scenario?.authorization !== 'simulated-owner-approval-for-local-fixtures-only')
    return hold('Missing example authorization scope.');
  const reports = {};
  let lastTime = 0;
  const builds = new Set();
  for (const phase of phases) {
    const row = captures?.[phase], raw = html?.[phase];
    const stop = reason => hold(phase + ' — ' + reason);
    if (!row || row.authorization !== scenario.authorization) return stop('Outside the declared scope.');
    for (const key of controls) {
      if (typeof scenario[key] !== 'string' || !scenario[key].trim() || row[key] !== scenario[key])
        return stop('Missing or unmatched ' + key + '.');
    }
    if (row.complete !== true || row.blocked || row.truncated || row.httpStatus !== 200 || row.contentType !== 'text/html'
        || typeof raw !== 'string' || !raw.trim() || !/<\/body>\s*<\/html>\s*$/i.test(raw))
      return stop('Require a complete successful HTML capture.');
    if (createHash('sha256').update(raw).digest('hex') !== row.sha256)
      return stop('The file has changed since the capture record.');
    if (!/^cup-\d+$/.test(row.build) || builds.has(row.build)
        || !raw.startsWith('<!doctype html>\n<html lang="en-US" data-shop="' + row.store + '" data-build="' + row.build + '">'))
      return stop('Check shop identity and distinct build references.');
    builds.add(row.build);
    // Let the Action read its own HTML labels. Supplying overrides would hide conflicts.
    const report = extractHtmlObservations(raw, { requireMatched: true, httpStatus: row.httpStatus, contentType: row.contentType });
    if (report.status !== 'ok' || report.observed.platform !== 'Shopify')
      return stop('Blocked, unrecognized or unusable storefront.');
    const { page, region, consent } = report.conditions;
    // The package normalizes away query strings. Reject any other URL in these fixed fixtures.
    const labels = [...raw.matchAll(/<meta name="capiguard-([^"]+)" content="([^"]+)">/g)];
    const hints = Object.fromEntries(labels.map(([, key, value]) => [key, value]));
    if (labels.length !== 4 || hints.page !== row.url || hints.region !== row.market
        || hints.consent !== row.consent || hints['captured-at'] !== row.capturedAt
        || page !== row.url || region !== row.market.toLowerCase() || consent !== row.consent)
      return stop('Page, market, consent or timestamp label missing or inconsistent.');
    const time = Date.parse(row.capturedAt);
    if (!(time > lastTime) || new Date(time).toISOString().replace('.000Z', 'Z') !== row.capturedAt
        || Date.parse(report.capturedAt) !== time) return stop('Check UTC timestamps and build order.');
    lastTime = time;
    reports[phase] = report;
  }

  const compare = (a, b) => {
    const { status, added, removed, regressions } = diffHtmlObservations(reports[a], reports[b], { requireMatched: true });
    return { status, added, removed, regressions };
  };
  const introduced = compare('before', 'candidate');
  const repair = compare('candidate', 'retest');
  const remaining = compare('before', 'retest');
  if ([introduced, repair, remaining].some(x => x.status === 'inconclusive'))
    return hold('The Action could not compare these captures.');

  // This fixed example also requires byte-for-byte restoration, including whitespace.
  const slot = text => text.match(/<script data-slot="analytics-defaults">[\s\S]*?<\/script>/g) ?? [];
  const original = slot(html.before), revised = slot(html.retest);
  const sameDefaultsBlock = original.length === 1 && revised.length === 1 && original[0] === revised[0];
  // A different regression could produce the same three statuses. Confirm the ticket details.
  const ticketMatches = phases.every(phase => {
    const ev = reports[phase].observed, candidate = phase === 'candidate';
    return ev.ga4Ids.join() === (candidate ? '' : 'G-DEMO0007') && ev.gtmIds.join() === 'GTM-DEMO07'
      && ev.hasConsentModeDefault === !candidate && ev.hasConsentModeV2Default === !candidate
      && ev.fbeventsLoaderCount === (candidate ? 2 : 1);
  });
  const restored = introduced.status === 'regression' && repair.status === 'changed'
    && remaining.status === 'unchanged' && sameDefaultsBlock && ticketMatches;
  return { ...scope, status: restored ? 'markup-restored' : 'review-required',
    ticketMatches, sameDefaultsBlock, introduced, repair, remaining };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  let result;
  try {
    result = process.argv.length === 2 ? replay(readExample()) : hold('This example takes no arguments.');
  } catch {
    result = hold('Cannot read the bundled exercise. Check the three HTML files and evidence.json.');
  }
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.status === 'markup-restored' ? 0 : result.status === 'review-required' ? 1 : 2;
}
