import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

export type AuthUser = {
  id: string;
  email: string;
  name: string;
};

const COOKIE = "clipsey_session";

function authSecret() {
  return process.env.CLIPSEY_AUTH_SECRET || process.env.AUTH_SECRET || "dev-only-change-me";
}

/** CLIPSEY_USERS=you@clipsey.local:yourpass,partner@clipsey.local:theirpass */
export function configuredUsers(): Array<{ email: string; password: string; name: string }> {
  const raw = process.env.CLIPSEY_USERS ?? "";
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [email, password] = part.split(":");
      if (!email?.trim() || !password) return null;
      const name = email.split("@")[0] ?? email;
      return { email: email.trim().toLowerCase(), password, name };
    })
    .filter((u): u is { email: string; password: string; name: string } => Boolean(u));
}

export function authEnabled() {
  return configuredUsers().length > 0 && Boolean(process.env.CLIPSEY_AUTH_SECRET || process.env.AUTH_SECRET);
}

function sign(payload: string) {
  return createHmac("sha256", authSecret()).update(payload).digest("base64url");
}

export function createSessionToken(user: AuthUser) {
  const body = Buffer.from(
    JSON.stringify({ ...user, exp: Date.now() + 1000 * 60 * 60 * 24 * 30 }),
  ).toString("base64url");
  return `${body}.${sign(body)}`;
}

export function verifySessionToken(token: string | undefined | null): AuthUser | null {
  if (!token) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = sign(body);
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as AuthUser & {
      exp?: number;
    };
    if (!parsed.exp || parsed.exp < Date.now()) return null;
    return { id: parsed.id, email: parsed.email, name: parsed.name };
  } catch {
    return null;
  }
}

export function verifyPassword(email: string, password: string): AuthUser | null {
  const user = configuredUsers().find((u) => u.email === email.trim().toLowerCase());
  if (!user) return null;
  // Constant-time-ish compare via scrypt hashes
  const salt = scryptSync(authSecret(), "clipsey-salt", 16);
  const a = scryptSync(password, salt, 32);
  const b = scryptSync(user.password, salt, 32);
  if (!timingSafeEqual(a, b)) return null;
  return {
    id: createHmac("sha256", authSecret()).update(user.email).digest("hex").slice(0, 16),
    email: user.email,
    name: user.name,
  };
}

export async function getSessionUser() {
  if (!authEnabled()) return null;
  const jar = await cookies();
  return verifySessionToken(jar.get(COOKIE)?.value);
}

export function sessionCookieOptions(token: string) {
  return {
    name: COOKIE,
    value: token,
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  };
}

export function clearSessionCookieOptions() {
  return {
    name: COOKIE,
    value: "",
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  };
}

export function newCsrf() {
  return randomBytes(16).toString("hex");
}
