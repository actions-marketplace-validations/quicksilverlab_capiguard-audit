# CapiGuard Theme Release Diff

A new footer ships. An analytics ID and the inline consent default disappear. A script URL appears twice. The developer restores the old markup. How much of the release ticket can you close?

[Read the worked ticket and retest](example/retest.md) or run it offline. You need Node.js 20 or newer. No account, dependencies or merchant data are required. The CLI reads local files as text. It never runs the captured code or contacts the storefront.

```sh
node example/run.mjs
```

Look for `regression`, `changed` and `unchanged` across the three pairs. The sample reports `markup-restored` and leaves the release decision open. A matching file cannot tell you what a browser sent.

**Source preview · 1.1.0-rc.3** · Use the files from this revision for the worked example. Marketplace `v1.0.0` and the older browser download check marker names and can miss a change from `denied` to `granted`. They lack the matched mode below. This preview uses rules `2026.12.5`. Rebuild saved JSON observations from the original HTML with the same version on both sides.

## Compare an authorized pair

Capture the same page on the same shop in the same market, browser, device, preview mode, product variant and banner state. Check that the page loaded completely. Verify the actual saved choice independently. Take both snapshots at the same point after the choice. Keep real captures, identifiers and reports in an approved private workspace. Never commit live captures to a public repository.

```sh
node bin/capiguard-audit.mjs diff example/fixtures/before.html example/fixtures/candidate.html \
  --require-matched --format md
node bin/capiguard-audit.mjs diff example/fixtures/candidate.html example/fixtures/retest.html \
  --require-matched --format md
node bin/capiguard-audit.mjs diff example/fixtures/before.html example/fixtures/retest.html \
  --require-matched --format md
```

**Matched mode** requires two complete HTML documents, each up to 2,200,000 UTF-8 bytes. The structural check expects a head, a body, recognizable storefront markup, readable page text and closing tags. If a main section is present, supply a single populated main section. Have the capture tool record an anonymous shop label and the verified conditions. Place the page, region and consent labels directly inside the head. Any capture timestamp belongs there too. Labels in a body or nested fallback can make the comparison inconclusive. This example shows the opening tags only.

```html
<html lang="en-US" data-shop="shop-07">
<head>
  <meta name="capiguard-page" content="https://seven.shops.example/products/studio-cup">
  <meta name="capiguard-region" content="US">
  <meta name="capiguard-consent" content="reject-optional">
```

Use a public HTTPS page path without credentials, private tokens, query or fragment. Keep variants and redirects in a separate private record. The market label uses a two-letter code with an optional subdivision. Record `before-choice`, `reject-optional` or `accept-optional` only when that accurately describes the recorded condition. Do not invent labels for ambiguous choices. The comparison checks the supplied labels and document structure. It cannot authenticate a shop, grant permission or prove capture completeness.

**Check the captured product.** Open both originals and verify that the product loaded. Matched mode requires balanced, serialized markup with text in the main section, or in the body when the page has no main section. A hidden loading message, a blank character reference or an image alone cannot satisfy that check. The offline test skips explicitly hidden subtrees and can decline complex pages. It cannot evaluate external styles, execute scripts or establish what a shopper saw. An unchanged result covers only the tracking evidence inspected.

**The most important counterexample.** If the same four inline Google consent keys remain but a value flips, the preview flags a regression for review. Try `node --test --test-name-pattern="changed consent values" example/run.test.mjs`. Inspect the new and removed facts to see which value changed. A regression flag is a prompt to investigate, even if the change was deliberate.

The literal check handles direct `gtag('consent', 'default', {...})` and `update` calls with quoted `denied` or `granted` values. It compares call order and literal wait times, ignoring property order. See [Google’s command reference](https://developers.google.com/tag-platform/gtagjs/reference) and [consent examples](https://developers.google.com/tag-platform/security/guides/consent). Recognized calls with dynamic values, region arrays, duplicate keys or more than 32 calls require manual review. Unrelated complex script syntax can also make a comparison inconclusive. The checker has a narrow grammar. Aliases, generated code, external files and tag manager behavior can escape inspection. Always verify actual behavior in an authorized test browser.

## Reports and exit codes

Use `--format json` for a machine-readable report or `--format md` for a developer ticket. Without `--require-matched`, the basic comparison accepts unlabeled HTML or a JSON baseline from this CLI. Verify the scope yourself. Keep the two capture methods identical.

```sh
node bin/capiguard-audit.mjs inspect fixtures/before.html --format json > baseline.json
node bin/capiguard-audit.mjs diff baseline.json fixtures/after.html
```

| Exit | Meaning |
| --- | --- |
| 0 | Report produced. Read its status. The default permits advisory regressions and inconclusive results. |
| 1 | `--fail-on-regression` requested and a regression was reported. |
| 2 | Bad arguments, unavailable input or summary destination, or an inconclusive comparison under `--require-matched`. |

Use **both** flags to stop on a regression or inconclusive evidence. Removed Meta, GA4, GTM and Consent Mode v2 references, changed Meta pixel IDs and new duplicate Meta references are among the regression checks. `--require-loader` adds removal checks for references visible in the baseline. It cannot require a reference absent on both sides. Supported names include `meta_pixel`, `ga4`, `gtm`, `consent_v2`, `gtag`, `shopify_web_pixels`, `tiktok`, `pinterest`, `snap` and `klaviyo`.

## Try the composite Action

Review and copy this source under `tools/capiguard-action/`. The manual example uses only the synthetic fixtures and compares the original with the repaired version. Change `retest.html` to `candidate.html` for an expected failing check. Trigger only from a reviewed commit. This preview limits the GitHub job summary to status, counts and fixed instructions. An inconclusive comparison gives no counts. Older versions can show observed IDs in the summary.

**Keep the full report private.** Local Markdown and JSON can include page paths, store details or strings that look like tracking IDs, including unrelated references from scripts. Check the original before acting on a match. The composite step discards standard output. When running the CLI directly, `--github-summary` still writes the full report to standard output. Redirect it to an authorized private destination or discard it before using the command in CI.

```yaml
name: Theme release diff
on: workflow_dispatch
permissions:
  contents: read
jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683
        with:
          ref: ${{ github.sha }}
          persist-credentials: false
      - uses: ./tools/capiguard-action
        with:
          before_file: tools/capiguard-action/example/fixtures/before.html
          after_file: tools/capiguard-action/example/fixtures/retest.html
          require_loaders: meta_pixel,consent_v2
          require_matched: 'true'
          fail_on_regression: 'true'
```

## Verify the package

```sh
node --test test/*.test.mjs example/run.test.mjs
```

Quicksilver Lab makes CapiGuard. If you tried the check on an authorized release, [voluntary feedback](mailto:hello@capiguard.com) about whether it changed the decision and whether you repeated it on another release helps us evaluate it. Keep all store names, files, reports, logs and identifiers private. Email reveals your sender address.
