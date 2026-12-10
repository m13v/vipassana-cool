import { neon } from "@neondatabase/serverless";
import { shouldPause } from "./pause-rule";

function getSql() {
  return neon(process.env.DATABASE_URL!);
}

// Best-effort cleanup of the Google Calendar event attached to a match when
// the match transitions to a terminal state (ended/expired/declined). Imports
// are dynamic to avoid pulling Google API code into modules that don't need it
// (e.g. test or build-time consumers of db types). Always silenced — calendar
// API errors must NOT break DB status transitions, and we use sendUpdates=none
// so users don't get cancellation emails for matches they've already moved past.
async function silentlyDeleteMatchCalendarEvent(matchId: string): Promise<void> {
  try {
    const sql = getSql();
    const rows = await sql`SELECT calendar_event_id FROM matches WHERE id = ${matchId}`;
    const eventId = rows[0]?.calendar_event_id as string | null | undefined;
    if (!eventId || eventId === "__claiming__") return;
    const { deleteCalendarEvent } = await import("./google-meet");
    await deleteCalendarEvent(eventId, "none");
    // Null the column so we don't try to delete the same event twice if the
    // status transitions through multiple terminal states.
    await sql`UPDATE matches SET calendar_event_id = NULL WHERE id = ${matchId} AND calendar_event_id = ${eventId}`;
    await sql`
      INSERT INTO vipassana_activity_log (match_id, event_type, new_value, triggered_by, note)
      VALUES (${matchId}, 'meet_deleted', ${eventId}, 'system', 'silent cleanup on terminal status')
    `;
  } catch (err) {
    // Swallow — DB transition must not depend on Google Calendar API health.
    console.error(`silentlyDeleteMatchCalendarEvent(${matchId}) failed:`, err);
  }
}

export type WaitlistEntry = {
  id: string;
  email: string;
  name: string | null;
  phone: string | null;
  phone_method: string | null;
  is_old_student: string | null;
  is_goenka_tradition: string | null;
  timezone: string | null;
  city: string | null;
  frequency: string | null;
  morning_time: string | null;
  evening_time: string | null;
  days: string | null;
  session_duration: string | null;
  has_maintained_practice: string | null;
  practice_length: string | null;
  requested_match_id: string | null;
  research_notes: string | null;
  morning_utc: string | null;
  evening_utc: string | null;
  status: string;
  pass_count: number;
  contact_count: number;
  unsubscribed: boolean;
  unsubscribe_token: string | null;
  // Pause rule (see src/lib/pause-rule.ts). Optional because older callers and
  // test fixtures build WaitlistEntry objects without them.
  ignored_streak?: number;
  pause_reason?: string | null; // 'ignored' | 'bounced' while status = 'paused'
  paused_at?: string | null;
  reactivation_sent_at?: string | null;
  created_at: string | null;
  updated_at: string | null;
};

export type Match = {
  id: string;
  person_a_id: string;
  person_b_id: string;
  person_a_session: string | null; // 'morning' or 'evening'
  person_b_session: string | null; // 'morning' or 'evening'
  status: string;
  created_at: string | null;
  notes: string | null;
  person_a_token: string | null;
  person_b_token: string | null;
  person_a_confirmed: boolean;
  person_b_confirmed: boolean;
  declined_by_id: string | null;
  calendar_event_id: string | null;
  calendar_rsvp_a: string | null;
  calendar_rsvp_b: string | null;
};

function tzOffsetMinutes(tz: string): number {
  if (!tz) return 0;
  const aliases: Record<string, string> = { "eastern time": "America/New_York", "est": "America/New_York", "pst": "America/Los_Angeles", "cst": "America/Chicago", "mst": "America/Denver" };
  const alias = aliases[tz.toLowerCase().trim()];
  if (alias) tz = alias;
  if (tz.startsWith("GMT") || tz.startsWith("UTC")) {
    const match = tz.match(/([+-])(\d{1,2})(?::(\d{2}))?/);
    if (!match) return 0;
    return (match[1] === "+" ? 1 : -1) * (parseInt(match[2]) * 60 + parseInt(match[3] || "0"));
  }
  const gmtMatch = tz.match(/GMT\s*([+-])\s*(\d{1,2})(?::(\d{2}))?/i);
  if (gmtMatch) {
    return (gmtMatch[1] === "+" ? 1 : -1) * (parseInt(gmtMatch[2]) * 60 + parseInt(gmtMatch[3] || "0"));
  }
  try {
    // Use Intl.DateTimeFormat to reliably extract the UTC offset for an IANA timezone
    const fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "shortOffset" });
    const parts = fmt.formatToParts(new Date());
    const tzPart = parts.find(p => p.type === "timeZoneName")?.value || "";
    // tzPart looks like "GMT+1", "GMT-5", "GMT+5:30", "GMT"
    const offsetMatch = tzPart.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
    if (!offsetMatch) return 0; // "GMT" with no offset = UTC
    return (offsetMatch[1] === "+" ? 1 : -1) * (parseInt(offsetMatch[2]) * 60 + parseInt(offsetMatch[3] || "0"));
  } catch { return 0; }
}

export function toUtcTime(localTime: string | null, timezone: string | null): string | null {
  if (!localTime || !timezone) return null;
  const [h, m] = localTime.split(":").map(Number);
  if (isNaN(h)) return null;
  const utcMins = (((h * 60 + (m || 0)) - tzOffsetMinutes(timezone)) % 1440 + 1440) % 1440;
  return `${String(Math.floor(utcMins / 60)).padStart(2, "0")}:${String(utcMins % 60).padStart(2, "0")}`;
}

