import assert from "node:assert/strict";
import { test } from "node:test";
import { newRotation, publicRotation, scheduledRotation, startingRounds, updateRotation } from "../docs/rotation.js";

const people = ["a", "b", "c", "d"];
const resident = id => ({ id, admin: false });
const admin = { id: "a", admin: true };
const act = (rotation, type, actor, extra) => updateRotation(rotation, {
  type, duty: "trash", revision: rotation.revision, ...extra
}, actor, people);

test("the first four slots are shown by default and the next eight stay in the schedule", () => {
  const initial = newRotation(people);
  const fifth = { ...initial, slots: initial.slots.map(slot => ({ ...slot, round: slot.round + 4 })) };
  const first = act(fifth, "complete", admin);
  assert.equal(first.event.assigned, "a");
  assert.equal(first.event.round, 5);
  assert.deepEqual(first.event.notification, { to: "b", round: 5, status: "pending" });
  const view = publicRotation(first.rotation, "a", false);
  assert.deepEqual(view.turns, [{ id: "b", round: 5 }, { id: "c", round: 5 },
    { id: "d", round: 5 }, { id: "a", round: 6 }]);
  assert.equal(view.later.length, 8);

  const early = act(first.rotation, "complete", admin);
  assert.equal(early.event.early, true);
  assert.equal(early.event.round, 6);
  assert.equal(early.event.notification.to, "b");
  assert.equal(early.event.notification.round, 5);
  const upcoming = publicRotation(early.rotation, "a", false);
  assert.deepEqual(upcoming.turns, [{ id: "b", round: 5 }, { id: "c", round: 5 },
    { id: "d", round: 5 }, { id: "b", round: 6 }]);
  assert.deepEqual(upcoming.later.find(slot => slot.id === "a"), { id: "a", round: 7 });
  assert.equal(early.rotation.slots.length, 12);
});

test("repeated early completion affects only the actor and keeps twelve slots", () => {
  let rotation = newRotation(people);
  for (let round = 1; round <= 10; round += 1) {
    const result = act(rotation, "complete", resident("b"));
    assert.equal(result.event.round, round);
    assert.equal(result.event.notification.to, "a");
    assert.equal(result.event.notification.round, 1);
    rotation = result.rotation;
  }
  assert.deepEqual(startingRounds(rotation.slots), { a: 1, c: 1, d: 1, b: 11 });
  assert.equal(rotation.slots.length, 12);
  assert.deepEqual(rotation.slots.filter(slot => slot.id === "b").map(slot => slot.round), [11, 12, 13]);
});

test("same-round swaps work within the expanded slots without changing current rounds", () => {
  const initial = newRotation(people);
  const swapped = act(initial, "swap", resident("c"), { first: 8, second: 11, agreed: true }).rotation;
  assert.deepEqual(swapped.slots.slice(0, 4), initial.slots.slice(0, 4));
  assert.deepEqual(swapped.slots[8], { id: "d", round: 3 });
  assert.deepEqual(swapped.slots[11], { id: "a", round: 3 });
  assert.deepEqual(startingRounds(swapped.slots), startingRounds(initial.slots));
  assert.throws(() => act(initial, "swap", admin, { first: 0, second: 7, agreed: true }), { status: 400 });
  assert.throws(() => act(initial, "swap", admin, { first: 0, second: 1 }), { status: 400 });
  assert.throws(() => act(swapped, "complete", admin, { revision: 0 }), { status: 409 });
});

test("an administrator can reorder twelve slots and edit each person's rounds", () => {
  const initial = newRotation(people);
  const changes = { positions: [9, 11, 0, 2, 3, 4, 5, 6, 7, 8, 1, 10], rounds: { a: 6, b: 5, c: 7, d: 4 } };
  assert.throws(() => act(initial, "edit", resident("b"), changes), { status: 403 });
  assert.throws(() => act(initial, "edit", admin, { ...changes, positions: [0, 0] }), { status: 400 });
  assert.throws(() => act(initial, "edit", admin, { ...changes, rounds: { ...changes.rounds, c: -1 } }), { status: 400 });
  const edited = act(initial, "edit", admin, changes).rotation;
  assert.deepEqual(edited.slots.slice(0, 4), [{ id: "b", round: 5 }, { id: "d", round: 4 },
    { id: "a", round: 6 }, { id: "c", round: 7 }]);
  assert.deepEqual(edited.slots.filter(slot => slot.id === "b").map(slot => slot.round), [5, 6, 7]);
});

test("only an administrator can rebuild an irregular schedule by round and default order", () => {
  const order = ["d", "c", "b", "a"];
  const source = {
    revision: 4, order, slots: [
      { id: "a", round: 10 }, { id: "b", round: 6 }, { id: "a", round: 8 }, { id: "b", round: 6 },
      { id: "a", round: 9 }, { id: "a", round: 11 }, { id: "removed", round: 2 }, { id: "d", round: 5 },
      { id: "d", round: 7 }
    ]
  };
  assert.throws(() => act(source, "reorder", resident("b")), { status: 403 });
  assert.throws(() => act(source, "reorder", admin, { revision: 3 }), { status: 409 });
  const preview = publicRotation(source, "a", true);
  assert.equal(preview.needsRepair, true);
  const { rotation, event } = act(source, "reorder", admin);
  assert.deepEqual(rotation.slots, [
    { id: "d", round: 5 }, { id: "c", round: 5 },
    { id: "c", round: 6 }, { id: "b", round: 6 },
    { id: "d", round: 7 }, { id: "c", round: 7 }, { id: "b", round: 7 },
    { id: "d", round: 8 }, { id: "b", round: 8 }, { id: "a", round: 8 },
    { id: "a", round: 9 }, { id: "a", round: 10 }
  ]);
  assert.deepEqual(rotation.slots, [...preview.turns, ...preview.later]);
  assert.equal(publicRotation(rotation, "a", true).needsRepair, undefined);
  assert.equal(rotation.revision, 5);
  assert.deepEqual(event, { duty: "trash", type: "edit", reordered: true, actor: "a", round: 5 });
  assert.deepEqual(act(rotation, "reorder", admin).rotation.slots, rotation.slots);
  assert.deepEqual(act({ revision: 0, order, slots: [] }, "reorder", admin).rotation.slots,
    newRotation(order).slots);
});

test("legacy rounds, skipped turns and completed future rounds migrate to ordered slots", () => {
  const source = { round: 5, revision: 26, order: people, queue: ["b", "c", "d"],
    credits: { a: 1 }, futureCompleted: { b: [6] } };
  const migrated = scheduledRotation(source);
  assert.equal(migrated.slots.length, 12);
  assert.deepEqual(migrated.slots.slice(0, 3), [
    { id: "b", round: 5 }, { id: "c", round: 5 }, { id: "d", round: 5 }
  ]);
  assert.equal(startingRounds(migrated.slots).a, 7);
  assert.deepEqual(migrated.slots.filter(slot => slot.id === "b").map(slot => slot.round), [5, 7, 8]);
  assert.deepEqual(act(migrated, "complete", resident("b")).rotation.slots.filter(slot => slot.id === "b")
    .map(slot => slot.round), [7, 8, 9]);
  assert.equal(migrated.revision, 26);
});
