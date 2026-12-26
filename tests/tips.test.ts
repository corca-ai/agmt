import test from "node:test";
import assert from "node:assert/strict";
import { textAndKey } from "../ui/tips.ts";

test("a tip draws the key of a control as a key, and nothing else in brackets", () => {
  assert.deepEqual(textAndKey("Show the whole city (F)"), {
    text: "Show the whole city",
    key: "F",
  });
  assert.equal(textAndKey("Pause (Space)").key, "Space");
  assert.equal(textAndKey("Earlier commit (,)").key, ",");
  // The subject of a merged pull request.
  const subject = "Fix the layout (#123)";
  assert.deepEqual(textAndKey(subject), { text: subject, key: undefined });
});
