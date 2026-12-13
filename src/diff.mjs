// Standalone Action and CLI. Only the caller performs I/O.
import { consentFacts, readConsent, validCalls } from "./consent.mjs";
export const SCHEMA_VERSION = "1.0";
export const RULE_VERSION = "2026.12.5";
export const MAX_HTML_BYTES = 2_200_000;
const LABELS = Object.freeze({
  meta_pixel: "Meta Pixel", ga4: "GA4", gtm: "GTM", consent_v2: "Consent Mode v2 inline default",
  gtag: "Google tag (gtag.js)", shopify_web_pixels: "Shopify Web Pixels", tiktok: "TikTok",
  pinterest: "Pinterest", snap: "Snap", klaviyo: "Klaviyo"
});
export const SUPPORTED_LOADERS = Object.freeze(Object.keys(LABELS));
const CORE_RULES = ["meta_pixel", "ga4", "gtm", "consent_v2"];
const LIMITATIONS = [
  "Only direct literal gtag consent statements in supported inline scripts are compared. Aliases, generated code and external files need separate review.",
  "HTML cannot show whether a browser /tr request or a server event reached Meta, or whether the pair was deduplicated.",
  "Event Match Quality (EMQ) requires the merchant’s Events Manager data.",
  "Post-banner consent state, runtime tag ordering and tag behavior after a choice require a browser session.",
  "Safari ITP cookie lifetime requires testing the cookie across visits in Safari.",
  "Markup and DNS cannot establish legal compliance or prove that a first-party endpoint delivers events."
];
const CHECKS = [
  "Use the same URL, region and banner choice on both releases. In DevTools Console run copy(document.documentElement.outerHTML) and save each capture as HTML.",
  "In DevTools Network, filter for fbevents.js, gtm.js and /tr. Check each request’s initiator and the expected pixel or container ID.",
  "Only with separate permission, use the merchant’s test destination and authorized test journey. Respect the banner choice. Inspect event names, IDs and deduplication there.",
  "In a fresh browser session, inspect window.dataLayer and the Network panel before and after the banner choice. Record the observed choice, region and default/update order.",
  "Keep both approved captures private. Check the comparison status before deciding what evidence still needs review."
];
const RETEST = "Repeat the same steps on the updated release, then run capiguard-audit diff before.html after.html.";
const MATCHED_RETEST = "Repeat with both verified captures. Run capiguard-audit diff before.html after.html --require-matched --fail-on-regression.";
const PROVIDERS = {
  "Triple Whale": /triplepixel|triplewhale|triple-whale|api\.config-security\.com\/event/i,
  "Elevar": /getelevar\.com|ElevarDataLayer|elevar-/i,
  "Analyzify": /analyzify/i, "Littledata": /littledata/i, "Northbeam": /northbeam/i,
  "Stape": /stape\.io/i
};
const CMPS = {
  "Shopify Customer Privacy": /customerprivacy|shopify-privacy/i, "Pandectes": /pandectes/i,
  "Cookiebot": /cookiebot/i, "OneTrust": /onetrust|optanon/i,
  "CookieYes": /cookieyes/i, "Usercentrics": /usercentrics/i
};
const sorted = (values) => [...new Set(values)].sort();
const EXCESS_EVIDENCE = Symbol("evidence limit");
// Matched mode requires actual HTML on both sides. A saved report cannot attest to these checks.
const matchedStores = new WeakMap();
const htmlBytes = (s) => new TextEncoder().encode(s).byteLength;
const isRecord = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const timestamp = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const safeHost = (value) => typeof value === "string" && value.length <= 253 && /^(?:[a-z\d-]+\.)+[a-z\d-]+$/i.test(value) ? value.toLowerCase() : "";
const plain = (value) => typeof value === "string" ? value.trim().replace(/[\x00-\x1f\x7f]/g, "").slice(0, 256) : "";
const pageLabel = (value) => plain(value).split(/[?#]/, 1)[0];
const attrPattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
const DUPLICATE_ATTRIBUTE = Symbol("duplicate attribute");
function attributes(source) {
  const values = Object.create(null);
  for (const match of source.matchAll(attrPattern)) {
    const name = match[1].toLowerCase();
    if (!(name in values)) values[name] = match[2] ?? match[3] ?? match[4] ?? "";
    else values[DUPLICATE_ATTRIBUTE] = true;
  }
  return values;
}

function emptyEvidence() {
  return {
    loaders: [], metaPixelIds: [], ga4Ids: [], gtmIds: [], gadsIds: [], vendors: [], cmps: [],
    fbeventsLoaderCount: 0, hasShopifyFbChannel: false, shopifyFacebookCapiEnabled: null,
    hasConsentModeDefault: false, hasConsentModeV2Default: false, consentMarkers: [],
    consentCalls: [], unresolvedConsent: false,
    firstPartySubdomains: [], platform: "Unidentified", storefrontMarkup: false
  };
}

function capture(meta, hints = {}) {
  const cond = meta.conditions || {};
  return {
    page: pageLabel(meta.page || cond.page || hints.page),
    region: plain(meta.region || cond.region || hints.region).toLowerCase(),
    consent: plain(meta.consent || meta.consentState || cond.consent || hints.consent).toLowerCase()
  };
}

function newReport(meta, evidence, status, reason = "", hints = {}) {
  return {
    schemaVersion: SCHEMA_VERSION, ruleVersion: RULE_VERSION, status, reason,
    source: meta.source === "browser" ? "browser" : "html",
    capturedAt: timestamp(meta.capturedAt) || timestamp(hints["captured-at"]),
    inspectedAt: timestamp(meta.inspectedAt), conditions: capture(meta, hints),
    hostname: safeHost(meta.hostname), grade: "—", score: null, observed: evidence,
    notObservableFromHtml: [...LIMITATIONS], verificationSteps: [...CHECKS], retest: RETEST
  };
}

function captureHeaders(meta) {
  const headers = meta.headers || {};
  const get = (name) => typeof headers.get === "function" ? headers.get(name) : headers[name] ?? headers[Object.keys(headers).find(k => k.toLowerCase() === name)];
  return {
    type: meta.contentType ?? get("content-type"),
    shopify: !!(get("x-shopid") || get("x-sorting-hat-shopid") || get("x-shopify-stage"))
  };
}

// Reject ambiguous raw text before removing HTML comments or inert containers.
// These are structural checks on snapshots, not a browser or an HTML validator.
function ambiguousScript(html) {
  let open = false;
  for (const [part] of html.matchAll(/<script(?=[\s/>])|<\/script\s*>|<!--|<(?:template|textarea|style)(?=[\s/>])/gi)) {
    if (/^<script$/i.test(part)) {
      if (open) return true;
      open = true;
    } else if (part.startsWith("</")) {
      if (!open) return true;
      open = false;
    } else if (open) return true;
  }
  return open;
}

// A static capture cannot establish computed visibility. Look for actual text
// outside explicitly hidden subtrees. Require balanced serialized HTML rather
// than guessing how a browser would repair a truncated page.
const voidTags = new Set("area base br col embed hr img input link meta param source track wbr".split(" "));
const ignoredTags = new Set("noscript iframe canvas object svg math audio video datalist".split(" "));
function hiddenText(name, attrs) {
  if (ignoredTags.has(name) || Object.hasOwn(attrs, "hidden") ||
      /^(?:dialog|details)$/.test(name) && !Object.hasOwn(attrs, "open") ||
      /^true$/i.test((attrs["aria-hidden"] || "").trim())) return true;
  const css = (attrs.style || "").replace(/\/\*[\s\S]*?\*\//g, "");
  // An escaped declaration can mask a visibility rule. Withhold this subtree
  // when its inline style cannot be read literally.
  if (/[\\&]/.test(css)) return true;
  if (/(?:^|;)\s*(?:display\s*:\s*none|(?:content-)?visibility\s*:\s*(?:hidden|collapse))\s*(?:!\s*important\s*)?(?:;|$)/i.test(css))
    return true;
  for (const match of css.matchAll(/(?:^|;)\s*opacity\s*:\s*([^;]*)/gi)) {
    const literal = match[1].replace(/!\s*important\s*$/i, "").trim().replace(/%$/, "");
    if (!(Number(literal) > 0)) return true;
  }
  return false;
}

function hasText(fragment) {
  // Numeric references may encode either blank space or real product text.
  // Ignore named references as evidence. Plain words must stand on their own.
  const text = fragment.replace(/&(?:#(x[\da-f]+|\d+)|[a-z][a-z\d]*);?/gi, (_, code) => {
    if (!code) return " ";
    const value = Number(/^x/i.test(code) ? "0" + code : code);
    return value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : " ";
  }).replace(/[\p{Default_Ignorable_Code_Point}]/gu, "").trim();
  return /[\p{L}\p{Nd}]/u.test(text) && !/^(?:loading|please\s+wait)[\s.…]*$/i.test(text);
}

const captureMeta = /^capiguard-(page|region|consent|captured-at)$/i;
function documentShape(markup, hints) {
  const tokens = /<(\/?)([a-z][\w:.-]*)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^"'><])*)>/iy;
  const stack = [], shape = [], labels = new Set();
  let i = /^\s*<!doctype\s+html\s*>/i.exec(markup)?.[0].length || 0;
  let section = "", bodyText = false, mainText = false;
  while (i < markup.length) {
    const next = markup.indexOf("<", i);
    if (next < 0) return !markup.slice(i).trim() && complete();
    // Text or flow content before a body can implicitly close the head.
    // Don't infer how a browser would repair a malformed capture.
    if (!section && markup.slice(i, next).trim()) return false;
    if (section && !stack.at(-1)?.hidden && hasText(markup.slice(i, next))) {
      if (section === "main") mainText = true;
      else bodyText = true;
    }
    tokens.lastIndex = next;
    const tag = tokens.exec(markup);
    if (!tag) return false;
    i = tokens.lastIndex;
    const [, end, raw, tail] = tag, name = raw.toLowerCase();
    if (!end && !section) {
      const parent = stack.at(-1)?.name;
      if (name === "html") {
        if (stack.length) return false;
      } else if (name === "head" || name === "body") {
        if (parent !== "html") return false;
      } else if (!["head", "noscript"].includes(parent) ||
                 !["meta", "base", "link", "noscript"].includes(name)) return false;
    }
    if (!end && name === "meta") {
      const attrs = attributes(tail);
      const label = captureMeta.exec(attrs.name || "")?.[1].toLowerCase();
      if (label) {
        if (stack.length !== 2 || stack[0].name !== "html" || stack[1].name !== "head"
            || labels.has(label) || !Object.hasOwn(hints, label) || hints[label] !== attrs.content) return false;
        labels.add(label);
      }
    }
    if (["html", "head", "body", "main"].includes(name)) {
      shape.push(end + name);
      if (shape.length > 8) return false;
      if (name === "body") section = end ? "" : "body";
      if (name === "main") section = end ? "body" : "main";
    }
    if (end) {
      if (tail.trim() || stack.pop()?.name !== name) return false;
    } else if (!voidTags.has(name)) {
      const foreign = name === "svg" || name === "math" || stack.at(-1)?.foreign;
      if (foreign && /\/$/.test(tail)) continue;
      if (stack.length >= 512) return false;
      stack.push({name, foreign, hidden: stack.at(-1)?.hidden || hiddenText(name, attributes(tail))});
    }
  }
  return complete();
  function complete() {
    if (stack.length || labels.size !== Object.keys(hints).length) return false;
    const order = shape.join(" ");
    return order === "html head /head body main /main /body /html" ? mainText :
      order === "html head /head body /body /html" && bodyText;
  }
}

// Read script elements and resource URLs without executing HTML or fetching referenced assets.
// Text shown to visitors, commented-out snippets, templates and textareas aren't script declarations.
function parseDocument(html) {
  const scripts = [], resources = [], hints = {};
  const masked = html.replace(/<!--[\s\S]*?(?:-->|$)|<(template|textarea|style)(?=[\s/>])[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "");
  const tokens = /<(script|meta|img|iframe|link|title)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^'"><])*)>/gi;
  let title = "", match;
  const structural = [];
  let previous = 0;
  while ((match = tokens.exec(masked))) {
    const kind = match[1].toLowerCase();
    const attrs = attributes(match[2]);
    if (kind === "script" || kind === "title") {
      const ending = kind === "script" ? /<\/script\s*>/gi : /<\/title\s*>/gi;
      ending.lastIndex = tokens.lastIndex;
      const end = ending.exec(masked)?.index ?? -1;
      const body = masked.slice(tokens.lastIndex, end < 0 ? undefined : end);
      if (kind === "title") title ||= body.trim();
      else scripts.push({ src: attrs.src || "", type: (attrs.type || "").trim().toLowerCase().split(";")[0], body });
      structural.push(masked.slice(previous, match.index));
      tokens.lastIndex = end < 0 ? masked.length : ending.lastIndex;
      previous = tokens.lastIndex;
    } else if (kind === "meta") {
      const key = captureMeta.exec(attrs.name || "");
      if (attrs[DUPLICATE_ATTRIBUTE]) hints.duplicate = true;
      if (key) {
        const label = key[1].toLowerCase();
        if (Object.hasOwn(hints, label)) hints.duplicate = true;
        hints[label] = attrs.content;
      }
    } else {
      const url = attrs.src || attrs.href;
      if (url && kind !== "link") resources.push({ kind, url: url.replace(/&amp;/gi, "&") });
    }
  }
  structural.push(masked.slice(previous));
  return { scripts, resources, hints, title, markup: structural.join("") };
}

function accumulateIds(target, text, regex) {
  for (const match of text.matchAll(regex)) {
    target.add(match[1]);
    if (target.size > 512) throw EXCESS_EVIDENCE;
  }
}

function collect(doc, shopifyHeader) {
  const ev = emptyEvidence(), loaders = new Set(), pixels = new Set();
  const gtm = new Set(), ga4 = new Set(), ads = new Set();
  const vendors = new Set(), cmps = new Set(), states = new Set();
  let shopify = shopifyHeader, facebookChannelMarker = false;
  for (const script of doc.scripts) {
    const {src, type} = script;
    const executable = !type || type === "module" || /^(?:application|text)\/(?:x-)?(?:java|ecma)script$/.test(type);
    if (!executable && type !== "application/json") continue;
    const body = src ? "" : script.body;
    const text = src + "\n" + body.replace(/\\"/g, '"');
    // Configuration IDs and literals may also be visible in an inert JSON data block.
    // Loader declarations and consent calls must occur in a script the browser could execute.
    for (const flag of text.matchAll(/["']facebookCapiEnabled["']\s*:\s*["']?(true|false)\b/gi)) states.add(flag[1].toLowerCase());
    facebookChannelMarker ||= /['"]facebook[-_]pixel['"]/i.test(text);
    accumulateIds(pixels, text, /["'](?:pixel_id|facebookPixelId)["']\s*:\s*["'](\d{5,20})["']/gi);
    for (const group of text.matchAll(/["']pixelIds["']\s*:\s*\[([^\]]{1,1000})\]/gi)) accumulateIds(pixels, group[1], /\b(\d{5,20})\b/g);
    if (!executable) continue;
    for (const [label, pattern] of Object.entries(PROVIDERS)) if (pattern.test(text)) vendors.add(label);
    for (const [label, pattern] of Object.entries(CMPS)) if (pattern.test(text)) cmps.add(label);
    for (const _ of text.matchAll(/(?:^|[\s'"`(=])(?:https?:)?\/\/connect\.facebook\.net\/[\w./-]*fbevents\.js\b/gi)) ev.fbeventsLoaderCount++;
    accumulateIds(pixels, text, /\bfbq\s*\(\s*['"]init['"]\s*,\s*['"](\d{5,20})['"]/gi);
    accumulateIds(ga4, text, /\b(G-[A-Z0-9]{4,16})\b/g);
    accumulateIds(gtm, text, /\b(GTM-[A-Z0-9]{3,16})\b/g);
    accumulateIds(ads, text, /\b(AW-\d{5,15})\b/g);
    if (/googletagmanager\.com\/gtm\.js\b/i.test(text)) loaders.add("gtm");
    if (/googletagmanager\.com\/gtag\/js\b/i.test(text)) loaders.add("gtag");
    if (/analytics\.tiktok\.com|\bttq\.load\s*\(|tiktok-pixel/i.test(text)) loaders.add("tiktok");
    if (/s\.pinimg\.com\/ct\/core\.js|\bpintrk\s*\(/i.test(text)) loaders.add("pinterest");
    if (/sc-static\.net\/scevent|\bsnaptr\s*\(/i.test(text)) loaders.add("snap");
    if (/static\.klaviyo\.com|klaviyo\.com\/onsite/i.test(text)) loaders.add("klaviyo");
    if (/web-pixels-manager|webPixelsManager|trekkie/i.test(text)) loaders.add("shopify_web_pixels");
    shopify ||= /cdn\.shopify\.com|\bShopify\.(?:shop|theme|routes)|web-pixels-manager/i.test(text);
    if (!readConsent(body, ev.consentCalls)) ev.unresolvedConsent = true;
  }
  const defaults = ev.consentCalls.filter(call => call.action === "default");
  ev.hasConsentModeDefault = defaults.length > 0;
  ev.hasConsentModeV2Default = defaults.some(call => call.values.ad_user_data && call.values.ad_personalization);
  for (const { kind, url } of doc.resources) {
    if (kind === "img" && /^(?:https?:)?\/\/(?:www\.)?facebook\.com\/tr\/?\?/i.test(url)) accumulateIds(pixels, url, /[?&]id=(\d{5,20})\b/g);
    if (kind === "iframe" && /^(?:https?:)?\/\/(?:www\.)?googletagmanager\.com\/ns\.html\?/i.test(url)) accumulateIds(gtm, url, /[?&]id=(GTM-[A-Z0-9]{3,16})\b/g);
  }
  const surface = doc.markup;
  shopify ||= /cdn\.shopify\.com|\/cdn\/shop\/|shopify-section|myshopify\.com/i.test(surface);
  ev.hasShopifyFbChannel = facebookChannelMarker && (shopify || loaders.has("shopify_web_pixels"));
  if (ev.fbeventsLoaderCount || ev.hasShopifyFbChannel || pixels.size) loaders.add("meta_pixel");
  if (ga4.size) loaders.add("ga4");
  if (gtm.size) loaders.add("gtm");
  if (ev.hasConsentModeV2Default) loaders.add("consent_v2");
  if (ev.hasConsentModeDefault) ev.consentMarkers.push("inline gtag consent default");
  if (ev.hasConsentModeV2Default) ev.consentMarkers.push("ad_user_data and ad_personalization in inline default");
  if (states.size === 1) ev.shopifyFacebookCapiEnabled = states.has("true");
  if (shopify) ev.platform = "Shopify";
  else if (/woocommerce/i.test(surface) || doc.scripts.some(s => /woocommerce/i.test(s.src))) ev.platform = "WooCommerce";
  else if (/bigcommerce/i.test(surface) || doc.scripts.some(s => /bigcommerce/i.test(s.src))) ev.platform = "BigCommerce";
  ev.storefrontMarkup = ev.platform !== "Unidentified" || /(?:href|action)\s*=\s*["'](?:https?:\/\/[^/"']+)?\/(?:cart|checkout|products?|collections)(?:[\/?#'"])/i.test(surface)
    || /\b(?:add to (?:cart|bag)|shopping cart|sold out|buy now)\b/i.test(surface)
    || doc.scripts.some(s => /["']@type["']\s*:\s*["'](?:Product|OnlineStore)["']/i.test(s.body));
  Object.assign(ev, { loaders: sorted(loaders), metaPixelIds: sorted(pixels), ga4Ids: sorted(ga4),
    gtmIds: sorted(gtm), gadsIds: sorted(ads), vendors: sorted(vendors), cmps: sorted(cmps) });
  return ev;
}

export function extractHtmlObservations(html, meta = {}) {
  const empty = () => emptyEvidence();
  const no = (reason) => newReport(meta, empty(), "inconclusive", reason);
  const headers = captureHeaders(meta);
  const status = meta.httpStatus ?? meta.status;
  if (status != null && (!Number.isInteger(status) || status < 200 || status >= 300 || status === 206)) return no("The capture returned HTTP " + (Number.isInteger(status) ? status : "unknown") + ". A complete successful HTML response is required.");
  if ((headers.type != null || status != null) && !/^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(String(headers.type || "").trim())) return no("The response did not declare an HTML content type.");
  if (meta.truncated || (typeof html === "string" && (html.length > MAX_HTML_BYTES || htmlBytes(html) > MAX_HTML_BYTES))) return no("The capture exceeds the 2,200,000-byte inspection limit. Supply a complete smaller capture.");
  if (typeof html !== "string" || html.trim().length < 200) return no("Fewer than 200 characters of rendered HTML were available.");
  if (!/<(?:!doctype\s+html|html|head|body|script|main|section|div|form)\b/i.test(html)) return no("The input does not contain recognizable HTML.");
  if (/{%-?\s*(?:liquid|assign|render|include|section|if|for|unless|capture|schema|layout|comment|echo|end\w+)\b|{{-?\s*(?:content_for_(?:header|layout)|(?:shop|product|settings|section|routes|request|template|cart)\.)/i.test(html)) return no("The input contains unrendered Liquid. Supply the HTML served to the browser.");
  if (ambiguousScript(html)) return no("The capture contains incomplete or ambiguous script markup. Verify the original document.");
  const doc = parseDocument(html);
  if (doc.hints.duplicate) return no("Repeated capture labels. Supply one record of each condition.");
  if (meta.requireMatched) {
    if (!/^\s*(?:<!doctype\s+html\s*>\s*)?<html(?:\s[^>]*)?>/i.test(html) ||
        !documentShape(doc.markup, doc.hints) || !/<\/body>\s*<\/html>\s*$/i.test(doc.markup))
      return no("Matched mode needs a complete document with capture labels directly inside the head, readable body content and closing tags.");
    const rootTag = /<html(?=[\s>])([^>]*)>/i.exec(doc.markup)?.[1] || "";
    const store = attributes(rootTag)["data-shop"];
    if (!/^[a-z0-9][a-z0-9_.-]{0,62}$/i.test(store || "") || (rootTag.match(/\bdata-shop\b/gi) || []).length !== 1)
      return no("Matched mode requires a single anonymous data-shop label on the html element.");
    doc.store = store;
    const {page, region, consent} = doc.hints;
    if (typeof page !== "string" || page.length > 256 || !/^https:\/\/[a-z0-9.-]+\/[a-z0-9_./~-]*$/i.test(page)
        || !safeHost(page.split("/")[2]) || /\/\.\.?(\/|$)/.test(page)
        || !/^[A-Za-z]{2}(?:-[a-zA-Z0-9]{1,6})?$/.test(region || "")
        || !["before-choice", "reject-optional", "accept-optional"].includes(consent))
      return no("Matched mode needs an absolute HTTPS page without a query, market and explicit banner choice on each capture.");
    if ((meta.hostname && safeHost(meta.hostname) !== page.split("/")[2].toLowerCase()) ||
        JSON.stringify(capture(meta, doc.hints)) !== JSON.stringify(capture({}, doc.hints)))
      return no("The capture details conflict with the document labels.");
  }
  const bodyTag = /<body(?=[\s>])[^>]*>/i.exec(doc.markup);
  const openingText = doc.markup.slice(bodyTag ? bodyTag.index + bodyTag[0].length : 0).slice(0, 8192)
    .replace(/<[^>]*>/g, " ").replace(/&nbsp;|\s+/gi, " ").trim();
  if (/^\s*(?:(?:error\s+)?(?:4\d\d|5\d\d)(?:\s|[-:|]|$)|(?:page |service |site )?(?:not found|unavailable)|just a moment|attention required|access denied|forbidden|internal server error|checking your browser|verify (?:that )?you are human|maintenance mode|password protected)\b/i.test(doc.title)
    || /cf-browser-verification|cf-chl-(?:widget|running|opt)|\/cdn-cgi\/challenge-platform\/[^"']*orchestrate/i.test(html)
    || /<(?:h1|h2)\b[^>]*>\s*(?:just a moment|access denied|attention required|page unavailable|404 not found|service unavailable|verify (?:that )?you are human)\b/i.test(doc.markup)
    || /^(?:just a moment|access denied|attention required|page unavailable|404 not found|service unavailable|verify (?:that )?you are human|checking your browser)\b/i.test(openingText)) return no("The captured document appears to be a challenge or an unavailable page.");
  let evidence;
  try { evidence = collect(doc, headers.shopify); }
  catch (error) {
    if (error === EXCESS_EVIDENCE) return no("The capture contains more distinct tracking IDs than can be inspected completely.");
    throw error;
  }
  const seen = evidence.storefrontMarkup || evidence.loaders.length || evidence.gadsIds.length || evidence.vendors.length || evidence.cmps.length || evidence.consentCalls.length || evidence.unresolvedConsent || evidence.shopifyFacebookCapiEnabled !== null;
  evidence.firstPartySubdomains = sorted((meta.firstPartySubdomains || []).filter(x => safeHost(x)).map(safeHost));
  if (meta.requireMatched && !evidence.storefrontMarkup) return no("Matched mode needs recognized storefront content.");
  if (!seen) return newReport(meta, evidence, "inconclusive", "No recognized storefront markup or tracking references were present in this HTML.", doc.hints);
  const report = newReport(meta, evidence, "ok", "", doc.hints);
  if (meta.requireMatched) matchedStores.set(report, doc.store);
  return report;
}

function htmlFacts(ev) {
  const values = [];
  values.push(...consentFacts(ev.consentCalls));
  if (ev.unresolvedConsent) values.push("An inline consent expression needs manual inspection.");
  if (ev.platform !== "Unidentified") values.push("Platform markup: " + ev.platform);
  for (const id of ev.loaders) values.push("Tracking reference: " + LABELS[id]);
  for (const [label, items] of [["Meta Pixel ID", ev.metaPixelIds], ["GA4 ID", ev.ga4Ids],
    ["GTM container ID", ev.gtmIds], ["Google Ads ID", ev.gadsIds], ["Vendor script reference", ev.vendors],
    ["Consent platform reference", ev.cmps], ["Consent marker", ev.consentMarkers]]) {
    for (const item of items) values.push(label + ": " + item);
  }
  if (ev.fbeventsLoaderCount) values.push("fbevents.js script references: " + ev.fbeventsLoaderCount);
  if (ev.hasShopifyFbChannel) values.push("Shopify Facebook pixel configuration reference");
  if (ev.shopifyFacebookCapiEnabled !== null) values.push("Shopify facebookCapiEnabled configuration literal: " + ev.shopifyFacebookCapiEnabled);
  return values;
}

export function listObservationFacts(report) {
  if (report.status !== "ok") return [];
  return [...htmlFacts(report.observed), ...report.observed.firstPartySubdomains.map(host => "Candidate first-party hostname resolved via DNS: " + host)];
}

const SCOPE = "HTML references visible in the supplied captures only. Compare captures from the same page, region and consent state. Confirm runtime behavior and server delivery with merchant-side tests.";
const ARRAYS = {
  loaders: x => SUPPORTED_LOADERS.includes(x), metaPixelIds: x => /^\d{5,20}$/.test(x),
  ga4Ids: x => /^G-[A-Z0-9]{4,16}$/.test(x), gtmIds: x => /^GTM-[A-Z0-9]{3,16}$/.test(x),
  gadsIds: x => /^AW-\d{5,15}$/.test(x), vendors: x => Object.hasOwn(PROVIDERS, x),
  cmps: x => Object.hasOwn(CMPS, x),
  consentMarkers: x => ["inline gtag consent default", "ad_user_data and ad_personalization in inline default"].includes(x),
  firstPartySubdomains: x => Boolean(safeHost(x))
};
function validObservations(report) {
  if (!isRecord(report) || report.schemaVersion !== SCHEMA_VERSION || report.ruleVersion !== RULE_VERSION) return false;
  if (report.status === "inconclusive") return true;
  if (report.status !== "ok" || !isRecord(report.observed)) return false;
  const ev = report.observed;
  return Object.entries(ARRAYS).every(([key, valid]) => Array.isArray(ev[key]) && ev[key].every(x => typeof x === "string" && valid(x)))
    && validCalls(ev.consentCalls) && typeof ev.unresolvedConsent === "boolean"
    && ev.hasConsentModeDefault === ev.consentCalls.some(c => c.action === "default")
    && ev.hasConsentModeV2Default === ev.consentCalls.some(c => c.action === "default" && c.values.ad_user_data && c.values.ad_personalization)
    && ["hasShopifyFbChannel", "hasConsentModeDefault", "hasConsentModeV2Default", "storefrontMarkup"].every(key => typeof ev[key] === "boolean")
    && [true, false, null].includes(ev.shopifyFacebookCapiEnabled)
    && Number.isSafeInteger(ev.fbeventsLoaderCount) && ev.fbeventsLoaderCount >= 0
    && ["Shopify", "WooCommerce", "BigCommerce", "Unidentified"].includes(ev.platform);
}

function captureSummary(report) {
  return {
    source: report?.source === "browser" ? "browser" : "html", capturedAt: timestamp(report?.capturedAt),
    inspectedAt: timestamp(report?.inspectedAt), conditions: capture(isRecord(report) ? report : {})
  };
}

function compareConditions(before, after) {
  for (const key of ["page", "region", "consent"]) {
    if (before[key] && after[key] && before[key] !== after[key]) return "The captures identify different " + key + " conditions. Recapture the same page, region and consent state.";
  }
  return "";
}

export function diffHtmlObservations(before, after, options = {}) {
  const result = {
    schemaVersion: SCHEMA_VERSION, ruleVersion: RULE_VERSION, status: "inconclusive", reason: "",
    before: captureSummary(before), after: captureSummary(after), scope: SCOPE,
    added: [], removed: [], unchanged: [], regressions: [], notObservableFromHtml: [...LIMITATIONS],
    verificationSteps: [...CHECKS], retest: options.requireMatched ? MATCHED_RETEST : RETEST
  };
  if (!validObservations(before) || !validObservations(after)) {
    result.reason = "The baseline or comparison has an invalid or unsupported CapiGuard observation schema or rule version.";
    return result;
  }
  if (before.status !== "ok" || after.status !== "ok") {
    const bad = before.status !== "ok" ? before : after;
    result.reason = (bad === before ? "Before" : "After") + " capture is inconclusive. " + (plain(bad.reason) || "Supply usable rendered HTML.");
    return result;
  }
  result.reason = compareConditions(result.before.conditions, result.after.conditions);
  if (result.reason) return result;
  if (options.requireMatched && (!matchedStores.has(before) || matchedStores.get(before) !== matchedStores.get(after))) {
    result.reason = "Supply both original HTML captures with the same verified store label.";
    return result;
  }
  if (before.hostname && after.hostname && before.hostname !== after.hostname) {
    result.reason = "The captures identify different stores. Verify the owner and recapture.";
    return result;
  }
  if (before.observed.unresolvedConsent || after.observed.unresolvedConsent) {
    result.reason = "Unsupported inline consent expression. Check the original declarations and runtime behavior privately.";
    return result;
  }
  const requested = options.requireLoaders ?? [];
  if (!Array.isArray(requested) || requested.some(x => typeof x !== "string" || !SUPPORTED_LOADERS.includes(x))) {
    result.reason = "The declared loader list contains an unsupported requirement.";
    return result;
  }
  // DNS queries are available to live scans only. Omitting them from a fixture diff prevents a spurious removal.
  const a = before.observed, b = after.observed;
  const old = new Set(htmlFacts(a)), now = new Set(htmlFacts(b));
  result.added = sorted([...now].filter(x => !old.has(x)));
  result.removed = sorted([...old].filter(x => !now.has(x)));
  result.unchanged = sorted([...now].filter(x => old.has(x)));
  for (const id of new Set([...CORE_RULES, ...requested])) {
    if (a.loaders.includes(id) && !b.loaders.includes(id)) result.regressions.push(LABELS[id] + " reference removed (" + id + ").");
  }
  const changedCalls = JSON.stringify(consentFacts(a.consentCalls)) !== JSON.stringify(consentFacts(b.consentCalls));
  const newGrant = !a.consentCalls.length && b.consentCalls.some(c => Object.values(c.values).includes("granted"));
  const removedV2 = a.hasConsentModeV2Default && !b.consentCalls.length;
  if ((a.consentCalls.length && changedCalls && !removedV2) || newGrant) {
    result.regressions.push("Inline consent declarations changed. Check the values and order with the merchant before release.");
  }
  if (a.fbeventsLoaderCount && !b.fbeventsLoaderCount && b.loaders.includes("meta_pixel"))
    result.regressions.push("The fbevents.js loader reference was removed. Other Meta Pixel references remain visible.");
  const oldIds = new Set(a.metaPixelIds), newIds = new Set(b.metaPixelIds);
  if (oldIds.size && (oldIds.size !== newIds.size || [...oldIds].some(id => !newIds.has(id)))) {
    result.regressions.push("Meta Pixel IDs changed from " + sorted(oldIds).join(", ") + " to " + (sorted(newIds).join(", ") || "none observed") + ".");
  }
  for (const [label, key] of [["GA4", "ga4Ids"], ["GTM", "gtmIds"]]) {
    const remaining = new Set(b[key]);
    for (const id of a[key]) if (!remaining.has(id)) result.regressions.push(label + " ID removed: " + id + ".");
  }
  const oldCount = a.fbeventsLoaderCount + Number(a.hasShopifyFbChannel);
  const newCount = b.fbeventsLoaderCount + Number(b.hasShopifyFbChannel);
  if (newCount >= 2 && newCount > oldCount) {
    result.regressions.push("Additional Meta Pixel loader references (" + oldCount + " → " + newCount + "). Inspect fbevents.js and Shopify Facebook pixel configuration.");
  }
  result.status = result.regressions.length ? "regression" : (result.added.length || result.removed.length ? "changed" : "unchanged");
  return result;
}

export function compareFixtures(beforeText, afterText, options = {}) {
  let before;
  if (options.requireMatched) {
    before = extractHtmlObservations(beforeText, { ...options.beforeMeta, requireMatched: true });
  } else if (typeof beforeText === "string" && /^[\s\uFEFF]*[\[{]/.test(beforeText) && !/^[\s\uFEFF]*\{[%{]/.test(beforeText)) {
    if (beforeText.length <= MAX_HTML_BYTES && htmlBytes(beforeText) <= MAX_HTML_BYTES) {
      try {
        const parsed = JSON.parse(beforeText.replace(/^\uFEFF/, ""));
        before = isRecord(parsed) ? parsed.report || parsed : null;
      } catch { /* The schema check below reports an unreadable baseline. */ }
    }
  } else before = extractHtmlObservations(beforeText, options.beforeMeta);
  const after = extractHtmlObservations(afterText, { ...options.afterMeta, requireMatched: Boolean(options.requireMatched) });
  return diffHtmlObservations(before, after, options);
}

// Full local reports contain capture data even when escaped for Markdown.
function markdown(value) {
  return String(value ?? "").replace(/[\r\n\x00-\x1f]/g, " ").replace(/&/g, "&amp;")
    .replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/[\\`*\[\]|]/g, "\\$&");
}
const bullets = (items, fallback) => items.length ? items.map(x => "- " + markdown(x)).join("\n") : fallback;
function provenance(capture) {
  const conditions = capture.conditions || {};
  const time = capture.capturedAt ? "captured " + capture.capturedAt : "capture time unrecorded";
  const inspected = capture.inspectedAt ? " · inspected " + capture.inspectedAt : "";
  const context = ["page", "region", "consent"].filter(key => conditions[key]).map(key => key + " " + conditions[key]);
  return [capture.source === "browser" ? "Browser HTML" : "HTML", time + inspected, ...context].map(markdown).join(" · ");
}

export function formatDeveloperTicketMd(report) {
  const facts = listObservationFacts(report);
  return ["# CapiGuard developer ticket", "", "Status: " + markdown(report.status),
    "Private report. Keep capture details and identifiers in the authorized workspace.",
    "Source: " + provenance(report), "Schema: " + SCHEMA_VERSION + " · Rules: " + RULE_VERSION,
    "", "## Observed in the capture", "", report.status === "inconclusive" ? markdown(report.reason) : bullets(facts, "Recognizable storefront markup. No supported tracking reference was visible."),
    "", "## What still needs verification", "", bullets(report.notObservableFromHtml, ""),
    "", "## Inspection steps", "", bullets(report.verificationSteps, ""), "", "## Retest", "", RETEST, ""].join("\n");
}

// Job summaries can be seen by everyone with access to the run. Never render
// capture text, including reasons, identifiers embedded in facts, or paths.
export function formatJobSummaryMd(diff) {
  const known = ["regression", "changed", "unchanged"].includes(diff.status);
  const complete = [diff.regressions, diff.added, diff.removed, diff.unchanged].every(Array.isArray);
  const status = known && complete ? diff.status : "inconclusive";
  const result = status === "inconclusive"
    ? ["No conclusion. Review the evidence privately and recapture the pair."]
    : ["- Regressions to inspect: " + diff.regressions.length,
       "- Added: " + diff.added.length, "- Removed: " + diff.removed.length,
       "- Unchanged: " + diff.unchanged.length];
  return ["# CapiGuard theme diff", "", "Status: " + status, "Rules: " + RULE_VERSION,
    "", ...result, "", "This check covers HTML references only. Verify runtime behavior separately.",
    "", "Retest: " + (diff.retest === MATCHED_RETEST ? MATCHED_RETEST : RETEST), ""].join("\n");
}
export function formatDiffTicketMd(diff) {
  return ["# CapiGuard theme diff", "", "Status: " + markdown(diff.status),
    "Private report. Keep capture details and identifiers in the authorized workspace.",
    "Rules: " + RULE_VERSION + " · Schema: " + SCHEMA_VERSION,
    "", "Before: " + provenance(diff.before), "After: " + provenance(diff.after),
    "", markdown(diff.scope), ...(diff.reason ? ["", markdown(diff.reason)] : []),
    "", "## Regressions to inspect", "", bullets(diff.regressions, diff.status === "inconclusive" ? "No conclusion. Resolve the evidence gap first." : "None identified."),
    "", "## Added", "", bullets(diff.added, "None observed."),
    "", "## Removed", "", bullets(diff.removed, "None observed."),
    "", "## Unchanged", "", bullets(diff.unchanged, "None observed."),
    "", "## What still needs verification", "", bullets(diff.notObservableFromHtml, ""),
    "", "## Inspection steps", "", bullets(diff.verificationSteps, ""), "", "## Retest", "", diff.retest, ""].join("\n");
}
