import { MongoClient } from "mongodb";
import { AppError, duties, newRotation, publicRotation, updateRotation } from "../docs/rotation.js";

let connection;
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
  const existing = await rotations.find({ _id: { $in: Object.keys(duties) } }).toArray();
  const ids = residents.map(person => person.id);
  await Promise.all([
    ...Object.keys(duties).filter(duty => !existing.some(rotation => rotation._id === duty)).map(duty =>
      rotations.updateOne({ _id: duty }, { $setOnInsert: newRotation(ids) }, { upsert: true })
        .catch(error => { if (error.code !== 11000) throw error; })
    ),
    ...(existing.length < Object.keys(duties).length
      ? [log.createIndexes([{ key: { at: -1, _id: -1 } }, { key: { "notification.status": 1, at: 1 } }])]
      : [])
  ]);
  if (existing.some(rotation => rotation.order.length !== ids.length
      || !rotation.order.every(id => ids.includes(id)))) {
    throw new AppError(503, "室友名單已變更，請管理員先更新輪值資料。");
  }
}

export async function getDashboard({ rotations, log }, residents, actor, before) {
  const older = before ? {
    $or: [{ at: { $lt: before.at } }, { at: before.at, _id: { $lt: before.id } }]
  } : {};
  const [rows, activity] = await Promise.all([
    before ? [] : rotations.find({ _id: { $in: Object.keys(duties) } }).toArray(),
    log.find(older, { projection: { "notification.lease": 0, "notification.attempts": 0 } })
      .sort({ at: -1, _id: -1 }).limit(21).toArray()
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

export async function perform({ client, rotations, log }, command, actor, residents) {
  const id = `${actor.id}:${command.id}`;
  return client.withSession(session => session.withTransaction(async () => {
    const previous = await log.findOne({ _id: id }, { session });
    if (previous) return previous;
    const source = await rotations.findOne({ _id: command.duty }, { session });
    if (!source) throw new AppError(503, "輪值尚未就緒，請重新整理。");
    const { rotation, event } = updateRotation(source, command, actor, residents.map(person => person.id));
    const stamp = { ...event, _id: id, at: new Date() };
    await rotations.replaceOne({ _id: command.duty }, rotation, { session });
    await log.insertOne(stamp, { session });
    return stamp;
  })).catch(async error => {
    if (error.code !== 11000) throw error;
    const existing = await log.findOne({ _id: id });
    if (!existing) throw error;
    return existing;
  });
}
