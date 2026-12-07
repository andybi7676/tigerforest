import { AppError } from "../docs/rotation.js";
import { fail, getSettings, matchSecret } from "../lib/settings.js";
import { collections } from "../lib/store.js";
import { retryNotifications } from "../lib/notifications.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (req.method !== "GET" || !matchSecret(req.headers.authorization, process.env.CRON_SECRET
      ? `Bearer ${process.env.CRON_SECRET}` : undefined)) {
      throw new AppError(401, "未獲授權。");
    }
    const settings = getSettings();
    const database = await collections();
    res.status(200).json({ processed: await retryNotifications(database, settings) });
  } catch (error) {
    fail(res, error);
  }
}
