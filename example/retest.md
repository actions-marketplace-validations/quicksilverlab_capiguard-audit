# DEMO-07 · Product page tracking after the footer change

**Synthetic release ticket.** Hold `cup-18` for the theme developer. The retest of `cup-19` closes the three markup findings. Release approval remains open pending browser checks and the merchant’s acceptance criteria.

## Scope and reproduction

The simulated owner allows offline comparison of these three fixtures only. The declared store is `shop-07` at `seven.shops.example/products/studio-cup`. All three records describe the same US preview, Chromium 131 at 1440 × 900, en-US, America/New_York, fresh signed-out profile, “Reject optional” and rendered DOM five seconds after the banner closes. These are scenario inputs. There is no independent browser record of the choice.

Run `node example/run.mjs` from the repository root. The [manifest](fixtures/evidence.json) records the exact files and conditions. The [baseline](fixtures/before.html), [candidate](fixtures/candidate.html) and [retest](fixtures/retest.html) represent 10 December 2026 at 10:00, 10:15 and 10:45 UTC respectively.

| Visible evidence | cup-17 baseline | cup-18 candidate | cup-19 retest |
| --- | --- | --- | --- |
| GA4 configuration `G-DEMO0007` | Line 18 | Absent | Line 18 |
| Inline consent default | Lines 14–17, four denied values | Absent | Lines 14–17, same text |
| `fbevents.js` strings | One, line 23 | Two, lines 14 and 24 | One, line 23 |
| GTM container `GTM-DEMO07` | Line 22 | Line 13 | Line 22 |

**Where to look.** The candidate omits the `analytics-defaults` block ahead of `base-integrations`. That single omission accounts for both the missing inline default and missing GA4 configuration. The new `new-footer` block appends the same Meta URL already listed in the base block. The comparison engine emits four warnings because the GA4 reference and its ID each have a check. They describe three observations across two code locations.

**Theme change to retest.** In the example, restore the original analytics block before the base integration and remove the extra URL registration from the footer. Preserve the existing container and base registration. In a real theme, first confirm which integration owns each reference and whether a migration was intentional. Blindly reinstalling a loader can itself introduce a duplicate.

## Written retest

| Pair | Action result under rules `2026.12.5` | Disposition |
| --- | --- | --- |
| `cup-17 → cup-18` | `regression` | Reproduced the missing references and second URL. |
| `cup-18 → cup-19` | `changed` | Both missing references return. The URL count falls from two to one. No new regression warning. |
| `cup-17 → cup-19` | `unchanged` | No added or removed tracked facts. The pilot also checked the exact original defaults block. Close the markup portion only. |

## Still open

| Owner | Evidence required before answering the next question | Result here |
| --- | --- | --- |
| Release engineer | Verify the actual shop, deployed build, product variant and saved consent selection in an authorized test profile. Check the pre-choice state and denial in sequence. | Simulated only |
| Analytics lead | Inspect the consent default, update order, initiators and outgoing requests in a clean browser against the merchant’s expected behavior. Count actual requests independently of URL strings. | Unobserved |
| Merchant’s authorized tester | If allowed, use a separate permitted test journey and test destination. Check the intended destination, browser and server event names and event IDs privately, then inspect receipt and deduplication status. Never force a purchase event through a denied state. | No provider access or test events |
| Release owner | Resolve discrepancies, document any remaining risk and record approval or rollback. Record whether the ticket changed the decision and whether the next release reused it. | Open |

**Try one change.** Run `node --test --test-name-pattern="changed consent values" example/run.test.mjs`. The test substitutes `granted` for `denied` in the inline `ad_storage` default in memory. All four keys remain present. Rules `2026.12.5` identify that new literal and keep the ticket open. The earlier `v1.0.0` comparator missed this change.

The captures contain script text only. The example runs offline and makes no requests to a storefront. There is no evidence here of duplicate deliveries, lost purchases, consent compliance, revenue impact or a live fix. A blocked or mismatched retest leaves the earlier finding unresolved. No live reviewer or merchant signed this example.
