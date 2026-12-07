function doPost(request) {
  const properties = PropertiesService.getScriptProperties();
  const secret = properties.getProperty("MAILER_SECRET");
  let data;
  try {
    data = JSON.parse(request.postData.contents);
  } catch (error) {
    return respond(false);
  }

  if (!secret || data.key !== secret
      || !/^[a-z][a-z0-9-]{0,39}:[\da-f-]{36}$/i.test(data.id)
      || typeof data.to !== "string" || !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(data.to)
      || typeof data.subject !== "string" || data.subject.length > 120
      || typeof data.body !== "string" || data.body.length > 2000) {
    return respond(false);
  }

  const lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(2000)) return respond(false);
    const key = "sent:" + data.id;
    if (properties.getProperty(key)) return respond(true);

    const now = Date.now();
    if (now - Number(properties.getProperty("lastCleanup") || 0) > 86400000) {
      const saved = properties.getProperties();
      for (const name in saved) {
        if (name.indexOf("sent:") === 0 && now - Number(saved[name]) > 8 * 86400000) {
          properties.deleteProperty(name);
        }
      }
      properties.setProperty("lastCleanup", String(now));
    }
    MailApp.sendEmail({ to: data.to, subject: data.subject, body: data.body, name: "Tiger Forest" });
    properties.setProperty(key, String(now));
    return respond(true);
  } catch (error) {
    return respond(false);
  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}

function respond(ok) {
  return ContentService.createTextOutput(JSON.stringify({ ok }))
    .setMimeType(ContentService.MimeType.JSON);
}