/**
 * Reverse of toUtcTime: convert a stored UTC "HH:MM" back to the person's local
 * clock time. Used when the local-time column is blank but the UTC column is set
 * (legacy rows where a re-sync wiped morning_time/evening_time but the derived
 * morning_utc/evening_utc stuck). Lets us recover the true local time-of-day so
 * emails and the "morning/afternoon/evening" label reflect reality.
 */
export function utcToLocalTime(utcTime: string | null, timezone: string | null): string | null {
  if (!utcTime || !timezone) return null;
  const [h, m] = utcTime.split(":").map(Number);
  if (isNaN(h)) return null;
  const localMins = (((h * 60 + (m || 0)) + tzOffsetMinutes(timezone)) % 1440 + 1440) % 1440;
  return `${String(Math.floor(localMins / 60)).padStart(2, "0")}:${String(localMins % 60).padStart(2, "0")}`;
}

export async function getAllEntries(): Promise<WaitlistEntry[]> {
  const sql = getSql();
  const rows = await sql`SELECT * FROM waitlist_entries WHERE unsubscribed = false ORDER BY created_at DESC`;
  return rows as WaitlistEntry[];
}

export async function getPendingEntries(): Promise<WaitlistEntry[]> {
  const sql = getSql();
  const rows = await sql`SELECT * FROM waitlist_entries WHERE status = 'pending' ORDER BY created_at DESC`;
  return rows as WaitlistEntry[];
}

export async function getEntry(id: string): Promise<WaitlistEntry | undefined> {
  const sql = getSql();
  const rows = await sql`SELECT * FROM waitlist_entries WHERE id = ${id}`;
  return rows[0] as WaitlistEntry | undefined;
}

export async function getEntryByEmail(email: string): Promise<WaitlistEntry | undefined> {
  const sql = getSql();
  const rows = await sql`SELECT * FROM waitlist_entries WHERE email = ${email}`;
  return rows[0] as WaitlistEntry | undefined;
}

export async function upsertEntry(entry: Omit<WaitlistEntry, "status" | "updated_at" | "pass_count" | "contact_count" | "morning_utc" | "evening_utc" | "unsubscribed" | "unsubscribe_token" | "ignored_streak" | "pause_reason" | "paused_at" | "reactivation_sent_at">): Promise<void> {
  const sql = getSql();
  const now = new Date().toISOString();
  // Normalize blank time strings to NULL so a re-sync that omits a sit time can't
  // overwrite an existing good value: COALESCE only treats NULL (not "") as
  // "missing". This is what corrupted morning_time for legacy rows while the
  // derived morning_utc stuck around.
  const morningTime = entry.morning_time || null;
  const eveningTime = entry.evening_time || null;
  const morningUtc = toUtcTime(morningTime, entry.timezone);
  const eveningUtc = toUtcTime(eveningTime, entry.timezone);
  const unsubToken = crypto.randomUUID();
  await sql`
    INSERT INTO waitlist_entries (id, email, name, phone, phone_method, is_old_student, is_goenka_tradition, timezone, city, frequency, morning_time, evening_time, days, session_duration, has_maintained_practice, practice_length, requested_match_id, research_notes, morning_utc, evening_utc, status, unsubscribe_token, created_at, updated_at)
    VALUES (${entry.id}, ${entry.email}, ${entry.name}, ${entry.phone}, ${entry.phone_method}, ${entry.is_old_student}, ${entry.is_goenka_tradition}, ${entry.timezone}, ${entry.city}, ${entry.frequency}, ${morningTime}, ${eveningTime}, ${entry.days}, ${entry.session_duration}, ${entry.has_maintained_practice}, ${entry.practice_length}, ${entry.requested_match_id}, ${entry.research_notes}, ${morningUtc}, ${eveningUtc}, 'pending', ${unsubToken}, ${entry.created_at}, ${now})
    ON CONFLICT(email) DO UPDATE SET
      name = COALESCE(EXCLUDED.name, waitlist_entries.name),
      phone = COALESCE(EXCLUDED.phone, waitlist_entries.phone),
      phone_method = COALESCE(EXCLUDED.phone_method, waitlist_entries.phone_method),
      is_old_student = COALESCE(EXCLUDED.is_old_student, waitlist_entries.is_old_student),
      is_goenka_tradition = COALESCE(EXCLUDED.is_goenka_tradition, waitlist_entries.is_goenka_tradition),
      timezone = COALESCE(EXCLUDED.timezone, waitlist_entries.timezone),
      city = COALESCE(EXCLUDED.city, waitlist_entries.city),
      frequency = COALESCE(EXCLUDED.frequency, waitlist_entries.frequency),
      morning_time = COALESCE(EXCLUDED.morning_time, waitlist_entries.morning_time),
      evening_time = COALESCE(EXCLUDED.evening_time, waitlist_entries.evening_time),
      days = COALESCE(EXCLUDED.days, waitlist_entries.days),
      session_duration = COALESCE(EXCLUDED.session_duration, waitlist_entries.session_duration),
      has_maintained_practice = COALESCE(EXCLUDED.has_maintained_practice, waitlist_entries.has_maintained_practice),
      practice_length = COALESCE(EXCLUDED.practice_length, waitlist_entries.practice_length),
      requested_match_id = COALESCE(EXCLUDED.requested_match_id, waitlist_entries.requested_match_id),
      research_notes = COALESCE(waitlist_entries.research_notes, EXCLUDED.research_notes),
      morning_utc = COALESCE(EXCLUDED.morning_utc, waitlist_entries.morning_utc),
      evening_utc = COALESCE(EXCLUDED.evening_utc, waitlist_entries.evening_utc),
      updated_at = ${now}
  `;
}

