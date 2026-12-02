import { NextResponse } from "next/server";
import {
  authEnabled,
  createSessionToken,
  sessionCookieOptions,
  verifyPassword,
} from "@/lib/auth";

export async function POST(request: Request) {
  if (!authEnabled()) {
    return NextResponse.json(
      {
        error:
          "Auth not configured. Set CLIPSEY_AUTH_SECRET and CLIPSEY_USERS=email:pass,email2:pass2",
      },
      { status: 503 },
    );
  }

  const body = (await request.json().catch(() => ({}))) as {
    email?: string;
    password?: string;
  };

  const user = verifyPassword(body.email ?? "", body.password ?? "");
  if (!user) {
    return NextResponse.json({ error: "Invalid email or password" }, { status: 401 });
  }

  const token = createSessionToken(user);
  const res = NextResponse.json({ ok: true, user: { email: user.email, name: user.name } });
  res.cookies.set(sessionCookieOptions(token));
  return res;
}
