// This is a copy of the "smart-processor" Edge Function in Supabase.
// It runs once a day: reads Google Calendar, looks up each flight, saves it.
// If you change it in Supabase, paste the new version here too.

import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
);

webpush.setVapidDetails(
  Deno.env.get("VAPID_SUBJECT")!,
  Deno.env.get("VAPID_PUBLIC_KEY")!,
  Deno.env.get("VAPID_PRIVATE_KEY")!
);

// High urgency: phones deliver at once, even when asleep or saving battery. Kept for 12 hours if the phone is offline.
const PUSH_OPTIONS = { urgency: "high" as const, TTL: 12 * 3600 };

// Send a "something went wrong" alert to Josh's phones only
async function alertJosh(message: string) {
  const adminId = Deno.env.get("ADMIN_USER_ID");
  if (!adminId) return;
  const { data: subs } = await supabase.from("push_subscriptions").select("*").eq("user_id", adminId);
  for (const s of subs || []) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify({ title: "JoshTracker problem", body: message.slice(0, 200), tag: "admin" }),
        PUSH_OPTIONS
      );
    } catch { /* ignore */ }
  }
}

// STEP 1: Use the saved Google refresh token to get a short-lived access token
async function getGoogleAccessToken() {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: Deno.env.get("GOOGLE_CLIENT_ID")!,
      client_secret: Deno.env.get("GOOGLE_CLIENT_SECRET")!,
      refresh_token: Deno.env.get("GOOGLE_REFRESH_TOKEN")!,
      grant_type: "refresh_token",
    }),
  });
  const data = await res.json();
  if (!data.access_token) {
    throw new Error("Google login failed: " + (data.error || "unknown"));
  }
  return data.access_token;
}

// STEP 2: Get your upcoming calendar events
async function getCalendarEvents(accessToken: string) {
  const params = new URLSearchParams({
    timeMin: new Date().toISOString(),
    maxResults: "50",
    singleEvents: "true",
    orderBy: "startTime",
  });
  const res = await fetch(
    "https://www.googleapis.com/calendar/v3/calendars/primary/events?" + params,
    { headers: { Authorization: "Bearer " + accessToken } }
  );
  const data = await res.json();
  return data.items || [];
}

// STEP 3: Pull the flight number, origin airport, and date out of an event
function parseFlightEvent(event: any) {
  const summary = event.summary || "";
  const location = event.location || "";
  const startTime = event.start?.dateTime;

  const date = startTime ? startTime.split("T")[0] : null;

  const numberMatch = summary.match(/\(([A-Z]{2})\s?(\d{2,4})\)/);
  const flightNumber = numberMatch ? numberMatch[1] + numberMatch[2] : null;

  const originMatch = location.match(/([A-Z]{3})$/);
  const originCode = originMatch ? originMatch[1] : null;

  return { flightNumber, originCode, date, summary, traveler: whoseEvent(event), organizer: event.organizer?.email || event.creator?.email || "" };
}

// ---------- Whose event is it? ----------
// Arc's calendar is shared with Josh, so some of her trips show up in his calendar too.
// An event organized or created by Arc's email is hers. Any other event organized by someone else is skipped.
// If this guesses wrong, Josh fixes it in the app ("Arc's flight, not mine") and the sync remembers.
let ARC_EMAIL = "";
async function loadArcEmail() {
  const adminId = Deno.env.get("ADMIN_USER_ID");
  const { data } = await supabase.auth.admin.listUsers();
  const arc = (data?.users || []).find((u: any) => u.id !== adminId && u.app_metadata?.role !== "family");
  ARC_EMAIL = (arc?.email || "").toLowerCase();
}
function whoseEvent(event: any): "josh" | "arc" | "other" {
  const emails = [event.organizer?.email, event.creator?.email].filter(Boolean).map((e: string) => e.toLowerCase());
  if (ARC_EMAIL && emails.includes(ARC_EMAIL)) return "arc";
  if (event.organizer && event.organizer.self === false && event.organizer.email && !/calendar\.google\.com$/.test(event.organizer.email)) return "other";
  return "josh";
}


