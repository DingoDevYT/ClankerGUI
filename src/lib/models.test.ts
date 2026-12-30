import assert from "node:assert/strict";
import { test } from "node:test";
import { findModel, modelName } from "./models.ts";
import type { Model } from "./types.ts";

const model = (id: string, full: string, name: string): Model => ({ id, full, name, description: "", efforts: [], older: false });
const models = [model("default", "claude-opus-5-5", "Default (recommended)"), model("opus", "claude-opus-5-6", "Opus 5.6"), model("claude-opus-5-5", "claude-opus-5-5", "Opus 5.5")];

test("a model is found by its short and its full name", () => {
  assert.equal(findModel(models, "opus")?.name, "Opus 5.6");
  assert.equal(findModel(models, "claude-opus-5-6")?.id, "opus");
  // The default can be any model, so a chat that names one has not chosen the default.
  assert.equal(findModel(models, "claude-opus-5-5")?.id, "claude-opus-5-5");
  assert.equal(findModel([models[0]], "claude-opus-5-5"), undefined);
});

test("every model has a name to show, listed or not", () => {
  assert.deepEqual(["default", "opus"].map((id) => modelName(models, id)), ["Default", "Opus 5.6"]);
  const names = ["default", "claude-opus-5-5[1m]", "claude-fable-5", "claude-haiku-4-5-20251001", "claude-sonnet-5-20270101", "other"].map((id) => modelName(undefined, id));
  assert.deepEqual(names, ["Default", "Opus 5.5", "Fable 5", "Haiku 4.5", "Sonnet 5", "other"]);
});
