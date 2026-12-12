import assert from "node:assert/strict";
import { test, after } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { compareFixtures, extractHtmlObservations, diffHtmlObservations, formatJobSummaryMd } from "../src/diff.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const file = name => join(root, "example", "fixtures", name + ".html");
const read = name => readFileSync(file(name), "utf8");
const before = read("before"), repaired = read("retest");
const compare = (a, b) => compareFixtures(a, b, { requireMatched: true });
const folder = mkdtempSync(join(tmpdir(), "capiguard-example-"));
after(() => rmSync(folder, {recursive:true, force:true}));
const inline = (code, source = repaired) => source.replace("</head>", "<script>" + code + "</script></head>");
const update = "gtag('consent','update',{'ad_storage':'granted'});";

test("every supported value flip shows the earlier and later literal, including for JSON observations", () => {
  for (const key of ["ad_storage", "analytics_storage", "ad_user_data", "ad_personalization"]) {
    const changed = repaired.replace(key + ": 'denied'", key + ": 'granted'");
    for (const result of [compare(before, changed), compareFixtures(JSON.stringify(extractHtmlObservations(before)), changed)]) {
      assert.equal(result.status, "regression");
      assert.ok(result.removed.some(fact => fact.includes(key + "=denied")));
      assert.ok(result.added.some(fact => fact.includes(key + "=granted")));
      assert.match(result.regressions.join(), /consent declarations changed/i);
    }
    assert.equal(compare(changed, before).status, "regression");
  }
});

test("quotes, spacing, comments and property ordering do not change the literal facts", () => {
  const reformat = repaired.replace("ad_storage: 'denied', analytics_storage: 'denied',",
    '"analytics_storage" /* reviewed */ : "denied",\n "ad_storage":"denied",')
    .replace("gtag('consent', 'default'", "window.gtag ( 'consent', /* label */ 'default'")
    .replace("ad_personalization: 'denied'", "ad_personalization: 'denied',");
  assert.equal(compare(before, reformat).status, "unchanged");
  for (const code of ['// ' + update + '\n', '/* ' + update + ' */', 'const example = "' + update + '";',
        "const text = `" + update + "`;"]) {
    assert.equal(compare(before, inline(code)).status, "unchanged");
  }
  assert.equal(compare(before, repaired.replace("</head>", '<script type="application/json">' + update + '</script></head>')).status, "unchanged");
});

test("ordered calls, repeated calls, wait time and updates remain visible", () => {
  const deny = update.replace("granted", "denied");
  assert.equal(compare(inline(update), inline(deny)).status, "regression");
  assert.equal(compare(inline(update + deny), inline(deny + update)).status, "regression");
  assert.equal(compare(inline(deny + deny), inline(deny)).status, "regression");
  const wait = n => repaired.replace("ad_storage:", "'wait_for_update': " + n + ", ad_storage:");
  assert.equal(compare(wait(500), wait(250)).status, "regression");
  assert.equal(compare(read("candidate"), inline(update, read("candidate"))).status, "regression");
  assert.equal(compare(before, inline("const fn = window.gtag\ngtag('consent','update',{ad_storage:'granted'})")).status, "regression");
  assert.equal(compare(before, inline("<!--\n" + update + "\n//-->")).status, "inconclusive");
});

test("unresolved direct consent calls withhold the result and never copy unknown expressions into it", () => {
  for (const body of ["privateValue", "{...privateValue}", "{country: 'privateValue'}",
      "{ad_storage: 'denied', ad_storage: 'granted'}", "{ad_storage: null}", "{}",
      "{ad_storage: 'denied', region:['US']}", "{ad_storage:'denied', wait_for_update:-5}",
      "{ad_storage: window.privateValue ? 'denied' : 'granted'}"]) {
    const raw = inline("gtag('consent', 'default', " + body + ");");
    for (const d of [compare(raw, before), compare(before, raw)]) {
      assert.equal(d.status, "inconclusive");
      assert.doesNotMatch(JSON.stringify(d), /privateValue/);
    }
  }
  assert.equal(compare(before, inline(update.repeat(33))).status, "inconclusive");
});