// ---------- Backup lookup: FlightAware ----------
// The main flight data (AeroDataBox) sometimes lists only the first leg of a flight number
// (example: WN1638 Midway → Detroit, but not Detroit → Baltimore). FlightAware has every leg,
// but only from 2 days before the flight. Costs 1 FlightAware call (+ free airport lookups).
function localString(utcIso: string, tz: string) {
  const d = new Date(utcIso);
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(d).map((x) => [x.type, x.value]));
  const asLocal = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  const off = Math.round((asLocal - Math.floor(d.getTime() / 60000) * 60000) / 60000);   // minutes
  const sign = off < 0 ? "-" : "+";
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, "0"), mm = String(Math.abs(off) % 60).padStart(2, "0");
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}${sign}${hh}:${mm}`;
}
async function airportSpot(iata: string) {
  try {
    const res = await fetch(`https://aerodatabox.p.rapidapi.com/airports/iata/${iata}`, {
      headers: { "X-RapidAPI-Key": Deno.env.get("AERODATABOX_API_KEY")!, "X-RapidAPI-Host": "aerodatabox.p.rapidapi.com" },
    });
    const a = res.ok ? await res.json() : null;
    return { lat: a?.location?.lat ?? null, lon: a?.location?.lon ?? null };
  } catch { return { lat: null, lon: null }; }
}
// Returns a flights row (without id) or null
async function lookupFlightAware(flightNumber: string, date: string, origin: string) {
  const key = Deno.env.get("FLIGHTAWARE_API_KEY");
  if (!key) return null;
  const start = new Date(Date.parse(`${date}T00:00:00Z`) - 86400000).toISOString().slice(0, 19) + "Z";
  const end = new Date(Date.parse(`${date}T00:00:00Z`) + 2 * 86400000).toISOString().slice(0, 19) + "Z";
  await supabase.from("api_calls").insert({ api: "flightaware" }).then(() => {}, () => {});
  const res = await fetch(`https://aeroapi.flightaware.com/aeroapi/flights/${encodeURIComponent(flightNumber)}?ident_type=designator&start=${start}&end=${end}`,
    { headers: { "x-apikey": key } });
  if (!res.ok) return null;
  const list = (await res.json())?.flights || [];
  const fl = list.find((x: any) => x.origin?.code_iata === origin && x.scheduled_out &&
    localString(x.scheduled_out, x.origin.timezone || "America/New_York").slice(0, 10) === date);
  if (!fl) return null;
  const dest = fl.destination?.code_iata;
  const [o, d] = await Promise.all([airportSpot(origin), airportSpot(dest)]);
  const arr = fl.scheduled_in || fl.scheduled_on;
  return {
    flightNumber,
    date,
    origin,
    destination: dest,
    originLat: o.lat, originLon: o.lon, destinationLat: d.lat, destinationLon: d.lon,
    departureUtc: fl.scheduled_out,
    departureLocal: localString(fl.scheduled_out, fl.origin.timezone || "America/New_York"),
    arrivalUtc: arr,
    arrivalLocal: localString(arr, fl.destination?.timezone || "America/New_York"),
    status: "Expected",
    aircraft: fl.aircraft_type || null,
    airline: fl.operator || null,
  };
}

