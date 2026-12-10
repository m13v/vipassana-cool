import { NextRequest, NextResponse } from "next/server";
import { Resend } from "resend";
import { neon } from "@neondatabase/serverless";
import { expireStaleMatches, endStalePendingMatches, markReactivationSent } from "@/lib/db";
import type { ExpiredSide, WaitlistEntry } from "@/lib/db";
import {
  buildMatchExpiredNotificationHtml,
  buildMatchExpiredSubject,
  buildReactivationEmailHtml,
  buildReactivationSubject,
  buildReactivateUrl,
  buildUnsubscribeUrl,
  getSessionLocalTime,
} from "@/lib/emails";

const FROM = "Matt from Vipassana.cool <matt@inbound.vipassana.cool>";

async function logOutbound(resendId: string | null, to: string, subject: string, html: string) {
  try {
    const sql = neon(process.env.DATABASE_URL!);
    await sql`
      INSERT INTO vipassana_emails (resend_id, direction, from_email, to_email, subject, body_html, status)
      VALUES (${resendId}, 'outbound', ${FROM}, ${to}, ${subject}, ${html}, 'sent')
    `;
  } catch { /* non-critical */ }
}

// Tell the person who clicked yes that their partner never answered. Without
// this the expiry is silent and they assume they were supposed to do something.
async function sendExpiredNotice(resend: Resend, side: ExpiredSide): Promise<void> {
  const { person, partner, session, matchId } = side;
  const partnerFirstName = partner.name?.split(/\s+/)[0] || "your potential match";
  const html = buildMatchExpiredNotificationHtml(
    person,
    partner,
    { session, localTime: getSessionLocalTime(person, session), timezone: person.timezone },
    buildUnsubscribeUrl(person.unsubscribe_token),
  );
  const subject = buildMatchExpiredSubject(partnerFirstName);
  const result = await resend.emails.send({
    from: FROM,
    to: [person.email],
    subject,
    html,
    headers: { "X-Entity-Ref-ID": `${matchId}-expired` },
  });
  await logOutbound(result.data?.id || null, person.email, subject, html);
}

// Ask a newly paused person whether they still want matches. Sent once.
async function sendReactivation(resend: Resend, person: WaitlistEntry): Promise<void> {
  if (!person.unsubscribe_token) return;
  const html = buildReactivationEmailHtml(
    person,
    buildReactivateUrl(person.unsubscribe_token),
    buildUnsubscribeUrl(person.unsubscribe_token),
  );
  const subject = buildReactivationSubject();
  const result = await resend.emails.send({ from: FROM, to: [person.email], subject, html });
  await markReactivationSent(person.id);
  await logOutbound(result.data?.id || null, person.email, subject, html);
}

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Run the actual cleanup work. This still runs daily — only the per-run
  // "success" admin email was removed; the weekly report (/api/weekly-report)
  // now carries the expired/ended counts. We email here ONLY if the cleanup
  // itself throws, so a broken cron still pings immediately.
  try {
    // ?matchIds=a,b limits the run to those confirming matches and skips the
    // stale-pending sweep. It exists so the flow can be tested end to end
    // without expiring (and emailing about) real matches.
    const matchIds = (request.nextUrl.searchParams.get("matchIds") || "").split(",").map((s) => s.trim()).filter(Boolean);
    const scoped = matchIds.length > 0;
    const confirmingResult = await expireStaleMatches(3, scoped ? { matchIds } : {});
    const pendingResult = scoped ? null : await endStalePendingMatches(14);

    // Participant emails. Each send is isolated: one failed address must not
    // stop the others, and a send failure must not fail the cleanup itself.
    const resend = new Resend(process.env.RESEND_API_KEY);
    const emailErrors: string[] = [];
    let expiredNoticesSent = 0;
    let reactivationsSent = 0;
    for (const side of confirmingResult.oneSidedConfirmed) {
      try {
        await sendExpiredNotice(resend, side);
        expiredNoticesSent++;
      } catch (err) {
        emailErrors.push(`expired notice to ${side.person.email}: ${String(err)}`);
      }
    }
    for (const person of confirmingResult.newlyPaused) {
      try {
        await sendReactivation(resend, person);
        reactivationsSent++;
      } catch (err) {
        emailErrors.push(`reactivation to ${person.email}: ${String(err)}`);
      }
    }
    if (emailErrors.length > 0) {
      try {
        await resend.emails.send({
          from: "Vipassana.cool <hello@inbound.vipassana.cool>",
          to: "i@m13v.com",
          subject: `expire-matches: ${emailErrors.length} participant email(s) failed`,
          html: `<p>The cleanup ran, but these participant emails failed to send:</p><ul>${emailErrors.map((e) => `<li>${e}</li>`).join("")}</ul>`,
        });
      } catch { /* non-critical */ }
    }

    return NextResponse.json({
      success: true,
      confirming: {
        expiredCount: confirmingResult.expiredCount,
        expiredMatches: confirmingResult.expiredMatches,
        expiredNoticesSent,
        newlyPaused: confirmingResult.newlyPaused.length,
        reactivationsSent,
        emailErrors: emailErrors.length,
      },
      pending: pendingResult,
    });
  } catch (err) {
    try {
      const resend = new Resend(process.env.RESEND_API_KEY);
      await resend.emails.send({
        from: "Vipassana.cool <hello@inbound.vipassana.cool>",
        to: "i@m13v.com",
        subject: "⚠️ expire-matches cron FAILED",
        html: `<p>The daily match-cleanup cron threw an error and did not complete.</p>
               <pre style="white-space:pre-wrap">${String(err)}</pre>
               <p><a href="https://vipassana.cool/admin/matching">View dashboard</a></p>`,
      });
    } catch {
      /* non-critical: don't mask the original error if the alert email also fails */
    }
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 });
  }
}