export async function updateEntryStatus(
  id: string,
  status: string,
  triggeredBy = "system",
  matchId?: string,
  note?: string,
  incrementPassCount = false,
): Promise<void> {
  const sql = getSql();
  const current = await sql`SELECT status FROM waitlist_entries WHERE id = ${id}`;
  const oldStatus = current[0]?.status ?? null;
  // 'settled' is a sticky, explicit "I already have a buddy — stop matching me"
  // state. Automated recyclers (cron sweeps, a partner's decline, match-ended
  // transitions) must NOT drag a settled person back into the matching pool.
  // Only an explicit admin action can move them out of 'settled'.
  const RECYCLE_STATUSES = new Set(["ready", "pending", "contacted"]);
  if (oldStatus === "settled" && RECYCLE_STATUSES.has(status) && triggeredBy !== "admin") {
    return;
  }
  // 'paused' is also sticky: the person ignored two offer rounds in a row (or
  // their address bounced). Cron sweeps and a partner's decline must not put
  // them back in the pool. Only the person themself (reactivation link, form
  // re-submit, or a click on an offer, see recordOfferClick) or an admin can.
  if (oldStatus === "paused" && RECYCLE_STATUSES.has(status) && !UNPAUSE_TRIGGERS.has(triggeredBy)) {
    return;
  }
  if (incrementPassCount || status === "passed") {
    await sql`UPDATE waitlist_entries SET status = ${status}, pass_count = COALESCE(pass_count, 0) + 1, updated_at = ${new Date().toISOString()} WHERE id = ${id}`;
  } else if (status === "contacted") {
    await sql`UPDATE waitlist_entries SET status = ${status}, contact_count = contact_count + 1, updated_at = ${new Date().toISOString()} WHERE id = ${id}`;
  } else {
    await sql`UPDATE waitlist_entries SET status = ${status}, updated_at = ${new Date().toISOString()} WHERE id = ${id}`;
  }
  if (oldStatus === "paused" && status !== "paused") {
    await sql`UPDATE waitlist_entries SET pause_reason = NULL, paused_at = NULL WHERE id = ${id}`;
  }
  await sql`
    INSERT INTO vipassana_activity_log (person_id, match_id, event_type, old_value, new_value, triggered_by, note)
    VALUES (${id}, ${matchId ?? null}, 'status_change', ${oldStatus}, ${status}, ${triggeredBy}, ${note ?? null})
  `;
}

// Triggers allowed to move a person out of 'paused' via updateEntryStatus.
const UNPAUSE_TRIGGERS = new Set(["admin", "reactivation", "resignup"]);

// Statuses a person can be paused from. Never pause someone who is matched,
// settled, or unsubscribed.
const PAUSABLE_STATUSES = ["pending", "ready", "contacted"];

// Remove a person from the matching pool. reason = 'ignored' (two offer rounds
// with no click) or 'bounced' (their address rejected our email). Returns true
// if this call paused them, false if they were not in a pausable status.
export async function pausePerson(
  id: string,
  reason: "ignored" | "bounced",
  triggeredBy = "cron",
  matchId?: string,
  note?: string,
): Promise<boolean> {
  const sql = getSql();
  const current = await sql`SELECT status FROM waitlist_entries WHERE id = ${id}`;
  const status = current[0]?.status as string | undefined;
  if (!status || !PAUSABLE_STATUSES.includes(status)) return false;
  await updateEntryStatus(id, "paused", triggeredBy, matchId, note ?? `paused: ${reason}`);
  await sql`UPDATE waitlist_entries SET pause_reason = ${reason}, paused_at = ${new Date().toISOString()} WHERE id = ${id}`;
  return true;
}

// The person clicked yes or no on an offer: they are active. Reset the ignore
// streak, and if they were paused, put them back in the pool. Call this BEFORE
// the status update that follows the click.
export async function recordOfferClick(id: string, matchId?: string): Promise<void> {
  const sql = getSql();
  const current = await sql`SELECT status FROM waitlist_entries WHERE id = ${id}`;
  await sql`UPDATE waitlist_entries SET ignored_streak = 0 WHERE id = ${id}`;
  if (current[0]?.status === "paused") {
    await updateEntryStatus(id, "ready", "reactivation", matchId, "clicked an offer while paused");
  }
}

// One ignored offer round. Returns the new streak.
export async function incrementIgnoredStreak(id: string): Promise<number> {
  const sql = getSql();
  const rows = await sql`
    UPDATE waitlist_entries SET ignored_streak = COALESCE(ignored_streak, 0) + 1
    WHERE id = ${id} RETURNING ignored_streak
  `;
  return (rows[0]?.ignored_streak as number | undefined) ?? 0;
}

// Put a paused person back in the pool as 'ready' (they just told us they want
// a match, so they skip the cooldown). Returns false if they were not paused.
export async function reactivatePerson(id: string, triggeredBy: "reactivation" | "resignup" | "admin" = "reactivation", note?: string): Promise<boolean> {
  const sql = getSql();
  const current = await sql`SELECT status FROM waitlist_entries WHERE id = ${id}`;
  if (current[0]?.status !== "paused") return false;
  await sql`UPDATE waitlist_entries SET ignored_streak = 0 WHERE id = ${id}`;
  await updateEntryStatus(id, "ready", triggeredBy, undefined, note ?? "reactivated");
  return true;
}

export async function getEntryByUnsubscribeToken(token: string): Promise<WaitlistEntry | undefined> {
  const sql = getSql();
  const rows = await sql`SELECT * FROM waitlist_entries WHERE unsubscribe_token = ${token} LIMIT 1`;
  return rows[0] as WaitlistEntry | undefined;
}

