"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Login failed");
      router.replace(params.get("next") || "/");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Login failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="panel p-6 w-full max-w-md space-y-4">
      <div>
        <div className="text-[10px] muted tracking-[0.2em]">/CLIPSEY ACCESS</div>
        <h1 className="font-display text-3xl tracking-[0.1em]">LOGIN</h1>
        <p className="text-xs muted normal-case tracking-normal mt-2">
          Shared workspace for you and your partner. Use your Clipsey credentials.
        </p>
      </div>
      {error ? <div className="text-xs normal-case tracking-normal">{error}</div> : null}
      <label className="block text-[10px]">
        /EMAIL
        <input
          className="mt-1 w-full border border-ink bg-transparent px-2 py-2 text-xs normal-case tracking-normal"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          type="email"
          required
          autoComplete="username"
        />
      </label>
      <label className="block text-[10px]">
        /PASSWORD
        <input
          className="mt-1 w-full border border-ink bg-transparent px-2 py-2 text-xs normal-case tracking-normal"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          type="password"
          required
          autoComplete="current-password"
        />
      </label>
      <button type="submit" className="stamp-btn w-full" disabled={busy}>
        {busy ? "/SIGNING IN…" : "/ENTER"}
      </button>
    </form>
  );
}

export default function LoginPage() {
  return (
    <div className="min-h-screen grid place-items-center p-6 sketch-surface">
      <Suspense fallback={<div className="panel p-6 text-xs">Loading…</div>}>
        <LoginForm />
      </Suspense>
    </div>
  );
}