// STEP 4: Look up the flight on AeroDataBox and save it
async function lookupAndSave(flight: any) {
  const res = await fetch(
    `https://aerodatabox.p.rapidapi.com/flights/number/${flight.flightNumber}/${flight.date}`,
    {
      headers: {
        "X-RapidAPI-Key": Deno.env.get("AERODATABOX_API_KEY")!,
        "X-RapidAPI-Host": "aerodatabox.p.rapidapi.com",
      },
    }
  );

  if (!res.ok) {
    return `${flight.flightNumber}: AeroDataBox error ${res.status}`;
  }

  const text = await res.text();
  const segments = text ? JSON.parse(text) : [];

  const seg = segments.find((s: any) => s.departure.airport.iata === flight.originCode);
  if (!seg) {
    // Backup: FlightAware (has every leg, from 2 days before the flight)
    const faRow = await lookupFlightAware(flight.flightNumber, flight.date, flight.originCode);
    if (faRow) {
      const { error } = await supabase.from("flights").upsert({ ...faRow, traveler: flight.traveler || "josh" }, { onConflict: "flightNumber,date,traveler" });
      if (error) return `${flight.flightNumber}: database error: ${error.message}`;
      return `${flight.flightNumber}: saved (${faRow.origin} to ${faRow.destination}, from FlightAware${flight.traveler === "arc" ? ", Arc's" : ""})`;
    }
    const from = segments.map((s: any) => `${s.departure.airport.iata}→${s.arrival.airport.iata}`).join(", ") || "nothing found";
    const daysAway = (Date.parse(`${flight.date}T12:00:00Z`) - Date.now()) / 86400000;
    if (daysAway > 1.5) {
      // Not an error yet: FlightAware only sees flights 2 days ahead. The next daily sync tries again.
      return `${flight.flightNumber} on ${flight.date}: waiting (main data shows only ${from}; FlightAware can see it 2 days before)`;
    }
    return `${flight.flightNumber} on ${flight.date}: no leg leaves ${flight.originCode} (the flight data shows: ${from})`;
  }

  const { error } = await supabase.from("flights").upsert(
    {
      flightNumber: flight.flightNumber,
      date: seg.departure.scheduledTime.local.split(" ")[0],
      origin: seg.departure.airport.iata,
      destination: seg.arrival.airport.iata,
      originLat: seg.departure.airport.location?.lat ?? null,
      originLon: seg.departure.airport.location?.lon ?? null,
      destinationLat: seg.arrival.airport.location?.lat ?? null,
      destinationLon: seg.arrival.airport.location?.lon ?? null,
      departureUtc: seg.departure.scheduledTime.utc,
      departureLocal: seg.departure.scheduledTime.local,
      arrivalUtc: seg.arrival.scheduledTime.utc,
      arrivalLocal: seg.arrival.scheduledTime.local,
      predictedArrivalUtc: seg.arrival.predictedTime?.utc || null,
      predictedArrivalLocal: seg.arrival.predictedTime?.local || null,
      status: seg.status,
      aircraft: seg.aircraft?.model || null,
      airline: seg.airline?.name || null,
      lastUpdatedUtc: seg.lastUpdatedUtc,
      traveler: flight.traveler || "josh",   // Josh's, or Arc's when the event is from her calendar
    },
    { onConflict: "flightNumber,date,traveler" }
  );

  if (error) {
    return `${flight.flightNumber}: database error: ${error.message}`;
  }
  return `${flight.flightNumber}: saved (${seg.departure.airport.iata} to ${seg.arrival.airport.iata}${flight.traveler === "arc" ? ", Arc's" : ""})`;
}

// ================= HOTEL STAYS =================
// Hotel bookings from Gmail are ALL-DAY events:
//   Title:    "Stay at DoubleTree by Hilton Hotel Reading"
//   Location: "701 Penn Street, Reading, PA 19601, USA"
//   Start:    { date: "2026-10-06" }   (check-in day)
//   End:      { date: "2026-10-09" }   (the day AFTER check-out: Google end dates are exclusive)
// So we add the usual hotel times: check-in 3 PM, check-out 11 AM, in the hotel's time zone.

