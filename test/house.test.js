import assert from "node:assert/strict";
import { test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { deliver } from "../lib/notifications.js";
import { getActor, getSettings } from "../lib/settings.js";

test("only verified Google emails from the resident roster can log in", async t => {
  const project = "tigerforest-test";
  process.env.FIREBASE_PROJECT_ID = project;
  process.env.MONGODB_URI = "mongodb://localhost:27017";
  process.env.APP_URL = "https://forest.example";
  process.env.RESIDENTS_JSON = JSON.stringify([
    { id: "a", name: "阿柏", email: "FIRST@example.test", admin: true },
    { id: "b", name: "小岑", email: "" },
    { id: "c", name: "米米" },
    { id: "d", name: "阿哲", email: "last@example.test" }
  ]);
  const settings = getSettings();
  assert.equal(settings.residents.length, 4);
  assert.equal(settings.residents.filter(person => person.email).length, 2);
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const key = { ...await exportJWK(publicKey), kid: "test", alg: "RS256" };
  t.mock.method(globalThis, "fetch", async () => Response.json({ keys: [key] }));

  async function signIn(claims) {
    const token = await new SignJWT({
      email_verified: true, firebase: { sign_in_provider: "google.com" }, ...claims
    }).setProtectedHeader({ kid: "test", alg: "RS256" })
      .setIssuer(`https://securetoken.google.com/${project}`).setAudience(project)
      .setSubject("test-user").setIssuedAt().setExpirationTime("1h").sign(privateKey);
    return getActor({ headers: { authorization: `Bearer ${token}` } }, settings);
  }

  assert.equal((await signIn({ email: "first@example.test" })).admin, true);
  assert.equal((await signIn({ email: "last@example.test" })).id, "d");
  await assert.rejects(() => signIn({ email: "outsider@example.test" }), { status: 403 });
  await assert.rejects(() => signIn({ email: "last@example.test", email_verified: false }), { status: 403 });
  await assert.rejects(() => signIn({}), { status: 403 });
});

test("a resident without a confirmed address stays next without sending mail", async t => {
  const send = t.mock.method(globalThis, "fetch");
  const mark = t.mock.fn(async () => {});
  const db = {
    rotations: { findOne: async () => ({ slots: [{ id: "b", round: 1 }] }) },
    log: {
      findOneAndUpdate: async () => ({ duty: "trash", notification: { to: "b", round: 1 } }),
      updateOne: mark
    }
  };
  await deliver(db, "a:test", {
    residents: [{ id: "a", email: "first@example.test" }, { id: "b", email: "" }],
    appUrl: new URL("https://forest.example")
  });
  assert.equal(send.mock.callCount(), 0);
  assert.equal(mark.mock.calls[0].arguments[1].$set["notification.status"], "no_address");
});

test("a sent handoff email lists the recipient's round and adds a separate audit entry", async t => {
  process.env.MAILER_URL = "https://script.google.com/macros/s/test/exec";
  process.env.MAILER_SECRET = "local-test";
  const send = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true }));
  const mark = t.mock.fn(async () => ({ matchedCount: 1 }));
  const db = {
    client: { withSession: callback => callback({ withTransaction: work => work() }) },
    rotations: { findOne: async () => ({ slots: [{ id: "b", round: 5 }] }) },
    log: {
      findOneAndUpdate: async () => ({ duty: "trash", actor: "a", notification: { to: "b", round: 5 } }),
      findOne: async () => ({ _id: "a:test" }),
      updateOne: mark
    }
  };
  await deliver(db, "a:test", {
    residents: [{ id: "b", name: "小岑", email: "next@example.test" }],
    appUrl: new URL("https://forest.example")
  });
  const mail = JSON.parse(send.mock.calls[0].arguments[1].body);
  assert.match(mail.subject, /垃圾輪值第 5 輪/);
  assert.match(mail.body, /垃圾輪值第 5 輪/);
  assert.equal(mark.mock.calls[0].arguments[1].$set["notification.status"], "sent");
  assert.equal(mark.mock.calls[1].arguments[0]._id, "a:test:mail");
  const audit = mark.mock.calls[1].arguments[1].$setOnInsert;
  assert.equal(audit.type, "email");
  assert.equal(audit.to, "b");
  assert.equal(audit.round, 5);
  assert.equal(mark.mock.calls[1].arguments[2].upsert, true);
});
