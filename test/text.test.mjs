import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compareFixtures } from "../src/diff.mjs";

const raw = readFileSync(new URL("../example/fixtures/before.html", import.meta.url), "utf8");
const fill = (text, attrs = "") => raw.replace(/<main[\s\S]*?<\/main>/,
  '<nav>Catalog</nav><main class="shopify-section" ' + attrs + '>' + text + '</main><footer>Returns</footer>');
const compare = (a, b) => compareFixtures(a, b, {requireMatched: true});
function decline(value) {
  assert.notEqual(value, raw);
  for (const [a,b] of [[raw,value],[value,raw]]) {
    const result = compare(a,b);
    assert.equal(result.status, "inconclusive");
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_SAMPLE/);
  }
}

test("matched captures need text in the actual page section on both sides", () => {
  for (const blank of ["&#160;", "&#32;", "&#xA0;", "&#x200b;", "&#000009;", "&nbsp;", "&ZeroWidthSpace;",
      "\u00A0\u200B\u200E", "<div hidden>Loading</div>", "<div hidden><span>PRIVATE_SAMPLE</span></div>",
      "<div HIDDEN='until-found'>Unavailable</div>", "<span aria-hidden='true'>Unit</span>",
      "<div style='DISPLAY: none !important'>Product</div>", "<p style='visibility:hidden'>Hidden</p>",
      "<noscript>Fallback</noscript>", "<svg><desc>Graphic</desc></svg>", "<img alt='Product'>",
      "<p style='opacity:.0'>Large</p>", "<p style='opacity:00'>Large</p>",
      "<div style='color:red;opacity:-0.01!important'>Hidden</div>",
      "<div style='display:n&#111;ne'>Blue</div>", "<p style='opacity:0e2%'>Zero</p>",
      "<div>Loading…</div>", "<span>Please wait</span>", "<div data-id='PRIVATE_SAMPLE > 5'></div>"]) {
    decline(fill("<main-product>" + blank + "</main-product>"));
  }
  decline(fill("Product", "hidden"));
  decline(raw.replace("<body>", "<body hidden>"));
  decline(raw.replace("<main ", "<article hidden><main ").replace("</main>", "</main></article>"));
  decline(fill("<div hidden>Product</span>"));
});

test("visible siblings, custom elements and international text remain comparable", () => {
  for (const text of ["<input type='hidden'><main-product>Large tray</main-product>",
      "<div hidden>Ignore</div>Blue", "<div data-hidden='true'>Ceramic</div>",
      "<span aria-hidden='false'>商品</span>", "<h1>Платье</h1>", "<p style='opacity:.5'>Glass</p>",
      "<img hidden><br>5", "<p>&#x4E00;&#20108;</p>", "<p title='2 > 1'>Half price</p>",
      "<svg hidden><path d='M0 0'/></svg>Blue", "<div style='display: flex'>Cup</div>"]) {
    assert.equal(compare(raw,fill(text)).status, "unchanged",text);
  }
  assert.equal(compare(raw,raw.replace(/main( class|>)/g,"article$1")).status,"unchanged");
});
