import assert from "node:assert/strict";
import { test } from "node:test";
import { newRotation, publicRotation, updateRotation } from "../docs/rotation.js";

const people = ["a", "b", "c", "d"];
const resident = id => ({ id, admin: false });
const admin = { id: "b", admin: true };
const act = (rotation, type, actor, extra) => updateRotation(rotation, {
  type, duty: "trash", revision: rotation.revision, ...extra
}, actor, people);

test("self completion advances without earning credit; stale revision is rejected", () => {
  const initial = newRotation(people);
  const { rotation, event } = act(initial, "complete", resident("a"));
  assert.deepEqual(rotation.queue, ["b", "c", "d"]);
  assert.equal(event.assigned, "a");
  assert.equal(event.notification.to, "b");
  assert.equal(event.substituted, false);
  assert.deepEqual(rotation.credits, {});
  assert.equal(initial.queue[0], "a");
  assert.throws(() => act(rotation, "complete", resident("a"), { revision: initial.revision }), { status: 409 });
});

test("ten consecutive substitutions earn and consume exactly ten credits", () => {
  let rotation = newRotation(people);
  const separateCleaning = newRotation([...people].reverse());
  let used = 0;
  for (let index = 0; index < 10; index += 1) {
    const result = act(rotation, "complete", resident("b"));
    assert.equal(result.event.substituted, true);
    assert.notEqual(result.event.notification.to, "b");
    used += result.event.skipped.filter(skip => skip.resident === "b").length;
    rotation = result.rotation;
  }
  assert.equal(rotation.credits.b + used, 10);
  while (rotation.queue[0] !== "b") {
    const result = act(rotation, "complete", resident(rotation.queue[0]));
    used += result.event.skipped.filter(skip => skip.resident === "b").length;
    rotation = result.rotation;
  }
  assert.equal(used, 10);
  assert.equal(rotation.credits.b, 0);
  assert.deepEqual(separateCleaning, newRotation(["d", "c", "b", "a"]));
});

test("current-round swaps preserve the default and the admin order starts next round", () => {
  const first = newRotation(people);
  const { rotation: swapped } = act(first, "swap", resident("c"), { first: "a", second: "d", agreed: true });
  assert.deepEqual(swapped.queue, ["d", "b", "c", "a"]);
  assert.deepEqual(swapped.order, people);
  assert.throws(() => act(swapped, "order", resident("a"), { order: ["c", "a", "b", "d"] }), { status: 403 });
  assert.throws(() => act(swapped, "swap", resident("a"), { first: "a", second: "c" }), { status: 400 });
  const { rotation: changed } = act(swapped, "order", admin, { order: ["c", "a", "b", "d"] });
  assert.deepEqual(changed.queue, swapped.queue);
  let rotation = changed;
  for (const id of changed.queue) {
    ({ rotation } = act(rotation, "complete", resident(id)));
  }
  assert.equal(rotation.round, 2);
  assert.deepEqual(rotation.queue, ["c", "a", "b", "d"]);
});

test("the displayed next person accounts for carry-over credits at the end of a round", () => {
  const existing = { ...newRotation(people), queue: ["d"], credits: { a: 1, b: 2 } };
  const view = publicRotation(existing, "b", false);
  assert.equal(view.next, "c");
  assert.equal(view.credits, 2);
  assert.equal(Object.hasOwn(view, "order"), false);
  const result = act(existing, "complete", resident("d"));
  assert.equal(result.event.notification.to, view.next);
  assert.equal(result.event.notification.round, 2);
  assert.deepEqual(result.rotation.credits, { a: 0, b: 1 });
});

test("an entire round covered by credits is skipped until a real turn is reached", () => {
  const existing = { ...newRotation(people), queue: ["d"], credits: { a: 1, b: 2, c: 1, d: 1 } };
  const result = act(existing, "complete", resident("d"));
  assert.equal(result.rotation.round, 3);
  assert.equal(result.rotation.queue[0], "a");
  assert.equal(result.event.skipped.length, 4);
});