export async function markReactivationSent(id: string): Promise<void> {
  const sql = getSql();
  await sql`UPDATE waitlist_entries SET reactivation_sent_at = ${new Date().toISOString()} WHERE id = ${id}`;
}

// Explicit "I already have a buddy — stop matching me" off-switch. Sets the
// person to the sticky 'settled' status, which the auto-match candidate pool
// (status IN 'pending','ready') excludes, so they get no new proposals. Unlike
// 'unsubscribed', their email keeps working (weekly digest, admin replies).
// Use this for people who tell us in plain words they're set with a partner
// (on-platform or off), e.g. Tim + Philippe sitting off-platform at 6am.
export async function markSettled(personId: string, note = "settled: already has a buddy", triggeredBy = "admin"): Promise<void> {
  await updateEntryStatus(personId, "settled", triggeredBy, undefined, note);
}

export async function getAllMatches(): Promise<(Match & { person_a: WaitlistEntry; person_b: WaitlistEntry })[]> {
  const sql = getSql();
  const matches = await sql`SELECT * FROM matches ORDER BY created_at DESC` as Match[];
  const result = [];
  for (const m of matches) {
    const personA = await getEntry(m.person_a_id);
    const personB = await getEntry(m.person_b_id);
    if (personA && personB) {
      result.push({ ...m, person_a: personA, person_b: personB });
    }
  }
  return result;
}

export type MatchEngagement = {
  matchId: string;
  replyA: boolean;
  replyB: boolean;
  meetClicksA: number;
  meetClicksB: number;
};

// Batch-fetch engagement signals (intro replies, meet clicks) for a list of matches.
// Uses aggregate queries grouped by match_id and person_id (one query per signal type), not N per match.
export async function getMatchEngagement(
  matches: { id: string; person_a_id: string; person_b_id: string }[]
): Promise<Map<string, MatchEngagement>> {
  const sql = getSql();
  const byMatch = new Map<string, MatchEngagement>();
  for (const m of matches) {
    byMatch.set(m.id, {
      matchId: m.id,
      replyA: false,
      replyB: false,
      meetClicksA: 0,
      meetClicksB: 0,
    });
  }
  if (matches.length === 0) return byMatch;

  const matchIds = matches.map((m) => m.id);
  const sides = new Map<string, { a: string; b: string }>();
  for (const m of matches) sides.set(m.id, { a: m.person_a_id, b: m.person_b_id });

  // 1. Intro replies from vipassana_activity_log (event_type='email_reply' with match_id set).
  try {
    const replyRows = await sql`
      SELECT match_id, person_id
      FROM vipassana_activity_log
      WHERE event_type = 'email_reply'
        AND match_id = ANY(${matchIds})
    ` as { match_id: string; person_id: string }[];
    for (const r of replyRows) {
      const eng = byMatch.get(r.match_id);
      const side = sides.get(r.match_id);
      if (!eng || !side) continue;
      if (r.person_id === side.a) eng.replyA = true;
      else if (r.person_id === side.b) eng.replyB = true;
    }
  } catch (err) {
    console.warn("getMatchEngagement: failed to query activity log for replies:", err);
  }

  // 2. Meet click counts grouped by (match_id, person_id).
  try {
    const clickRows = await sql`
      SELECT match_id, person_id, COUNT(*)::int AS click_count
      FROM meet_clicks
      WHERE match_id = ANY(${matchIds})
      GROUP BY match_id, person_id
    ` as { match_id: string; person_id: string; click_count: number }[];
    for (const r of clickRows) {
      const eng = byMatch.get(r.match_id);
      const side = sides.get(r.match_id);
      if (!eng || !side) continue;
      if (r.person_id === side.a) eng.meetClicksA = r.click_count;
      else if (r.person_id === side.b) eng.meetClicksB = r.click_count;
    }
  } catch (err) {
    console.warn("getMatchEngagement: failed to query meet_clicks:", err);
  }

  return byMatch;
}

async function assertPairHasNoHistory(personAId: string, personBId: string): Promise<void> {
  const sql = getSql();
  const prior = await sql`
    SELECT 1 FROM matches
    WHERE (person_a_id = ${personAId} AND person_b_id = ${personBId})
       OR (person_a_id = ${personBId} AND person_b_id = ${personAId})
    LIMIT 1
  `;
  if (prior.length > 0) {
    throw new Error("This pair has been matched before. Choose different partners.");
  }
}

export async function createMatch(personAId: string, personBId: string, sessionA = "morning", sessionB = "morning"): Promise<Match> {
  await assertPairHasNoHistory(personAId, personBId);
  const sql = getSql();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await sql`INSERT INTO matches (id, person_a_id, person_b_id, person_a_session, person_b_session, status, created_at) VALUES (${id}, ${personAId}, ${personBId}, ${sessionA}, ${sessionB}, 'pending', ${now})`;
  await sql`INSERT INTO vipassana_activity_log (person_id, match_id, event_type, new_value, triggered_by) VALUES (${personAId}, ${id}, 'match_created', 'pending', 'admin')`;
  await sql`INSERT INTO vipassana_activity_log (person_id, match_id, event_type, new_value, triggered_by) VALUES (${personBId}, ${id}, 'match_created', 'pending', 'admin')`;
  await updateEntryStatus(personAId, "matched", "admin", id);
  await updateEntryStatus(personBId, "matched", "admin", id);
  return { id, person_a_id: personAId, person_b_id: personBId, person_a_session: sessionA, person_b_session: sessionB, status: "pending", created_at: now, notes: null, person_a_token: null, person_b_token: null, person_a_confirmed: false, person_b_confirmed: false, declined_by_id: null, calendar_event_id: null, calendar_rsvp_a: null, calendar_rsvp_b: null };
}