test("strict pairs require two matching original documents and clear labels", () => {
  assert.equal(compare(before, repaired).status, "unchanged");
  assert.equal(compare(before, repaired.replace("</main>", "<main-product>Blue</main-product></main>")).status, "unchanged");
  const mutations = [
    ["data-shop=", "data-other="], ["shop-07", "shop-08"], ["capiguard-page", "missing-page"],
    ["seven.shops", "eight.shops"], ["/studio-cup", "/studio-cup?variant=other"],
    ["capiguard-region", "missing-region"], ['content="US"', 'content="CA"'],
    ["capiguard-consent", "missing-choice"], ["reject-optional", "accept-optional"],
    ["reject-optional", "unknown"], ["</html>", ""], ["</body>", ""],
    ["</head>", '<meta name="capiguard-region" content="US"></head>'],
    ["</script>", ""], ["</main>", ""], ["<body>", "<body-wrong>"], ['content="US"', 'content="US" content="CA"']
  ];
  for (const [from,to] of mutations) {
    const b = repaired.replace(from,to);
    assert.notEqual(b, repaired);
    assert.equal(compare(before,b).status, "inconclusive", from);
    assert.equal(compare(b,before).status, "inconclusive", from);
  }
  for (const raw of ["", " ", JSON.stringify(extractHtmlObservations(before)), "x".repeat(2200001)]) {
    assert.equal(compare(raw, before).status, "inconclusive");
  }
  const obs = extractHtmlObservations(before);
  assert.equal(diffHtmlObservations(obs, obs, {requireMatched: true}).status,"inconclusive");
  assert.equal(compareFixtures(before, repaired, {requireMatched:true,afterMeta:{hostname:"other.example"}}).status,"inconclusive");
  assert.equal(compareFixtures(before, repaired, {beforeMeta:{hostname:"a.example"},afterMeta:{hostname:"b.example"}}).status,"inconclusive");
  assert.doesNotMatch(formatJobSummaryMd(compare(before, repaired)), /seven\.shops|studio-cup|shop-07/);
  const empty = repaired.replace(/<main[\s\S]*?<\/main>/, '<main class="shopify-section"></main>');
  const uncertain = compare(before, empty);
  assert.equal(uncertain.status, "inconclusive");
  assert.match(formatJobSummaryMd(uncertain), /No conclusion/);
  assert.match(formatJobSummaryMd(uncertain), /--require-matched --fail-on-regression/);
  assert.doesNotMatch(formatJobSummaryMd(uncertain), /None identified/);
});

test("portable baselines with absent, malformed or older consent observations are rejected", () => {
  for (const edit of [r => r.ruleVersion = "2026.12.2", r => delete r.observed.consentCalls,
      r => r.observed.consentCalls = [], r => r.observed.consentCalls[0].values.ad_storage = "privateValue",
      r => r.observed.consentCalls[0].values.privateValue = "granted", r => r.observed.unresolvedConsent = null]) {
    const r = extractHtmlObservations(before);
    edit(r);
    const diff = compareFixtures(JSON.stringify(r), repaired);
    assert.equal(diff.status, "inconclusive");
    assert.doesNotMatch(JSON.stringify(diff), /privateValue/);
  }
});

