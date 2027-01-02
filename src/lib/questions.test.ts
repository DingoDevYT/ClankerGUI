import assert from "node:assert/strict";
import { test } from "node:test";
import { answersIn, answerText, questionsIn } from "./questions.ts";

const boat = { question: "Which boat?", header: "Boat", options: [{ label: "Red", description: "Fast" }, { label: "Blue", description: "Calm" }], multiSelect: true };

test("only questions that can be shown are", () => {
  assert.deepEqual(questionsIn({ questions: [boat] }), [boat]);
  const bare = { question: " Why? ", header: "", options: [], multiSelect: false };
  assert.deepEqual(questionsIn({ questions: [{ question: " Why? ", options: [null, { label: "" }, "x"] }, { question: "" }, null, 5] }), [bare]);
  for (const input of [null, {}, { questions: "x" }]) assert.deepEqual(questionsIn(input), []);
});

test("an answer holds what was chosen, in order, and what was written", () => {
  assert.equal(answerText(boat, { labels: ["Blue", "Red"], own: " but small " }), "Red, Blue, but small");
  assert.equal(answerText(boat, { labels: [], own: "Green" }), "Green");
  assert.equal(answerText(boat, { labels: [], own: "  " }), "");
});

test("answers show beside their question, and those left open do not", () => {
  const input = { questions: [boat, { ...boat, question: "And then?" }, { ...boat, question: "Skipped?" }], answers: { "Which boat?": "Red", "And then?": ["Red", "Blue"] } };
  assert.deepEqual(answersIn(input), [{ question: "Which boat?", answer: "Red" }, { question: "And then?", answer: "Red, Blue" }]);
  assert.deepEqual(answersIn({ questions: [boat] }), []);
});