// End all active matches for a person. Sets matches to "ended" and partners back to "ready".
export async function endActiveMatches(personId: string, note?: string): Promise<void> {
  const sql = getSql();
  const rows = await sql`
    SELECT id, person_a_id, person_b_id FROM matches
    WHERE (person_a_id = ${personId} OR person_b_id = ${personId})
      AND status IN ('confirming', 'pending', 'replied', 'scheduling', 'active')
  `;
  for (const row of rows) {
    const partnerId = (row.person_a_id as string) === personId ? row.person_b_id as string : row.person_a_id as string;
    await updateMatchStatus(row.id as string, "ended", "system");
    // updateMatchStatus("ended") already sets both people to "ready",
    // but the caller will override the re-submitter's status to "pending" after this
  }
}

export async function updateMatchStatus(id: string, status: string, triggeredBy = "system"): Promise<void> {
  const sql = getSql();
  const current = await sql`SELECT status FROM matches WHERE id = ${id}`;
  const oldStatus = current[0]?.status ?? null;
  await sql`UPDATE matches SET status = ${status} WHERE id = ${id}`;
  await sql`
    INSERT INTO vipassana_activity_log (match_id, event_type, old_value, new_value, triggered_by)
    VALUES (${id}, 'match_status_change', ${oldStatus}, ${status}, ${triggeredBy})
  `;
  if (status === "ended") {
    const rows = await sql`SELECT * FROM matches WHERE id = ${id}`;
    const match = rows[0] as Match | undefined;
    if (match) {
      await updateEntryStatus(match.person_a_id, "ready", triggeredBy, id, "match ended");
      await updateEntryStatus(match.person_b_id, "ready", triggeredBy, id, "match ended");
    }
  }
  // Clean up the Google Calendar event whenever a match enters a terminal
  // state so users stop seeing daily phantom Meet events with strangers they
  // already passed on. Silent (sendUpdates=none) — no cancellation emails.
  if (status === "ended" || status === "expired" || status === "declined") {
    await silentlyDeleteMatchCalendarEvent(id);
  }
}

// Decline a match: record who said no.
// Decliner → ready (they engaged by responding — "passed" is about the pair, not the person).
// Partner → ready if they had confirmed, pending if they hadn't.
//
// Returns true if this call actually performed the decline (first time), false if the
// match was already declined (idempotent no-op for duplicate "no" clicks from email-link
// prefetchers / double-click). Callers should use the return value to decide whether
// to send the admin notification email, preventing duplicate admin spam.
export async function declineMatch(matchId: string, declinerId: string): Promise<boolean> {
  const sql = getSql();
  // Atomic claim: only flip to 'declined' if not already declined. Returns the prior
  // status iff the row was changed, otherwise nothing.
  const claim = await sql`
    UPDATE matches
    SET status = 'declined', declined_by_id = ${declinerId}
    WHERE id = ${matchId} AND status <> 'declined'
    RETURNING (SELECT status FROM matches WHERE id = ${matchId}) AS new_status,
              person_a_id, person_b_id, person_a_confirmed, person_b_confirmed
  `;
  if (claim.length === 0) {
    // Already declined — duplicate request, do nothing.
    return false;
  }
  // Look up old status for the activity log. We can't capture it inside the UPDATE
  // RETURNING because RETURNING reflects post-update values; do a follow-up read of
  // the activity log's last status_change for this match instead, or just record the
  // transition with a generic prior label. Keep it simple: log "→ declined" without a
  // precise old value (the activity log already has the prior state from earlier rows).
  await sql`
    INSERT INTO vipassana_activity_log (match_id, event_type, new_value, triggered_by)
    VALUES (${matchId}, 'match_status_change', 'declined', 'user_click')
  `;
  const match = claim[0] as { person_a_id: string; person_b_id: string; person_a_confirmed: boolean; person_b_confirmed: boolean } | undefined;
  if (!match) return true;
  const isA = match.person_a_id === declinerId;
  const partnerId = isA ? match.person_b_id : match.person_a_id;
  const partnerConfirmed = isA ? match.person_b_confirmed : match.person_a_confirmed;
  await recordOfferClick(declinerId, matchId);
  await updateEntryStatus(declinerId, "ready", "user_click", matchId, "clicked no on confirmation", true);
  await updateEntryStatus(partnerId, partnerConfirmed ? "ready" : "pending", "user_click", matchId, "partner declined");
  // Silent calendar cleanup on decline (no cancellation email; the user already
  // moved past this match by saying no, and the partner doesn't need to be told).
  await silentlyDeleteMatchCalendarEvent(matchId);
  return true;
}

export async function createMatchWithTokens(personAId: string, personBId: string, sessionA = "morning", sessionB = "morning"): Promise<Match> {
  await assertPairHasNoHistory(personAId, personBId);
  const sql = getSql();
  const id = crypto.randomUUID();
  const tokenA = crypto.randomUUID();
  const tokenB = crypto.randomUUID();
  const now = new Date().toISOString();
  await sql`
    INSERT INTO matches (id, person_a_id, person_b_id, person_a_session, person_b_session, status, created_at, person_a_token, person_b_token, person_a_confirmed, person_b_confirmed)
    VALUES (${id}, ${personAId}, ${personBId}, ${sessionA}, ${sessionB}, 'confirming', ${now}, ${tokenA}, ${tokenB}, false, false)
  `;
  await sql`INSERT INTO vipassana_activity_log (person_id, match_id, event_type, new_value, triggered_by) VALUES (${personAId}, ${id}, 'match_created', 'confirming', 'admin')`;
  await sql`INSERT INTO vipassana_activity_log (person_id, match_id, event_type, new_value, triggered_by) VALUES (${personBId}, ${id}, 'match_created', 'confirming', 'admin')`;
  return { id, person_a_id: personAId, person_b_id: personBId, person_a_session: sessionA, person_b_session: sessionB, status: "confirming", created_at: now, notes: null, person_a_token: tokenA, person_b_token: tokenB, person_a_confirmed: false, person_b_confirmed: false, declined_by_id: null, calendar_event_id: null, calendar_rsvp_a: null, calendar_rsvp_b: null };
}

