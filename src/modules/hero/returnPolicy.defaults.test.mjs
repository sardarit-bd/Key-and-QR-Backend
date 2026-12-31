import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_RETURN_POLICY,
  normalizeReturnPolicy,
} from "./returnPolicy.defaults.js";

test("DEFAULT_RETURN_POLICY preserves verbatim client text and key clauses", () => {
  assert.equal(DEFAULT_RETURN_POLICY.title, "Return & Refund Policy");
  assert.match(DEFAULT_RETURN_POLICY.intro, /30 days of delivery/);
  assert.match(DEFAULT_RETURN_POLICY.intro, /MyInspireTag/);
  assert.equal(DEFAULT_RETURN_POLICY.sections.length, 4);

  const allText = DEFAULT_RETURN_POLICY.sections
    .flatMap((s) => [s.heading, ...s.paragraphs])
    .join("\n");

  assert.match(allText, /additional \$5 personalization fee is non-refundable/);
  assert.match(allText, /miftvtheo@gmail\.com/);
  assert.match(allText, /5–10 business days/);
  assert.match(allText, /returned tag will be deactivated/);
});

test("normalizeReturnPolicy falls back cleanly on missing input and trims valid updates", () => {
  const fallback = normalizeReturnPolicy(null);
  assert.equal(fallback.title, DEFAULT_RETURN_POLICY.title);
  assert.equal(fallback.sections.length, 4);

  const updated = normalizeReturnPolicy({
    title: "  Updated Policy  ",
    intro: "  Intro text  ",
    sections: [{ heading: "  Eligibility  ", paragraphs: ["  Rule 1  ", ""] }],
  });
  assert.equal(updated.title, "Updated Policy");
  assert.equal(updated.intro, "Intro text");
  assert.deepEqual(updated.sections, [
    { heading: "Eligibility", paragraphs: ["Rule 1"] },
  ]);
});