test("matched labels must be direct children of head on both sides", () => {
  for (const original of [before, read("candidate"), repaired]) {
    const labels = original.match(/<meta name="capiguard-[^>]+>/g);
    assert.equal(labels.length, 4);
    for (const label of labels) {
      const bare = original.replace(label, "");
      for (const misplaced of [
        bare.replace("<body>", "<body>" + label),
        bare.replace("</head>", "</head>" + label),
        bare.replace("</head>", "<noscript>" + label + "</noscript></head>"),
        bare.replace("</head>", "<div></div>" + label + "</head>"),
        bare.replace("</head>", "Page content" + label + "</head>")
      ]) {
        assert.notEqual(misplaced, bare);
        assert.equal(compare(before, misplaced).status, "inconclusive");
        assert.equal(compare(misplaced, repaired).status, "inconclusive");
      }
    }
  }
  const mixed = repaired.replace('<meta name="capiguard-region" content="US">',
    "<META content='US' NAME='CAPIGUARD-REGION' />");
  assert.notEqual(mixed, repaired);
  assert.equal(compare(before, mixed).status, "unchanged");
  const bodyMeta = repaired.replace("<body>", '<body><meta itemprop="sku" content="cup">');
  assert.equal(compare(before, bodyMeta).status, "unchanged");
});

const extraCode = repaired.replace("</body>", '<script src="/checkout.js?ref=G-ORDER0007"></script></body>');
test("job summaries expose counts and status without copying private report fields", () => {
  const result = compare(before, extraCode);
  assert.equal(result.status, "changed");
  const summary = formatJobSummaryMd(result);
  assert.match(summary, /Status: changed/);
  assert.ok(summary.includes("Added: " + result.added.length));
  assert.doesNotMatch(summary, /G-ORDER0007|seven\.shops|cup|2026-12-10|reject-optional/);
  const removed = compare(extraCode, before);
  assert.equal(removed.status, "regression");
  assert.doesNotMatch(formatJobSummaryMd(removed), /G-ORDER0007/);
  const baseline = extractHtmlObservations(before);
  baseline.status = "inconclusive";
  baseline.reason = "PRIVATE_SAMPLE";
  const unknown = compareFixtures(JSON.stringify(baseline), repaired);
  assert.match(unknown.reason, /PRIVATE_SAMPLE/);
  const refusal = formatJobSummaryMd(unknown);
  assert.match(refusal, /No conclusion/);
  assert.doesNotMatch(refusal, /PRIVATE_SAMPLE|Added: 0|seven\.shops/);
  const polluted = {...result, reason:"PRIVATE_SAMPLE", scope:"PRIVATE_SAMPLE", retest:"PRIVATE_SAMPLE"};
  assert.doesNotMatch(formatJobSummaryMd(polluted), /PRIVATE_SAMPLE/);
  assert.match(formatJobSummaryMd({...polluted, status:"PRIVATE_SAMPLE"}), /Status: inconclusive/);
});

test("matched CLI and composite step stop on uncertain inputs, preserve regression and success codes", () => {
  const workflow = readFileSync(join(root, "action.yml"), "utf8");
  const script = workflow.split("      run: |\n")[1].trimEnd().replace(/^        /gm, "");
  const target = join(folder, "after.html");
  for (const [source, code, status] of [[repaired,0,"unchanged"], [read("candidate"),1,"regression"],
      [extraCode,0,"changed"],
      [repaired.replace('<meta name="capiguard-region" content="US">', "")
        .replace("<body>", '<body><meta name="capiguard-region" content="US">'),2,"inconclusive"],
      [repaired.replace("ad_storage: 'denied'", "ad_storage: 'granted'"),1,"regression"],
      [repaired.replace("capiguard-consent", "missing"),2,"inconclusive"],
      [inline("gtag('consent','default',compute());"),2,"inconclusive"]]) {
    writeFileSync(target, source);
    const cli = spawnSync(process.execPath, [join(root,"bin/capiguard-audit.mjs"),"diff",file("before"),target,
      "--format","json","--require-matched","--fail-on-regression"], { encoding: "utf8" });
    assert.equal(cli.status, code, cli.stderr);
    assert.equal(JSON.parse(cli.stdout).status, status);
    const summary = join(folder, "summary.md");
    writeFileSync(summary, "");
    const action = spawnSync("bash", ["-e", "-o", "pipefail", "-c", script], {
      encoding: "utf8", env: {...process.env, GITHUB_ACTION_PATH:root, GITHUB_STEP_SUMMARY:summary,
        BEFORE_CAPTURE:file("before"), AFTER_CAPTURE:target, REQUIRED_LOADERS:"", FAIL_ON_REGRESSION:"true", REQUIRE_MATCHED:"true"}
    });
    assert.equal(action.status, code, action.stderr);
    assert.equal(action.stdout, "");
    assert.doesNotMatch(readFileSync(summary,"utf8"), /G-ORDER0007|G-[A-Z0-9]{4,}|GTM-|seven\.shops|studio-cup|2026-12-10/);
    assert.match(readFileSync(summary,"utf8"),new RegExp("Status: " + status));
  }
});