// Auto-advance match status when an inbound email is received from a matched person:
// pending → replied (one person replied)
// replied → active (both people have replied)
// Does not downgrade statuses that are already more advanced (active, ended, etc.)
// Also logs an `email_reply` activity row (linked to match_id when possible) so
// the activity log stays consistent with historical behavior.
export async function advanceMatchOnReply(fromEmail: string, subject?: string): Promise<void> {
  const sql = getSql();

  // Resolve sender's person_id via waitlist_entries (needed for activity log).
  const senderRows = await sql`
    SELECT id FROM waitlist_entries WHERE email = ${fromEmail} LIMIT 1
  ` as { id: string }[];
  if (senderRows.length === 0) {
    console.warn("[advanceMatchOnReply] no waitlist_entry for", fromEmail, "; skipping activity log");
    return;
  }
  const senderId = senderRows[0].id;

  const matches = await sql`
    SELECT m.id, m.status,
           a.email AS email_a, b.email AS email_b
    FROM matches m
    JOIN waitlist_entries a ON a.id = m.person_a_id
    JOIN waitlist_entries b ON b.id = m.person_b_id
    WHERE (a.email = ${fromEmail} OR b.email = ${fromEmail})
      AND m.status IN ('pending', 'replied')
  ` as { id: string; status: string; email_a: string; email_b: string }[];

  if (matches.length === 0) {
    // No pending/replied match for sender (e.g., reply to closed match, or no match).
    // Still insert an email_reply row with match_id=null for log consistency.
    await sql`INSERT INTO vipassana_activity_log (person_id, match_id, event_type, triggered_by, note) VALUES (${senderId}, ${null}, 'email_reply', 'user', ${subject ?? null})`;
    return;
  }

  for (const match of matches) {
    const otherEmail = match.email_a === fromEmail ? match.email_b : match.email_a;

    const otherReplied = await sql`
      SELECT 1 FROM vipassana_emails
      WHERE direction = 'inbound' AND from_email = ${otherEmail}
      LIMIT 1
    `;

    if (otherReplied.length > 0) {
      await updateMatchStatus(match.id, "active", "system");
    } else if (match.status === "pending") {
      await updateMatchStatus(match.id, "replied", "system");
    }

    await sql`INSERT INTO vipassana_activity_log (person_id, match_id, event_type, triggered_by, note) VALUES (${senderId}, ${match.id}, 'email_reply', 'user', ${subject ?? null})`;
  }
}

// Sweep stale 'pending' matches that never advanced via email reply.
// Distinguishes by whether either side ever confirmed:
//   - Both confirmed: real bond that didn't take off → 'ended' (still blocks re-pairing).
//   - Neither confirmed: legacy/unengaged row → 'expired'. The people return
//     to the pool for fresh candidates, but this specific pair remains blocked.
// In both cases the match closes and both participants return to 'ready'.
//
// Engagement protection (added 2026-05-11): if BOTH partners have at least one
// click on their personal Meet tracking URL (i.e. they're showing up to sit
// together), skip expiry entirely. Single-side clicks are still a ghost — the
// click-er is engaged but their partner hasn't shown up. Expire those normally.
export async function endStalePendingMatches(days: number = 14): Promise<{
  endedCount: number;
  expiredCount: number;
  skippedCount: number;
  endedMatches: { id: string; person_a_name: string | null; person_b_name: string | null }[];
  expiredMatches: { id: string; person_a_name: string | null; person_b_name: string | null }[];
  skippedMatches: { id: string; person_a_name: string | null; person_b_name: string | null }[];
}> {
  const sql = getSql();
  const rows = await sql`
    SELECT m.id, m.person_a_id, m.person_b_id, m.person_a_confirmed, m.person_b_confirmed,
           a.name as person_a_name, b.name as person_b_name,
           EXISTS(
             SELECT 1 FROM meet_clicks mc
             JOIN meet_links ml ON ml.token = mc.token
             WHERE ml.match_id = m.id AND ml.person_id = m.person_a_id
           ) AS person_a_clicked_meet,
           EXISTS(
             SELECT 1 FROM meet_clicks mc
             JOIN meet_links ml ON ml.token = mc.token
             WHERE ml.match_id = m.id AND ml.person_id = m.person_b_id
           ) AS person_b_clicked_meet
    FROM matches m
    JOIN waitlist_entries a ON a.id = m.person_a_id
    JOIN waitlist_entries b ON b.id = m.person_b_id
    WHERE m.status = 'pending'
      AND m.created_at < NOW() - make_interval(days => ${days})
  `;
  const endedMatches: { id: string; person_a_name: string | null; person_b_name: string | null }[] = [];
  const expiredMatches: { id: string; person_a_name: string | null; person_b_name: string | null }[] = [];
  const skippedMatches: { id: string; person_a_name: string | null; person_b_name: string | null }[] = [];
  for (const row of rows) {
    const summary = { id: row.id as string, person_a_name: row.person_a_name as string | null, person_b_name: row.person_b_name as string | null };
    // Skip expiry ONLY when both partners clicked their Meet link: that's the one
    // reliable on-platform signal that they're actually showing up to sit together.
    // NOTE: "both confirmed" (clicked yes on the proposal) is NOT sufficient — the
    // majority of both-confirmed pairs then never engage (one or both ghost), so
    // confirmation alone can't protect a match from recycling. Genuinely-settled
    // off-platform pairs (who confirm but never click Meet) must instead use the
    // explicit 'settled' off-switch on the person record; see markSettled.
    const bothClickedMeet = (row.person_a_clicked_meet as boolean) && (row.person_b_clicked_meet as boolean);
    if (bothClickedMeet) {
      skippedMatches.push(summary);
      continue;
    }
    const eitherConfirmed = (row.person_a_confirmed as boolean) || (row.person_b_confirmed as boolean);
    const newStatus = eitherConfirmed ? "ended" : "expired";
    await updateMatchStatus(row.id as string, newStatus, "cron");
    // 'ended' path triggers the entry → 'ready' transitions inside updateMatchStatus.
    // 'expired' does not, so do it manually here so people re-enter the pool.
    if (!eitherConfirmed) {
      await updateEntryStatus(row.person_a_id as string, "ready", "cron", row.id as string, "stale pending swept (no engagement)");
      await updateEntryStatus(row.person_b_id as string, "ready", "cron", row.id as string, "stale pending swept (no engagement)");
    }
    if (eitherConfirmed) endedMatches.push(summary);
    else expiredMatches.push(summary);
  }
  return { endedCount: endedMatches.length, expiredCount: expiredMatches.length, skippedCount: skippedMatches.length, endedMatches, expiredMatches, skippedMatches };
}

