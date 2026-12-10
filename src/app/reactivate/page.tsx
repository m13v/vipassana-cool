import type { Metadata } from "next";
import { getEntryByUnsubscribeToken } from "@/lib/db";
import { ReactivateCard } from "@/components/reactivate-card";

export const metadata: Metadata = {
  title: "Keep matching me | Vipassana.cool",
  robots: { index: false, follow: false },
};

// Landing page for the "Do you still want a practice buddy?" email. Loading
// this page changes nothing; only the button (a POST to /api/reactivate) puts
// the person back in the matching pool.
export default async function ReactivatePage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;

  let state: "invalid" | "unsubscribed" | "paused" | "active" = "invalid";
  let firstName = "";
  if (token) {
    try {
      const person = await getEntryByUnsubscribeToken(token);
      if (person) {
        firstName = person.name?.split(/\s+/)[0] || "";
        if (person.unsubscribed || person.status === "unsubscribed") state = "unsubscribed";
        else if (person.status === "paused") state = "paused";
        else state = "active";
      }
    } catch {
      /* fall through to the invalid-link message */
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#faf9f6] px-6 py-12">
      <div className="w-full max-w-md rounded-2xl border border-[#e8e4de] bg-white p-10 text-center shadow-sm">
        {state === "paused" && token && (
          <>
            <h1 className="mb-3 text-2xl font-bold text-[#2c2c2c]">
              {firstName ? `${firstName}, do you still want a practice buddy?` : "Do you still want a practice buddy?"}
            </h1>
            <p className="text-[#6b6b6b] leading-relaxed">
              New matches are paused for you because the last ones I sent went
              unanswered. Use the button and I&apos;ll start matching you
              again.
            </p>
            <ReactivateCard token={token} />
            <p className="mt-6 text-sm text-[#6b6b6b] leading-relaxed">
              Has your sit time changed? Update it at{" "}
              <a href="https://vipassana.cool/practice-buddy" className="text-[#8b7355] hover:underline">
                vipassana.cool/practice-buddy
              </a>{" "}
              instead. That also restarts matching.
            </p>
          </>
        )}

        {state === "active" && (
          <>
            <h1 className="mb-3 text-2xl font-bold text-[#2c2c2c]">You&apos;re already in the matching pool.</h1>
            <p className="text-[#6b6b6b] leading-relaxed">
              Nothing to do here. I&apos;ll email you when I find someone whose
              sit time is within an hour of yours.
            </p>
          </>
        )}

        {state === "unsubscribed" && (
          <>
            <h1 className="mb-3 text-2xl font-bold text-[#2c2c2c]">You unsubscribed earlier.</h1>
            <p className="text-[#6b6b6b] leading-relaxed">
              To get matches again, sign up at{" "}
              <a href="https://vipassana.cool/practice-buddy" className="text-[#8b7355] hover:underline">
                vipassana.cool/practice-buddy
              </a>
              .
            </p>
          </>
        )}

        {state === "invalid" && (
          <>
            <h1 className="mb-3 text-2xl font-bold text-[#2c2c2c]">This link is not valid.</h1>
            <p className="text-[#6b6b6b] leading-relaxed">
              You can rejoin the list at{" "}
              <a href="https://vipassana.cool/practice-buddy" className="text-[#8b7355] hover:underline">
                vipassana.cool/practice-buddy
              </a>
              , or write to{" "}
              <a href="mailto:matt@vipassana.cool" className="text-[#8b7355] hover:underline">
                matt@vipassana.cool
              </a>
              .
            </p>
          </>
        )}
      </div>
    </main>
  );
}
