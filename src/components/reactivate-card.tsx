"use client";

import { useState } from "react";

type Status = "idle" | "saving" | "done" | "error";

export function ReactivateCard({ token }: { token: string }) {
  const [status, setStatus] = useState<Status>("idle");
  const [errorMsg, setErrorMsg] = useState("");

  async function onClick() {
    setErrorMsg("");
    setStatus("saving");
    try {
      const res = await fetch("/api/reactivate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Something went wrong");
      setStatus("done");
    } catch (err) {
      setStatus("error");
      setErrorMsg(err instanceof Error ? err.message : "Something went wrong");
    }
  }

  if (status === "done") {
    return (
      <div className="mt-6 rounded-xl border border-[#e8e4de] bg-[#faf9f6] p-5 text-left">
        <p className="text-sm font-semibold text-[#2c2c2c]">You&apos;re back in.</p>
        <p className="mt-1.5 text-sm text-[#6b6b6b] leading-relaxed">
          I&apos;ll email you when I find someone whose sit time is within an
          hour of yours. When that email arrives, please answer yes or no
          within 3 days.
        </p>
      </div>
    );
  }

  return (
    <div className="mt-6">
      {errorMsg && <p className="mb-3 text-sm text-[#2c2c2c]">{errorMsg}</p>}
      <button
        type="button"
        onClick={onClick}
        disabled={status === "saving"}
        className="w-full rounded-lg bg-[#8b7355] px-4 py-3 text-base font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-60"
      >
        {status === "saving" ? "Saving…" : "Yes, keep matching me"}
      </button>
    </div>
  );
}
