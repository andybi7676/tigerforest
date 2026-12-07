import { randomUUID } from "node:crypto";
import { duties, scheduledSlots } from "../docs/rotation.js";

const maximumAge = 7 * 24 * 60 * 60 * 1000;
const leaseLength = 2 * 60 * 1000;

export async function deliver({ client, log, rotations }, id, { residents, appUrl }) {
  const now = Date.now();
  const token = randomUUID();
  const event = await log.findOneAndUpdate({
    _id: id, at: { $gte: new Date(now - maximumAge) }, voided: { $exists: false },
    $or: [
      { "notification.status": { $in: ["pending", "retry"] } },
      { "notification.status": "sending", "notification.lease.until": { $lte: new Date(now) } }
    ]
  }, {
    $set: {
      "notification.status": "sending",
      "notification.lease": { token, until: new Date(now + leaseLength) }
    },
    $inc: { "notification.attempts": 1 }
  }, { returnDocument: "after" });
  if (!event) return;

  let status = "retry";
  try {
    const recipient = residents.find(person => person.id === event.notification.to);
    const rotation = await rotations.findOne({ _id: event.duty });
    const next = scheduledSlots(rotation)[0];
    if (next.round !== event.notification.round || next.id !== event.notification.to) {
      status = "superseded";
    } else if (!recipient?.email) {
      status = "no_address";
    } else {
      const lease = await log.findOne({ _id: id, "notification.lease.token": token }, { projection: { _id: 1 } });
      if (!lease) return;
      const url = new URL(process.env.MAILER_URL);
      if (url.origin !== "https://script.google.com" || !process.env.MAILER_SECRET) {
        throw new Error("Invalid notification settings.");
      }
      const turn = `${duties[event.duty].name}第 ${event.notification.round} 輪`;
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: process.env.MAILER_SECRET,
          id,
          to: recipient.email,
          subject: `Tiger Forest｜輪到你了・${turn}`,
          body: `${recipient.name}，輪到你負責${turn}了。\n完成後請到 Tiger Forest 登記。\n\n${appUrl.href}`
        }),
        signal: AbortSignal.timeout(6500)
      });
      if (response.ok && (await response.json()).ok === true) status = "sent";
    }
  } catch (error) {
    console.error("Tiger Forest notification deferred", error.name);
  }

  if (status === "sent") {
    const at = new Date();
    await client.withSession(session => session.withTransaction(async () => {
      const updated = await log.updateOne({ _id: id }, {
        $set: { "notification.status": "sent", "notification.updatedAt": at },
        $unset: { "notification.lease": "" }
      }, { session });
      if (!updated.matchedCount) return;
      await log.updateOne({ _id: `${id}:mail` }, {
        $setOnInsert: {
          type: "email", at, duty: event.duty, round: event.notification.round,
          actor: event.actor, to: event.notification.to
        }
      }, { session, upsert: true });
    }));
    return;
  }

  await log.updateOne({ _id: id, "notification.lease.token": token }, {
    $set: { "notification.status": status, "notification.updatedAt": new Date() },
    $unset: { "notification.lease": "" }
  });
}

export async function retryNotifications(database, settings) {
  const { log } = database;
  const cutoff = new Date(Date.now() - maximumAge);
  const pending = ["pending", "retry", "sending"];
  await log.updateMany({
    at: { $lt: cutoff },
    "notification.status": { $in: pending }
  }, {
    $set: { "notification.status": "expired", "notification.updatedAt": new Date() },
    $unset: { "notification.lease": "" }
  });
  const events = await log.find({
    at: { $gte: cutoff },
    $or: [
      { "notification.status": { $in: ["pending", "retry"] } },
      { "notification.status": "sending", "notification.lease.until": { $lte: new Date() } }
    ]
  }, { projection: { _id: 1 } }).sort({ at: 1 }).limit(7).toArray();
  for (const event of events) {
    await deliver(database, event._id, settings);
  }
  return events.length;
}
