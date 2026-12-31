// manage-flight: Josh fixes his flights from the app, when the calendar is wrong.
//   {"hide": 12}                                   remove a flight from the app (no more alerts). The calendar can't bring it back.
//   {"unhide": 12}                                 put a removed flight back
//   {"hideStay": 5} / {"unhideStay": 5}            the same for a hotel stay
//   {"add": {"flightNumber": "WN1234", "date": "2026-11-20", "origin": "BWI"}, "replaces": 12}
//                                                  add a flight by hand (looked up like a calendar flight).
//                                                  "replaces" (optional) removes the old flight at the same time.
//   "traveler": "josh" or "arc" (in "add"). Josh can add and fix anyone's flights. Arc can add and fix her own.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const reply = (body: any, status = 200) => Response.json(body, { status, headers: cors });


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
  await admin.from("api_calls").insert({ api: "flightaware" }).then(() => {}, () => {});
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

// Look up the flight on AeroDataBox (the same lookup the calendar sync uses) and save it
async function addFlight(flightNumber: string, date: string, origin: string, traveler: string) {
  const res = await fetch(`https://aerodatabox.p.rapidapi.com/flights/number/${flightNumber}/${date}`, {
    headers: {
      "X-RapidAPI-Key": Deno.env.get("AERODATABOX_API_KEY")!,
      "X-RapidAPI-Host": "aerodatabox.p.rapidapi.com",
    },
  });
  if (!res.ok && res.status !== 404) throw new Error(`Flight lookup failed (${res.status}). Check the flight number and date.`);
  const text = res.ok ? await res.text() : "";
  const segments = text ? JSON.parse(text) : [];
  const seg = origin
    ? segments.find((s: any) => s.departure.airport.iata === origin)
    : segments[0];
  if (!seg) {
    // Backup: FlightAware has every leg (but only from 2 days before the flight)
    if (origin) {
      const faRow = await lookupFlightAware(flightNumber, date, origin);
      if (faRow) {
        const { data, error } = await admin.from("flights")
          .upsert({ ...faRow, manual: true, hidden: false, traveler }, { onConflict: "flightNumber,date,traveler" }).select("id").single();
        if (error) throw new Error("Database error: " + error.message);
        return { id: data.id, route: `${faRow.origin} → ${faRow.destination}` };
      }
    }
    const from = segments.map((s: any) => s.departure.airport.iata).join(", ");
    const soon = (Date.parse(`${date}T12:00:00Z`) - Date.now()) / 86400000 > 1.5
      ? " The backup flight data can only see it from 2 days before. Try again then." : "";
    if (!segments.length) throw new Error(`No flight ${flightNumber} found on ${date}.${soon}`);
    throw new Error(`${flightNumber} on ${date} does not leave from ${origin || "there"}. It leaves from: ${from}.${soon}`);
  }
  const row = {
    flightNumber,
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
    manual: true,       // the calendar sync never removes it
    traveler,           // whose flight: "josh" or "arc"
    hidden: false,
  };
  const { data, error } = await admin.from("flights").upsert(row, { onConflict: "flightNumber,date,traveler" }).select("id").single();
  if (error) throw new Error("Database error: " + error.message);
  return { id: data.id, route: `${row.origin} → ${row.destination}` };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const token = (req.headers.get("Authorization") || "").replace("Bearer ", "");
    const { data: { user } } = await admin.auth.getUser(token);
    if (!user || user.app_metadata?.role === "family") return reply({ ok: false, error: "Not available" }, 403);
    const isJosh = user.id === Deno.env.get("ADMIN_USER_ID");
    // Arc may only touch her own flights
    const herFlight = async (id: any) => {
      const { data } = await admin.from("flights").select("traveler").eq("id", id).maybeSingle();
      return data?.traveler === "arc";
    };

    let body: any = {};
    try { body = await req.json(); } catch { /* no body */ }

    if ((body.hideStay || body.unhideStay) && !isJosh) return reply({ ok: false, error: "Only Josh can change hotel stays" }, 403);
    if (body.hideStay || body.unhideStay) {
      const { error } = await admin.from("stays").update({ hidden: !!body.hideStay }).eq("id", body.hideStay || body.unhideStay);
      if (error) return reply({ ok: false, error: error.message }, 400);
      return reply({ ok: true });
    }

    // Whose flight it is: {"setTraveler": 12, "traveler": "arc"}. The calendar sync remembers the choice.
    if (body.setTraveler) {
      const traveler = body.traveler === "arc" ? "arc" : "josh";
      const { data: row } = await admin.from("flights").select("id, flightNumber, date").eq("id", body.setTraveler).maybeSingle();
      if (!row) return reply({ ok: false, error: "That flight isn't there anymore" }, 400);
      const { error } = await admin.from("flights").update({ traveler, traveler_locked: true }).eq("id", row.id);
      if (error && error.code === "23505") {
        // The same flight is already saved for that person: keep that one, remove this copy
        await admin.from("flights").update({ traveler_locked: true }).eq("flightNumber", row.flightNumber).eq("date", row.date).eq("traveler", traveler);
        await admin.from("flights").delete().eq("id", row.id);
      } else if (error) {
        return reply({ ok: false, error: error.message }, 400);
      }
      return reply({ ok: true });
    }

    if ((body.hide || body.unhide) && !isJosh && !(await herFlight(body.hide || body.unhide))) {
      return reply({ ok: false, error: "You can only change your own flights" }, 403);
    }
    if (body.hide || body.unhide) {
      const { error } = await admin.from("flights").update({ hidden: !!body.hide }).eq("id", body.hide || body.unhide);
      if (error) return reply({ ok: false, error: error.message }, 400);
      return reply({ ok: true });
    }

    if (body.add) {
      const flightNumber = String(body.add.flightNumber || "").toUpperCase().replace(/\s+/g, "");
      const date = String(body.add.date || "");
      const origin = String(body.add.origin || "").toUpperCase().trim();
      if (!/^[A-Z0-9]{2}\d{1,4}$/.test(flightNumber)) return reply({ ok: false, error: "Flight number looks wrong. Example: WN1234" }, 400);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return reply({ ok: false, error: "Pick a date" }, 400);
      if (origin && !/^[A-Z]{3}$/.test(origin)) return reply({ ok: false, error: "Airport should be 3 letters. Example: BWI" }, 400);
      const traveler = isJosh ? (body.add.traveler === "arc" ? "arc" : "josh") : "arc";
      if (body.replaces && !isJosh && !(await herFlight(body.replaces))) {
        return reply({ ok: false, error: "You can only change your own flights" }, 403);
      }
      const saved = await addFlight(flightNumber, date, origin, traveler);
      if (body.replaces && String(body.replaces) !== String(saved.id)) {
        await admin.from("flights").update({ hidden: true }).eq("id", body.replaces);
      }
      return reply({ ok: true, ...saved });
    }

    return reply({ ok: false, error: "Nothing to do" }, 400);
  } catch (err) {
    return reply({ ok: false, error: String((err as Error).message || err) }, 500);
  }
});
