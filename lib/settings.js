import { timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { AppError } from "../docs/rotation.js";

const signingKeys = createRemoteJWKSet(
  new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com")
);

let settings;
export function getSettings() {
  if (settings) return settings;

  const residents = JSON.parse(process.env.RESIDENTS_JSON || "[]").map(person => ({
    id: person.id, name: person.name?.trim(), email: person.email?.trim().toLowerCase() || "",
    admin: person.admin === true
  }));
  const loginEmails = residents.map(person => person.email).filter(Boolean);
  if (!residents.some(person => person.admin && person.email)
      || residents.some(person => !/^[a-z][a-z0-9-]{0,39}$/.test(person.id)
        || ["constructor", "prototype"].includes(person.id) || !person.name)
      || loginEmails.some(email => !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(email))
      || new Set(residents.map(person => person.id)).size !== residents.length
      || new Set(loginEmails).size !== loginEmails.length) {
    throw new Error("Invalid RESIDENTS_JSON.");
  }
  const project = process.env.FIREBASE_PROJECT_ID;
  if (!project || !process.env.MONGODB_URI) throw new Error("Missing Firebase or MongoDB configuration.");
  const appUrl = new URL(process.env.APP_URL);
  if (appUrl.protocol !== "https:" && appUrl.hostname !== "localhost" && appUrl.hostname !== "127.0.0.1") {
    throw new Error("APP_URL must use HTTPS.");
  }
  settings = { residents, project, appUrl };
  return settings;
}

export async function getActor(req, { project, residents }) {
  const token = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
  if (!token) throw new AppError(401, "請先登入。");
  let identity;
  try {
    ({ payload: identity } = await jwtVerify(token, signingKeys, {
      issuer: `https://securetoken.google.com/${project}`, audience: project,
      algorithms: ["RS256"], requiredClaims: ["exp", "iat", "sub"]
    }));
  } catch (error) {
    if (["ERR_JWKS_TIMEOUT", "ERR_JOSE_GENERIC"].includes(error.code) || error instanceof TypeError) {
      throw new AppError(503, "登入驗證暫時無法使用，請稍後再試。");
    }
    throw new AppError(401, "登入已失效，請重新登入。");
  }
  const email = typeof identity.email === "string" && identity.email.toLowerCase();
  const actor = email && identity.email_verified === true && identity.firebase?.sign_in_provider === "google.com"
    && residents.find(person => person.email === email);
  if (!actor) throw new AppError(403, "這個 Google 帳號未加入 Tiger Forest。");
  return actor;
}

export function matchSecret(received, secret) {
  if (!received || !secret) return false;
  const expected = Buffer.from(secret);
  const candidate = Buffer.from(received);
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

export function fail(res, error) {
  if (error instanceof AppError) {
    res.status(error.status).json({ error: error.message });
  } else {
    console.error("Tiger Forest API failed", error.name, error.code);
    res.status(503).json({ error: "暫時無法連線，請稍後再試。" });
  }
}
