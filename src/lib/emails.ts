import { toUtcTime, utcToLocalTime } from "@/lib/db";
import type { WaitlistEntry } from "@/lib/db";

export function buildCommonTraits(personA: WaitlistEntry, personB: WaitlistEntry): string[] {
  const traits: string[] = [];
  if (personA.is_old_student === "Yes" && personB.is_old_student === "Yes") {
    traits.push("You're both old students in the Goenka tradition");
  }
  if (personA.frequency === personB.frequency) {
    traits.push(`You both sit ${personA.frequency?.toLowerCase()}`);
  }
  if (personA.session_duration === personB.session_duration) {
    traits.push(`${personA.session_duration} per session each`);
  }
  if (personA.timezone === personB.timezone) {
    traits.push(`You're in the same timezone (${personA.timezone})`);
  }
  return traits;
}

function formatLocalTime(time: string | null): string {
  if (!time) return "";
  const [h, m] = time.split(":").map(Number);
  const suffix = h >= 12 ? "pm" : "am";
  const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
  return `${h12}:${String(m).padStart(2, "0")}${suffix}`;
}

function formatTimezone(tz: string | null): string {
  if (!tz) return "";
  if (tz.startsWith("GMT") || tz.startsWith("UTC")) return tz;
  // Convert IANA to friendly name
  const friendly: Record<string, string> = {
    // Americas
    "America/Los_Angeles": "US Pacific",
    "America/Vancouver": "Pacific (Vancouver)",
    "America/Phoenix": "Arizona (MST)",
    "America/Denver": "US Mountain",
    "America/Chicago": "US Central",
    "America/Mexico_City": "Mexico City",
    "America/New_York": "US Eastern",
    "America/Toronto": "Eastern (Toronto)",
    "America/Halifax": "Atlantic (Halifax)",
    "America/Sao_Paulo": "São Paulo",
    "America/Argentina/Buenos_Aires": "Buenos Aires",
    "America/Asuncion": "Asunción",
    "America/Santiago": "Santiago",
    "America/Lima": "Lima",
    // Europe / Africa
    "Europe/London": "London time",
    "Europe/Dublin": "Dublin",
    "Europe/Lisbon": "Lisbon",
    "Atlantic/Canary": "Canary Islands",
    "Europe/Madrid": "Madrid",
    "Europe/Paris": "Paris time",
    "Europe/Amsterdam": "Amsterdam",
    "Europe/Berlin": "Berlin time",
    "Europe/Zurich": "Zürich",
    "Europe/Luxembourg": "Luxembourg",
    "Europe/Rome": "Rome",
    "Europe/Vienna": "Vienna",
    "Europe/Prague": "Prague",
    "Europe/Warsaw": "Warsaw",
    "Europe/Stockholm": "Stockholm",
    "Europe/Copenhagen": "Copenhagen",
    "Europe/Oslo": "Oslo",
    "Europe/Helsinki": "Helsinki",
    "Europe/Athens": "Athens",
    "Europe/Istanbul": "Istanbul",
    "Africa/Casablanca": "Casablanca",
    "Africa/Lagos": "Lagos",
    "Africa/Cairo": "Cairo",
    "Africa/Dakar": "Dakar",
    "Africa/Johannesburg": "Johannesburg",
    // Middle East / Asia / Pacific
    "Asia/Jerusalem": "Jerusalem",
    "Asia/Dubai": "Gulf (Dubai)",
    "Asia/Karachi": "Karachi",
    "Asia/Kolkata": "IST",
    "Asia/Calcutta": "IST",
    "Asia/Kathmandu": "Kathmandu",
    "Asia/Bangkok": "Bangkok",
    "Asia/Singapore": "Singapore",
    "Asia/Shanghai": "China time",
    "Asia/Hong_Kong": "Hong Kong",
    "Asia/Manila": "Manila",
    "Asia/Tokyo": "JST",
    "Asia/Seoul": "Seoul",
    "Asia/Muscat": "Muscat",
    "Australia/Perth": "Perth",
    "Australia/Sydney": "Sydney",
    "Australia/Melbourne": "Melbourne",
    "Pacific/Auckland": "Auckland",
    "Pacific/Honolulu": "Honolulu",
  };
  return friendly[tz] || tz;
}

function utcToMinutes(utc: string | null): number | null {
  if (!utc) return null;
  const [h, m] = utc.split(":").map(Number);
  return h * 60 + m;
}

function utcDiffMinutes(utcA: string | null, utcB: string | null): number | null {
  const minsA = utcToMinutes(utcA);
  const minsB = utcToMinutes(utcB);
  if (minsA === null || minsB === null) return null;
  let diff = Math.abs(minsA - minsB);
  if (diff > 720) diff = 1440 - diff;
  return diff;
}