export type ExpiredSide = {
  matchId: string;
  person: WaitlistEntry;
  partner: WaitlistEntry;
  session: "morning" | "evening";
};

// Expire confirming matches older than the given number of days.
//
// Per side of each expired match:
//   - Clicked yes: back to 'ready'. If the partner never responded, the side is
//     returned in `oneSidedConfirmed` so the caller can tell them what happened.
//   - No click: one ignored offer round (counted at most once per person per
//     run, since a twice-a-day sitter can hold two offers from the same matcher
//     run). At IGNORE_PAUSE_THRESHOLD rounds in a row the person is paused and
//     returned in `newlyPaused` so the caller can send the reactivation email.
//     Otherwise they go back to 'pending'.
// Status changes are skipped for anyone with another open match.
//
// opts.matchIds limits the run to those matches (still subject to the age
// filter). Used by the end-to-end test so it never touches real matches.
export async function expireStaleMatches(days: number = 7, opts: { matchIds?: string[] } = {}): Promise<{
  expiredCount: number;
  expiredMatches: { id: string; person_a_name: string | null; person_b_name: string | null }[];
  oneSidedConfirmed: ExpiredSide[];
  newlyPaused: WaitlistEntry[];
}> {
  const sql = getSql();
  const onlyIds = opts.matchIds && opts.matchIds.length > 0 ? opts.matchIds : null;
  const rows = await sql`
    SELECT m.id, m.person_a_id, m.person_b_id, a.name as person_a_name, b.name as person_b_name
    FROM matches m
    JOIN waitlist_entries a ON a.id = m.person_a_id
    JOIN waitlist_entries b ON b.id = m.person_b_id
    WHERE m.status = 'confirming'
      AND m.created_at < NOW() - make_interval(days => ${days})
      AND (${onlyIds}::text[] IS NULL OR m.id::text = ANY(${onlyIds}::text[]))
  `;
  const expiredMatches: { id: string; person_a_name: string | null; person_b_name: string | null }[] = [];
  const oneSidedConfirmed: ExpiredSide[] = [];
  const newlyPaused: WaitlistEntry[] = [];
  const countedIgnore = new Set<string>();
  for (const row of rows) {
    const match = await sql`SELECT person_a_confirmed, person_b_confirmed, person_a_session, person_b_session FROM matches WHERE id = ${row.id as string}`;
    const m = match[0] as { person_a_confirmed: boolean; person_b_confirmed: boolean; person_a_session: string | null; person_b_session: string | null } | undefined;
    await updateMatchStatus(row.id as string, "expired", "cron");
    const sides = [
      { personId: row.person_a_id as string, partnerId: row.person_b_id as string, confirmed: !!m?.person_a_confirmed, partnerConfirmed: !!m?.person_b_confirmed, session: m?.person_a_session },
      { personId: row.person_b_id as string, partnerId: row.person_a_id as string, confirmed: !!m?.person_b_confirmed, partnerConfirmed: !!m?.person_a_confirmed, session: m?.person_b_session },
    ];
    for (const side of sides) {
      const { personId, confirmed } = side;

      let streak = 0;
      if (!confirmed && !countedIgnore.has(personId)) {
        countedIgnore.add(personId);
        streak = await incrementIgnoredStreak(personId);
      }

      if (confirmed && !side.partnerConfirmed) {
        const person = await getEntry(personId);
        const partner = await getEntry(side.partnerId);
        if (person && partner && !person.unsubscribed) {
          oneSidedConfirmed.push({
            matchId: row.id as string,
            person,
            partner,
            session: side.session === "evening" ? "evening" : "morning",
          });
        }
      }

      // Only reset person status if they don't have another active match for ANY session
      const otherActive = await sql`
        SELECT 1 FROM matches
        WHERE (person_a_id = ${personId} OR person_b_id = ${personId})
          AND status IN ('confirming', 'pending', 'replied', 'scheduling', 'active')
        LIMIT 1
      `;
      if (otherActive.length > 0) continue;

      if (confirmed) {
        await updateEntryStatus(personId, "ready", "cron", row.id as string, "match expired after " + days + " days (had confirmed)");
      } else if (shouldPause(streak)) {
        const paused = await pausePerson(personId, "ignored", "cron", row.id as string, `paused after ${streak} ignored offers in a row`);
        if (paused) {
          const person = await getEntry(personId);
          if (person && !person.unsubscribed) newlyPaused.push(person);
        }
      } else {
        await updateEntryStatus(personId, "pending", "cron", row.id as string, "match expired after " + days + " days");
      }
    }
    expiredMatches.push({ id: row.id as string, person_a_name: row.person_a_name as string | null, person_b_name: row.person_b_name as string | null });
  }
  return { expiredCount: expiredMatches.length, expiredMatches, oneSidedConfirmed, newlyPaused };
}

