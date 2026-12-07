import { randomUUID } from "node:crypto";
import { duties } from "../docs/rotation.js";

const maximumAge = 7 * 24 * 60 * 60 * 1000;
const leaseLength = 2 * 60 * 1000;

export async function deliver({ log, rotations }, id, { residents, appUrl }) {
  const now = Date.now();
  const token = randomUUID();
  const event = await log.findOneAndUpdate({
    _id: id, at: { $gte: new Date(now - maximumAge) },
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
    if (rotation.round !== event.notification.round || rotation.queue[0] !== event.notification.to) {
      status = "superseded";
    } else if (!recipient?.email) {
      status = "no_address";
    } else {
      const url = new URL(process.env.MAILER_URL);
      if (url.origin !== "https://script.google.com" || !process.env.MAILER_SECRET) {
        throw new Error("Invalid notification settings.");
      }
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: process.env.MAILER_SECRET,
          id,
          to: recipient.email,
          subject: `Tiger Forest｜輪到你了・${duties[event.duty].name}`,
          body: `${recipient.name}，輪到你負責${duties[event.duty].name}了。\n完成後請到 Tiger Forest 登記。\n\n${appUrl.href}`
        }),
        signal: AbortSignal.timeout(6500)
      });
      if (response.ok && (await response.json()).ok === true) status = "sent";
    }
  } catch (error) {
    console.error("Tiger Forest notification deferred", error.name);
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
