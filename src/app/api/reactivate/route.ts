import { NextRequest, NextResponse } from "next/server";
import { getEntryByUnsubscribeToken, reactivatePerson } from "@/lib/db";

// POST /api/reactivate  Body: { token }
//
// "Yes, keep matching me": puts a paused person back in the matching pool.
// The token is the person's unsubscribe token (a per-person secret that is
// already in every email footer). This is a POST behind a button on
// /reactivate, never a GET link, so email-link prefetchers (Gmail, Outlook
// Safe Links) cannot reactivate someone who never looked at the email.
// Idempotent: a second click is a harmless no-op.
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const token = typeof body?.token === "string" ? body.token : "";
    if (!token) return NextResponse.json({ error: "Missing token" }, { status: 400 });

    const person = await getEntryByUnsubscribeToken(token);
    if (!person) return NextResponse.json({ error: "Invalid or expired link" }, { status: 404 });

    if (person.unsubscribed || person.status === "unsubscribed") {
      return NextResponse.json(
        { error: "You unsubscribed earlier. To rejoin, sign up again at vipassana.cool/practice-buddy." },
        { status: 409 },
      );
    }

    const reactivated = await reactivatePerson(person.id, "reactivation", "clicked keep matching me");
    return NextResponse.json({ success: true, reactivated });
  } catch (err) {
    console.error("[reactivate] error:", err);
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}
