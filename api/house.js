import { AppError, duties } from "../docs/rotation.js";
import { fail, getActor, getSettings } from "../lib/settings.js";
import { collections, getDashboard, perform, prepareRotations } from "../lib/store.js";
import { deliver } from "../lib/notifications.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Vary", "Origin");
  try {
    const settings = getSettings();
    const { residents, appUrl } = settings;
    if (req.headers.origin && req.headers.origin !== appUrl.origin) {
      throw new AppError(403, "網站來源未獲授權。");
    }
    res.setHeader("Access-Control-Allow-Origin", appUrl.origin);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    if (req.method === "OPTIONS") return res.status(204).end();
    if (req.method !== "GET" && req.method !== "POST") throw new AppError(405, "無法接受此操作。");

    const actor = await getActor(req, settings);
    const database = await collections();
    await prepareRotations(database, residents);
    if (req.method === "POST") {
      if (!req.headers["content-type"]?.startsWith("application/json")) {
        throw new AppError(415, "請提供 JSON 格式的操作內容。");
      }
      const command = req.body;
      const validRevision = value => Number.isSafeInteger(value) && value >= 0;
      if (!command || typeof command.id !== "string"
          || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(command.id)
          || (command.type === "clear"
            ? !Object.keys(duties).every(duty => validRevision(command.revisions?.[duty]))
            : !Object.hasOwn(duties, command.duty) || !validRevision(command.revision))) {
        throw new AppError(400, "操作內容無效。");
      }
      const stamp = await perform(database, command, actor, residents);
      if (stamp.notification) await deliver(database, stamp._id, settings);
    }
    let before;
    if (req.method === "GET" && req.query?.before !== undefined) {
      const cursor = typeof req.query.before === "string" && req.query.before.match(
        /^(\d{1,14})\.([a-z][a-z0-9-]{0,39}:[\da-f-]{36}(?::mail)?)$/i
      );
      if (!cursor) throw new AppError(400, "紀錄頁碼無效。");
      before = { at: new Date(Number(cursor[1])), id: cursor[2] };
    }
    res.status(200).json(await getDashboard(database, residents, actor, before));
  } catch (error) {
    fail(res, error);
  }
}
