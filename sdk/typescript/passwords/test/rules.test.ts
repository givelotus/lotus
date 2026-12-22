import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_PASSWORD_RULES,
  getDefaultSiteRules,
  normalizeOrigin,
  parseApplePasswordRules,
} from "../src/index.ts";

test("normalizeOrigin canonicalizes URLs, hostnames, ports, and trailing dots", () => {
  assert.equal(normalizeOrigin("https://GitHub.COM/login?next=/"), "github.com");
  assert.equal(normalizeOrigin("http://Sub.Example.org:8443/a/b"), "sub.example.org");
  assert.equal(normalizeOrigin("  Example.COM. "), "example.com");
  assert.equal(normalizeOrigin("chase.com/web/auth"), "chase.com");
  assert.throws(() => normalizeOrigin("   "), /non-empty/);
});

test("parseApplePasswordRules parses standard Apple password-rules.json syntax", () => {
  const rules = parseApplePasswordRules(
    "minlength: 8; maxlength: 20; required: upper; required: lower; required: digit; required: [-_!@#$%,;]; allowed: upper, lower, digit, [-_!@#$%,;]; max-consecutive: 2;"
  );
  assert.equal(rules.mode, "characters");
  assert.equal(rules.minLength, 8);
  assert.equal(rules.maxLength, 20);
  assert.equal(rules.maxConsecutive, 2);
  assert.deepEqual(rules.required, ["upper", "lower", "digit", "[-_!@#$%,;]"]);
  assert.deepEqual(rules.allowed, ["upper", "lower", "digit", "[-_!@#$%,;]"]);
});

test("parseApplePasswordRules supports comma-separated union in required and rejects invalid ranges", () => {
  const rules = parseApplePasswordRules("minlength: 10; required: upper, digit;");
  assert.equal(rules.minLength, 10);
  assert.equal(rules.required?.length, 1);
  assert.ok(rules.required?.[0]?.includes("A"));
  assert.ok(rules.required?.[0]?.includes("9"));

  assert.throws(() => parseApplePasswordRules("minlength: 20; maxlength: 10;"), /minlength/);
  assert.throws(() => parseApplePasswordRules("minlength: 0;"), />= 1/);
  assert.throws(() => parseApplePasswordRules(""), /non-empty/);
});

test("getDefaultSiteRules matches curated sites and subdomains and falls back to strong 20-char default", () => {
  const chase = getDefaultSiteRules("https://secure.chase.com/web/auth");
  assert.equal(chase.minLength, 8);
  assert.equal(chase.maxLength, 32);

  const psn = getDefaultSiteRules("my.playstation.com");
  assert.equal(psn.maxConsecutive, 2);
  assert.equal(psn.maxLength, 30);

  const unknown = getDefaultSiteRules("unknown-site.example");
  assert.deepEqual(unknown, DEFAULT_PASSWORD_RULES);
  assert.equal(unknown.length, 20);
  assert.deepEqual(unknown.required, ["upper", "lower", "digit", "special"]);
});
