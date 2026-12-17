import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { evaluateMobileAudit, formatMobileAuditSuccess } from "./audit-mobile-dependencies.mjs";

const cleanAudit = JSON.parse(fs.readFileSync(new URL("./fixtures-npm-audit-clean.json", import.meta.url), "utf8"));
const previousExpoAudit = JSON.parse(fs.readFileSync(new URL("./fixtures-npm-audit-sdk58.json", import.meta.url), "utf8"));
const lock = JSON.parse(fs.readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
const allowlist = JSON.parse(fs.readFileSync(new URL("../security-audit-allowlist.json", import.meta.url), "utf8"));

function evaluate(audit = cleanAudit, policy = allowlist, now = new Date("2026-11-05T00:00:00Z")) {
  return evaluateMobileAudit({ audit: structuredClone(audit), lock, allowlist: policy, now });
}

test("a clean audit with no exceptions needs no review date", () => {
  const result = evaluate(cleanAudit, allowlist, new Date("2026-12-17T00:00:00Z"));
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.deepEqual(result.advisoryIds, []);
  assert.deepEqual(result.vulnerablePackages, []);
  assert.deepEqual(formatMobileAuditSuccess(result), [
    "Mobile dependency audit passed: npm audit found no vulnerabilities.",
  ]);
});

test("reports approved moderate findings if the temporary exception is ever needed again", () => {
  assert.deepEqual(formatMobileAuditSuccess({
    advisoryIds: ["GHSA-AAAA-BBBB-CCCC"],
    vulnerablePackages: ["reviewed-tool"],
  }, "2026-12-05"), [
    "Mobile audit passed with reviewed moderate advisories only: GHSA-AAAA-BBBB-CCCC.",
    "Review by 2026-12-05; vulnerable toolchain packages: reviewed-tool.",
  ]);
});

test("fails closed when the previously vulnerable Expo dependency graph returns", () => {
  const result = evaluate(previousExpoAudit);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((message) => message.includes("Unlisted vulnerable package")));
});

test("fails closed on a new unapproved advisory", () => {
  const audit = structuredClone(cleanAudit);
  audit.vulnerabilities["new-transitive-package"] = {
    name: "new-transitive-package",
    severity: "moderate",
    isDirect: false,
    via: [{ url: "https://github.com/advisories/GHSA-AAAA-BBBB-CCCC" }],
    effects: [],
    range: "<1.2.3",
    nodes: ["node_modules/new-transitive-package"],
  };
  audit.metadata.vulnerabilities.moderate = 1;
  audit.metadata.vulnerabilities.total = 1;

  const result = evaluate(audit);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((message) => message.includes("Unlisted vulnerable package: new-transitive-package")));
});

test("fails closed on high severity findings", () => {
  const audit = structuredClone(cleanAudit);
  audit.vulnerabilities["critical-package"] = {
    name: "critical-package",
    severity: "high",
    isDirect: false,
    via: [{ url: "https://github.com/advisories/GHSA-AAAA-BBBB-CCCC" }],
    effects: [],
    range: "<1.2.3",
    nodes: ["node_modules/critical-package"],
  };
  audit.metadata.vulnerabilities.high = 1;
  audit.metadata.vulnerabilities.total = 1;

  const result = evaluate(audit);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((message) => message.includes("only the exact moderate allowlist is permitted")));
});

test("a moderate exception requires a review date and expires after it", () => {
  const audit = structuredClone(cleanAudit);
  const packageName = "css-what";
  const node = "node_modules/css-what";
  const advisory = "GHSA-AAAA-BBBB-CCCC";
  audit.vulnerabilities[packageName] = {
    severity: "moderate",
    via: [{ url: "https://github.com/advisories/" + advisory }],
    nodes: [node],
  };
  audit.metadata.vulnerabilities.moderate = 1;
  audit.metadata.vulnerabilities.total = 1;
  const policy = {
    reviewBy: "2026-12-05",
    packages: { [packageName]: { nodes: [node], versions: [lock.packages[node].version] } },
    acceptedAdvisories: { [advisory]: { severity: "moderate", packages: [packageName] } },
  };
  const reviewDay = new Date("2026-12-05T00:00:00Z");
  assert.equal(evaluate(audit, policy, reviewDay).ok, true);
  const expired = evaluate(audit, policy, new Date("2026-12-06T00:00:00Z"));
  assert.equal(expired.ok, false);
  assert.ok(expired.errors.some((message) => message.includes("allowlist expired")));
  const undated = evaluate(audit, { ...policy, reviewBy: undefined }, reviewDay);
  assert.equal(undated.ok, false);
  assert.ok(undated.errors.some((message) => message.includes("reviewBy date is missing")));
});

test("fails closed on malformed npm audit output", () => {
  const result = evaluate({ metadata: {} });
  assert.equal(result.ok, false);
  assert.match(result.errors[0], /incomplete report/);
});