// Check if a specific session slot (person + morning/evening) is already in an active match.
// Returns the match ID if blocked, null if available.
export async function getActiveMatchForSession(personId: string, session: string): Promise<string | null> {
  const sql = getSql();
  const rows = await sql`
    SELECT id FROM matches
    WHERE status IN ('confirming', 'pending', 'replied', 'scheduling', 'active')
      AND (
        (person_a_id = ${personId} AND person_a_session = ${session})
        OR (person_b_id = ${personId} AND person_b_session = ${session})
      )
    LIMIT 1
  `;
  return rows.length > 0 ? (rows[0].id as string) : null;
}

// Returns person IDs that have had ANY prior match with this person, regardless
// of status or confirmation state. Pairing is one-shot: an expiry should get a
// fresh candidate, and an explicit decline must never recreate the same pair.
export async function getPriorMatchedIds(personId: string): Promise<string[]> {
  const sql = getSql();
  const rows = await sql`
    SELECT person_a_id, person_b_id FROM matches
    WHERE (person_a_id = ${personId} OR person_b_id = ${personId})
  `;
  return rows.map((r) =>
    r.person_a_id === personId ? r.person_b_id : r.person_a_id
  ) as string[];
}

export async function updateMatchCalendarEvent(matchId: string, calendarEventId: string): Promise<void> {
  const sql = getSql();
  await sql`UPDATE matches SET calendar_event_id = ${calendarEventId} WHERE id = ${matchId}`;
}

// Atomically claim the right to create a Google Meet event for this match.
// Returns true if this caller won the race, false if another concurrent request
// (e.g. duplicate "yes" clicks from email-link prefetchers) already claimed it.
// On success, calendar_event_id is set to a sentinel "__claiming__" placeholder
// which MUST be replaced with the real event ID via updateMatchCalendarEvent
// after Meet creation succeeds, OR cleared via releaseMeetCreationClaim on failure.
export async function claimMeetCreation(matchId: string): Promise<boolean> {
  const sql = getSql();
  const rows = await sql`
    UPDATE matches
    SET calendar_event_id = '__claiming__'
    WHERE id = ${matchId} AND calendar_event_id IS NULL
    RETURNING id
  `;
  return rows.length > 0;
}

// Release a Meet-creation claim (used when Meet creation fails so a later retry
// can succeed). Only clears the placeholder, never overwrites a real event ID.
export async function releaseMeetCreationClaim(matchId: string): Promise<void> {
  const sql = getSql();
  await sql`
    UPDATE matches
    SET calendar_event_id = NULL
    WHERE id = ${matchId} AND calendar_event_id = '__claiming__'
  `;
}

export async function updateMatchSuggestedUtc(matchId: string, suggestedUtcTime: string): Promise<void> {
  const sql = getSql();
  await sql`UPDATE matches SET suggested_utc_time = ${suggestedUtcTime} WHERE id = ${matchId}`;
}

export async function updateMatchRsvp(matchId: string, rsvpA: string, rsvpB: string): Promise<void> {
  const sql = getSql();
  await sql`UPDATE matches SET calendar_rsvp_a = ${rsvpA}, calendar_rsvp_b = ${rsvpB} WHERE id = ${matchId}`;
}

export async function getActiveMatchesWithCalendar(): Promise<(Match & { person_a_email: string; person_b_email: string })[]> {
  const sql = getSql();
  const rows = await sql`
    SELECT m.*, a.email as person_a_email, b.email as person_b_email
    FROM matches m
    JOIN waitlist_entries a ON a.id = m.person_a_id
    JOIN waitlist_entries b ON b.id = m.person_b_id
    WHERE m.calendar_event_id IS NOT NULL
      AND m.status IN ('pending', 'replied', 'active')
  `;
  return rows as (Match & { person_a_email: string; person_b_email: string })[];
}

export async function getMatchByToken(token: string): Promise<Match | undefined> {
  const sql = getSql();
  const rows = await sql`SELECT * FROM matches WHERE person_a_token = ${token} OR person_b_token = ${token} LIMIT 1`;
  return rows[0] as Match | undefined;
}

export async function confirmMatchPerson(matchId: string, side: "a" | "b"): Promise<{ bothConfirmed: boolean }> {
  const sql = getSql();
  if (side === "a") {
    await sql`UPDATE matches SET person_a_confirmed = true WHERE id = ${matchId}`;
  } else {
    await sql`UPDATE matches SET person_b_confirmed = true WHERE id = ${matchId}`;
  }
  const rows = await sql`SELECT person_a_confirmed, person_b_confirmed FROM matches WHERE id = ${matchId}`;
  const m = rows[0] as { person_a_confirmed: boolean; person_b_confirmed: boolean } | undefined;
  return { bothConfirmed: !!(m?.person_a_confirmed && m?.person_b_confirmed) };
}
