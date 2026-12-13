import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readExample, replay } from './run.mjs';

// Update the test digest in memory so the content checks must stand on their own.
function changeHtml(input, phase, edit) {
  input.html[phase] = edit(input.html[phase]);
  input.captures[phase].sha256 = createHash('sha256').update(input.html[phase]).digest('hex');
}
function expectHold(mutate) {
  const input = readExample();
  mutate(input);
  const result = replay(input);
  assert.equal(result.status, 'inconclusive');
  assert.equal(result.releaseDecision, 'open');
  assert.ok(result.reason);
  assert.equal(result.introduced, undefined);
  assert.equal(result.remaining, undefined);
}

test('three matched comparisons isolate the candidate and check the original baseline', () => {
  const result = replay(readExample());
  assert.equal(result.status, 'markup-restored');
  assert.equal(result.synthetic, true);
  assert.equal(result.introduced.status, 'regression');
  assert.equal(result.introduced.regressions.length, 4);
  assert.ok(result.introduced.removed.includes('GA4 ID: G-DEMO0007'));
  assert.ok(result.introduced.removed.includes('Consent marker: inline gtag consent default'));
  assert.deepEqual(result.introduced.added, ['fbevents.js script references: 2']);
  assert.equal(result.repair.status, 'changed');
  assert.deepEqual(result.repair.added, result.introduced.removed);
  assert.deepEqual(result.repair.removed, result.introduced.added);
  assert.deepEqual(result.remaining, { status: 'unchanged', added: [], removed: [], regressions: [] });
  assert.equal(result.sameDefaultsBlock, true);
  assert.equal(result.releaseDecision, 'open');
  for (const key of ['runtimeConsent', 'requests', 'providerReceipt', 'deduplication'])
    assert.equal(result[key], 'unobserved');
});

test('authorization must cover every phase including the retest', () => {
  expectHold(x => delete x.scenario.authorization);
  expectHold(x => delete x.captures.before.authorization);
  expectHold(x => x.captures.retest.authorization = 'outside-scope');
});

test('same host suffix or different route is insufficient even with otherwise valid files', () => {
  expectHold(x => x.captures.candidate.store = 'shop-08');
  expectHold(x => x.captures.candidate.url = x.scenario.url.replace('seven.', 'eight.'));
  for (const edit of [
    s => s.replace('shop-07', 'shop-08'),
    s => s.replace('seven.shops.example', 'eight.shops.example'),
    s => s.replace('/studio-cup', '/other'),
    s => s.replace('/studio-cup', '/studio-cup?variant=2')
  ]) expectHold(x => changeHtml(x, 'candidate', edit));
});

test('unknown or changed browser, consent, session, mode, checkpoint or market stops the comparison', () => {
  for (const key of ['browser', 'consent', 'session', 'mode', 'checkpoint', 'market']) {
    expectHold(x => delete x.captures.retest[key]);
    expectHold(x => x.captures.candidate[key] = 'different');
  }
  expectHold(x => changeHtml(x, 'candidate', s => s.replace('reject-optional', 'accept-all')));
  expectHold(x => changeHtml(x, 'retest', s => s.replace('capiguard-consent', 'missing')));
});

test('duplicate builds, mismatched labels and out-of-order capture times fail closed', () => {
  expectHold(x => x.captures.retest.build = x.captures.before.build);
  expectHold(x => changeHtml(x, 'retest', s => s.replace('cup-19', 'cup-18')));
  expectHold(x => x.captures.candidate.capturedAt = 'invalid');
  expectHold(x => changeHtml(x, 'before', s => s.replace('10:00:00Z', '09:00:00Z')));
  expectHold(x => {
    x.captures.retest.capturedAt = '2026-12-10T10:05:00Z';
    changeHtml(x, 'retest', s => s.replace('10:45:00Z', '10:05:00Z'));
  });
});

test('missing files, integrity failures and partial, blocked or empty pages remain inconclusive', () => {
  expectHold(x => delete x.html.retest);
  expectHold(x => x.html.before += '\n');
  for (const props of [{ complete: false }, { httpStatus: 206 }, { httpStatus: 403 },
      { contentType: 'text/plain' }, { blocked: true }, { truncated: true }])
    expectHold(x => Object.assign(x.captures.candidate, props));
  for (const edit of [() => '', s => s.slice(0, -30), s => s.replace('Studio cup |', 'Access denied'),
    s => s.replace('Blue stoneware', '{{ product.title }}')])
    expectHold(x => changeHtml(x, 'candidate', edit));
});

test('a remaining extra loader keeps the ticket open even after partial restoration', () => {
  const input = readExample();
  changeHtml(input, 'retest', s => s.replace('</body>',
    "<script>window.themeLoaders.push('https://connect.facebook.net/en_US/fbevents.js');</script></body>"));
  const result = replay(input);
  assert.equal(result.status, 'review-required');
  assert.equal(result.repair.status, 'changed');
  assert.equal(result.remaining.status, 'regression');
});

test('changed consent values with identical keys keep the ticket open', () => {
  const input = readExample();
  changeHtml(input, 'retest', s => s.replace("ad_storage: 'denied'", "ad_storage: 'granted'"));
  const result = replay(input);
  assert.equal(result.remaining.status, 'regression');
  assert.match(result.remaining.added.join(), /ad_storage=granted/);
  assert.match(result.remaining.removed.join(), /ad_storage=denied/);
  assert.equal(result.sameDefaultsBlock, false);
  assert.equal(result.status, 'review-required');
});

test('executable is deterministic, ignores cwd and rejects unrelated inputs without echoing', () => {
  const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('run.mjs', import.meta.url)), ...args],
    { encoding: 'utf8' });
  const result = run();
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), replay(readExample()));
  const invalid = run('unexpected-file');
  assert.equal(invalid.status, 2);
  assert.equal(JSON.parse(invalid.stdout).status, 'inconclusive');
  assert.doesNotMatch(invalid.stdout + invalid.stderr, /unexpected-file/);
});

test('the same three statuses cannot substitute for matching the written ticket', () => {
  const input = readExample();
  changeHtml(input, 'candidate', s => s.replace("window.themeLoaders.push", "gtag('config', 'G-DEMO0007'); window.themeLoaders.push"));
  const result = replay(input);
  assert.equal(result.introduced.status, 'regression');
  assert.equal(result.repair.status, 'changed');
  assert.equal(result.remaining.status, 'unchanged');
  assert.equal(result.ticketMatches, false);
  assert.equal(result.status, 'review-required');
});

test('the matched Action CLI independently reproduces all three pairs', () => {
  const local = file => fileURLToPath(new URL(file, import.meta.url));
  const cli = local('../bin/capiguard-audit.mjs');
  const expected = replay(readExample());
  for (const [from, to, phase] of [
    ['before', 'candidate', 'introduced'],
    ['candidate', 'retest', 'repair'],
    ['before', 'retest', 'remaining']
  ]) {
    const run = spawnSync(process.execPath, [
      cli, 'diff', local('fixtures/' + from + '.html'), local('fixtures/' + to + '.html'),
      '--format', 'json', '--fail-on-regression', '--require-matched'
    ], { encoding: 'utf8' });
    assert.equal(run.status, phase === 'introduced' ? 1 : 0);
    const report = JSON.parse(run.stdout);
    for (const field of ['status', 'added', 'removed', 'regressions'])
      assert.deepEqual(report[field], expected[phase][field]);
  }
});
