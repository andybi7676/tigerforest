import { newRotation, publicRotation, updateRotation } from "./rotation.js";
const actor = { id: "b", admin: true };
const residents = { a: "阿柏", b: "小岑", c: "米米", d: "阿哲" };
const key = "tigerforest-demo-v1";
let data;
try {
  data = JSON.parse(localStorage.getItem(key));
} catch (error) {
  // The demo also works with storage blocked.
}
data ??= {
  rotations: {
    trash: newRotation(["a", "b", "c", "d"]),
    cleaning: newRotation(["b", "d", "c", "a"])
  },
  events: []
};

export async function demoRequest({ command, cursor } = {}) {
  if (command && !data.events.some(event => event._id === command.id)) {
    const { rotation, event } = updateRotation(
      data.rotations[command.duty], command, actor, Object.keys(residents)
    );
    if (event.notification) event.notification.status = "demo";
    data.rotations[command.duty] = rotation;
    data.events.unshift({ ...event, _id: command.id, at: new Date().toISOString() });
    try {
      localStorage.setItem(key, JSON.stringify(data));
    } catch (error) {
      // Keep the current tab usable when storage is unavailable.
    }
  }
  const offset = Number(cursor || 0);
  return {
    person: actor, residents,
    rotations: Object.fromEntries(Object.entries(data.rotations).map(([duty, rotation]) => [
      duty, publicRotation(rotation, actor.id, actor.admin)
    ])),
    events: data.events.slice(offset, offset + 20),
    cursor: offset + 20 < data.events.length ? String(offset + 20) : null
  };
}