const STATE_TZ: Record<string, string> = {
  CT: "America/New_York", DE: "America/New_York", DC: "America/New_York", FL: "America/New_York",
  GA: "America/New_York", IN: "America/Indiana/Indianapolis", KY: "America/New_York", ME: "America/New_York",
  MD: "America/New_York", MA: "America/New_York", MI: "America/Detroit", NH: "America/New_York",
  NJ: "America/New_York", NY: "America/New_York", NC: "America/New_York", OH: "America/New_York",
  PA: "America/New_York", RI: "America/New_York", SC: "America/New_York", VT: "America/New_York",
  VA: "America/New_York", WV: "America/New_York",
  AL: "America/Chicago", AR: "America/Chicago", IL: "America/Chicago", IA: "America/Chicago",
  KS: "America/Chicago", LA: "America/Chicago", MN: "America/Chicago", MS: "America/Chicago",
  MO: "America/Chicago", NE: "America/Chicago", ND: "America/Chicago", OK: "America/Chicago",
  SD: "America/Chicago", TN: "America/Chicago", TX: "America/Chicago", WI: "America/Chicago",
  AZ: "America/Phoenix", CO: "America/Denver", ID: "America/Boise", MT: "America/Denver",
  NM: "America/Denver", UT: "America/Denver", WY: "America/Denver",
  CA: "America/Los_Angeles", NV: "America/Los_Angeles", OR: "America/Los_Angeles", WA: "America/Los_Angeles",
  AK: "America/Anchorage", HI: "Pacific/Honolulu",
  // Canada (provinces and territories)
  ON: "America/Toronto", QC: "America/Toronto", NS: "America/Halifax", NB: "America/Moncton", PE: "America/Halifax",
  NL: "America/St_Johns", MB: "America/Winnipeg", SK: "America/Regina", AB: "America/Edmonton",
  BC: "America/Vancouver", YT: "America/Whitehorse", NT: "America/Yellowknife", NU: "America/Iqaluit",
};

// "2026-10-06" + 15 (3 PM) in a time zone → UTC ISO string
function localToUtc(day: string, hour: number, tz: string) {
  const [y, m, d] = day.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, hour, 0);
  const asUtc = Date.parse(new Date(guess).toLocaleString("en-US", { timeZone: "UTC" }));
  const asZone = Date.parse(new Date(guess).toLocaleString("en-US", { timeZone: tz }));
  return new Date(guess + (asUtc - asZone)).toISOString();
}

// "2026-10-09" → "2026-10-08"
function dayBefore(day: string) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

function parseStayEvent(event: any) {
  const hotel = (event.summary || "").replace(/^Stay at\s+/i, "").trim();
  const location = (event.location || "").replace(/[\u200B-\u200D\uFEFF]/g, "").replace(/\n/g, ", ").trim();   // Gmail adds invisible characters
  const parts = location.split(",").map((p: string) => p.trim()).filter(Boolean);
  // Find the "PA 19601" part (US) or the "ON M5V 2T6" part (Canada); the city is the part just before it
  let i = parts.findIndex((p: string) => /^[A-Z]{2}\s+\d{5}/.test(p) || /^[A-Z]{2}\s+[A-Z]\d[A-Z]\s?\d[A-Z]\d/i.test(p));
  // Anything else ("..., Toronto, ON, Canada" or another country): the province/state on its own, or the 2nd-to-last part
  if (i < 0) i = parts.findIndex((p: string, k: number) => k > 0 && /^[A-Z]{2}$/.test(p) && STATE_TZ[p]);
  const fallbackCity = i < 0 && parts.length >= 3 ? parts[parts.length - 2] : null;
  const city = i > 0 ? parts[i - 1] : fallbackCity;
  const state = i > 0 ? parts[i].slice(0, 2).toUpperCase() : null;
  const address = i > 0 ? parts.slice(Math.max(0, i - 2), i + 1).join(", ") : location;
  const tz = (state && STATE_TZ[state]) || "America/New_York";

  // Timed event: use its times. All-day event: 3 PM check-in, 11 AM check-out.
  const checkIn = event.start?.dateTime || (event.start?.date ? localToUtc(event.start.date, 15, tz) : null);
  const checkOut = event.end?.dateTime || (event.end?.date ? localToUtc(dayBefore(event.end.date), 11, tz) : null);

  return { eventId: event.id, hotel, address, city, state, checkIn, checkOut };
}