function tzOffsetMinutes(tz: string | null): number {
  if (!tz) return 0;
  const aliases: Record<string, string> = { "eastern time": "America/New_York", "est": "America/New_York", "pst": "America/Los_Angeles" };
  const alias = aliases[tz.toLowerCase().trim()];
  if (alias) tz = alias;
  if (tz.startsWith("GMT") || tz.startsWith("UTC")) {
    const match = tz.match(/([+-])(\d{1,2})(?::(\d{2}))?/);
    if (!match) return 0;
    return (match[1] === "+" ? 1 : -1) * (parseInt(match[2]) * 60 + parseInt(match[3] || "0"));
  }
  try {
    const fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "shortOffset" });
    const parts = fmt.formatToParts(new Date());
    const tzPart = parts.find(p => p.type === "timeZoneName")?.value || "";
    const offsetMatch = tzPart.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
    if (!offsetMatch) return 0;
    return (offsetMatch[1] === "+" ? 1 : -1) * (parseInt(offsetMatch[2]) * 60 + parseInt(offsetMatch[3] || "0"));
  } catch { return 0; }
}

function utcMinutesToLocalTime(utcMins: number, offset: number): string {
  const local = (utcMins + offset + 1440) % 1440;
  const h = Math.floor(local / 60);
  const m = local % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function findBestOverlap(a: WaitlistEntry, b: WaitlistEntry): { aUtc: number; bUtc: number; diff: number } | null {
  // Compute fresh UTC from local time + timezone (DST-aware)
  const aMornUtc = toUtcTime(a.morning_time, a.timezone);
  const aEveUtc = toUtcTime(a.evening_time, a.timezone);
  const bMornUtc = toUtcTime(b.morning_time, b.timezone);
  const bEveUtc = toUtcTime(b.evening_time, b.timezone);
  const slots = [
    { aUtc: utcToMinutes(aMornUtc), bUtc: utcToMinutes(bMornUtc) },
    { aUtc: utcToMinutes(aEveUtc), bUtc: utcToMinutes(bEveUtc) },
    { aUtc: utcToMinutes(aMornUtc), bUtc: utcToMinutes(bEveUtc) },
    { aUtc: utcToMinutes(aEveUtc), bUtc: utcToMinutes(bMornUtc) },
  ].filter((s): s is { aUtc: number; bUtc: number } => s.aUtc !== null && s.bUtc !== null);

  let best: { aUtc: number; bUtc: number; diff: number } | null = null;
  for (const s of slots) {
    let diff = Math.abs(s.aUtc - s.bUtc);
    if (diff > 720) diff = 1440 - diff;
    if (best === null || diff < best.diff) {
      best = { ...s, diff };
    }
  }
  return best;
}

/**
 * Compute the suggested meeting time (midpoint of the best overlapping slot,
 * rounded to 30 min) as UTC minutes since midnight. Returns null if no overlap.
 */
export function computeSuggestedMeetUtcMinutes(a: WaitlistEntry, b: WaitlistEntry): number | null {
  const best = findBestOverlap(a, b);
  if (!best) return null;
  let mid: number;
  if (Math.abs(best.aUtc - best.bUtc) > 720) {
    mid = Math.round(((best.aUtc + best.bUtc + 1440) / 2)) % 1440;
  } else {
    mid = Math.round((best.aUtc + best.bUtc) / 2);
  }
  mid = Math.round(mid / 30) * 30;
  return mid % 1440;
}

/** Format UTC minutes as "HH:MM" for storage and API calls. */
export function utcMinutesToHHMM(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export type MeetLinkInfo = {
  trackingUrl: string; // per-person tracking URL
};

export type SessionContext = {
  session: "morning" | "evening";
  localTime: string; // user's intended local time, e.g. "06:00"
  timezone: string | null; // IANA timezone or GMT offset
  suggestedUtcMinutes?: number | null; // when both confirmed, the computed meeting UTC minutes
};

/** Format a time string as "06:00 (6:00am)" — both 24h and 12h formats */
function formatDualTime(time: string | null): string {
  if (!time) return "";
  const [h, m] = time.split(":").map(Number);
  if (isNaN(h)) return time;
  const time24 = `${String(h).padStart(2, "0")}:${String(m || 0).padStart(2, "0")}`;
  const suffix = h >= 12 ? "pm" : "am";
  const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
  const time12 = `${h12}:${String(m || 0).padStart(2, "0")}${suffix}`;
  return `${time24} (${time12})`;
}

/** Format session local time with timezone label — uses the user's original local time directly */
function formatSessionLocalTime(ctx: SessionContext): string {
  const tzLabel = formatTimezone(ctx.timezone);
  return `${formatDualTime(ctx.localTime)}${tzLabel ? ` ${tzLabel}` : ""}`;
}

/**
 * Time-of-day word derived from the ACTUAL local clock time, not the internal
 * slot name. The matcher labels a person's two slots "morning"/"evening" purely
 * by which field they filled, but a once-a-day sitter who practices at 4pm still
 * gets filed under the "morning" slot. Telling them "your morning session at
 * 4:00pm" is contradictory, so user-facing copy uses this instead.
 */
function timeOfDayWord(localTime: string | null): string {
  if (!localTime) return "daily";
  const [h] = localTime.split(":").map(Number);
  if (isNaN(h)) return "daily";
  if (h >= 4 && h < 12) return "morning";
  if (h >= 12 && h < 17) return "afternoon";
  if (h >= 17 && h < 21) return "evening";
  return "late-night";
}

/** The accurate time-of-day word for a session context, based on real local time. */
function sessionWord(ctx: SessionContext): string {
  return timeOfDayWord(ctx.localTime);
}

/**
 * Get the local time for a person's session slot (their original intended time).
 * If the local-time column is blank (legacy rows wiped by a re-sync), recover it
 * from the stored UTC column + timezone instead of guessing "06:00", which would
 * show the user a time they never picked.
 */
export function getSessionLocalTime(person: WaitlistEntry, session: "morning" | "evening"): string {
  const local = session === "evening" ? person.evening_time : person.morning_time;
  if (local) return local;
  const utc = session === "evening" ? person.evening_utc : person.morning_utc;
  return utcToLocalTime(utc, person.timezone) || "06:00";
}

/** Build subject line for confirmation email */
export function buildConfirmationSubject(sessionCtx: SessionContext): string {
  // Worded as a proposal: the other person has not said yes yet. The old
  // "I found a practice buddy" read as a done deal and left people waiting for
  // a partner to contact them.
  return `Potential practice buddy for your ${sessionWord(sessionCtx)} session at ${formatSessionLocalTime(sessionCtx)}`;
}

/** Build subject line for the "your potential match declined" notification. */
export function buildMatchDeclinedSubject(): string {
  return "Quick update on your Practice Buddy match";
}

/** Build subject line for intro email. Single email, both recipients, so subject must work for both. */
export function buildIntroSubject(ctxA: SessionContext, ctxB?: SessionContext): string {
  const formatOne = (ctx: SessionContext): string => {
    let hhmm: string;
    if (ctx.suggestedUtcMinutes != null) {
      const offset = tzOffsetMinutes(ctx.timezone);
      hhmm = utcMinutesToLocalTime(ctx.suggestedUtcMinutes, offset);
    } else {
      hhmm = ctx.localTime;
    }
    const tzLabel = formatTimezone(ctx.timezone);
    const timeStr = formatLocalTime(hhmm);
    return tzLabel ? `${timeStr} ${tzLabel}` : timeStr;
  };
  if (!ctxB || ctxA.timezone === ctxB.timezone) {
    return `Your Practice Buddy match — ${formatOne(ctxA)}`;
  }
  return `Your Practice Buddy match — ${formatOne(ctxA)} & ${formatOne(ctxB)}`;
}

export function buildUnsubscribeUrl(token: string | null): string {
  if (!token) return "";
  const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || "https://vipassana.cool";
  return `${baseUrl}/api/unsubscribe?token=${token}`;
}

function unsubscribeFooterHtml(unsubscribeUrl: string): string {
  if (!unsubscribeUrl) return "";
  return `<p style="font-size:11px;color:#999;margin:8px 0 0;"><a href="${unsubscribeUrl}" style="color:#999;text-decoration:underline;">Unsubscribe</a> from Practice Buddy emails</p>`;
}

// Renders " — reachable on <phone> (prefers WhatsApp/SMS)." for the intro email
// when a person opted in via the post-confirmation phone-preference card.
// Returns "" when they didn't share a number, so the bio line degrades
// gracefully to email + reply-all only (the pre-existing behavior).
function formatPhoneLine(person: WaitlistEntry): string {
  if (!person.phone) return "";
  const channelLabel = person.phone_method === "whatsapp" ? "WhatsApp" : person.phone_method === "sms" ? "SMS/text" : null;
  return ` Reachable at <strong>${person.phone}</strong>${channelLabel ? ` (prefers ${channelLabel})` : ""}.`;
}

export function buildIntroEmailHtml(
  personA: WaitlistEntry,
  personB: WaitlistEntry,
  meetLinks?: { a: MeetLinkInfo; b: MeetLinkInfo },
  sessionCtx?: { sessionA: SessionContext; sessionB: SessionContext },
  unsubscribeUrls?: { a: string; b: string },
): string {
  const nameA = personA.name?.split(/\s+/)[0] || "fellow meditator";
  const nameB = personB.name?.split(/\s+/)[0] || "fellow meditator";
  const traits = buildCommonTraits(personA, personB);
  const traitsHtml = traits.length > 0
    ? `<ul style="font-size:15px;line-height:1.8;margin:0 0 16px;padding-left:20px;">${traits.map((t) => `<li>${t}</li>`).join("")}</ul>`
    : "";

  // Build session context section (shows which sessions are matched)
  let sessionInfoHtml = "";
  if (sessionCtx) {
    const timeA = formatSessionLocalTime(sessionCtx.sessionA);
    const timeB = formatSessionLocalTime(sessionCtx.sessionB);
    sessionInfoHtml = `
      <div style="background:#f0ebe3;border:1px solid #e8e4de;border-radius:8px;padding:16px;margin:0 0 16px;">
        <p style="font-size:15px;line-height:1.7;margin:0 0 8px;"><strong>${nameA}'s ${sessionWord(sessionCtx.sessionA)} session:</strong> ${timeA}</p>
        <p style="font-size:15px;line-height:1.7;margin:0;"><strong>${nameB}'s ${sessionWord(sessionCtx.sessionB)} session:</strong> ${timeB}</p>
      </div>`;
  }

  // Build time overlap section with suggested meeting time
  let timeHtml = "";
  const tzA = formatTimezone(personA.timezone);
  const tzB = formatTimezone(personB.timezone);
  const best = findBestOverlap(personA, personB);

  if (best && tzA && tzB) {
    const offsetA = tzOffsetMinutes(personA.timezone);
    const offsetB = tzOffsetMinutes(personB.timezone);
    const sameZone = personA.timezone === personB.timezone;

    if (best.diff === 0) {
      const localA = formatLocalTime(utcMinutesToLocalTime(best.aUtc, offsetA));
      const localB = formatLocalTime(utcMinutesToLocalTime(best.bUtc, offsetB));
      const timeLine = sameZone
        ? `You both sit at ${localA} (${tzA}) &mdash; at the exact same time.`
        : `${nameA} sits at ${localA} (${tzA}) and ${nameB} at ${localB} (${tzB}) &mdash; at the exact same time.`;
      timeHtml = `<p style="font-size:15px;line-height:1.7;margin:0 0 16px;">&#128336; <strong>${timeLine}</strong></p>`;
    } else {
      // Calculate midpoint, round to nearest 30 min
      let midUtc: number;
      if (Math.abs(best.aUtc - best.bUtc) > 720) {
        midUtc = Math.round(((best.aUtc + best.bUtc + 1440) / 2)) % 1440;
      } else {
        midUtc = Math.round((best.aUtc + best.bUtc) / 2);
      }
      midUtc = Math.round(midUtc / 30) * 30;
      midUtc = midUtc % 1440;

      const meetLocalA = formatLocalTime(utcMinutesToLocalTime(midUtc, offsetA));
      const meetLocalB = formatLocalTime(utcMinutesToLocalTime(midUtc, offsetB));

      let shiftA = midUtc - best.aUtc;
      if (shiftA > 720) shiftA -= 1440;
      if (shiftA < -720) shiftA += 1440;
      let shiftB = midUtc - best.bUtc;
      if (shiftB > 720) shiftB -= 1440;
      if (shiftB < -720) shiftB += 1440;

      const notes: string[] = [];
      if (shiftA !== 0) notes.push(`${Math.abs(shiftA)} min ${shiftA > 0 ? "later" : "earlier"} for ${nameA}`);
      if (shiftB !== 0) notes.push(`${Math.abs(shiftB)} min ${shiftB > 0 ? "later" : "earlier"} for ${nameB}`);

      let timeLine: string;
      if (sameZone) {
        timeLine = `I suggest meeting at <strong>${meetLocalA} (${tzA})</strong>`;
      } else {
        timeLine = `I suggest meeting at <strong>${meetLocalA} (${tzA})</strong> / <strong>${meetLocalB} (${tzB})</strong>`;
      }
      if (notes.length > 0) timeLine += ` &mdash; that's ${notes.join(", ")}.`;

      timeHtml = `<p style="font-size:15px;line-height:1.7;margin:0 0 16px;">&#128336; ${timeLine}</p>`;
    }
  }

  // Build Google Meet section. Two buttons (one per person, each with their own
  // tracking URL); both open the same room.
  let meetHtml = "";
  if (meetLinks) {
    meetHtml = `
    <div style="background:#e8f5e9;border:1px solid #c8e6c9;border-radius:12px;padding:24px;margin-bottom:24px;">
      <h2 style="font-size:18px;margin:0 0 12px;color:#2e7d32;">Your shared Google Meet link</h2>
      <p style="font-size:14px;line-height:1.6;margin:0 0 12px;">I've set up a dedicated Google Meet room for you both. The two buttons below open the same room &mdash; each one is your personal link, so we can tell you're both still meditating together. This link is permanent: use it every day, at any time.</p>
      <div style="text-align:center;margin:16px 0 8px;">
        <a href="${meetLinks.a.trackingUrl}" style="display:inline-block;background:#2e7d32;color:#ffffff;padding:14px 28px;border-radius:8px;text-decoration:none;font-size:16px;font-weight:600;">
          ${nameA}'s link &rarr;
        </a>
      </div>
      <div style="text-align:center;margin:0 0 16px;">
        <a href="${meetLinks.b.trackingUrl}" style="display:inline-block;background:#2e7d32;color:#ffffff;padding:14px 28px;border-radius:8px;text-decoration:none;font-size:16px;font-weight:600;">
          ${nameB}'s link &rarr;
        </a>
      </div>
      <p style="font-size:14px;line-height:1.6;margin:12px 0 0;color:#555;">Here's how it works: every day at your sit time, you both open your link. When you see your buddy has joined, one of you plays a Goenka recording and shares their screen and audio through the call. You meditate together for the full session, maybe chat a little after, and you're off to start your day.</p>
      <p style="font-size:14px;line-height:1.6;margin:12px 0 0;color:#555;">I've personally been meditating over Google Meet with my buddy for the past three years this way &mdash; it works beautifully. The video, audio, and screen sharing make it feel like you're sitting together in the same room. And since the link never changes, it becomes as natural as brushing your teeth: same time, same link, every day.</p>
    </div>`;
  }

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#faf9f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#2c2c2c;">
  <div style="max-width:600px;margin:0 auto;padding:40px 24px;">
    <div style="text-align:center;margin-bottom:32px;">
      <p style="font-size:12px;text-transform:uppercase;letter-spacing:2px;color:#8b7355;margin:0 0 8px;">Vipassana.cool</p>
      <h1 style="font-size:28px;font-weight:700;margin:0;line-height:1.3;">Your Practice Buddy match is here${sessionCtx ? ` – ${sessionWord(sessionCtx.sessionA)} session` : ""}</h1>
    </div>
    <div style="background:#ffffff;border:1px solid #e8e4de;border-radius:12px;padding:24px;margin-bottom:24px;">
      <p style="font-size:15px;line-height:1.7;margin:0 0 16px;">Hi both,</p>
      <p style="font-size:15px;line-height:1.7;margin:0 0 16px;">I'm Matt from Vipassana.cool. You both signed up for Practice Buddy, and I think you're a great match${sessionCtx ? ` for your <strong>${sessionWord(sessionCtx.sessionA)}</strong> session` : ""}.</p>
      ${traitsHtml}
      ${sessionInfoHtml}
      ${timeHtml}
      <p style="font-size:15px;line-height:1.7;margin:0 0 8px;"><strong>${nameA}</strong> &mdash; ${personA.city || "location unknown"}${personA.has_maintained_practice ? `, ${personA.has_maintained_practice.toLowerCase()} maintained practice` : ""}${personA.practice_length ? ` for ${personA.practice_length}` : ""}.${formatPhoneLine(personA)}</p>
      <p style="font-size:15px;line-height:1.7;margin:0 0 16px;"><strong>${nameB}</strong> &mdash; ${personB.city || "location unknown"}${personB.has_maintained_practice ? `, ${personB.has_maintained_practice.toLowerCase()} maintained practice` : ""}${personB.practice_length ? ` for ${personB.practice_length}` : ""}.${formatPhoneLine(personB)}</p>
    </div>
    ${meetHtml}
    <div style="background:#f5f2ed;border:1px solid #e8e4de;border-radius:12px;padding:24px;margin-bottom:24px;">
      <h2 style="font-size:18px;margin:0 0 12px;color:#8b7355;">What to do next</h2>
      <p style="font-size:14px;line-height:1.6;margin:0;"><strong>Reply all to this email</strong> to introduce yourselves and agree on a time. Once you've found your rhythm, just open the Meet link at that time every day &mdash; no scheduling needed.</p>
      <p style="font-size:14px;line-height:1.6;margin:12px 0 0;">You can also stay in touch via WhatsApp, Telegram, or whatever works for you.</p>
    </div>
    <div style="text-align:center;padding:24px 0;border-top:1px solid #e8e4de;">
      <p style="font-size:15px;margin:0 0 8px;">Be happy,<br>Matt</p>
      <p style="font-size:13px;color:#6b6b6b;margin:0;"><a href="https://vipassana.cool" style="color:#8b7355;">vipassana.cool</a></p>
      ${unsubscribeUrls && unsubscribeUrls.a && unsubscribeUrls.b ? `<p style="font-size:11px;color:#999;margin:8px 0 0;">${nameA}: <a href="${unsubscribeUrls.a}" style="color:#999;text-decoration:underline;">unsubscribe</a> &middot; ${nameB}: <a href="${unsubscribeUrls.b}" style="color:#999;text-decoration:underline;">unsubscribe</a></p>` : ""}
    </div>
  </div>
</body></html>`;
}

export function buildConfirmationEmailHtml(
  recipient: WaitlistEntry,
  matchedWith: WaitlistEntry,
  token: string,
  sessionCtx?: { recipientSession: SessionContext; matchSession: SessionContext },
  unsubscribeUrl?: string,
): string {
  const firstName = recipient.name?.split(/\s+/)[0] || "there";
  const matchFirstName = matchedWith.name?.split(/\s+/)[0] || "someone";
  const traits = buildCommonTraits(recipient, matchedWith);
  const traitsHtml = traits.length > 0
    ? `<ul style="font-size:15px;line-height:1.8;margin:0 0 16px;padding-left:20px;">${traits.map((t) => `<li>${t}</li>`).join("")}</ul>`
    : "";

  const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || "https://vipassana.cool";
  const yesUrl = `${baseUrl}/api/confirm-match?token=${token}&response=yes`;
  const noUrl = `${baseUrl}/api/confirm-match?token=${token}&response=no`;

  // Session context section
  let sessionHtml = "";
  if (sessionCtx) {
    const yourTime = formatSessionLocalTime(sessionCtx.recipientSession);
    const theirTime = formatSessionLocalTime(sessionCtx.matchSession);
    // Time-of-day words from the real local times, not the internal slot names
    // (a 4pm sitter is filed under the "morning" slot).
    const yourLabel = sessionWord(sessionCtx.recipientSession);
    const theirLabel = sessionWord(sessionCtx.matchSession);
    sessionHtml = `
      <div style="background:#f0ebe3;border:1px solid #e8e4de;border-radius:8px;padding:16px;margin:16px 0;">
        <p style="font-size:15px;line-height:1.7;margin:0 0 8px;"><strong>Session:</strong> Your <strong>${yourLabel}</strong> session at <strong>${yourTime}</strong></p>
        <p style="font-size:15px;line-height:1.7;margin:0;">${matchFirstName}'s <strong>${theirLabel}</strong> session is at <strong>${theirTime}</strong></p>
      </div>`;
  }

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#faf9f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#2c2c2c;">
  <div style="max-width:600px;margin:0 auto;padding:40px 24px;">
    <div style="text-align:center;margin-bottom:32px;">
      <p style="font-size:12px;text-transform:uppercase;letter-spacing:2px;color:#8b7355;margin:0 0 8px;">Vipassana.cool</p>
      <h1 style="font-size:28px;font-weight:700;margin:0;line-height:1.3;">A potential match for your ${sessionCtx ? sessionWord(sessionCtx.recipientSession) : "daily"} session</h1>
    </div>
    <div style="background:#ffffff;border:1px solid #e8e4de;border-radius:12px;padding:24px;margin-bottom:24px;">
      <p style="font-size:15px;line-height:1.7;margin:0 0 16px;">Hi ${firstName},</p>
      <p style="font-size:15px;line-height:1.7;margin:0 0 16px;">I'm Matt from Vipassana.cool. I've been reviewing the Practice Buddy waitlist and I think I've found a good match for your <strong>${sessionCtx ? sessionWord(sessionCtx.recipientSession) + " session" : "daily practice"}</strong>.</p>
      ${sessionHtml}
      <p style="font-size:15px;line-height:1.7;margin:0 0 8px;">Your potential match is <strong>${matchFirstName}</strong> from ${matchedWith.city || "somewhere nice"}. They sit ${matchedWith.frequency?.toLowerCase() || "regularly"}, ${matchedWith.session_duration || ""} per session${matchedWith.has_maintained_practice ? `, ${matchedWith.has_maintained_practice.toLowerCase()} maintained practice` : ""}.</p>
      ${traitsHtml}
      <p style="font-size:15px;line-height:1.7;margin:16px 0 0;">Would you like to be introduced?</p>
      <p style="font-size:15px;line-height:1.7;margin:12px 0 0;">${matchFirstName} is getting this same email. I introduce you only if you both say yes, so please answer either way.</p>
      <p style="font-size:13px;line-height:1.6;margin:12px 0 0;color:#8b7355;"><em>You each have 3 days to answer. If ${matchFirstName} doesn't answer in that time, I'll email you and look for someone new. If two of these emails in a row go unanswered, I pause new matches for you until you ask me to restart.</em></p>
    </div>
    <div style="text-align:center;margin-bottom:32px;">
      <a href="${yesUrl}" style="display:inline-block;background:#8b7355;color:#ffffff;padding:16px 32px;border-radius:8px;text-decoration:none;font-size:16px;font-weight:600;margin:8px 6px;">
        Yes, introduce me &rarr;
      </a>
      <a href="${noUrl}" style="display:inline-block;background:#f5f2ed;color:#2c2c2c;padding:16px 32px;border-radius:8px;text-decoration:none;font-size:16px;font-weight:600;margin:8px 6px;border:1px solid #e8e4de;">
        No thanks
      </a>
    </div>
    <div style="text-align:center;padding:24px 0;border-top:1px solid #e8e4de;">
      <p style="font-size:15px;margin:0 0 8px;">Be happy,<br>Matt</p>
      <p style="font-size:13px;color:#6b6b6b;margin:0;"><a href="https://vipassana.cool" style="color:#8b7355;">vipassana.cool</a></p>
      <p style="font-size:11px;color:#999;margin:8px 0 0;">P.S. I do a brief web search on name and email to write a more personal intro. Hope that's okay.</p>
      ${unsubscribeUrl ? unsubscribeFooterHtml(unsubscribeUrl) : ""}
    </div>
  </div>
</body></html>`;
}

/**
 * Build the "your potential match decided not to move forward" notification.
 * Sent to the OTHER person (not the decliner) so they're not left wondering
 * why their match silently disappeared. Tone: warm, brief, reassuring.
 *
 * Privacy note: the recipient already knows the decliner's first name and city
 * from the confirmation email they previously received, so referencing the
 * first name here is not a new disclosure.
 */
// Subject for the standalone "buddy shared their phone" follow-up, sent when
// someone adds a phone number AFTER the combined intro email already went out
// (so their number never made it into that one-time email).
export function buildPhoneSharedSubject(sharerFirstName: string): string {
  return `${sharerFirstName} shared their phone number`;
}

// Lightweight one-directional notification: tells `recipient` that `sharer`
// (their already-confirmed practice buddy) just added a phone number, and
// gives it to them. Deliberately does NOT resend the whole intro email —
// recipient already has that, they just need the new contact info.
export function buildPhoneSharedNotificationHtml(
  recipient: WaitlistEntry,
  sharer: WaitlistEntry,
  unsubscribeUrl?: string,
): string {
  const recipientName = recipient.name?.split(/\s+/)[0] || "there";
  const sharerName = sharer.name?.split(/\s+/)[0] || "your practice buddy";
  const phoneLine = formatPhoneLine(sharer);

  // Pull whatever the sharer filled in on their signup form, same fields the
  // intro email uses, so the reminder feels like it's about a real person.
  const sharerDetailBits: string[] = [];
  if (sharer.city) sharerDetailBits.push(`from ${sharer.city}`);
  if (sharer.frequency) sharerDetailBits.push(`sits ${sharer.frequency.toLowerCase()}`);
  if (sharer.session_duration) sharerDetailBits.push(`${sharer.session_duration} per session`);
  if (sharer.has_maintained_practice) {
    sharerDetailBits.push(
      `${sharer.has_maintained_practice.toLowerCase()} maintained practice${sharer.practice_length ? ` for ${sharer.practice_length}` : ""}`,
    );
  }
  const sharerDetailLine = sharerDetailBits.length > 0 ? ` (${sharerDetailBits.join(", ")})` : "";

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#faf9f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#2c2c2c;">
  <div style="max-width:600px;margin:0 auto;padding:40px 24px;">
    <div style="text-align:center;margin-bottom:32px;">
      <p style="font-size:12px;text-transform:uppercase;letter-spacing:2px;color:#8b7355;margin:0 0 8px;">Vipassana.cool</p>
      <h1 style="font-size:26px;font-weight:700;margin:0;line-height:1.3;">${sharerName} shared their phone number</h1>
    </div>
    <div style="background:#f5f2ed;border:1px solid #e8e4de;border-radius:12px;padding:24px;margin-bottom:16px;">
      <p style="font-size:15px;line-height:1.7;margin:0;">Hi ${recipientName},</p>
      <p style="font-size:15px;line-height:1.7;margin:12px 0 0;"><strong>${sharerName}</strong> just added a phone number.${phoneLine}</p>
    </div>
    <p style="font-size:13px;line-height:1.6;color:#8a8a8a;margin:0 0 24px;">Reminder: you're matched with <strong>${sharerName}</strong>${sharerDetailLine} to practice together.</p>
    <div style="text-align:center;padding:24px 0;border-top:1px solid #e8e4de;">
      <p style="font-size:15px;margin:0 0 8px;">Be happy,<br>Matt</p>
      <p style="font-size:13px;color:#6b6b6b;margin:0;"><a href="https://vipassana.cool" style="color:#8b7355;">vipassana.cool</a></p>
      ${unsubscribeUrl ? unsubscribeFooterHtml(unsubscribeUrl) : ""}
    </div>
  </div>
</body></html>`;
}

export function buildMatchDeclinedNotificationHtml(
  recipient: WaitlistEntry,
  decliner: WaitlistEntry,
  recipientSession?: "morning" | "evening",
  unsubscribeUrl?: string,
): string {
  const firstName = recipient.name?.split(/\s+/)[0] || "there";
  const declinerFirstName = decliner.name?.split(/\s+/)[0] || "your potential match";
  const sessionLabel = recipientSession ? `${recipientSession} session` : "daily practice";

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#faf9f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#2c2c2c;">
  <div style="max-width:600px;margin:0 auto;padding:40px 24px;">
    <div style="text-align:center;margin-bottom:32px;">
      <p style="font-size:12px;text-transform:uppercase;letter-spacing:2px;color:#8b7355;margin:0 0 8px;">Vipassana.cool</p>
      <h1 style="font-size:26px;font-weight:700;margin:0;line-height:1.3;">A small update on your match</h1>
    </div>
    <div style="background:#ffffff;border:1px solid #e8e4de;border-radius:12px;padding:24px;margin-bottom:24px;">
      <p style="font-size:15px;line-height:1.7;margin:0 0 16px;">Hi ${firstName},</p>
      <p style="font-size:15px;line-height:1.7;margin:0 0 16px;">A quick note: ${declinerFirstName}, the person I matched you with for your <strong>${sessionLabel}</strong>, decided not to move forward right now. It happens. Sometimes the timing or commitment isn't quite the fit, and that's okay.</p>
      <p style="font-size:15px;line-height:1.7;margin:0 0 16px;">You're still on the waitlist, and I'll keep looking for the right buddy for you. I'll reach out as soon as I find a strong fit.</p>
      <p style="font-size:15px;line-height:1.7;margin:0;">In the meantime, keep sitting daily.</p>
    </div>
    <div style="text-align:center;padding:24px 0;border-top:1px solid #e8e4de;">
      <p style="font-size:15px;margin:0 0 8px;">Be happy,<br>Matt</p>
      <p style="font-size:13px;color:#6b6b6b;margin:0;"><a href="https://vipassana.cool" style="color:#8b7355;">vipassana.cool</a></p>
      ${unsubscribeUrl ? unsubscribeFooterHtml(unsubscribeUrl) : ""}
    </div>
  </div>
</body></html>`;
}

/** Per-person link to the "keep matching me" page. Reuses the person's
 *  unsubscribe token as the secret, so no extra token column is needed. */
export function buildReactivateUrl(token: string | null): string {
  if (!token) return "";
  const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || "https://vipassana.cool";
  return `${baseUrl}/reactivate?token=${token}`;
}

export function buildMatchExpiredSubject(partnerFirstName: string): string {
  return `Update on your match with ${partnerFirstName}`;
}

/**
 * Sent to the person who clicked yes when their partner never answered and the
 * match expired. Before this existed the expiry was silent, and people who had
 * said yes several times assumed they were supposed to do something else.
 */
export function buildMatchExpiredNotificationHtml(
  recipient: WaitlistEntry,
  partner: WaitlistEntry,
  recipientSessionCtx?: SessionContext,
  unsubscribeUrl?: string,
): string {
  const firstName = recipient.name?.split(/\s+/)[0] || "there";
  const partnerFirstName = partner.name?.split(/\s+/)[0] || "your potential match";
  const sessionLabel = recipientSessionCtx ? `${sessionWord(recipientSessionCtx)} session` : "daily practice";

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#faf9f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#2c2c2c;">
  <div style="max-width:600px;margin:0 auto;padding:40px 24px;">
    <div style="text-align:center;margin-bottom:32px;">
      <p style="font-size:12px;text-transform:uppercase;letter-spacing:2px;color:#8b7355;margin:0 0 8px;">Vipassana.cool</p>
      <h1 style="font-size:26px;font-weight:700;margin:0;line-height:1.3;">${partnerFirstName} didn't answer</h1>
    </div>
    <div style="background:#ffffff;border:1px solid #e8e4de;border-radius:12px;padding:24px;margin-bottom:24px;">
      <p style="font-size:15px;line-height:1.7;margin:0 0 16px;">Hi ${firstName},</p>
      <p style="font-size:15px;line-height:1.7;margin:0 0 16px;">You said yes to practicing with ${partnerFirstName} for your <strong>${sessionLabel}</strong>. ${partnerFirstName} didn't answer within the 3 days, so that match has closed.</p>
      <p style="font-size:15px;line-height:1.7;margin:0 0 16px;">You don't need to do anything. Because you answered, you are at the front of the queue, and I'll email you when I find someone else whose sit time fits yours.</p>
      <p style="font-size:15px;line-height:1.7;margin:0;">That can take a while. I only pair people whose sit times are within an hour of each other.</p>
    </div>
    <div style="text-align:center;padding:24px 0;border-top:1px solid #e8e4de;">
      <p style="font-size:15px;margin:0 0 8px;">Be happy,<br>Matt</p>
      <p style="font-size:13px;color:#6b6b6b;margin:0;"><a href="https://vipassana.cool" style="color:#8b7355;">vipassana.cool</a></p>
      ${unsubscribeUrl ? unsubscribeFooterHtml(unsubscribeUrl) : ""}
    </div>
  </div>
</body></html>`;
}

export function buildReactivationSubject(): string {
  return "Do you still want a practice buddy?";
}

/**
 * Sent once when a person is paused for ignoring two offer rounds in a row.
 * The button opens /reactivate, where a second click (a POST) puts them back in
 * the pool. The link itself changes nothing, so email-link prefetchers cannot
 * reactivate someone by accident.
 */
export function buildReactivationEmailHtml(
  recipient: WaitlistEntry,
  reactivateUrl: string,
  unsubscribeUrl?: string,
): string {
  const firstName = recipient.name?.split(/\s+/)[0] || "there";

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#faf9f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#2c2c2c;">
  <div style="max-width:600px;margin:0 auto;padding:40px 24px;">
    <div style="text-align:center;margin-bottom:32px;">
      <p style="font-size:12px;text-transform:uppercase;letter-spacing:2px;color:#8b7355;margin:0 0 8px;">Vipassana.cool</p>
      <h1 style="font-size:26px;font-weight:700;margin:0;line-height:1.3;">Do you still want a practice buddy?</h1>
    </div>
    <div style="background:#ffffff;border:1px solid #e8e4de;border-radius:12px;padding:24px;margin-bottom:24px;">
      <p style="font-size:15px;line-height:1.7;margin:0 0 16px;">Hi ${firstName},</p>
      <p style="font-size:15px;line-height:1.7;margin:0 0 16px;">The last practice buddy matches I sent you went unanswered, so I've paused new matches for you. Each match I send also goes to another meditator, who then waits 3 days for an answer.</p>
      <p style="font-size:15px;line-height:1.7;margin:0;">If you'd still like a buddy, use the button below and I'll start matching you again.</p>
    </div>
    <div style="text-align:center;margin-bottom:32px;">
      <a href="${reactivateUrl}" style="display:inline-block;background:#8b7355;color:#ffffff;padding:16px 32px;border-radius:8px;text-decoration:none;font-size:16px;font-weight:600;margin:8px 6px;">
        Yes, keep matching me &rarr;
      </a>
    </div>
    <p style="font-size:13px;line-height:1.6;color:#8a8a8a;margin:0 0 24px;text-align:center;">If you leave this email unanswered, you won't get any more match emails from me. You can rejoin any time at <a href="https://vipassana.cool/practice-buddy" style="color:#8b7355;">vipassana.cool/practice-buddy</a>.</p>
    <div style="text-align:center;padding:24px 0;border-top:1px solid #e8e4de;">
      <p style="font-size:15px;margin:0 0 8px;">Be happy,<br>Matt</p>
      <p style="font-size:13px;color:#6b6b6b;margin:0;"><a href="https://vipassana.cool" style="color:#8b7355;">vipassana.cool</a></p>
      ${unsubscribeUrl ? unsubscribeFooterHtml(unsubscribeUrl) : ""}
    </div>
  </div>
</body></html>`;
}
