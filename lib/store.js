import { MongoClient } from "mongodb";
import {
  AppError, duties, newRotation, publicRotation, scheduledRotation, scheduledSlots, updateRotation
} from "../docs/rotation.js";

let connection;
const activityProjection = { "notification.lease": 0, "notification.attempts": 0, "voided.request": 0 };
const dutyIds = Object.keys(duties);

export async function collections() {
  if (!connection) {
    const client = new MongoClient(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 5500, socketTimeoutMS: 6000, maxPoolSize: 5
    });
    connection = client.connect().catch(error => {
      connection = undefined;
      throw error;
    });
  }
  const client = await connection;
  const db = client.db(process.env.MONGODB_DB || "tigerforest");
  return { client, rotations: db.collection("rotations"), log: db.collection("log") };
}

export async function prepareRotations({ rotations, log }, residents) {
  const existing = await rotations.find({ _id: { $in: dutyIds } }).toArray();
  const ids = residents.map(person => person.id);
  if (existing.some(rotation => rotation.order.length !== ids.length
      || !rotation.order.every(id => ids.includes(id)))) {
    throw new AppError(503, "室友名單已變更，請管理員先更新輪值資料。");
  }
  await Promise.all([
    ...dutyIds.filter(duty => !existing.some(rotation => rotation._id === duty)).map(duty =>
      rotations.updateOne({ _id: duty }, { $setOnInsert: newRotation(ids) }, { upsert: true })
        .catch(error => { if (error.code !== 11000) throw error; })
    ),
    ...existing.filter(rotation => !rotation.slots).map(rotation =>
      rotations.replaceOne({ _id: rotation._id, revision: rotation.revision, slots: { $exists: false } },
        scheduledRotation(rotation))
    ),
    ...(existing.length < dutyIds.length
      ? [log.createIndexes([{ key: { at: -1, _id: -1 } }, { key: { "notification.status": 1, at: 1 } }])]
      : [])
  ]);
}

export async function getDashboard({ rotations, log }, residents, actor, before) {
  const older = before ? {
    $or: [{ at: { $lt: before.at } }, { at: before.at, _id: { $lt: before.id } }]
  } : {};
  const [rows, activity] = await Promise.all([
    before ? [] : rotations.find({ _id: { $in: dutyIds } }).toArray(),
    log.find(older, { projection: activityProjection }).sort({ at: -1, _id: -1 }).limit(21).toArray()
  ]);
  const events = activity.slice(0, 20);
  const last = events.at(-1);
  return {
    events,
    cursor: activity.length > 20 ? `${last.at.getTime()}.${last._id}` : null,
    ...(!before && {
      person: { id: actor.id, admin: actor.admin },
      residents: Object.fromEntries(residents.map(({ id, name }) => [id, name])),
      rotations: Object.fromEntries(rows.map(row => [row._id, publicRotation(row, actor.id, actor.admin)]))
    })
  };
}

async function clearHistory({ rotations, log }, session, command, actor, id) {
  if (!actor.admin) throw new AppError(403, "只有管理員可以清空紀錄。");
  const rows = await rotations.find({ _id: { $in: dutyIds } }, { session }).toArray();
  if (rows.length !== dutyIds.length) throw new AppError(503, "輪值尚未就緒，請重新整理。");
  if (rows.every(row => row.lastClear === id)) return { _id: id };
  if (rows.some(row => row.revision !== command.revisions[row._id])) {
    throw new AppError(409, "班表剛有變更，請確認最新班表後再清空紀錄。");
  }
  // Version both rotations so a concurrent operation must commit before or after the clear.
  for (const row of rows) {
    await rotations.replaceOne({ _id: row._id }, {
      ...scheduledRotation(row), revision: row.revision + 1, lastClear: id
    }, { session });
  }
  await log.deleteMany({}, { session });
  return { _id: id };
}

export async function perform({ client, rotations, log }, command, actor, residents) {
  const id = `${actor.id}:${command.id}`;
  const residentIds = residents.map(person => person.id);
  return client.withSession(session => session.withTransaction(async () => {
    if (command.type === "clear") return clearHistory({ rotations, log }, session, command, actor, id);
    const previous = await log.findOne({ _id: id }, { session });
    if (previous) return previous;
    const source = await rotations.findOne({ _id: command.duty }, { session });
    if (!source) throw new AppError(503, "輪值尚未就緒，請重新整理。");
    const { rotation, event } = updateRotation(source, command, actor, residentIds);
    const stamp = { ...event, _id: id, at: new Date() };
    await rotations.replaceOne({ _id: command.duty }, rotation, { session });
    if (command.type !== "complete") {
      const next = scheduledSlots(rotation)[0];
      await log.updateMany({
        duty: command.duty, "notification.status": { $in: ["pending", "retry", "sending"] },
        $or: [{ "notification.round": { $ne: next.round } }, { "notification.to": { $ne: next.id } }]
      }, {
        $set: { "notification.status": "superseded", "notification.updatedAt": stamp.at },
        $unset: { "notification.lease": "" }
      }, { session });
    }
    await log.insertOne(stamp, { session });
    return stamp;
  })).catch(async error => {
    if (error.code !== 11000) throw error;
    const existing = await log.findOne({ _id: id });
    if (!existing) throw error;
    return existing;
  });
}
