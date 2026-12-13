// Static inspection only. Keep ordered, bounded, allowlisted statements.
// An unresolved expression must never turn into a claim of equal consent values.
const keys = new Set(["ad_storage", "analytics_storage", "ad_user_data", "ad_personalization",
  "personalization_storage", "functionality_storage", "security_storage"]);
const allowed = value => value === "denied" || value === "granted";
const maxCalls = 32;
const unknown = Symbol("unsupported literal");

function* tokens(text) {
  const part = /\s+|\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?(?:\*\/|$)|[a-zA-Z0-9_$]+|./gsy;
  let m;
  while ((m = part.exec(text))) {
    const s = m[0];
    if (/^\s|^\/\//.test(s)) continue;
    if (s.startsWith("/*")) {
      if (!s.endsWith("*/")) throw unknown;
      continue;
    }
    // A regex or interpolated string needs a real JS parser. Avoid reading its contents as a call.
    if (s === "/") throw unknown;
    if (s === "'" || s === '"' || s === "`") {
      let i = part.lastIndex;
      while (i < text.length && text[i] !== s) {
        if (s === "`" && text.startsWith("${", i)) throw unknown;
        if (text[i] === "\\") i++;
        i++;
      }
      if (i >= text.length) throw unknown;
      yield text.slice(m.index, i + 1);
      part.lastIndex = i + 1;
    } else yield s;
  }
}

function literal(s) {
  if (!s || (s[0] !== "'" && s[0] !== '"')) throw unknown;
  return s.slice(1, -1);
}

export function readConsent(text, calls) {
  if (!/\bgtag\b/.test(text) || !/\bconsent\b/.test(text)) return true;
  const stream = tokens(text);
  let pending;
  function take() {
    if (pending === undefined) return stream.next().value;
    const value = pending;
    pending = undefined;
    return value;
  }
  const need = expected => { if (take() !== expected) throw unknown; };
  try {
    let token;
    while ((token = take()) !== undefined) {
      if (token !== "gtag") continue;
      const next = take();
      if (next === "?" || next === "[") throw unknown;
      if (next !== "(") {
        pending = next;
        continue;
      }
      const arg = take();
      if (arg === "`consent`") throw unknown;
      if (arg !== "'consent'" && arg !== '"consent"') {
        pending = arg;
        continue;
      }
      need(",");
      const action = literal(take());
      if (!["default", "update"].includes(action) || calls.length >= maxCalls) throw unknown;
      need(",");
      need("{");
      const values = {};
      let key = take();
      while (key !== "}") {
        if (key?.startsWith("'") || key?.startsWith('"')) key = literal(key);
        if ((!keys.has(key) && key !== "wait_for_update") || Object.hasOwn(values, key)) throw unknown;
        need(":");
        const raw = take();
        if (key === "wait_for_update") {
          if (!/^[1-9]\d{0,8}$/.test(raw)) throw unknown;
          values[key] = Number(raw);
        } else {
          const value = literal(raw);
          if (!allowed(value)) throw unknown;
          values[key] = value;
        }
        const delimiter = take();
        if (delimiter === "}") break;
        if (delimiter !== ",") throw unknown;
        key = take();
      }
      if (!Object.keys(values).some(key => keys.has(key))) throw unknown;
      const end = take();
      if (end === ",") need(")");
      else if (end !== ")") throw unknown;
      calls.push({ action, values });
    }
  } catch (error) {
    if (error === unknown) return false;
    throw error;
  }
  return true;
}

export function validCalls(calls) {
  return Array.isArray(calls) && calls.length <= maxCalls && calls.every(call => {
    if (!call || !["default", "update"].includes(call.action) ||
        Object.keys(call).length !== 2 || !call.values || typeof call.values !== "object") return false;
    return Object.keys(call.values).some(key => keys.has(key)) &&
      Object.entries(call.values).every(([key, value]) => key === "wait_for_update"
        ? Number.isInteger(value) && value > 0 && value <= 999999999
        : keys.has(key) && allowed(value));
  });
}

export function consentFacts(calls) {
  return calls.map(({ action, values }, i) => "Inline consent " + (i + 1) + " " + action + " · " +
    Object.keys(values).sort().map(key => key + "=" + values[key]).join(", "));
}