// Address to [lat, lon] with OpenStreetMap (free, no key). Once per new hotel.
async function geocode(query: string) {
  try {
    const res = await fetch(
      "https://nominatim.openstreetmap.org/search?" +
        new URLSearchParams({ q: query, format: "json", limit: "1", countrycodes: "us,ca" }),
      { headers: { "User-Agent": "JoshTracker/1.0 (personal flight tracker)" } }
    );
    const data = await res.json();
    if (data?.[0]) return { lat: Number(data[0].lat), lon: Number(data[0].lon) };
  } catch { /* fall through */ }
  return { lat: null, lon: null };
}

async function syncStays(events: any[]) {
  const results: string[] = [];
  const stayEvents = events.filter((e: any) => /^Stay at /i.test(e.summary || "") && whoseEvent(e) === "josh");   // only Josh's hotels
  const { data: saved } = await supabase.from("stays").select("event_id, address, lat, lon");

  for (const e of stayEvents) {
    const s = parseStayEvent(e);
    if (!s.checkIn || !s.checkOut || !s.city) {
      // Show exactly what Google sent, so the parser can be fixed
      const raw = JSON.stringify({ location: e.location ?? null, start: e.start ?? null, end: e.end ?? null, eventType: e.eventType ?? null });
      results.push(`could not read hotel event "${e.summary}": ${raw}`);
      continue;
    }
    // Reuse the saved location if the address did not change
    const old = (saved || []).find((r: any) => r.event_id === s.eventId);
    let where = { lat: null as number | null, lon: null as number | null };
    if (old && old.address === s.address && old.lat != null) {
      where = { lat: old.lat, lon: old.lon };
    } else {
      where = await geocode(s.address);                                    // the street address
      if (where.lat == null) where = await geocode(s.state ? `${s.city}, ${s.state}` : s.city); // or just the city
    }

    const { error } = await supabase.from("stays").upsert(
      {
        event_id: s.eventId,
        hotel: s.hotel,
        address: s.address,
        city: s.city,
        state: s.state,
        lat: where.lat,
        lon: where.lon,
        tz: (s.state && STATE_TZ[s.state]) || "America/New_York",
        check_in: s.checkIn,
        check_out: s.checkOut,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "event_id" }
    );
    results.push(error ? `stay ${s.city}: database error: ${error.message}` : `stay ${s.city}: saved`);
  }

  // A future stay that is no longer in the calendar was canceled: remove it.
  // (Only when the calendar answered, so a Google hiccup never wipes the list.)
  if (events.length > 0) {
    const ids = stayEvents.map((e: any) => `"${e.id}"`).join(",");
    let q = supabase.from("stays").delete().gt("check_out", new Date().toISOString());
    if (ids) q = q.not("event_id", "in", `(${ids})`);
    await q;
  }
  // Stays that ended more than 24 hours ago
  await supabase.from("stays").delete().lt("check_out", new Date(Date.now() - 86400000).toISOString());
  return results;
}

// MAIN
Deno.serve(async (req) => {
  // Test mode: send {"testAlert": true} to check that problem alerts reach your phone
  let body: any = {};
  try { body = await req.json(); } catch { /* no body */ }
  if (body.testAlert) {
    await alertJosh("Test: problem alerts are working.");
    return Response.json({ ok: true, message: "Test problem alert sent" });
  }

  try {
    const accessToken = await getGoogleAccessToken();
    const events = await getCalendarEvents(accessToken);

    await loadArcEmail();
    const parsedAll = events
      .filter((e: any) => e.summary && e.summary.startsWith("Flight"))
      .map(parseFlightEvent);
    // Someone else's events (not Josh's, not Arc's) are skipped
    const skipped = parsedAll.filter((f: any) => f.traveler === "other");
    const parsed = parsedAll.filter((f: any) => f.traveler !== "other");

    const flights = parsed.filter((f: any) => f.flightNumber && f.originCode && f.date);
    const unreadable = parsed.filter((f: any) => !(f.flightNumber && f.originCode && f.date));

    // Save API calls: a flight that is already saved and more than 2 days away
    // is skipped. It gets refreshed daily once it is within 2 days.
    const { data: saved } = await supabase.from("flights").select("flightNumber, date, departureUtc, traveler, traveler_locked, manual");
    const results: string[] = [];
    for (const s of skipped) results.push(`${s.flightNumber || s.summary}: skipped (someone else's calendar: ${s.organizer})`);
    for (const flight of flights) {
      const near = (saved || []).filter((r: any) =>
        r.flightNumber === flight.flightNumber &&
        Math.abs(new Date(r.date).getTime() - new Date(flight.date).getTime()) <= 86400000
      );
      // Fixed in the app ("Arc's flight, not mine"), or added by hand: keep whose it is
      const fixed = near.find((r: any) => r.traveler_locked || r.manual);
      if (fixed) flight.traveler = fixed.traveler || "josh";
      const match = near.find((r: any) => (r.traveler || "josh") === flight.traveler);
      const farAway = match && new Date(match.departureUtc).getTime() - Date.now() > 2 * 86400000;
      if (farAway) {
        results.push(`${flight.flightNumber}: saved (up to date, no API call)`);
      } else {
        results.push(await lookupAndSave(flight));
      }
    }

    // A flight that is no longer in the calendar (changed or canceled) is removed.
    // Only flights the calendar would have shown: before the last event it returned (it returns 50 at most).
    // Flights added by hand in the app are never removed here.
    if (events.length > 0) {
      const lastStart = events[events.length - 1].start?.dateTime || events[events.length - 1].start?.date;
      const { data: future } = await supabase.from("flights").select("id, flightNumber, date, departureUtc, manual, traveler, traveler_locked")
        .gt("departureUtc", new Date(Date.now() + 30 * 60000).toISOString());
      for (const r of future || []) {
        if (r.manual) continue;
        if (lastStart && new Date(r.departureUtc).getTime() > new Date(lastStart).getTime() + 86400000) continue;
        const inCalendar = flights.some((f: any) =>
          f.flightNumber === r.flightNumber &&
          Math.abs(new Date(r.date).getTime() - new Date(f.date).getTime()) <= 86400000 &&
          (r.traveler_locked || f.traveler === (r.traveler || "josh")));   // a flight now known to be Arc's leaves Josh's list
        if (!inCalendar) {
          await supabase.from("flights").delete().eq("id", r.id);
          results.push(`${r.flightNumber}: saved (removed: no longer in the calendar)`);
        }
      }
    }

    // Hotel stays from the same calendar events (no paid API calls)
    results.push(...(await syncStays(events)));

    // Delete flights that landed more than 24 hours ago
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    await supabase.from("flights").delete().lt("arrivalUtc", cutoff);

    // Anything that did not save, or a calendar event we could not read = a problem
    const problems = results.filter((r) => !r.includes(": saved") && !r.includes(": waiting"));
    for (const u of unreadable) problems.push(`could not read calendar event "${u.summary}"`);
    if (problems.length > 0) {
      await alertJosh("Daily sync: " + problems.join("; "));
    }

    // Heartbeat for the watchdog: the daily sync finished
    await supabase.from("heartbeats").upsert({ name: "smart-processor", last_ok: new Date().toISOString(), detail: `${problems.length} problems` });

    // Whose each flight event looks like (helps fix the "whose flight" guess)
    const calendar = parsedAll.map((f: any) => ({ flight: f.flightNumber || f.summary, date: f.date, whose: f.traveler, organizer: f.organizer }));
    return Response.json({ ok: true, results, problems, calendar });
  } catch (err) {
    await alertJosh("Daily sync failed: " + String(err));
    return Response.json({ ok: false, error: String(err) }, { status: 500 });
  }
});
