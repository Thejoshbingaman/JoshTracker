import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_KEY, VAPID_PUBLIC_KEY } from "./config.js";

// Connect to Supabase
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

// ---------- SETTINGS ----------

// Airports that count as "home"
const HOME_AIRPORTS = ["BWI", "MDT", "PHL"];

// Airport code -> city name. Add more any time. Unknown codes just show the code.
const CITY = {
  BWI: "Baltimore", MDT: "Harrisburg", PHL: "Philadelphia", LAX: "Los Angeles",
  STL: "St. Louis", MDW: "Chicago", ORD: "Chicago", DEN: "Denver", DAL: "Dallas",
  HOU: "Houston", PHX: "Phoenix", LAS: "Las Vegas", MCO: "Orlando", TPA: "Tampa",
  BNA: "Nashville", ATL: "Atlanta", SAN: "San Diego", OAK: "Oakland", SJC: "San Jose",
  SMF: "Sacramento", AUS: "Austin", MSY: "New Orleans", FLL: "Fort Lauderdale",
  MCI: "Kansas City", SAT: "San Antonio", SEA: "Seattle",
  CHS: "Charleston", GSP: "Greenville", CAE: "Columbia", MYR: "Myrtle Beach", RDU: "Raleigh", CLT: "Charlotte",
  ISP: "Long Island", LGA: "New York", EWR: "Newark", BOS: "Boston", PIT: "Pittsburgh", CLE: "Cleveland", PDX: "Portland",
  SLC: "Salt Lake City", CLE: "Cleveland", CMH: "Columbus", PIT: "Pittsburgh",
  IND: "Indianapolis", MKE: "Milwaukee", RDU: "Raleigh", CLT: "Charlotte",
  BOS: "Boston", LGA: "New York", DCA: "Washington", IAD: "Washington",
  MSP: "Minneapolis", ONT: "Ontario", DTW: "Detroit", SFO: "San Francisco", JFK: "New York", MIA: "Miami",
  YYZ: "Toronto", YTZ: "Toronto", YUL: "Montreal", YVR: "Vancouver", YYC: "Calgary", YOW: "Ottawa", YEG: "Edmonton", YHZ: "Halifax", YWG: "Winnipeg", YQB: "Quebec City",
};
const city = (code) => CITY[code] || code;

// Nicer words for AeroDataBox status codes
const STATUS_TEXT = {
  Expected: "On schedule", CheckIn: "Check-in", Boarding: "Boarding",
  GateClosed: "Gate closed", Departed: "Departed", EnRoute: "In the air",
  Approaching: "Landing soon", Arrived: "Landed", Delayed: "Delayed",
  Canceled: "Canceled", CanceledUncertain: "May be canceled", Diverted: "Diverted",
  Unknown: "Scheduled",
};

// Simple plane icon (points right)
const PLANE_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" transform="rotate(90 12 12)" d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z"/></svg>`;

// ---------- PAGE ELEMENTS ----------

const loginView = document.getElementById("login-view");
const dashboardView = document.getElementById("dashboard-view");
const loginForm = document.getElementById("login-form");
const loginError = document.getElementById("login-error");
const logoutButton = document.getElementById("logout");

let flights = [];      // the flights of the person the top of the page is about (see "focus")
let stays = [];        // their hotel stays (only Josh has these, from his calendar)
let allFlights = [];   // everyone's flights from the database (not removed)
let joshStays = [];    // Josh's hotel stays

// ---------- WHOSE TRIP ----------
// Arc's flights are added by hand. When she travels, the top of the page can show her trip.
// A switch at the top flips between "Josh" and "Arc" when both have a trip going.
let focus = "josh";        // "josh" or "arc"
let focusPicked = false;   // true once someone taps the switch
const ARC_NAME = "Arc";
const travelerOf = (f) => (f.traveler === "arc" ? "arc" : "josh");
const T = () => (focus === "arc" ? ARC_NAME : "Josh");       // the traveler's name
const HE = () => (focus === "arc" ? "she" : "he");
const HIS = () => (focus === "arc" ? "her" : "his");
let timers = [];       // so we can stop the timers on sign out

// ---------- TIME HELPERS ----------

// Get the "-04:00" part from "2026-10-03 06:10-04:00", as minutes (-240)
function offsetMinutes(localString) {
  if (!localString) return 0;
  const off = localString.slice(-6);
  const sign = off[0] === "-" ? -1 : 1;
  return sign * (parseInt(off.slice(1, 3)) * 60 + parseInt(off.slice(4, 6)));
}

// Move a UTC time to an airport's local clock (returns a Date we read as UTC)
function toAirportClock(utcTime, localString) {
  return new Date(new Date(utcTime).getTime() + offsetMinutes(localString) * 60000);
}

// Every time on the page is shown in Eastern time (Arc's time zone)
const TIME_ZONE = "America/New_York";

// "Sat, Oct 3 · 6:10 AM" in Eastern time
function formatAt(utcTime, _localString, withDay = true) {
  if (!utcTime) return "—";
  const d = new Date(utcTime);
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: TIME_ZONE });
  if (!withDay) return time;
  return `${formatDay(utcTime)} · ${time}`;
}

// "Sat, Oct 3" in Eastern time
function formatDay(utcTime, _localString) {
  if (!utcTime) return "";
  return new Date(utcTime)
    .toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: TIME_ZONE });
}

// "2026-10-03" in Eastern time (used to compare days)
function dayKeyET(time) {
  return new Date(time).toLocaleDateString("en-CA", { timeZone: TIME_ZONE });
}

// "2d 04:12:09" or "01:19:42"
function formatDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  // Ticking clock style: 04:12:09, or 2d 04:12:09 when more than a day away
  const pad = (n) => String(n).padStart(2, "0");
  const clock = `${pad(h)}:${pad(m)}:${pad(s)}`;
  return d > 0 ? `${d}d ${clock}` : clock;
}

// "just now", "4 min ago", "2 hr ago"
function timeAgo(time) {
  const mins = Math.floor((Date.now() - new Date(time).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  return `${Math.floor(mins / 60)} hr ago`;
}

// ---------- FLIGHT HELPERS ----------

// Where is this flight right now? upcoming / air / landed / canceled / diverted
function phaseOf(f) {
  const s = f.status || "";
  if (s === "Canceled" || s === "CanceledUncertain") return "canceled";
  if (s === "Diverted") return "diverted";
  if (s === "Arrived" || f.actualArrivalUtc) return "landed";
  if (["Departed", "EnRoute", "Approaching"].includes(s) || f.actualDepartureUtc) return "air";
  // No live data, but it should have landed over an hour ago
  if (Date.now() > new Date(f.arrivalUtc).getTime() + 3600000) return "landed";
  return "upcoming";
}

// Best known departure and arrival times
function departureTime(f) {
  return f.actualDepartureUtc || f.revisedDepartureUtc || f.departureUtc;
}
function arrivalTime(f) {
  // Predicted times are only trusted once the plane is in the air
  const predicted = phaseOf(f) === "air" ? f.predictedArrivalUtc : null;
  return f.actualArrivalUtc || f.revisedArrivalUtc || predicted || f.arrivalUtc;
}

// How far along the flight is, from 0 to 1
function progressOf(f) {
  const phase = phaseOf(f);
  if (phase === "landed") return 1;
  if (phase !== "air") return 0;
  const dep = new Date(departureTime(f)).getTime();
  const arr = new Date(arrivalTime(f)).getTime();
  return Math.min(1, Math.max(0, (Date.now() - dep) / (arr - dep)));
}

// Delay in minutes (0 if on time)
function delayMinutes(f) {
  if (!f.revisedDepartureUtc) return 0;
  const diff = (new Date(f.revisedDepartureUtc) - new Date(f.departureUtc)) / 60000;
  return diff >= 5 ? Math.round(diff) : 0;
}

// Is the departure today or tomorrow, in Eastern time?
function dayWord(f) {
  const depDay = dayKeyET(departureTime(f));
  const todayKey = dayKeyET(Date.now());
  const tomorrowKey = dayKeyET(Date.now() + 86400000);
  if (depDay === todayKey) return "today";
  if (depDay === tomorrowKey) return "tomorrow";
  return null;
}

// The flight to feature: the next one not finished, or one that landed in the last 2 hours
function pickHero(list) {
  return list.find((f) => {
    if (phaseOf(f) === "landed") {
      return Date.now() - new Date(arrivalTime(f)).getTime() < 2 * 3600000;
    }
    return true;
  }) || null;
}

// ---------- DRAWING THE PAGE ----------

// Small inline icons (no emoji)
const ICON = {
  plane: (deg = 0) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" transform="rotate(${deg} 12 12)" d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z"/></svg>`,
  home: `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M3 11l9-7 9 7M5 10v10h14V10"/></svg>`,
  pin: `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5" fill="currentColor"/></svg>`,
  clock: `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z"/></svg>`,
  bed: `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M3 6v13M3 15h18v4M21 15v-3a2 2 0 0 0-2-2h-8v5"/><circle cx="7" cy="12" r="1.8" fill="currentColor"/></svg>`,
  calendar: `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM4 10h16M8 3v4M16 3v4"/></svg>`,
};

// The flight he's heading home on (from the featured one onward)
function homeFlightFrom(hero) {
  if (!hero) return null;
  return flights.slice(flights.indexOf(hero)).find(
    (f) => HOME_AIRPORTS.includes(f.destination) && ["upcoming", "air"].includes(phaseOf(f))
  ) || null;
}

// The hotel stay going on right now (null if none)
// Two stays that overlap (a changed booking, a hotel event left behind): keep the newer one
function dropOverlaps(list) {
  const newestFirst = [...list].sort((a, b) => (Number(b.id) || 0) - (Number(a.id) || 0));
  const kept = [];
  for (const s of newestFirst) {
    const a0 = new Date(s.check_in).getTime(), a1 = new Date(s.check_out).getTime();
    const clash = kept.some((k) => a0 < new Date(k.check_out).getTime() && new Date(k.check_in).getTime() < a1);
    if (!clash) kept.push(s);
  }
  return kept.sort((a, b) => new Date(a.check_in) - new Date(b.check_in));
}

function currentStay() {
  const now = Date.now();
  return stays.find((s) => new Date(s.check_in).getTime() <= now && now < new Date(s.check_out).getTime()) || null;
}

// The stay he checked out of earlier today (he is usually still on the road)
function leftStayToday() {
  const now = Date.now(), today = dayKeyET(now);
  return stays.find((s) => dayKeyET(s.check_out) === today && now >= new Date(s.check_out).getTime()) || null;
}

// The hotel stay for this day ("2026-10-07"), from check-in day through check-out day
function stayOnNight(dayKey) {
  return stays.find((s) => dayKeyET(s.check_in) <= dayKey && dayKey <= dayKeyET(s.check_out)) || null;
}

// A hotel stay wins the headline unless a flight is in the air, just landed, or has a problem
function stayShowing(hero) {
  const stay = currentStay() || leftStayToday();
  if (!stay) return null;
  return !hero || phaseOf(hero) === "upcoming" ? stay : null;
}

function renderHeadline(hero) {
  let kicker = "", title = "", sub = "";
  const stay = stayShowing(hero);

  if (stay && Date.now() >= new Date(stay.check_out).getTime()) {
    kicker = "On the road";
    title = `${T()} is heading home from ${stay.city}`;
    sub = `Checked out at ${formatAt(stay.check_out, null, false)}`;
  } else if (stay) {
    kicker = "Staying over";
    title = `${T()} is in ${stay.city}`;
    sub = `${stay.hotel} · checks out ${formatAt(stay.check_out)}`;
  } else if (!hero) {
    const last = flights[flights.length - 1];
    if (last && !HOME_AIRPORTS.includes(last.destination)) {
      kicker = "On the ground";
      title = `${T()} is in ${city(last.destination)}`;
      sub = "No more flights scheduled";
    } else {
      kicker = "No flights scheduled";
      title = `${T()} is home`;
    }
  } else {
    const phase = phaseOf(hero);
    const dest = city(hero.destination);
    if (phase === "air") {
      kicker = "In the air";
      title = `${T()} is flying to ${dest}`;
    } else if (phase === "landed") {
      kicker = "Just landed";
      title = HOME_AIRPORTS.includes(hero.destination) ? `${T()} is home` : `${T()} landed in ${dest}`;
      sub = `Landed at ${formatAt(arrivalTime(hero), hero.arrivalLocal, false)}`;
    } else if (phase === "canceled") {
      kicker = "Heads up";
      title = `Flight ${hero.flightNumber} was canceled`;
      sub = `${T()} will share a new plan soon`;
    } else if (phase === "diverted") {
      kicker = "Heads up";
      title = `Flight ${hero.flightNumber} was diverted`;
      sub = `${T()} will share an update soon`;
    } else {
      const word = dayWord(hero);
      kicker = word ? `Flying ${word}` : "Next flight";
      title = HOME_AIRPORTS.includes(hero.origin) ? `${T()} is home` : `${T()} is in ${city(hero.origin)}`;
    }
  }

  document.getElementById("headline-kicker").textContent = kicker;
  document.getElementById("headline-title").textContent = title;
  const subEl = document.getElementById("headline-sub");
  subEl.textContent = sub;
  subEl.classList.toggle("hidden", !sub);
}

// Big ticking clock: time until takeoff, or until landing
function renderClock(hero) {
  const box = document.getElementById("clock");
  const phase = hero ? phaseOf(hero) : null;
  if (phase !== "upcoming" && phase !== "air") { box.classList.add("hidden"); return; }

  const now = Date.now();
  const target = phase === "air" ? arrivalTime(hero) : departureTime(hero);
  const msLeft = new Date(target).getTime() - now;
  if (phase === "air") maybeTouchdown(hero, msLeft);
  const text = formatDuration(msLeft);
  // Seconds in a softer color
  const cut = text.lastIndexOf(":");
  document.getElementById("clock-time").innerHTML =
    `${text.slice(0, cut)}<span class="clock-sec">${text.slice(cut)}</span>`;
  document.getElementById("clock-caption").textContent = phase === "air"
    ? `until ${HE()} lands · ${formatAt(target, null, false)} your time`
    : `until takeoff to ${city(hero.destination)} · ${formatAt(target, null, false)}`;
  box.classList.remove("hidden");
}

// Miles between two [lat, lon] points
function milesBetween(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
}

// Where Josh is right now, as [lat, lon] (null if unknown)
function joshPosition(hero) {
  const stay = stayShowing(hero);
  if (stay && stay.lat != null) return [stay.lat, stay.lon];
  if (!hero || hero.originLat == null || hero.destinationLat == null) return null;
  const phase = phaseOf(hero);
  const from = [hero.originLat, hero.originLon];
  const to = [hero.destinationLat, hero.destinationLon];
  if (phase === "air") {
    if (hero.lat != null && hero.lon != null) return [hero.lat, hero.lon];
    const pts = greatCirclePoints(from, to, 64);
    return pts[Math.round(progressOf(hero) * 64)];
  }
  if (phase === "landed") return to;
  return from;
}

// Where home is: the home airport he's flying back to (Baltimore if unknown)
const BWI = [39.1754, -76.6683];
function homePoint(hero) {
  const hf = homeFlightFrom(hero);
  if (hf && hf.destinationLat != null) return [hf.destinationLat, hf.destinationLon];
  if (hero && HOME_AIRPORTS.includes(hero.origin) && hero.originLat != null) return [hero.originLat, hero.originLon];
  return BWI;
}

function renderDistance(hero) {
  const el = document.getElementById("distance");
  const pos = joshPosition(hero);
  if (!pos) { el.classList.add("hidden"); return; }
  const miles = Math.round(milesBetween(pos, homePoint(hero)));
  if (miles < 30) { el.classList.add("hidden"); return; }
  el.innerHTML = `${ICON.pin}<span><strong>${miles.toLocaleString("en-US")}</strong> miles apart</span>`;
  el.classList.remove("hidden");
}

// "6:12 PM in Garden City": Josh's own clock, when it differs from Arc's (Eastern)
function joshClock(hero) {
  const now = new Date();
  const et = now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: TIME_ZONE });
  const fromZone = (tz) => now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz });
  const fromOffset = (localString) => toAirportClock(now.toISOString(), localString)
    .toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });

  let time = null, place = "";
  const stay = stayShowing(hero);
  const phase = hero ? phaseOf(hero) : null;
  if (stay && stay.tz) {
    time = fromZone(stay.tz); place = stay.city;
  } else if (phase === "air" || phase === "landed") {
    time = fromOffset(hero.arrivalLocal); place = city(hero.destination);
  } else if (hero && !HOME_AIRPORTS.includes(hero.origin)) {
    time = fromOffset(hero.departureLocal); place = city(hero.origin);
  } else if (!hero) {
    const last = flights[flights.length - 1];
    if (last && !HOME_AIRPORTS.includes(last.destination)) { time = fromOffset(last.arrivalLocal); place = city(last.destination); }
  }
  return time && time !== et ? { time, place } : null;
}

function renderJoshClock(hero) {
  const el = document.getElementById("josh-clock");
  const c = joshClock(hero);
  if (!c) { el.classList.add("hidden"); return; }
  el.innerHTML = `${ICON.clock}<span><strong>${c.time}</strong> in ${escapeHtml(c.place)}</span>`;
  el.classList.remove("hidden");
}

// Small line at the bottom of the card: how fresh is the data?
function updatedLine(f, phase) {
  if (!f.lastCheckedUtc) {
    return `<p class="updated"><span class="fresh-dot dot-idle"></span>Live tracking starts 3 hr before departure</p>`;
  }
  const mins = (Date.now() - new Date(f.lastCheckedUtc).getTime()) / 60000;
  const stale = (phase === "air" || phase === "upcoming") && mins > 45;
  return `<p class="updated"><span class="fresh-dot ${stale ? "dot-stale" : "dot-fresh"}"></span>Live data · updated ${timeAgo(f.lastCheckedUtc)}</p>`;
}

function renderHero(hero) {
  const card = document.getElementById("flight-card");
  const el = document.getElementById("hero");
  if (!hero) { card.classList.add("hidden"); el.innerHTML = ""; return; }
  card.classList.remove("hidden");

  const phase = phaseOf(hero);
  const progress = progressOf(hero) * 100;
  const delay = delayMinutes(hero);

  // Delay / status tag over the map
  const chip = document.getElementById("delay-chip");
  const chipText =
    phase === "canceled" ? "Canceled" :
    phase === "diverted" ? "Diverted" :
    delay && phase !== "landed" ? `Delayed ${delay} min` : "";
  chip.textContent = chipText;
  chip.classList.toggle("hidden", !chipText);

  const mins = Math.round((new Date(arrivalTime(hero)) - new Date(departureTime(hero))) / 60000);
  const duration = mins > 0 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : "";
  const depLabel = phase === "upcoming" ? "Departs" : "Took off";
  const arrLabel = phase === "landed" ? "Landed" : "Lands";

  el.innerHTML = `
    <div class="fc">
      <div class="fc-route">
        <div><div class="code">${hero.origin}</div><div class="city">${city(hero.origin)}</div></div>
        <div class="fc-mid">${hero.flightNumber}${duration ? ` · ${duration}` : ""}</div>
        <div class="right"><div class="code">${hero.destination}</div><div class="city">${city(hero.destination)}</div></div>
      </div>

      <div class="bar">
        <div class="bar-fill" style="width:${progress}%"></div>
        <div class="bar-dot" style="left:${progress}%"></div>
      </div>

      <div class="fc-times">
        <div>
          <div class="t-label">${depLabel}</div>
          <div class="t-val">${formatAt(departureTime(hero), null, false)}</div>
          ${delay ? `<div class="t-sub was">${formatAt(hero.departureUtc, null, false)}</div>` : `<div class="t-sub">${formatDay(departureTime(hero))}</div>`}
        </div>
        <div class="right">
          <div class="t-label">${arrLabel}</div>
          <div class="t-val">${formatAt(arrivalTime(hero), null, false)}</div>
          <div class="t-sub">${hero.baggageBelt ? `Bags: belt ${hero.baggageBelt}` : formatDay(arrivalTime(hero))}</div>
        </div>
      </div>

      ${updatedLine(hero, phase)}
    </div>
  `;
}

function renderHomeCard(hero) {
  const el = document.getElementById("home-card");
  const hf = homeFlightFrom(hero);
  if (!hf) {
    // Driving trip: count down to hotel checkout instead
    const stay = currentStay();
    if (!stay) { el.innerHTML = ""; return; }
    const out = stay.check_out;
    const outDay = new Date(out).toLocaleDateString("en-US", { weekday: "short", timeZone: TIME_ZONE });
    el.innerHTML = `
      <article class="strip home">
        <span class="strip-icon">${ICON.bed}</span>
        <div class="strip-main">
          <span class="strip-label">Checks out in</span>
          <span class="strip-time">${formatDuration(new Date(out) - Date.now())}</span>
        </div>
        <span class="strip-side">${outDay}<br>${formatAt(out, null, false)}</span>
      </article>
    `;
    return;
  }

  const at = arrivalTime(hf);
  const day = new Date(at).toLocaleDateString("en-US", { weekday: "short", timeZone: TIME_ZONE });
  el.innerHTML = `
    <article class="strip home">
      <span class="strip-icon">${ICON.home}</span>
      <div class="strip-main">
        <span class="strip-label">Home in</span>
        <span class="strip-time">${formatDuration(new Date(at) - Date.now())}</span>
      </div>
      <span class="strip-side">${day}<br>${formatAt(at, null, false)}</span>
    </article>
  `;
}

// "This week": where Josh is each day, and any flights
function renderTimeline() {
  const el = document.getElementById("timeline");
  const title = document.getElementById("timeline-title");

  const active = flights.filter((f) => phaseOf(f) !== "landed" && phaseOf(f) !== "canceled");
  const upcomingStays = stays.filter((s) => dayKeyET(s.check_out) >= dayKeyET(Date.now()));
  // The next date (from the "Next date" card), shown on its day
  const dateDay = visit?.at && new Date(visit.at).getTime() > Date.now() - 6 * 3600000 ? dayKeyET(visit.at) : null;
  const dateSoon = dateDay && dateDay <= dayKeyET(Date.now() + 6 * 86400000);
  if (active.length === 0 && upcomingStays.length === 0 && !dateSoon) {
    el.classList.add("hidden");
    title.classList.add("hidden");
    return;
  }

  const today = new Date();
  today.setHours(12, 0, 0, 0); // midday avoids daylight-saving edge cases

  let where = active.length ? active[0].origin : HOME_AIRPORTS[0];
  const rows = [];

  // How many days to show: 7 normally. When Josh is away, stretch through the day he gets home (21 max).
  const MAX_DAYS = 21;
  const dayIndex = (t) => {
    const k = dayKeyET(t);
    if (k < dayKeyET(today)) return -1;
    for (let i = 0; i < MAX_DAYS; i++) if (dayKeyET(today.getTime() + i * 86400000) === k) return i;
    return MAX_DAYS;
  };
  let days = 7;
  const reach = (t) => { days = Math.max(days, Math.min(MAX_DAYS, dayIndex(t) + 1)); };
  const homeFlightAfter = (t) => active.find((g) => departureTime(g) > t && HOME_AIRPORTS.includes(g.destination));
  for (let pass = 0; pass < 2; pass++) {
    // Away right now: show through the flight home
    if (!HOME_AIRPORTS.includes(where)) { const h = homeFlightAfter(new Date(0).toISOString()); if (h) reach(departureTime(h)); }
    // A trip that starts inside the window: show through its flight home
    for (const f of active) {
      if (dayIndex(departureTime(f)) < days && !HOME_AIRPORTS.includes(f.destination)) {
        const h = homeFlightAfter(departureTime(f));
        if (h) reach(departureTime(h));
      }
    }
    // A hotel stay that starts inside the window: show through checkout
    for (const st of stays) if (dayIndex(st.check_in) < days) reach(st.check_out);
  }
  title.textContent = (focus === "arc" ? `${ARC_NAME}: ` : "") +
    (days <= 7 ? "This week" : days <= 14 ? "Next 2 weeks" : `Until ${T()} is home`);

  for (let i = 0; i < days; i++) {
    const day = new Date(today.getTime() + i * 86400000);
    const key = dayKeyET(day);
    const todays = active.filter((f) => dayKeyET(departureTime(f)) === key);

    const dow = i === 0 ? "Today" : day.toLocaleDateString("en-US", { weekday: "short", timeZone: TIME_ZONE });
    const num = day.toLocaleDateString("en-US", { day: "numeric", timeZone: TIME_ZONE });

    let body, icon = "";
    const stayNight = stayOnNight(key);
    if (todays.length > 0) {
      body = todays.map((f) => `
        <div class="tl-flight tl-tap" data-flight="${f.id}" role="button" tabindex="0">
          <span class="tl-route">${f.origin} → ${f.destination}</span>
          <span class="tl-time">${formatAt(departureTime(f), null, false)} · ${f.flightNumber}</span>
        </div>`).join("");
      icon = `<span class="tl-icon fly">${ICON.plane(f0dir(todays[0]))}</span>`;
      where = todays[todays.length - 1].destination;
    } else if (stayNight) {
      const out = key === dayKeyET(stayNight.check_out);
      body = `<span class="tl-where tl-tap" data-stay="${stayNight.id}" role="button" tabindex="0">In ${escapeHtml(stayNight.city)} · ${out ? "checkout" : "hotel"}</span>`;
      icon = `<span class="tl-icon">${ICON.bed}</span>`;
    } else if (HOME_AIRPORTS.includes(where)) {
      body = `<span class="tl-where home">Home</span>`;
      icon = `<span class="tl-icon">${ICON.home}</span>`;
    } else {
      body = `<span class="tl-where">In ${city(where)}</span>`;
    }
    if (key === dateDay) {
      body += `<span class="tl-date tl-tap" data-tl-visit role="button" tabindex="0">${SCORE_ICON.kiss}<span>${escapeHtml(visit.title || "Date")} · ${formatAt(visit.at, null, false)}</span></span>`;
    }

    rows.push(`
      <div class="tl-row${i === 0 ? " tl-today" : ""}">
        <div class="tl-day"><span class="tl-dow">${dow}</span><span class="tl-num">${num}</span></div>
        <div class="tl-body">${body}</div>
        ${icon}
      </div>`);
  }

  // Redraw only when something changed, so taps are not lost to the 1-second refresh
  const html = rows.join("");
  if (html !== lastTimelineHtml) { el.innerHTML = html; lastTimelineHtml = html; }
  el.classList.remove("hidden");
  title.classList.remove("hidden");
}
let lastTimelineHtml = "";

// Tap the date in the week list: jump to the "Next date" card
document.getElementById("timeline").addEventListener("click", (e) => {
  if (e.target.closest("[data-tl-visit]")) document.getElementById("visit-card").scrollIntoView({ behavior: "smooth", block: "center" });
});

// Plane icon direction for the week list: east-bound points right, west-bound points left
function f0dir(f) {
  if (f.originLon != null && f.destinationLon != null) return f.destinationLon >= f.originLon ? 90 : -90;
  return 90;
}



// Pick whose trip the top of the page shows, and set "flights" and "stays" to theirs
function tripGoing(list, withStays) {
  if (pickHero(list)) return true;                                   // a flight coming up, in the air, or just landed
  const last = list[list.length - 1];                                // away, with no more flights booked
  if (last && !HOME_AIRPORTS.includes(last.destination) && Date.now() - new Date(arrivalTime(last)).getTime() < 14 * 86400000) return true;
  return withStays && joshStays.some((s) => new Date(s.check_out).getTime() > Date.now() - 12 * 3600000);
}
function applyFocus() {
  const joshList = allFlights.filter((f) => travelerOf(f) === "josh");
  const arcList = allFlights.filter((f) => travelerOf(f) === "arc");
  const joshGoing = tripGoing(joshList, true);
  const arcGoing = !isFamily && tripGoing(arcList, false);
  if (!arcGoing) focus = "josh";
  else if (!focusPicked) {
    const air = (list) => pickHero(list) && phaseOf(pickHero(list)) === "air";
    if (!joshGoing) focus = "arc";
    else if (air(arcList) && !air(joshList)) focus = "arc";
    else if (air(joshList) && !air(arcList)) focus = "josh";
    else focus = isJoshMe() ? "arc" : "josh";                       // both away: show the other person's trip
  }
  flights = focus === "arc" ? arcList : joshList;
  stays = focus === "arc" ? [] : joshStays;
  renderSwitch(arcGoing);
}
function renderSwitch(show) {
  const el = document.getElementById("who-switch");
  if (!el) return;
  if (!show) { el.classList.add("hidden"); el.innerHTML = ""; return; }
  const html = ["josh", "arc"].map((who) => `
    <button type="button" class="who-btn${focus === who ? " on" : ""}" data-focus="${who}">
      <span class="avatar small" data-score-avatar="${who === "josh" ? "Josh" : "Arc"}">${who === "josh" ? "J" : "A"}</span>${who === "josh" ? "Josh" : ARC_NAME}
    </button>`).join("");
  if (el.dataset.focus !== focus || !el.innerHTML) {
    el.innerHTML = html;
    el.dataset.focus = focus;
    paintScoreAvatars();
  }
  el.classList.remove("hidden");
}
document.getElementById("who-switch")?.addEventListener("click", (e) => {
  const b = e.target.closest("[data-focus]");
  if (!b || b.dataset.focus === focus) return;
  focus = b.dataset.focus;
  focusPicked = true;
  lastTimelineHtml = "";
  applyFocus();
  render();
  renderMap(pickHero(flights));
  renderFlightTools();
});

// ---------- FIX MY FLIGHTS ----------
// Josh can fix any flight. Arc can add and fix her own.
// For when the calendar is wrong: remove a flight, change it, or add one by hand.

let hiddenFlights = [];
let hiddenStays = [];
const isJoshMe = () => myName.toLowerCase() === "josh";

async function callFn(name, body) {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    let msg = error.message;
    try { msg = (await error.context.json()).error || msg; } catch { /* keep the first message */ }
    throw new Error(msg);
  }
  if (!data?.ok) throw new Error(data?.error || "That didn't work");
  return data;
}

const canEditFlight = (f) => !isFamily && (isJoshMe() || travelerOf(f) === "arc");
function flightToolsHtml(f) {
  if (isFamily) return "";
  const arcs = travelerOf(f) === "arc";
  const swap = `<button type="button" class="ghost small fl-swap" data-fl-swap="${f.id}" data-to="${arcs ? "josh" : "arc"}">${arcs ? `Josh's flight, not ${ARC_NAME}'s` : `${ARC_NAME}'s flight, not ${isJoshMe() ? "mine" : "Josh's"}`}</button>`;
  if (!canEditFlight(f)) return `<div class="sheet-actions one">${swap}</div>`;
  return `
    <div class="sheet-actions one">${swap}</div>
    <div class="sheet-actions">
      <button type="button" class="ghost small" data-fl-change="${f.id}">Change flight</button>
      <button type="button" class="ghost small fl-remove" data-fl-remove="${f.id}">Remove flight</button>
    </div>
    <p class="sheet-note">${travelerOf(f) === "arc" ? `${ARC_NAME}'s flight, added by hand.` : "Only you see these. Use them when your calendar is wrong."}</p>`;
}

function stayToolsHtml(s) {
  if (!isJoshMe()) return "";
  return `
    <div class="sheet-actions one">
      <button type="button" class="ghost small fl-remove" data-st-remove="${s.id}">Remove stay</button>
    </div>
    <p class="sheet-note">Only you see this. Use it when your calendar is wrong.</p>`;
}

function renderFlightTools() {
  const el = document.getElementById("flight-tools");
  if (!el) return;
  if (isFamily) { el.classList.add("hidden"); return; }
  const removed = hiddenFlights.length + (isJoshMe() ? hiddenStays.length : 0);
  el.innerHTML = `
    <button type="button" class="link-button" data-fl-add>+ Add a flight</button>
    ${removed ? `<button type="button" class="link-button fl-hidden-link" data-fl-hidden>Removed (${removed})</button>` : ""}`;
  el.classList.remove("hidden");
}

function openFlightForm(replaces = null) {
  const old = replaces && allFlights.find((x) => String(x.id) === String(replaces));
  const who = old ? travelerOf(old) : (isJoshMe() ? focus : "arc");
  const whoPicker = isJoshMe() && !old ? `
      <div class="field"><span>Whose flight</span>
        <div class="seg" id="fl-who">
          <button type="button" class="seg-btn${who === "josh" ? " on" : ""}" data-who="josh">Mine</button>
          <button type="button" class="seg-btn${who === "arc" ? " on" : ""}" data-who="arc">${ARC_NAME}'s</button>
        </div>
      </div>` : "";
  openSheet(`
    <p class="sheet-kicker">${old ? `Change ${old.flightNumber}` : "Add a flight"}</p>
    <h2 class="sheet-title">${old ? "Change flight" : "Add a flight"}</h2>
    <form class="pc-form" id="fl-form" data-replaces="${old ? old.id : ""}" data-traveler="${who}">
      ${whoPicker}
      <label class="field"><span>Flight number</span><input id="fl-num" type="text" placeholder="WN1234" autocapitalize="characters" autocomplete="off" required></label>
      <label class="field"><span>Date it leaves</span><input id="fl-date" type="date" required value="${old ? escapeHtml(old.date) : ""}"></label>
      <label class="field"><span>From airport (if it has more than one stop)</span><input id="fl-from" type="text" maxlength="3" placeholder="BWI" autocapitalize="characters" autocomplete="off" value="${old ? escapeHtml(old.origin) : ""}"></label>
      <button type="submit" class="fl-submit">${old ? "Save change" : "Add flight"}</button>
      <p class="error" id="fl-error"></p>
      ${old ? `<p class="sheet-note">${old.flightNumber} (${old.origin} → ${old.destination}) is removed when the new flight is saved. Alerts follow the new one.</p>` : `<p class="sheet-note">It's looked up like a calendar flight: times, map, and alerts. ${isJoshMe() ? `For ${ARC_NAME}'s flights, you get the alerts.` : "Josh gets the alerts."}</p>`}
    </form>`);
}

// "Arc's flight, not mine" (or the other way): fixes a flight the calendar gave to the wrong person
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-fl-swap]");
  if (!b) return;
  if (location.hash.startsWith("#demo")) { closeSheet(); eggToast("Preview: nothing changed"); return; }
  b.disabled = true;
  try {
    await callFn("manage-flight", { setTraveler: b.dataset.flSwap, traveler: b.dataset.to });
    closeSheet();
    eggToast(b.dataset.to === "arc" ? `Moved to ${ARC_NAME}'s flights` : "Moved to Josh's flights");
    lastTimelineHtml = "";
    await loadFlights();
  } catch (err) { b.disabled = false; eggToast(err.message); }
});

document.addEventListener("click", (e) => {      // "Mine" / "Arc's" in the add-a-flight form
  const b = e.target.closest("#fl-who [data-who]");
  if (!b) return;
  document.querySelectorAll("#fl-who .seg-btn").forEach((x) => x.classList.toggle("on", x === b));
  document.getElementById("fl-form").dataset.traveler = b.dataset.who;
});

function openHiddenFlights() {
  openSheet(`
    <p class="sheet-kicker">Only you see these</p>
    <h2 class="sheet-title">Removed</h2>
    <div class="sheet-rows">
      ${hiddenFlights.map((f) => `
        <div class="sheet-row fl-hidden-row">
          <span>${travelerOf(f) === "arc" ? `${ARC_NAME} · ` : ""}${f.flightNumber} · ${f.origin} → ${f.destination}<br><small>${formatAt(departureTime(f))}</small></span>
          <button type="button" class="ghost small" data-fl-unhide="${f.id}">Put back</button>
        </div>`).join("")}
      ${(isJoshMe() ? hiddenStays : []).map((s) => `
        <div class="sheet-row fl-hidden-row">
          <span>${escapeHtml(s.hotel || "Hotel")} · ${escapeHtml(s.city || "")}<br><small>${formatDay(s.check_in)} to ${formatDay(s.check_out)}</small></span>
          <button type="button" class="ghost small" data-st-unhide="${s.id}">Put back</button>
        </div>`).join("")}
      ${hiddenFlights.length + (isJoshMe() ? hiddenStays.length : 0) ? "" : `<p class="sheet-note">None.</p>`}
    </div>`);
}

document.addEventListener("click", async (e) => {
  if (e.target.closest("[data-fl-add]")) return openFlightForm();
  if (e.target.closest("[data-fl-hidden]")) return openHiddenFlights();
  const ch = e.target.closest("[data-fl-change]");
  if (ch) return openFlightForm(ch.dataset.flChange);
  const rm = e.target.closest("[data-fl-remove]");
  const un = e.target.closest("[data-fl-unhide]");
  const srm = e.target.closest("[data-st-remove]");
  const sun = e.target.closest("[data-st-unhide]");
  const rem = rm || srm;
  if (rem && !rem.classList.contains("sure")) {     // two taps, so a slip doesn't remove it
    const label = rem.textContent;
    rem.classList.add("sure"); rem.textContent = "Tap again to remove";
    setTimeout(() => { rem.classList.remove("sure"); rem.textContent = label; }, 3000);
    return;
  }
  const btn = rm || un || srm || sun;
  if (!btn) return;
  if (location.hash.startsWith("#demo")) { closeSheet(); eggToast("Preview: nothing changed"); return; }
  btn.disabled = true;
  try {
    const body = rm ? { hide: rm.dataset.flRemove } : un ? { unhide: un.dataset.flUnhide }
      : srm ? { hideStay: srm.dataset.stRemove } : { unhideStay: sun.dataset.stUnhide };
    await callFn("manage-flight", body);
    closeSheet();
    eggToast(rm ? "Flight removed. No more alerts for it." : srm ? "Stay removed" : "Put back");
    lastTimelineHtml = "";
    await loadFlights();
  } catch (err) {
    btn.disabled = false;
    eggToast(err.message);
  }
});

document.addEventListener("submit", async (e) => {
  if (e.target.id !== "fl-form") return;
  e.preventDefault();
  const err = document.getElementById("fl-error");
  const btn = e.target.querySelector(".fl-submit");
  const label = btn.textContent;
  const add = {
    flightNumber: document.getElementById("fl-num").value,
    date: document.getElementById("fl-date").value,
    origin: document.getElementById("fl-from").value,
    traveler: e.target.dataset.traveler,
  };
  if (location.hash.startsWith("#demo")) { closeSheet(); eggToast("Preview: nothing changed"); return; }
  btn.disabled = true; btn.textContent = "Looking it up…"; err.textContent = "";
  try {
    const res = await callFn("manage-flight", { add, replaces: e.target.dataset.replaces || undefined });
    closeSheet();
    eggToast(`Saved: ${res.route}`);
    lastTimelineHtml = "";
    await loadFlights();
  } catch (ex) {
    err.textContent = ex.message;
    btn.disabled = false; btn.textContent = label;
  }
});

// ---------- DETAIL SHEET ----------
// Tap a flight or hotel in "This week" to see more.

const sheet = document.createElement("div");
sheet.className = "sheet hidden";
sheet.innerHTML = `
  <div class="sheet-backdrop" data-close></div>
  <div class="sheet-panel" role="dialog" aria-modal="true">
    <div class="sheet-grip"></div>
    <div id="sheet-body"></div>
    <button type="button" class="ghost sheet-done" data-close>Done</button>
  </div>`;
document.body.appendChild(sheet);

function openSheet(html) {
  const body = document.getElementById("sheet-body");
  body.innerHTML = html;
  body.scrollTop = 0;
  sheet.classList.remove("hidden");
  document.body.classList.add("sheet-open");     // stop the page behind from scrolling
}
function closeSheet() { sheet.classList.add("hidden"); document.body.classList.remove("sheet-open"); }
sheet.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) closeSheet(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSheet(); });

const sheetRow = (label, value) => value ? `<div class="sheet-row"><span>${label}</span><strong>${value}</strong></div>` : "";

// "8:10 AM local" when the airport is not on Eastern time
function airportLocal(utc, localString) {
  if (!localString) return "";
  const local = toAirportClock(utc, localString)
    .toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
  const et = formatAt(utc, null, false);
  return local === et ? "" : ` <span class="sheet-local">(${local} local)</span>`;
}

function flightSheet(f) {
  const phase = phaseOf(f);
  const mins = Math.round((new Date(arrivalTime(f)) - new Date(departureTime(f))) / 60000);
  const delay = delayMinutes(f);
  const status = STATUS_TEXT[f.status] || "Scheduled";
  return `
    <p class="sheet-kicker">${f.flightNumber} · ${formatDay(departureTime(f))}</p>
    <h2 class="sheet-title">${city(f.origin)} → ${city(f.destination)}</h2>
    <div class="sheet-rows">
      ${sheetRow("Status", delay && phase === "upcoming" ? `Delayed ${delay} min` : status)}
      ${sheetRow(phase === "upcoming" ? "Departs" : "Took off", formatAt(departureTime(f), null, false) + airportLocal(departureTime(f), f.departureLocal))}
      ${sheetRow(phase === "landed" ? "Landed" : "Lands", formatAt(arrivalTime(f), null, false) + airportLocal(arrivalTime(f), f.arrivalLocal))}
      ${sheetRow("Flight time", mins > 0 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : "")}
      ${sheetRow("Plane", f.aircraft ? escapeHtml(f.aircraft) : "")}
      ${sheetRow("Bags", f.baggageBelt ? `Belt ${escapeHtml(f.baggageBelt)}` : "")}
    </div>
    <p class="sheet-note">Times are Eastern (your time).</p>`;
}

function staySheet(s) {
  const nights = Math.max(1, Math.round(
    (new Date(dayKeyET(s.check_out)) - new Date(dayKeyET(s.check_in))) / 86400000));
  const maps = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${s.hotel}, ${s.address || s.city}`)}`;
  return `
    <p class="sheet-kicker">Hotel · ${nights} night${nights === 1 ? "" : "s"}</p>
    <h2 class="sheet-title">${escapeHtml(s.hotel)}</h2>
    <div class="sheet-rows">
      ${sheetRow("Where", escapeHtml(`${s.city}, ${s.state || ""}`.replace(/, $/, "")))}
      ${sheetRow("Check-in", formatAt(s.check_in))}
      ${sheetRow("Check-out", formatAt(s.check_out))}
    </div>
    ${s.address ? `<a class="sheet-link" href="${maps}" target="_blank" rel="noopener">${escapeHtml(s.address)} ↗</a>` : ""}
    <p class="sheet-note">Check-in and check-out times are the usual 3 PM and 11 AM.</p>`;
}

function openDetail(target) {
  const fid = target.closest("[data-flight]")?.dataset.flight;
  const sid = target.closest("[data-stay]")?.dataset.stay;
  const f = fid && flights.find((x) => String(x.id) === fid);
  const s = sid && stays.find((x) => String(x.id) === sid);
  if (f) openSheet(flightSheet(f) + flightToolsHtml(f));
  else if (s) openSheet(staySheet(s) + stayToolsHtml(s));
}
const timelineEl = document.getElementById("timeline");
timelineEl.addEventListener("click", (e) => openDetail(e.target));
timelineEl.addEventListener("keydown", (e) => { if (e.key === "Enter") openDetail(e.target); });

// ---------- MAP ----------

let map = null;        // the Leaflet map (made once)
let mapLayers = null;  // lines and markers (redrawn on each update)

// Points along the curved (great-circle) path between two [lat, lon] points
function greatCirclePoints(a, b, steps = 64) {
  const rad = (d) => (d * Math.PI) / 180;
  const deg = (r) => (r * 180) / Math.PI;
  const [lat1, lon1] = [rad(a[0]), rad(a[1])];
  const [lat2, lon2] = [rad(b[0]), rad(b[1])];
  const d = 2 * Math.asin(Math.sqrt(
    Math.sin((lat2 - lat1) / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin((lon2 - lon1) / 2) ** 2
  ));
  if (d === 0) return [a, b];

  const points = [];
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const A = Math.sin((1 - f) * d) / Math.sin(d);
    const B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(lat1) * Math.cos(lon1) + B * Math.cos(lat2) * Math.cos(lon2);
    const y = A * Math.cos(lat1) * Math.sin(lon1) + B * Math.cos(lat2) * Math.sin(lon2);
    const z = A * Math.sin(lat1) + B * Math.sin(lat2);
    points.push([deg(Math.atan2(z, Math.sqrt(x * x + y * y))), deg(Math.atan2(y, x))]);
  }
  return points;
}

// Compass direction (0 = north, 90 = east) from point a to point b
function bearing(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
  const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) -
            Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function airportIcon(code) {
  return L.divIcon({
    className: "map-airport",
    html: `<span class="map-dot"></span><span class="map-label">${code}</span>`,
    iconSize: [0, 0],
  });
}

// ---------- State borders ----------
let statesLayer = null;
let mapHero = null;

// Is a point inside a state's shape? (ray casting: count how many edges a line to the right crosses)
function inRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function inState(lat, lon, geometry) {
  const polys = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  return polys.some((poly) => inRing(lon, lat, poly[0]) && !poly.slice(1).some((hole) => inRing(lon, lat, hole)));
}

// Faint borders everywhere; the two states of this flight glow red
function stateStyle(feature) {
  const h = mapHero;
  const lit = h && h.originLat != null &&
    (inState(h.originLat, h.originLon, feature.geometry) || inState(h.destinationLat, h.destinationLon, feature.geometry));
  return lit
    ? { color: "#ff4545", weight: 1.2, opacity: 0.55, fill: true, fillColor: "#ff4545", fillOpacity: 0.08 }
    : { color: "#ffffff", weight: 0.7, opacity: 0.16, fill: false };
}

function renderMap(hero) {
  const card = document.getElementById("map-card");

  // Hide the map if there is no flight or no airport locations yet
  if (!hero || hero.originLat == null || hero.destinationLat == null) {
    card.classList.add("hidden");
    return;
  }
  card.classList.remove("hidden");

  // Make the map the first time only
  if (!map) {
    map = L.map("map", { zoomControl: false, scrollWheelZoom: false });
    map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
      attribution: "Tiles &copy; Esri",
      maxZoom: 12,
    }).addTo(map);
    // State borders sit under the route lines (their own layer, below the default overlay layer)
    map.createPane("states").style.zIndex = 350;
    fetch("us-states.json").then((r) => r.json()).then((geo) => {
      statesLayer = L.geoJSON(geo, { pane: "states", interactive: false, style: stateStyle }).addTo(map);
    }).catch(() => { /* no borders if the file can't load */ });
    mapLayers = L.layerGroup().addTo(map);
    hookPaTaps();
    hookSpaceEgg();
  }
  mapHero = hero;
  if (statesLayer) statesLayer.setStyle(stateStyle);
  map.invalidateSize();
  mapLayers.clearLayers();

  const from = [hero.originLat, hero.originLon];
  const to = [hero.destinationLat, hero.destinationLon];
  const phase = phaseOf(hero);
  const live = phase === "air" && hero.lat != null && hero.lon != null;

  // Where the plane is: its live position, or an estimate from the schedule
  const fullPath = greatCirclePoints(from, to);
  const estIndex = Math.round(progressOf(hero) * (fullPath.length - 1));
  const pos = live ? [hero.lat, hero.lon] : fullPath[estIndex];

  // Bright line = flown so far, dashed line = still to go.
  // Both lines pass through the plane, so it always sits on the route.
  let flown, toGo;
  if (phase === "air") {
    flown = greatCirclePoints(from, pos, 32);
    toGo = greatCirclePoints(pos, to, 32);
  } else if (phase === "landed") {
    flown = fullPath; toGo = [];
  } else {
    flown = []; toGo = fullPath;
  }
  if (toGo.length) L.polyline(toGo, { color: "#ffffff", opacity: 0.25, weight: 2, dashArray: "2 6" }).addTo(mapLayers);
  if (flown.length) L.polyline(flown, { color: "#ff4545", weight: 3 }).addTo(mapLayers);

  // Airports
  L.marker(from, { icon: airportIcon(hero.origin), interactive: false }).addTo(mapLayers);
  L.marker(to, { icon: airportIcon(hero.destination), interactive: false }).addTo(mapLayers);

  // Plane, pointing the way it's flying
  if (phase === "air") {
    const heading = hero.heading ?? (toGo.length > 1 ? bearing(toGo[0], toGo[1]) : bearing(from, to));
    L.marker(pos, {
      interactive: true,       // tappable for an easter egg
      keyboard: false,
      icon: L.divIcon({
        className: "map-plane",
        html: `<div style="transform: rotate(${heading - 90}deg)">${PLANE_SVG}</div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      }),
    }).addTo(mapLayers);
  }

  map.fitBounds(L.latLngBounds([from, to]), { padding: [36, 36] });
}

function render() {
  const hero = pickHero(flights);
  renderHeadline(hero);
  renderClock(hero);
  renderDistance(hero);
  renderJoshClock(hero);
  renderHero(hero);
  renderHomeCard(hero);
  renderVisit();
  renderTimeline();
  tickTimeout();
}

// ---------- WHO IS SIGNED IN ----------

let myName = "";
const otherName = () => (myName.toLowerCase() === "josh" ? "Arc" : "Josh");

let isFamily = false;   // Mom: tracker only, no kisses, scoreboard, dates, or notes

async function loadMe() {
  // The saved session is on the phone already, so this needs no network (instant open)
  const { data: { session } } = await supabase.auth.getSession();
  const user = session?.user;
  myName = user?.user_metadata?.name || "";
  isFamily = user?.app_metadata?.role === "family" || location.hash === "#demo-family"; // #demo-family = preview Mom's view
  document.body.classList.toggle("family", isFamily);
  myId = user?.id || null;
  myEmail = user?.email || "";
  document.getElementById("me-avatar").textContent = (myName || "?").slice(0, 1).toUpperCase();
  document.getElementById("me-hi").textContent = myName ? `Hi, ${myName}` : "Hi";
  document.getElementById("ping-title").textContent = `Send ${otherName()} something`;
  loadProfiles();
}

// ---------- PROFILE PHOTOS ----------
// Tap your circle (top left) to pick a photo. It is shrunk to a small square on the phone,
// saved in a private Supabase folder, and shown to the other person too.

let myId = null;
let myEmail = "";
let profiles = [];            // [{ id, name, avatar_path, is_family, updated_at }]
const photoUrls = {};         // profile id -> temporary link to the photo

async function photoUrl(p) {
  if (!p?.avatar_path) return null;
  const key = `${p.id}:${p.updated_at}`;
  if (photoUrls[key]) return photoUrls[key];
  const { data } = await supabase.storage.from("avatars").createSignedUrl(p.avatar_path, 60 * 60 * 24);
  if (data?.signedUrl) photoUrls[key] = data.signedUrl;
  return photoUrls[key] || null;
}

// Fill a circle with a photo, or the first letter of the name
async function paintAvatar(el, p, name) {
  if (!el) return;
  const url = await photoUrl(p);
  el.innerHTML = url
    ? `<img src="${url}" alt="">`
    : escapeHtml((name || "?").slice(0, 1).toUpperCase());
}

// Josh's profile, and Arc's (the partner who is not family)
const joshProfile = () => profiles.find((p) => (p.name || "").toLowerCase() === "josh") || null;
const arcProfile = () => profiles.find((p) => (p.name || "").toLowerCase() !== "josh" && !p.is_family) || null;

async function loadProfiles() {
  if (myId) {
    // Make sure my own row exists (name and family flag kept current)
    await supabase.from("profiles").upsert({ id: myId, name: myName, is_family: isFamily, ...(myEmail ? { email: myEmail } : {}) }, { onConflict: "id", ignoreDuplicates: false });
  }
  const { data } = await supabase.from("profiles").select("*");
  profiles = data || [];
  paintAvatar(document.getElementById("me-avatar"), profiles.find((p) => p.id === myId), myName);
  paintScoreAvatars();
  if (!isFamily) { lastRecentHtml = ""; loadRecent(); }   // repaint photos in the Recent card
  if (!isFamily && document.getElementById("water-card")?.innerHTML) {   // my bottle size is on my profile
    myBottle = Number(profiles.find((p) => p.id === myId)?.bottle_oz) || null;
    renderWater();
  }
  if (myName.toLowerCase() === "josh") loadEggs();
  if (!isFamily) { lastHandsHtml = ""; renderHands(); }                 // arm colors are on the profiles
  if (currentTab === "settings") renderSettings();
}

function paintScoreAvatars() {
  document.querySelectorAll("[data-score-avatar]").forEach((el) => {
    const who = el.dataset.scoreAvatar;
    paintAvatar(el, who === "Josh" ? joshProfile() : arcProfile(), who);
  });
}

// Shrink any photo to a square (320 x 320 unless asked), center crop, as a JPEG
async function squarePhoto(file, size = 320) {
  const img = await createImageBitmap(file);
  const side = Math.min(img.width, img.height);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  canvas.getContext("2d").drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
}

const photoInput = document.createElement("input");
photoInput.type = "file";
photoInput.accept = "image/*";
photoInput.hidden = true;
document.body.appendChild(photoInput);

const meAvatar = document.getElementById("me-avatar");
meAvatar.setAttribute("role", "button");
meAvatar.setAttribute("tabindex", "0");
meAvatar.setAttribute("aria-label", "Change your photo");
meAvatar.removeAttribute("aria-hidden");
meAvatar.addEventListener("click", () => photoInput.click());
meAvatar.addEventListener("keydown", (e) => { if (e.key === "Enter") photoInput.click(); });

photoInput.addEventListener("change", async () => {
  const file = photoInput.files?.[0];
  photoInput.value = "";
  if (!file || !myId) return;
  meAvatar.classList.add("busy");
  try {
    const blob = await squarePhoto(file);
    const path = `${myId}.jpg`;
    const { error } = await supabase.storage.from("avatars").upload(path, blob, { upsert: true, contentType: "image/jpeg" });
    if (error) throw error;
    await supabase.from("profiles").upsert({ id: myId, name: myName, is_family: isFamily, avatar_path: path, updated_at: new Date().toISOString() });
    await loadProfiles();
  } catch (err) {
    alert("Couldn't save the photo. Try again.\n" + (err.message || err));
  } finally {
    meAvatar.classList.remove("busy");
  }
});

// ---------- NEXT TIME TOGETHER ----------
// One shared row in the next_visit table. Either of you can set it.

let visit = null;        // { title, at }
let editingVisit = false;

async function loadVisit() {
  const { data } = await supabase.from("next_visit").select("*").eq("id", 1).maybeSingle();
  visit = data || null;
  renderVisit();
}

// "2026-10-10T19:30" for the date picker, in this phone's time
function toPickerValue(iso) {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

let visitKey = "";       // what's drawn now, so we only redraw when it changes

function renderVisit() {
  const el = document.getElementById("visit-card");
  if (editingVisit) return; // don't wipe the form while typing

  const upcoming = visit?.at && new Date(visit.at).getTime() > Date.now() - 6 * 3600000;
  const key = upcoming ? `set|${visit.title}|${visit.at}` : "empty";

  // Same card as before: just tick the clock (keeps buttons tappable)
  if (key === visitKey && el.firstElementChild) {
    if (upcoming) {
      const left = new Date(visit.at).getTime() - Date.now();
      el.querySelector(".strip-time").textContent = left > 0 ? formatDuration(left) : "Today!";
    }
    return;
  }
  visitKey = key;

  if (!upcoming) {
    el.innerHTML = `
      <article class="strip visit empty">
        <span class="strip-icon">${ICON.calendar}</span>
        <div class="strip-main">
          <span class="strip-label">Next date</span>
          <span class="strip-note">Plan a date and count down to it</span>
        </div>
        <button type="button" class="chip-button" data-visit-edit>Set</button>
      </article>`;
  } else {
    const at = visit.at;
    const left = new Date(at).getTime() - Date.now();
    const day = new Date(at).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: TIME_ZONE });
    el.innerHTML = `
      <article class="strip visit">
        <span class="strip-icon">${ICON.calendar}</span>
        <div class="strip-main">
          <span class="strip-label">${escapeHtml(visit.title || "Next date")}</span>
          <span class="strip-time">${left > 0 ? formatDuration(left) : "Today!"}</span>
          <span class="strip-note">${day} · ${formatAt(at, null, false)}</span>
        </div>
        <button type="button" class="chip-button" data-visit-edit>Edit</button>
      </article>`;
  }
}

function openVisitEditor() {
  editingVisit = true;
  const el = document.getElementById("visit-card");
  el.innerHTML = `
    <form class="strip visit editing" id="visit-form">
      <span class="strip-label">Next date</span>
      <label class="field"><span>What</span>
        <input id="visit-title" type="text" maxlength="60" placeholder="Dinner date, weekend away…" value="${escapeHtml(visit?.title || "")}">
      </label>
      <label class="field"><span>When</span>
        <input id="visit-at" type="datetime-local" required value="${visit?.at ? toPickerValue(visit.at) : ""}">
      </label>
      <div class="visit-actions">
        <button type="button" class="ghost" id="visit-cancel">Cancel</button>
        <button type="submit">Save</button>
      </div>
    </form>`;
  document.getElementById("visit-cancel").addEventListener("click", () => { editingVisit = false; visitKey = ""; renderVisit(); });
  document.getElementById("visit-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = document.getElementById("visit-title").value.trim();
    const atValue = document.getElementById("visit-at").value;
    if (!atValue) return;
    const { error } = await supabase.from("next_visit").upsert({ id: 1, title, at: new Date(atValue).toISOString() });
    editingVisit = false;
    visitKey = "";
    if (error) { alert("Could not save: " + error.message); }
    await loadVisit();
  });
}

document.getElementById("visit-card").addEventListener("click", (e) => {
  if (e.target.closest("[data-visit-edit]")) openVisitEditor();
});

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ---------- THIS WEEK'S SCOREBOARD ----------

const SCORE_ICON = {
  kiss: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#ff6f91" d="M12 21s-7.5-4.6-9.6-9.2C.9 8.5 3 5 6.4 5c2 0 3.6 1.1 4.6 2.6C12 6.1 13.6 5 15.6 5 19 5 21.1 8.5 19.6 11.8 17.5 16.4 12 21 12 21z"/></svg>',
  hug: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="11" r="9" fill="#ffb547"/><path d="M8 9.5q1.2-1.3 2.4 0M13.6 9.5q1.2-1.3 2.4 0M8.8 13q3.2 2.8 6.4 0" fill="none" stroke="#3a2205" stroke-width="1.6" stroke-linecap="round"/></svg>',
  punch: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 2.5h6.5a5.5 5.5 0 0 1 5.5 5.5v3.5a5.5 5.5 0 0 1-5.5 5.5H8.5A4.5 4.5 0 0 1 4 12.5V6.5a4 4 0 0 1 4-4z" fill="#ff4545"/><rect x="6.5" y="17.6" width="10.5" height="4" rx="1.3" fill="#ffb0b0"/></svg>',
};

async function loadScores() {
  loadRecap();
  const el = document.getElementById("score-card");
  // All-time totals. The database counts them, so this stays fast as the numbers grow.
  const count = (type, josh) => {
    let q = supabase.from("pings").select("id", { count: "exact", head: true }).eq("type", type);
    q = josh ? q.ilike("sender_name", "josh") : q.not("sender_name", "ilike", "josh");
    return q.then(({ count, error }) => { if (error) throw error; return count || 0; });
  };
  let people;
  try {
    const [ak, ah, ap, jk, jh, jp] = await Promise.all([
      count("kiss", false), count("hug", false), count("punch", false),
      count("kiss", true), count("hug", true), count("punch", true),
    ]);
    people = { Arc: { kiss: ak, hug: ah, punch: ap }, Josh: { kiss: jk, hug: jh, punch: jp } };
  } catch {
    el.classList.add("hidden"); return;
  }

  el.innerHTML = `
    <h2 class="section-title">All time</h2>
    <div class="card score">
    ${Object.entries(people).map(([name, c]) => `
      <div class="score-row">
        <span class="score-name"><span class="avatar small" data-score-avatar="${name}">${name.slice(0, 1)}</span>${escapeHtml(name)}</span>
        <span class="score-cell">${SCORE_ICON.kiss}${c.kiss}</span>
        <span class="score-cell">${SCORE_ICON.hug}${c.hug}</span>
        <span class="score-cell">${SCORE_ICON.punch}${c.punch}</span>
      </div>`).join("")}
    </div>
  `;
  el.classList.remove("hidden");
  paintScoreAvatars();
}

// ---------- RECENT (last 10 kisses, hugs, and punches) ----------

const RECENT_VERB = { kiss: "sent a kiss", hug: "sent a hug", punch: "threw a punch" };

// "just now", "4 min ago", "3 hr ago", "Yesterday 9:14 PM", "Mon 9:14 PM", "Oct 3"
function whenLabel(time) {
  const t = new Date(time);
  const mins = Math.floor((Date.now() - t.getTime()) / 60000);
  const clock = t.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
  if (mins < 60 * 6 || t >= dayStart) return timeAgo(time);
  const daysBack = Math.ceil((dayStart - t) / 86400000);
  if (daysBack <= 1) return `Yesterday ${clock}`;
  if (daysBack < 7) return `${t.toLocaleDateString([], { weekday: "short" })} ${clock}`;
  return t.toLocaleDateString([], { month: "short", day: "numeric" });
}

let lastRecentHtml = "";
async function loadRecent() {
  const el = document.getElementById("recent-card");
  if (!el || isFamily) return;
  const { data, error } = await supabase.from("pings")
    .select("sender_id, sender_name, type, created_at")
    .order("created_at", { ascending: false })
    .limit(10);
  if (error || !data?.length) { el.classList.add("hidden"); renderPingBack(null); return; }
  renderPingBack(data[0]);

  const html = `
    <div class="section-row">
      <h2 class="section-title">Recent</h2>
      <button type="button" class="link-button see-all" id="recent-all">See all</button>
    </div>
    <div class="card recent">${data.map(recentRowHtml).join("")}</div>`;
  el.classList.remove("hidden");
  if (html === lastRecentHtml) return;       // nothing new: do not redraw
  lastRecentHtml = html;
  el.innerHTML = html;
  paintRecentAvatars(el, data);
}

// ---------- PING BACK ----------
// For 5 minutes after the other person sends something, a button at the top sends one right back.

const BACK_LABEL = { kiss: "Kiss back", hug: "Hug back", punch: "Punch back" };
let pingBackTimer = null;
function renderPingBack(latest) {
  const el = document.getElementById("pingback");
  if (!el) return;
  clearTimeout(pingBackTimer);
  const fromJosh = (latest?.sender_name || "").toLowerCase() === "josh";
  const meJosh = myName.toLowerCase() === "josh";
  const age = latest ? Date.now() - new Date(latest.created_at).getTime() : Infinity;
  if (!latest || isFamily || fromJosh === meJosh || age > 5 * 60000 || !BACK_LABEL[latest.type]) {
    el.classList.add("hidden"); el.innerHTML = ""; return;
  }
  const name = fromJosh ? "Josh" : "Arc";
  el.innerHTML = `
    <div class="card pingback">
      <span class="avatar small" data-who="${name}">${name.slice(0, 1)}</span>
      <span class="pb-text"><span><b>${name}</b> ${RECENT_VERB[latest.type]}</span><span class="pb-when">${timeAgo(latest.created_at)}</span></span>
      <button type="button" class="small pb-send" data-type="${latest.type}">${BACK_LABEL[latest.type]}</button>
    </div>`;
  el.classList.remove("hidden");
  paintAvatar(el.querySelector(".avatar"), profiles.find((p) => p.id === latest.sender_id) || (fromJosh ? joshProfile() : arcProfile()), name);
  pingBackTimer = setTimeout(() => renderPingBack(latest), 30000);   // update the time, then hide after 5 minutes
  tabDot("us", true);
}
document.getElementById("pingback").addEventListener("click", (e) => {
  const b = e.target.closest(".pb-send");
  if (!b) return;
  document.getElementById("pingback").classList.add("hidden");
  document.querySelector(`.ping[data-type="${b.dataset.type}"]`)?.click();
});

// ---------- RECENT: SEE ALL (last 50, with a filter) ----------

function recentRowHtml(r, i) {
  const name = (r.sender_name || "").toLowerCase() === "josh" ? "Josh" : "Arc";
  return `
      <div class="recent-row">
        <span class="avatar small" data-recent="${i}" data-who="${name}">${name.slice(0, 1)}</span>
        <span class="recent-text">
          <span class="recent-what"><b>${name}</b> ${RECENT_VERB[r.type] || "sent a " + escapeHtml(r.type)}</span>
          <span class="recent-when">${whenLabel(r.created_at)}</span>
        </span>
        <span class="recent-icon">${SCORE_ICON[r.type] || ""}</span>
      </div>`;
}
function paintRecentAvatars(box, data) {
  box.querySelectorAll("[data-recent]").forEach((a) => {
    const r = data[a.dataset.recent];
    const name = a.dataset.who;
    paintAvatar(a, profiles.find((x) => x.id === r.sender_id) || (name === "Josh" ? joshProfile() : arcProfile()), name);
  });
}
async function openRecentAll(type = "all") {
  let q = supabase.from("pings").select("sender_id, sender_name, type, created_at")
    .order("created_at", { ascending: false }).limit(50);
  if (type !== "all") q = q.eq("type", type);
  const { data } = await q;
  const list = data || [];
  const chips = [["all", "All"], ["kiss", "Kisses"], ["hug", "Hugs"], ["punch", "Punches"]]
    .map(([k, l]) => `<button type="button" class="chip${k === type ? " on" : ""}" data-recent-filter="${k}">${l}</button>`).join("");
  openSheet(`
    <p class="sheet-kicker">Last ${list.length || 50}</p>
    <h2 class="sheet-title">Recent</h2>
    <div class="chips">${chips}</div>
    <div class="recent recent-sheet">${list.map(recentRowHtml).join("") || `<p class="sheet-note">Nothing here yet.</p>`}</div>`);
  paintRecentAvatars(document.getElementById("sheet-body"), list);
}
document.addEventListener("click", (e) => {
  if (e.target.closest("#recent-all")) return openRecentAll();
  const f = e.target.closest("[data-recent-filter]");
  if (f) openRecentAll(f.dataset.recentFilter);
});

// ---------- WEEK IN REVIEW (Sundays) ----------
// Monday to now, Eastern time: who sent the most this week.

// How far Eastern time is from UTC at a moment (in ms, e.g. -4 hours)
function etOffsetMs(t) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(t / 1000) * 1000;
}
// "2026-10-26" -> the moment it is midnight that day in Eastern time
function etMidnight(day) {
  const g = Date.parse(`${day}T00:00:00Z`);
  return new Date(g - etOffsetMs(g + 12 * 3600000));
}

const TROPHY = `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="#ffb547" d="M7 3h10v2h3v3a4 4 0 0 1-4 4h-.3A5 5 0 0 1 13 14.9V18h3v3H8v-3h3v-3.1A5 5 0 0 1 8.3 12H8a4 4 0 0 1-4-4V5h3zm0 4H6v1a2 2 0 0 0 1 1.7zm10 0v2.7A2 2 0 0 0 18 8V7z"/></svg>`;

async function loadRecap() {
  const el = document.getElementById("recap-card");
  if (!el || isFamily) return;
  const today = dayKeyET(Date.now());
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay();          // 0 = Sunday
  if (dow !== 0 && location.hash !== "#demo-recap") { el.classList.add("hidden"); return; }
  const monday = new Date(Date.parse(`${today}T12:00:00Z`) - ((dow + 6) % 7) * 86400000).toISOString().slice(0, 10);
  const { data, error } = await supabase.from("pings").select("sender_name, type")
    .gte("created_at", etMidnight(monday).toISOString()).limit(5000);
  if (error) { el.classList.add("hidden"); return; }
  const people = { Arc: { kiss: 0, hug: 0, punch: 0, all: 0 }, Josh: { kiss: 0, hug: 0, punch: 0, all: 0 } };
  for (const r of data || []) {
    const who = (r.sender_name || "").toLowerCase() === "josh" ? "Josh" : "Arc";
    if (people[who][r.type] == null) continue;
    people[who][r.type]++; people[who].all++;
  }
  const a = people.Arc.all, j = people.Josh.all;
  const winner = a > j ? "Arc" : j > a ? "Josh" : null;
  const line = a + j === 0 ? "A quiet week. Next week, maybe?"
    : winner ? `${winner} wins the week, ${Math.max(a, j)} to ${Math.min(a, j)}`
    : `A tie this week, ${a} to ${j}`;
  // Water this week (if the water table exists)
  let waterLine = "";
  const wq = await supabase.from("water_logs").select("user_id, oz").gte("created_at", etMidnight(monday).toISOString()).limit(5000);
  if (!wq.error && (wq.data || []).length) {
    const jid = joshProfile()?.id;
    const wj = wq.data.filter((r) => r.user_id === jid).reduce((t, r) => t + Number(r.oz), 0);
    const wa = wq.data.filter((r) => r.user_id !== jid).reduce((t, r) => t + Number(r.oz), 0);
    waterLine = `<p class="recap-water">Water: ${ARC_NAME} ${Math.round(wa)} oz · Josh ${Math.round(wj)} oz${wa !== wj ? ` · ${wa > wj ? ARC_NAME : "Josh"} wins` : ""}</p>`;
  }
  el.innerHTML = `
    <h2 class="section-title">Week in review</h2>
    <div class="card score recap">
      <p class="recap-line">${winner ? TROPHY : ""}<span>${line}</span></p>
      ${waterLine}
      ${Object.entries(people).map(([name, c]) => `
      <div class="score-row">
        <span class="score-name"><span class="avatar small" data-score-avatar="${name}">${name.slice(0, 1)}</span>${name}${name === winner ? TROPHY : ""}</span>
        <span class="score-cell">${SCORE_ICON.kiss}${c.kiss}</span>
        <span class="score-cell">${SCORE_ICON.hug}${c.hug}</span>
        <span class="score-cell">${SCORE_ICON.punch}${c.punch}</span>
      </div>`).join("")}
    </div>`;
  el.classList.remove("hidden");
  paintScoreAvatars();
}

// ---------- POSTCARDS ----------
// A photo and a short message from wherever you are. Either of you can send one.

let postcards = [];
const postcardUrls = {};
async function postcardPhoto(path) {
  if (!path) return null;
  if (postcardUrls[path]) return postcardUrls[path];
  const { data } = await supabase.storage.from("postcards").createSignedUrl(path, 60 * 60 * 24);
  if (data?.signedUrl) postcardUrls[path] = data.signedUrl;
  return postcardUrls[path] || null;
}
const CHAT_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" d="M4 5h16v11H9l-5 4z"/></svg>`;
const LIKE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${"M12 21s-7.5-4.6-9.6-9.2C.9 8.5 3 5 6.4 5c2 0 3.6 1.1 4.6 2.6C12 6.1 13.6 5 15.6 5 19 5 21.1 8.5 19.6 11.8 17.5 16.4 12 21 12 21z"}"/></svg>`;
const likeCount = (p) => (p.postcard_likes || []).length;
const iLiked = (p) => (p.postcard_likes || []).some((l) => l.user_id === myId);
const commentCount = (p) => (p.postcard_comments || []).length;
const commentWord = (n) => n === 0 ? "Comment" : n === 1 ? "1 comment" : `${n} comments`;
function reactHtml(p) {
  if (!p.postcard_likes) return "";          // likes and comments aren't set up yet
  return `
        <div class="pc-react">
          <button type="button" class="pc-like${iLiked(p) ? " on" : ""}" data-pc-like="${p.id}" aria-label="Like">${LIKE_ICON}<span>${likeCount(p) || ""}</span></button>
          <button type="button" class="pc-cmt" data-pc-comments="${p.id}">${CHAT_ICON}<span>${commentWord(commentCount(p))}</span></button>
        </div>`;
}
// Update like and comment buttons where they already are (the card and any open sheet), without redrawing photos
function syncReactions() {
  for (const p of postcards) {
    document.querySelectorAll(`[data-pc-like="${p.id}"]`).forEach((b) => {
      b.classList.toggle("on", iLiked(p));
      b.querySelector("span").textContent = likeCount(p) || "";
    });
    document.querySelectorAll(`[data-pc-comments="${p.id}"] span`).forEach((sp) => { sp.textContent = commentWord(commentCount(p)); });
  }
}
function postcardHtml(p) {
  const from = (p.sender_name || "").toLowerCase() === "josh" ? "Josh" : "Arc";
  return `
    <article class="postcard">
      ${p.photo_path ? `<div class="pc-photo" data-pc-photo="${escapeHtml(p.photo_path)}" data-pc-id="${p.id}"></div>` : ""}
      <div class="pc-body">
        <span class="pc-stamp">${SCORE_ICON.kiss}</span>
        <p class="pc-from">Postcard from <strong>${escapeHtml(p.city || "somewhere")}</strong></p>
        <p class="pc-msg">${escapeHtml(p.message).replace(/\n/g, "<br>")}</p>
        ${p.voice_path ? `<div class="pc-voice">${playerHtml({ path: p.voice_path, seconds: p.voice_seconds })}</div>` : ""}
        <p class="pc-sign">— ${from} · ${whenLabel(p.created_at)}</p>
        ${reactHtml(p)}
        <div class="pc-actions">
          ${p.photo_path ? `<button type="button" class="pc-act" data-pc-save="photo" data-pc-id="${p.id}">Save photo</button>` : ""}
          <button type="button" class="pc-act" data-pc-save="card" data-pc-id="${p.id}">Save postcard</button>
          ${p.sender_id === myId ? `<button type="button" class="link-button pc-del" data-pc-del="${p.id}">Delete</button>` : ""}
        </div>
      </div>
    </article>`;
}
async function fillPostcardPhotos(box) {
  box.querySelectorAll("[data-pc-photo]").forEach(async (d) => {
    const url = d.dataset.pcPhoto.startsWith("blob:") ? d.dataset.pcPhoto : await postcardPhoto(d.dataset.pcPhoto);
    if (url) d.innerHTML = `<img src="${url}" alt="">`;
  });
}
let lastPostcardHtml = "";
async function loadPostcards() {
  const el = document.getElementById("postcard-card");
  if (!el || isFamily) return;
  let { data, error } = await supabase.from("postcards")
    .select("*, postcard_likes(user_id), postcard_comments(id)").order("created_at", { ascending: false }).limit(50);
  if (error) {   // likes and comments aren't set up yet: postcards only
    ({ data, error } = await supabase.from("postcards").select("*").order("created_at", { ascending: false }).limit(50));
  }
  if (error) { el.classList.add("hidden"); return; }      // the postcards table isn't made yet
  postcards = data || [];
  syncReactions();
  const p = postcards[0];
  const html = `
    <div class="section-row">
      <h2 class="section-title">Postcards</h2>
      ${postcards.length > 1 ? `<button type="button" class="link-button see-all" id="postcards-all">See all (${postcards.length})</button>` : ""}
    </div>
    ${p ? postcardHtml(p) : `<div class="card pc-empty">No postcards yet. Send one from wherever you are.</div>`}
    <button type="button" class="ghost pc-new">Send a postcard</button>`;
  el.classList.remove("hidden");
  if (html === lastPostcardHtml) return;
  lastPostcardHtml = html;
  el.innerHTML = html;
  fillPostcardPhotos(el);
}


// ---------- POSTCARD LIKES AND COMMENTS ----------

async function toggleLike(id, onlyLike = false) {
  const p = postcards.find((x) => String(x.id) === String(id));
  if (!p || !p.postcard_likes) return;
  const liked = iLiked(p);
  if (liked && onlyLike) return;                      // a double-tap never un-likes
  p.postcard_likes = liked ? p.postcard_likes.filter((l) => l.user_id !== myId) : [...p.postcard_likes, { user_id: myId }];
  syncReactions();                                    // show it at once
  if (location.hash.startsWith("#demo")) return;
  const { error } = liked
    ? await supabase.from("postcard_likes").delete().eq("postcard_id", p.id).eq("user_id", myId)
    : await supabase.from("postcard_likes").insert({ postcard_id: p.id });
  if (error) { eggToast("Couldn't save that"); loadPostcards(); return; }
  if (!liked && p.sender_id !== myId) supabase.functions.invoke("send-kiss", { body: { postcardLike: p.id } }).catch(() => {});
}

// Double-tap a postcard photo to like it
function likeBurst(box) {
  const h = document.createElement("span");
  h.className = "pc-burst";
  h.innerHTML = LIKE_ICON;
  box.appendChild(h);
  setTimeout(() => h.remove(), 900);
}
let lastPhotoTap = { el: null, t: 0 };
document.addEventListener("click", (e) => {
  const ph = e.target.closest(".pc-photo[data-pc-id]");
  if (!ph) return;
  const now = Date.now();
  clearTimeout(lastPhotoTap.timer);
  if (lastPhotoTap.el === ph && now - lastPhotoTap.t < 350) {   // double-tap: like
    lastPhotoTap = { el: null, t: 0 };
    likeBurst(ph);
    toggleLike(ph.dataset.pcId, true);
  } else {                                                      // one tap: open it big (after a short wait for a 2nd tap)
    lastPhotoTap = { el: ph, t: now, timer: setTimeout(() => openViewer(ph.dataset.pcId), 330) };
  }
});

// ---------- PHOTO VIEWER ----------
// Tap a postcard photo: it opens full screen. Pinch or double-tap to zoom, drag to look around,
// tap once to hide or show the info at the bottom, swipe down (or ×) to close.

function openViewer(id) {
  const p = postcards.find((x) => String(x.id) === String(id));
  if (!p?.photo_path) return;
  const from = (p.sender_name || "").toLowerCase() === "josh" ? "Josh" : "Arc";
  const date = new Date(p.created_at).toLocaleDateString("en-US", { weekday: "short", month: "long", day: "numeric", year: "numeric", timeZone: TIME_ZONE });
  const el = document.createElement("div");
  el.className = "viewer";
  el.innerHTML = `
    <div class="vw-stage"><img class="vw-img" alt=""></div>
    <button type="button" class="vw-close" aria-label="Close"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button>
    <div class="vw-info">
      <p class="vw-from">Postcard from <strong>${escapeHtml(p.city || "somewhere")}</strong></p>
      <p class="vw-msg">${escapeHtml(p.message).replace(/\n/g, "<br>")}</p>
      ${p.voice_path ? `<div class="vw-voice">${playerHtml({ path: p.voice_path, seconds: p.voice_seconds })}</div>` : ""}
      <div class="vw-meta">
        <span>— ${from} · ${date}</span>
        <span class="vw-acts">
          ${p.postcard_likes ? `<button type="button" class="pc-like vw-like${iLiked(p) ? " on" : ""}" data-pc-like="${p.id}" aria-label="Like">${LIKE_ICON}<span>${likeCount(p) || ""}</span></button>` : ""}
          <button type="button" class="pc-act vw-save" data-pc-save="photo" data-pc-id="${p.id}">Save photo</button>
        </span>
      </div>
    </div>`;
  document.body.appendChild(el);
  document.body.classList.add("sheet-open");
  const stage = el.querySelector(".vw-stage");
  const img = el.querySelector(".vw-img");
  let fullUrl = null, closed = false;

  // The small copy shows at once; the full-quality original replaces it when it arrives
  postcardPhoto(p.photo_path).then((u) => { if (u && !img.src) img.src = u; });
  if (p.original_path) {
    postcardBlob(p.original_path).then((b) => {
      if (closed) return;
      fullUrl = URL.createObjectURL(b);
      const test = new Image();
      test.onload = () => { if (!closed) img.src = fullUrl; };
      test.src = fullUrl;                       // a type the phone can't show (HEIC on Android) is skipped
    }).catch(() => {});
  }

  const close = () => {
    if (closed) return;
    closed = true;
    el.classList.add("closing");
    if (sheet.classList.contains("hidden")) document.body.classList.remove("sheet-open");   // keep a sheet under it locked
    setTimeout(() => { el.remove(); if (fullUrl) URL.revokeObjectURL(fullUrl); }, 200);
  };
  el.querySelector(".vw-close").addEventListener("click", close);

  // ----- zoom and pan -----
  let s = 1, tx = 0, ty = 0;
  const pts = new Map();
  let g = null;               // the gesture so far
  let lastTap = 0, tapTimer = null;
  const center = () => { const r = stage.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  const apply = (anim) => {
    img.style.transition = anim ? "transform 0.25s ease" : "none";
    img.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
  };
  const clamp = () => {
    if (s <= 1) { s = 1; tx = 0; ty = 0; return; }
    const w = img.clientWidth * s, h = img.clientHeight * s;
    const mx = Math.max(0, (w - stage.clientWidth) / 2), my = Math.max(0, (h - stage.clientHeight) / 2);
    tx = Math.min(mx, Math.max(-mx, tx));
    ty = Math.min(my, Math.max(-my, ty));
  };
  const zoomAt = (px, py, ns) => {          // keep the point under the finger still
    const c = center();
    const qx = (px - c.x - tx) / s, qy = (py - c.y - ty) / s;
    s = Math.min(5, Math.max(1, ns));
    tx = px - c.x - qx * s; ty = py - c.y - qy * s;
  };
  const twoPoint = () => {
    const [a, b] = [...pts.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  stage.addEventListener("pointerdown", (e) => {
    stage.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    g = { s, tx, ty, x: e.clientX, y: e.clientY, t: Date.now(), moved: false, two: pts.size === 2 ? twoPoint() : null, multi: pts.size > 1 || g?.multi };
  });
  stage.addEventListener("pointermove", (e) => {
    if (!pts.has(e.pointerId) || !g) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2 && g.two) {
      const now = twoPoint();
      s = g.s; tx = g.tx; ty = g.ty;
      zoomAt(g.two.x, g.two.y, g.s * now.d / g.two.d);
      tx += now.x - g.two.x; ty += now.y - g.two.y;
      g.moved = true;
      apply(false);
      return;
    }
    const dx = e.clientX - g.x, dy = e.clientY - g.y;
    if (Math.hypot(dx, dy) > 8) g.moved = true;
    if (!g.moved) return;
    if (g.s > 1) { tx = g.tx + dx; ty = g.ty + dy; clamp(); apply(false); }
    else if (!g.multi) {                      // not zoomed: drag down to close
      ty = Math.max(0, dy);
      el.style.setProperty("--fade", String(Math.max(0.3, 1 - ty / 400)));
      apply(false);
    }
  });
  const end = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (!g) return;
    if (pts.size > 0) { g = { s, tx, ty, x: [...pts.values()][0].x, y: [...pts.values()][0].y, t: Date.now(), moved: true, two: null, multi: true }; return; }
    const wasTap = !g.moved && Date.now() - g.t < 300 && !g.multi;
    if (!g.moved || g.s > 1 || g.multi) {
      if (s < 1.05) { s = 1; } clamp(); apply(true);
    } else if (ty > 120) { close(); g = null; return; }
    else { ty = 0; el.style.setProperty("--fade", "1"); apply(true); }
    if (wasTap) {
      const now = Date.now();
      if (now - lastTap < 300) {              // double-tap: zoom in, or back out
        clearTimeout(tapTimer); lastTap = 0;
        if (s > 1) { s = 1; tx = 0; ty = 0; } else zoomAt(e.clientX, e.clientY, 2.5);
        clamp(); apply(true);
      } else {
        lastTap = now;
        tapTimer = setTimeout(() => el.classList.toggle("bare"), 300);   // one tap: hide or show the info
      }
    }
    g = null;
  };
  stage.addEventListener("pointerup", end);
  stage.addEventListener("pointercancel", end);
  const onKey = (e) => { if (e.key === "Escape") { close(); document.removeEventListener("keydown", onKey); } };
  document.addEventListener("keydown", onKey);
}

let commentsFor = null;      // which postcard's comments are open
function openComments(id) {
  const p = postcards.find((x) => String(x.id) === String(id));
  if (!p) return;
  commentsFor = String(p.id);
  openSheet(`
    <p class="sheet-kicker">Postcard from ${escapeHtml(p.city || "somewhere")}</p>
    <h2 class="sheet-title">Comments</h2>
    <div class="pc-mini">
      ${p.photo_path ? `<div class="pc-mini-photo" data-pc-photo="${escapeHtml(p.photo_path)}"></div>` : ""}
      <p>${escapeHtml(p.message)}</p>
    </div>
    <div class="pc-thread" id="pc-thread"><p class="sheet-note">Loading…</p></div>
    <form class="pc-cform" id="pc-cform">
      <input id="pc-ctext" type="text" maxlength="300" placeholder="Say something nice…" autocomplete="off" enterkeyhint="send">
      <button type="submit" class="small">Send</button>
    </form>`);
  fillPostcardPhotos(document.getElementById("sheet-body"));
  loadComments();
}
async function loadComments() {
  const box = document.getElementById("pc-thread");
  if (!commentsFor || !box) return;
  const { data, error } = await supabase.from("postcard_comments").select("*")
    .eq("postcard_id", commentsFor).order("created_at", { ascending: true });
  if (error) { box.innerHTML = `<p class="sheet-note">Comments aren't set up yet.</p>`; return; }
  box.innerHTML = (data || []).map((c, i) => {
    const name = (c.sender_name || "").toLowerCase() === "josh" ? "Josh" : "Arc";
    return `
      <div class="pc-c">
        <span class="avatar small" data-c="${i}" data-who="${name}">${name.slice(0, 1)}</span>
        <div class="pc-c-body">
          <p><b>${name}</b> ${escapeHtml(c.body)}</p>
          <span class="pc-c-when">${whenLabel(c.created_at)}${c.sender_id === myId ? ` · <button type="button" class="link-button pc-c-del" data-c-del="${c.id}">Delete</button>` : ""}</span>
        </div>
      </div>`;
  }).join("") || `<p class="sheet-note">No comments yet. Be the first.</p>`;
  box.querySelectorAll("[data-c]").forEach((a) => {
    const c = data[a.dataset.c];
    paintAvatar(a, profiles.find((x) => x.id === c.sender_id) || (a.dataset.who === "Josh" ? joshProfile() : arcProfile()), a.dataset.who);
  });
}
document.addEventListener("click", (e) => {
  const like = e.target.closest("[data-pc-like]");
  if (like) return toggleLike(like.dataset.pcLike);
  const cm = e.target.closest("[data-pc-comments]");
  if (cm) return openComments(cm.dataset.pcComments);
  const del = e.target.closest("[data-c-del]");
  if (del) {
    if (!del.classList.contains("sure")) {
      del.classList.add("sure"); del.textContent = "Tap again to delete";
      setTimeout(() => { del.classList.remove("sure"); del.textContent = "Delete"; }, 3000);
      return;
    }
    supabase.from("postcard_comments").delete().eq("id", del.dataset.cDel).then(() => { loadComments(); loadPostcards(); });
  }
});
document.addEventListener("submit", async (e) => {
  if (e.target.id !== "pc-cform") return;
  e.preventDefault();
  const input = document.getElementById("pc-ctext");
  const text = input.value.trim();
  if (!text || !commentsFor) return;
  if (location.hash.startsWith("#demo")) { input.value = ""; eggToast("Preview: comment not sent"); return; }
  const btn = e.target.querySelector("button");
  btn.disabled = true;
  const { data, error } = await supabase.from("postcard_comments")
    .insert({ postcard_id: Number(commentsFor), sender_name: myName, body: text }).select("id").single();
  btn.disabled = false;
  if (error) { eggToast("Couldn't send it. Try again."); return; }
  input.value = "";
  supabase.functions.invoke("send-kiss", { body: { postcardComment: data.id } }).catch(() => {});
  loadComments();
  loadPostcards();
});

// ---------- SAVE A POSTCARD TO THE PHONE ----------
// "Save photo" = the original photo file, exactly as it was sent (full size, with the camera info the phone kept). "Save postcard" = one picture of the whole card (photo, place, message, name).
// iPhone: opens the share menu (tap "Save Image" to put it in Photos).
// Android: downloads it (it shows in Photos / Gallery, in the Download folder).

const IS_IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const HEART_PATH = "M12 21s-7.5-4.6-9.6-9.2C.9 8.5 3 5 6.4 5c2 0 3.6 1.1 4.6 2.6C12 6.1 13.6 5 15.6 5 19 5 21.1 8.5 19.6 11.8 17.5 16.4 12 21 12 21z";

// The photo file itself, straight from storage (same as what was sent)
async function postcardBlob(path) {
  const { data, error } = await supabase.storage.from("postcards").download(path);
  if (error || !data) throw error || new Error("No photo");
  return data;
}
function loadImg(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}
// Split text into lines that fit a width (long words are broken too)
function wrapLines(ctx, text, width) {
  const out = [];
  for (const para of String(text).split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width <= width) { line = test; continue; }
      if (line) out.push(line);
      line = word;
      while (ctx.measureText(line).width > width) {          // one very long word
        let i = line.length - 1;
        while (i > 1 && ctx.measureText(line.slice(0, i)).width > width) i--;
        out.push(line.slice(0, i)); line = line.slice(i);
      }
    }
    out.push(line);
  }
  return out;
}

// Draw the whole postcard as one JPEG. As wide as the photo (1080 to 3000 px), so the photo keeps its detail.
async function postcardImage(p) {
  const SANS = '-apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
  const SERIF = 'Georgia, "Times New Roman", serif';
  let photo = null;
  const urls = [];
  for (const path of [p.original_path, p.photo_path].filter(Boolean)) {   // the original first; the small copy if the phone can't read it
    try {
      const u = URL.createObjectURL(await postcardBlob(path));
      urls.push(u);
      photo = await loadImg(u);
      break;
    } catch { /* try the next one */ }
  }
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  const city = (p.city || "somewhere").toUpperCase();

  // Work out the size. Phones can't draw a picture much bigger than 16 million pixels.
  let W = photo ? Math.min(3000, Math.max(1080, photo.naturalWidth)) : 1080;
  let L;
  for (let tries = 0; tries < 4; tries++) {
    const k = W / 1080, S = (n) => Math.round(n * k);
    const PAD = S(72), textW = W - PAD * 2, stampW = S(120), stampH = S(140);
    let citySize = S(64);
    ctx.font = `700 ${citySize}px ${SERIF}`;
    while (citySize > S(30) && ctx.measureText(city).width > textW - stampW - S(30)) { citySize -= S(2) || 1; ctx.font = `700 ${citySize}px ${SERIF}`; }
    ctx.font = `italic ${S(46)}px ${SERIF}`;
    const lines = wrapLines(ctx, p.message, textW);
    const photoH = photo ? Math.round(W * photo.naturalHeight / photo.naturalWidth) : 0;
    const headH = Math.max(stampH, S(44) + citySize + S(10));
    const H = photoH + PAD + headH + S(40) + lines.length * S(66) + S(50) + S(44) + PAD;
    L = { W, H, k, S, PAD, stampW, stampH, citySize, lines, photoH, headH };
    if (W * H <= 16e6 || W <= 1080) break;
    W = Math.max(1080, Math.floor(W * Math.sqrt(16e6 / (W * H)) * 0.98));
  }
  const { H, S, PAD, stampW, stampH, citySize, lines, photoH, headH } = L;
  W = L.W;
  canvas.width = W;
  canvas.height = H;

  // Paper and photo
  ctx.fillStyle = "#f4ecdd";
  ctx.fillRect(0, 0, W, H);
  if (photo) {
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(photo, 0, 0, W, photoH);
  }
  let y = photoH + PAD;

  // Stamp (top right)
  ctx.save();
  ctx.translate(W - PAD - stampW / 2, y + stampH / 2);
  ctx.rotate(6 * Math.PI / 180);
  ctx.fillStyle = "#fff7ec";
  ctx.fillRect(-stampW / 2, -stampH / 2, stampW, stampH);
  ctx.setLineDash([S(12), S(8)]); ctx.lineWidth = S(5); ctx.strokeStyle = "#c9473f";
  ctx.strokeRect(-stampW / 2, -stampH / 2, stampW, stampH);
  ctx.setLineDash([]);
  ctx.scale(2.8 * L.k, 2.8 * L.k); ctx.translate(-12, -12.5);
  ctx.fillStyle = "#ff6f91";
  ctx.fill(new Path2D(HEART_PATH));
  ctx.restore();

  // "POSTCARD FROM" and the city
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#8a6f5c";
  ctx.font = `600 ${S(30)}px ${SANS}`;
  ctx.fillText("POSTCARD FROM", PAD, y + S(34));
  ctx.fillStyle = "#c9473f";
  ctx.font = `700 ${citySize}px ${SERIF}`;
  ctx.fillText(city, PAD, y + S(44) + citySize);
  y += headH + S(40);

  // Message
  ctx.fillStyle = "#2b2320";
  ctx.font = `italic ${S(46)}px ${SERIF}`;
  lines.forEach((line, i) => ctx.fillText(line, PAD, y + S(46) + i * S(66)));
  y += lines.length * S(66) + S(50);

  // Signature and date
  const from = (p.sender_name || "").toLowerCase() === "josh" ? "Josh" : "Arc";
  const date = new Date(p.created_at).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: TIME_ZONE });
  ctx.fillStyle = "#8a6f5c";
  ctx.font = `${S(32)}px ${SANS}`;
  ctx.fillText(`— ${from} · ${date}`, PAD, y + S(34));
  ctx.textAlign = "right";
  ctx.font = `600 ${S(24)}px ${SANS}`;
  ctx.fillStyle = "rgba(138, 111, 92, 0.6)";
  ctx.fillText("JoshTracker", W - PAD, y + S(34));

  urls.forEach((u) => URL.revokeObjectURL(u));
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => b ? resolve(b) : reject(new Error("Couldn't draw the postcard")), "image/jpeg", 0.95));
}

function postcardFileName(p, kind, type = "image/jpeg") {
  const place = (p.city || "postcard").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "postcard";
  const day = dayKeyET(p.created_at);
  const ext = { "image/png": "png", "image/heic": "heic", "image/heif": "heif", "image/webp": "webp" }[type] || "jpg";
  return kind === "photo" ? `${place}-photo-${day}.${ext}` : `postcard-${place}-${day}.jpg`;
}

// iPhone: share menu. Everyone else: download.
async function saveImage(blob, name) {
  const file = new File([blob], name, { type: blob.type || "image/jpeg" });
  if (IS_IOS && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return "done"; }
    catch (err) {
      if (err.name === "AbortError") return "cancel";      // she closed the share menu
      if (err.name === "NotAllowedError") return "retry";  // took too long to get ready: needs one more tap
      throw err;
    }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 20000);
  return "downloaded";
}

const preparedSaves = new Map();      // "12-card" -> { blob, name }, so a second tap is instant
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-pc-save]");
  if (!b || b.disabled) return;
  const kind = b.dataset.pcSave;
  const p = postcards.find((x) => String(x.id) === b.dataset.pcId);
  if (!p) return;
  const key = `${p.id}-${kind}`;
  const label = kind === "photo" ? "Save photo" : "Save postcard";
  try {
    let ready = preparedSaves.get(key);
    if (!ready) {
      b.disabled = true;
      b.textContent = "Getting it ready…";
      const blob = kind === "photo" ? await postcardBlob(p.original_path || p.photo_path) : await postcardImage(p);
      ready = { blob, name: postcardFileName(p, kind, blob.type) };
      preparedSaves.set(key, ready);
      b.disabled = false;
    }
    const result = await saveImage(ready.blob, ready.name);
    if (result === "retry") { b.textContent = "Ready · tap to save"; return; }
    if (result === "downloaded") eggToast("Saved. Find it in Photos, in Download.");
    if (result === "done" || result === "downloaded") noteSavedPostcard(p);
    b.textContent = label;
  } catch (err) {
    preparedSaves.delete(key);
    b.disabled = false;
    b.textContent = label;
    eggToast("Couldn't save it. Try again.");
  }
});

// Shrink a photo so its longest side is at most 1600 px. The whole photo is kept (no crop).
// Loaded through an <img>, so the phone's rotation info is applied (photos are not sideways).
function fitPhoto(file, max = 1600) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Couldn't read that photo")), "image/jpeg", 0.85);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Couldn't read that photo")); };
    img.src = url;
  });
}

// Two ways to add a photo: pick one you have, or open the camera and take one now
const pcInput = document.createElement("input");
pcInput.type = "file";
pcInput.accept = "image/*";
pcInput.hidden = true;
document.body.appendChild(pcInput);
const pcCamera = document.createElement("input");
pcCamera.type = "file";
pcCamera.accept = "image/*";
pcCamera.setAttribute("capture", "environment");   // opens the back camera
pcCamera.hidden = true;
document.body.appendChild(pcCamera);
let pcFile = null;      // the photo, already shrunk (a JPEG blob) for showing in the app
let pcOriginal = null;  // the photo file exactly as picked (full size, camera info), for saving later

function openPostcardComposer() {
  pcFile = null;
  pcOriginal = null;
  const where = myName.toLowerCase() === "josh" ? (currentStay()?.city || "") : "";
  openSheet(`
    <p class="sheet-kicker">New postcard</p>
    <h2 class="sheet-title">Send a postcard</h2>
    <form class="pc-form" id="pc-form">
      <div class="pc-pick" id="pc-pick" role="button" tabindex="0"><span>Add a photo (optional)</span></div>
      <div class="pc-pick-btns">
        <button type="button" class="ghost small" data-pc-src="camera">${ICON_CAMERA} Take photo</button>
        <button type="button" class="ghost small" data-pc-src="library">${ICON_GALLERY} Choose photo</button>
      </div>
      <label class="field"><span>From</span><input id="pc-city" type="text" maxlength="40" placeholder="City" value="${escapeHtml(where)}"></label>
      <label class="field"><span>Message</span><textarea id="pc-msg" maxlength="500" rows="4" required placeholder="Wish you were here…"></textarea></label>
      <div class="field"><span>Voice memo (optional)</span><div class="vr-box" id="pc-voice"></div></div>
      <button type="submit" class="pc-submit">Send postcard</button>
      <p class="error" id="pc-error"></p>
    </form>`);
  pcVoice = null;
  pcRecorder = mountRecorder(document.getElementById("pc-voice"), (take) => { pcVoice = take; });
}
const ICON_CAMERA = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>`;
const ICON_GALLERY = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M4 17l5-5 4 4 2-2 5 5"/><circle cx="15.5" cy="9" r="1.5" fill="currentColor"/></svg>`;
pcInput.addEventListener("change", () => usePcPhoto(pcInput));
pcCamera.addEventListener("change", () => usePcPhoto(pcCamera));
async function usePcPhoto(input) {
  const file = input.files?.[0];
  input.value = "";
  const pick = document.getElementById("pc-pick");
  if (!file || !pick) return;
  pick.disabled = true;
  pick.innerHTML = `<span>Loading photo…</span>`;
  try {
    pcFile = await fitPhoto(file);            // small copy for the app
    pcOriginal = file;                        // the untouched original, uploaded too
    pick.innerHTML = `<img src="${URL.createObjectURL(pcFile)}" alt="">`;
    pick.classList.add("has-photo");
  } catch (err) {
    pcFile = null;
    pcOriginal = null;
    pick.innerHTML = `<span>${escapeHtml(err.message)}. Try another.</span>`;
  } finally {
    pick.disabled = false;
  }
}
document.addEventListener("click", (e) => {
  if (e.target.closest(".pc-new")) return openPostcardComposer();
  const src = e.target.closest("[data-pc-src]");
  if (src) return (src.dataset.pcSrc === "camera" ? pcCamera : pcInput).click();
  if (e.target.closest("#pc-pick")) return pcInput.click();
  const del = e.target.closest("[data-pc-del]");
  if (del) {
    if (!del.classList.contains("sure")) {            // two taps, so a slip doesn't delete it
      del.classList.add("sure"); del.textContent = "Tap again to delete";
      setTimeout(() => { del.classList.remove("sure"); del.textContent = "Delete"; }, 3000);
      return;
    }
    const article = del.closest(".postcard");
    supabase.from("postcards").delete().eq("id", del.dataset.pcDel).then(({ error }) => {
      if (error) return eggToast("Couldn't delete it");
      article?.remove();
      lastPostcardHtml = "";
      loadPostcards();
    });
    return;
  }
  if (e.target.closest("#postcards-all")) {
    openSheet(`<p class="sheet-kicker">${postcards.length} postcards</p><h2 class="sheet-title">Postcards</h2>
      <div class="pc-list">${postcards.map(postcardHtml).join("")}</div>`);
    fillPostcardPhotos(document.getElementById("sheet-body"));
  }
});
document.addEventListener("submit", async (e) => {
  if (e.target.id !== "pc-form") return;
  e.preventDefault();
  const city = document.getElementById("pc-city").value.trim();
  const message = document.getElementById("pc-msg").value.trim();
  const err = document.getElementById("pc-error");
  const btn = e.target.querySelector(".pc-submit");
  if (!message) { err.textContent = "Write a message first."; return; }
  if (location.hash.startsWith("#demo")) { closeSheet(); eggToast("Preview: postcard not sent"); return; }
  btn.disabled = true; btn.textContent = "Sending…"; err.textContent = "";
  try {
    let photo_path = null, original_path = null;
    if (pcFile) {
      const stamp = Date.now();
      photo_path = `${myId}/${stamp}.jpg`;
      const { error } = await supabase.storage.from("postcards").upload(photo_path, pcFile, { contentType: "image/jpeg" });
      if (error) throw error;
      // The full-quality original (up to 45 MB). If it fails, the postcard still sends.
      if (pcOriginal && pcOriginal.size <= 45 * 1024 * 1024) {
        btn.textContent = "Sending full-quality photo…";
        const type = pcOriginal.type || "image/jpeg";
        const ext = { "image/jpeg": "jpg", "image/png": "png", "image/heic": "heic", "image/heif": "heif", "image/webp": "webp" }[type] || "jpg";
        const path = `${myId}/${stamp}-original.${ext}`;
        const up = await supabase.storage.from("postcards").upload(path, pcOriginal, { contentType: type });
        if (!up.error) original_path = path;
      }
    }
    let voice_path = null, voice_seconds = null;
    if (pcVoice) {
      btn.textContent = "Sending voice memo…";
      voice_path = await uploadVoice(pcVoice);
      voice_seconds = pcVoice.seconds;
    }
    const { data, error } = await supabase.from("postcards")
      .insert({ sender_name: myName, city: city || null, message, photo_path, original_path, ...(voice_path ? { voice_path, voice_seconds } : {}) }).select("id").single();
    if (error) throw error;
    supabase.functions.invoke("send-kiss", { body: { postcard: data.id } }).catch(() => {});
    closeSheet();
    eggToast("Postcard sent");
    loadPostcards();
  } catch (ex) {
    err.textContent = "Didn't send. " + (ex.message || ex);
    btn.disabled = false; btn.textContent = "Send postcard";
  }
});

// ---------- WATER COMPETITION ----------
// Each of you taps "+ your bottle" when you finish one. Daily and weekly totals; the winner is announced Sunday night.

let water = { mine: [], theirs: [], weekMine: 0, weekTheirs: 0 };
let myBottle = null;           // my bottle size in oz (saved on my profile)
const WATER_GOAL = 64;         // the bar fills at 64 oz a day
const ozText = (n) => `${Math.round(n * 10) / 10}`;

function weekStartET() {       // Monday 00:00 Eastern of this week
  const today = dayKeyET(Date.now());
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
  const monday = new Date(Date.parse(`${today}T12:00:00Z`) - ((dow + 6) % 7) * 86400000).toISOString().slice(0, 10);
  return etMidnight(monday);
}

async function loadWater() {
  const el = document.getElementById("water-card");
  if (!el || isFamily) return;
  const { data, error } = await supabase.from("water_logs").select("id, user_id, oz, created_at")
    .gte("created_at", weekStartET().toISOString()).order("created_at", { ascending: true }).limit(2000);
  if (error) { el.classList.add("hidden"); return; }          // the water table isn't made yet
  const today = etMidnight(dayKeyET(Date.now())).getTime();
  const rows = data || [];
  const sum = (list) => list.reduce((t, r) => t + Number(r.oz || 0), 0);
  const mineAll = rows.filter((r) => r.user_id === myId), theirsAll = rows.filter((r) => r.user_id !== myId);
  water = {
    mine: mineAll.filter((r) => new Date(r.created_at).getTime() >= today),
    theirs: theirsAll.filter((r) => new Date(r.created_at).getTime() >= today),
    weekMine: sum(mineAll), weekTheirs: sum(theirsAll),
  };
  myBottle = Number(profiles.find((p) => p.id === myId)?.bottle_oz) || null;
  renderWater();
}

function renderWater() {
  const el = document.getElementById("water-card");
  if (!el) return;
  const sum = (list) => list.reduce((t, r) => t + Number(r.oz || 0), 0);
  const me = sum(water.mine), them = sum(water.theirs);
  const other = otherName();
  const bar = (who, oz, mine) => `
    <div class="w-row">
      <span class="avatar small" data-score-avatar="${who}">${who.slice(0, 1)}</span>
      <div class="w-main">
        <div class="w-top"><span>${mine ? "You" : who}</span><strong>${ozText(oz)} oz</strong></div>
        <div class="w-bar"><div class="w-fill${mine ? " mine" : ""}" style="width:${Math.min(100, (oz / WATER_GOAL) * 100)}%"></div></div>
      </div>
    </div>`;
  const wm = water.weekMine, wt = water.weekTheirs;
  const lead = wm === wt ? (wm ? "Tied this week" : "New week. First sip wins.")
    : wm > wt ? `You lead the week, ${ozText(wm)} to ${ozText(wt)} oz` : `${other} leads the week, ${ozText(wt)} to ${ozText(wm)} oz`;
  el.innerHTML = `
    <div class="section-row">
      <h2 class="section-title">Water today</h2>
      <button type="button" class="link-button see-all" data-water-bottle>${myBottle ? `Bottle: ${ozText(myBottle)} oz` : "Set bottle size"}</button>
    </div>
    <div class="card water">
      ${bar(isJoshMe() ? "Josh" : "Arc", me, true)}
      ${bar(other, them, false)}
      <p class="w-lead">${lead}</p>
      <div class="w-actions">
        <button type="button" class="w-add" data-water-add>${myBottle ? `+ ${ozText(myBottle)} oz` : "Set your bottle size"}</button>
        <button type="button" class="ghost small w-undo" data-water-undo ${water.mine.length ? "" : "disabled"}>Undo</button>
      </div>
    </div>`;
  el.classList.remove("hidden");
  paintScoreAvatars();
}

function openBottleSheet() {
  openSheet(`
    <p class="sheet-kicker">Water</p>
    <h2 class="sheet-title">Your bottle</h2>
    <p class="sheet-note" style="margin-top:0">The big button adds this much. Pick one or type your own.</p>
    <div class="chips" id="bottle-chips">
      ${[8, 12, 16.9, 20, 24, 32, 40].map((n) => `<button type="button" class="chip${myBottle === n ? " on" : ""}" data-bottle="${n}">${n} oz</button>`).join("")}
    </div>
    <form class="pc-form" id="bottle-form">
      <label class="field"><span>Bottle size (oz)</span><input id="bottle-oz" type="number" inputmode="decimal" min="1" max="128" step="0.1" value="${myBottle || ""}" required></label>
      <button type="submit">Save</button>
      <label class="field"><span>Or add a different amount once (oz)</span><input id="once-oz" type="number" inputmode="decimal" min="1" max="128" step="0.1" placeholder="8"></label>
      <button type="button" class="ghost" data-water-once>Add once</button>
      <p class="error" id="bottle-error"></p>
    </form>`);
}

async function addWater(oz) {
  if (!oz || oz <= 0) return;
  if (location.hash.startsWith("#demo")) {
    water.mine.push({ id: Date.now(), user_id: myId, oz, created_at: new Date().toISOString() });
    water.weekMine += oz; renderWater(); waterSplash(); return;
  }
  const { error } = await supabase.from("water_logs").insert({ oz, sender_name: myName });
  if (error) { eggToast("Couldn't save it. Try again."); return; }
  waterSplash();
  await loadWater();
  supabase.functions.invoke("send-kiss", { body: { water: oz } }).catch(() => {});   // tells the other person if you just took the lead
}

function waterSplash() {
  const btn = document.querySelector("[data-water-add]");
  if (!btn) return;
  for (let i = 0; i < 8; i++) {
    const d = document.createElement("span");
    d.className = "w-drop";
    d.style.left = `${30 + Math.random() * 40}%`;
    d.style.animationDelay = `${i * 0.05}s`;
    d.style.setProperty("--dx", `${Math.random() * 80 - 40}px`);
    btn.appendChild(d);
    setTimeout(() => d.remove(), 900);
  }
  if (navigator.vibrate) navigator.vibrate(30);
}

document.addEventListener("click", async (e) => {
  if (e.target.closest("[data-water-bottle]")) return openBottleSheet();
  if (e.target.closest("[data-water-add]")) return myBottle ? addWater(myBottle) : openBottleSheet();
  const chip = e.target.closest("[data-bottle]");
  if (chip) { document.getElementById("bottle-oz").value = chip.dataset.bottle; return; }
  if (e.target.closest("[data-water-once]")) {
    const n = Number(document.getElementById("once-oz").value);
    if (!(n > 0 && n <= 128)) { document.getElementById("bottle-error").textContent = "Type an amount from 1 to 128 oz."; return; }
    closeSheet();
    return addWater(n);
  }
  const undo = e.target.closest("[data-water-undo]");
  if (undo) {
    const last = water.mine[water.mine.length - 1];
    if (!last) return;
    undo.disabled = true;
    if (!location.hash.startsWith("#demo")) await supabase.from("water_logs").delete().eq("id", last.id);
    water.mine.pop(); water.weekMine -= Number(last.oz);
    renderWater();
    eggToast(`Removed ${ozText(last.oz)} oz`);
  }
});
document.addEventListener("submit", async (e) => {
  if (e.target.id !== "bottle-form") return;
  e.preventDefault();
  const n = Number(document.getElementById("bottle-oz").value);
  if (!(n > 0 && n <= 128)) { document.getElementById("bottle-error").textContent = "Type a size from 1 to 128 oz."; return; }
  myBottle = Math.round(n * 10) / 10;
  if (!location.hash.startsWith("#demo")) {
    const { error } = await supabase.from("profiles").update({ bottle_oz: myBottle }).eq("id", myId);
    if (error) { document.getElementById("bottle-error").textContent = "Couldn't save it. " + error.message; return; }
    const me = profiles.find((p) => p.id === myId);
    if (me) me.bottle_oz = myBottle;
  }
  closeSheet();
  renderWater();
});

// ---------- HOLD HANDS ----------
// Two ways:
//  1. Reach out any time. The other person gets an alert and can grab your hand later.
//  2. Live: when you both press and hold the hands at the same time, they lock together,
//     the phones pulse like a heartbeat, and it counts how long you held on.

let reaches = [];              // recent reaches (last 24 hours)
let handsChannel = null;
let partnerHere = false;       // the other person has the app open right now
let partnerHolding = false;
let iHold = false;
let liveStart = null;          // when both started holding
let liveTimer = null;
let weekHolds = { count: 0, seconds: 0 };

const ONE_HAND = (sleeve) => `
      <rect x="0" y="40" width="54" height="24" rx="9" fill="${sleeve}"/>
      <path d="M50 38h28a13 13 0 0 1 13 13v2a13 13 0 0 1-13 13H50z" fill="#ffcfb8" stroke="#2b1d18" stroke-width="2" stroke-linejoin="round"/>
      <path d="M60 39c2-9 8-14 15-12 5 2 4 8-1 12" fill="#ffcfb8" stroke="#2b1d18" stroke-width="2" stroke-linejoin="round"/>
      <path d="M76 47h13M76 53h14M76 59h12" stroke="#c98d76" stroke-width="2" stroke-linecap="round"/>`;
// Left arm is Josh's, right arm is Arc's. Each of you picks your own color in Settings.
const handsSvg = () => `
  <svg class="hands-svg" viewBox="0 0 200 90" aria-hidden="true">
    <g class="hand-l">${ONE_HAND(joshArm())}</g>
    <g class="hand-r"><g transform="translate(200 0) scale(-1 1)">${ONE_HAND(arcArm())}</g></g>
    <path class="hands-heart" d="M100 30s-9-5.5-11.5-11c-1.8-4 .7-8 4.8-8 2.4 0 4.3 1.3 5.5 3.1C100 12.3 102 11 104.4 11c4.1 0 6.6 4 4.8 8C106.7 24.5 100 30 100 30z" fill="#ff4f74"/>
  </svg>`;

async function loadHands() {
  const el = document.getElementById("hand-card");
  if (!el || isFamily) return;
  const since = new Date(Date.now() - 86400000).toISOString();
  const { data, error } = await supabase.from("hand_holds").select("*").gte("created_at", since).order("created_at", { ascending: false }).limit(20);
  if (error) { el.classList.add("hidden"); return; }        // the hands table isn't made yet
  reaches = data || [];
  const { data: wk } = await supabase.from("hand_holds").select("grabbed_at, live_seconds")
    .gte("created_at", weekStartET().toISOString()).not("grabbed_at", "is", null).limit(1000);
  weekHolds = { count: (wk || []).length, seconds: (wk || []).reduce((t, r) => t + (r.live_seconds || 0), 0) };
  renderHands();
  joinHandsRoom();
}

const fmtSecs = (s) => s >= 3600 ? `${Math.floor(s / 3600)} hr ${Math.round((s % 3600) / 60)} min` : s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;

function handsState() {
  if (liveStart) return "live";
  const open = reaches.find((r) => !r.grabbed_at && Date.now() - new Date(r.created_at).getTime() < 12 * 3600000);
  if (open && open.from_id !== myId) return { kind: "incoming", r: open };
  if (open && open.from_id === myId) return { kind: "outgoing", r: open };
  const held = reaches.find((r) => r.grabbed_at && Date.now() - new Date(r.grabbed_at).getTime() < 15 * 60000);
  if (held) return { kind: "held", r: held };
  return { kind: "idle" };
}

let lastHandsHtml = "";
function renderHands() {
  const el = document.getElementById("hand-card");
  if (!el) return;
  const other = otherName();
  const st = handsState();
  let cls = "", title = "", sub = "", buttons = "";
  if (st === "live") {
    cls = "hs-live";
    title = "Holding hands";
    sub = `<span class="hand-timer">${fmtSecs(Math.floor((Date.now() - liveStart) / 1000))}</span>`;
  } else if (iHold) {
    cls = "hs-reaching";
    title = partnerHere ? `Holding on. Waiting for ${other}…` : `Holding on…`;
    sub = partnerHere ? `${other} has the app open. Ask ${other === "Josh" ? "him" : "her"} to press and hold too.` : `${other} isn't in the app right now. Let go and tap "Reach out" instead.`;
  } else if (st.kind === "incoming") {
    cls = "hs-incoming";
    tabDot("us", true);
    title = `${other} is reaching for your hand`;
    sub = timeAgo(st.r.created_at);
    buttons = `<button type="button" class="hand-btn" data-hand-grab="${st.r.id}">Grab it</button>`;
  } else if (st.kind === "outgoing") {
    cls = "hs-reaching";
    title = `Reaching for ${other}'s hand…`;
    sub = `${timeAgo(st.r.created_at)} · ${other} gets an alert`;
  } else if (st.kind === "held") {
    cls = "hs-held";
    title = "Holding hands";
    sub = st.r.live_seconds ? `For ${fmtSecs(st.r.live_seconds)} · ${timeAgo(st.r.grabbed_at)}` : `${st.r.grabbed_by === myId ? `You grabbed ${other}'s hand` : `${other} grabbed your hand`} · ${timeAgo(st.r.grabbed_at)}`;
  } else {
    title = "Hold hands";
    sub = partnerHere ? `${other} is in the app right now. Press and hold the hands together.` : "Reach out, or both press and hold the hands at the same time.";
    buttons = `<button type="button" class="hand-btn ghost" data-hand-reach>Reach out</button>`;
  }
  const stats = weekHolds.count ? `<p class="hand-stats">This week: ${weekHolds.count} time${weekHolds.count === 1 ? "" : "s"}${weekHolds.seconds ? ` · ${fmtSecs(weekHolds.seconds)} live` : ""}</p>` : "";
  const html = `
    <div class="card hands ${cls}">
      <div class="hands-pad" data-hand-pad role="button" aria-label="Press and hold to hold hands">${handsSvg()}${partnerHere ? `<span class="hand-here" title="${other} is here"></span>` : ""}</div>
      <p class="hand-title">${title}</p>
      <p class="hand-sub">${sub}</p>
      ${buttons}
      ${stats}
    </div>`;
  el.classList.remove("hidden");
  if (html === lastHandsHtml) return;
  // While holding, only update the words, so the finger stays on the same element
  const pad = el.querySelector("[data-hand-pad]");
  if (pad && (iHold || liveStart)) {
    el.querySelector(".hands").className = `card hands ${cls}`;
    el.querySelector(".hand-title").textContent = title;
    el.querySelector(".hand-sub").innerHTML = sub;
    el.querySelectorAll(".hand-btn").forEach((x) => x.remove());   // no buttons while holding
    lastHandsHtml = "";
    return;
  }
  lastHandsHtml = html;
  el.innerHTML = html;
}

// Live: who has the app open, and who is pressing (Supabase Realtime presence)
function joinHandsRoom() {
  if (handsChannel || !myId || isFamily || location.hash.startsWith("#demo")) return;
  handsChannel = supabase.channel("hands-room", { config: { presence: { key: myId } } });
  handsChannel.on("presence", { event: "sync" }, () => {
    const state = handsChannel.presenceState();
    const others = Object.entries(state).filter(([k]) => k !== myId).flatMap(([, v]) => v);
    partnerHere = others.length > 0;
    partnerHolding = others.some((p) => p.holding);
    checkLive();
    renderHands();
  });
  handsChannel.subscribe((status) => {
    if (status === "SUBSCRIBED") handsChannel.track({ holding: iHold, name: myName });
  });
}
function leaveHandsRoom() {
  if (handsChannel) { supabase.removeChannel(handsChannel); handsChannel = null; }
  partnerHere = partnerHolding = false;
}

function setHolding(on) {
  if (iHold === on) return;
  if (on && document.body.classList.contains("in-timeout")) { eggToast("No hand holding in timeout"); return; }
  iHold = on;
  handsChannel?.track({ holding: on, name: myName });
  checkLive();
  renderHands();
}

function checkLive() {
  const both = iHold && partnerHolding;
  if (both && !liveStart) {
    liveStart = Date.now();
    // A reach that was waiting counts as grabbed
    const open = reaches.find((r) => !r.grabbed_at && r.from_id !== myId);
    if (open) supabase.functions.invoke("send-kiss", { body: { grab: open.id, quiet: true } }).catch(() => {});
    clearInterval(liveTimer);
    let beat = 0;
    liveTimer = setInterval(() => {
      renderHands();
      if (navigator.vibrate && beat++ % 2 === 0) navigator.vibrate([40, 120, 60]);   // lub-dub
    }, 1000);
    if (navigator.vibrate) navigator.vibrate([40, 120, 60]);
  } else if (!both && liveStart) {
    const secs = Math.round((Date.now() - liveStart) / 1000);
    liveStart = null;
    clearInterval(liveTimer);
    // Saved once: by whichever of you has the "smaller" id, so it isn't counted twice
    const otherId = profiles.find((p) => p.id !== myId && !p.is_family)?.id || "";
    if (secs >= 3 && myId < otherId) {
      supabase.functions.invoke("send-kiss", { body: { held: secs } }).then(() => loadHands()).catch(() => {});
    } else if (secs >= 3) {
      setTimeout(loadHands, 2500);
    }
    if (secs >= 3) eggToast(`Held hands for ${fmtSecs(secs)}`);
    renderHands();
  }
}

// Press and hold the hands
const handCard = document.getElementById("hand-card");
handCard?.addEventListener("pointerdown", (e) => {
  if (!e.target.closest("[data-hand-pad]")) return;
  e.preventDefault();
  try { e.target.closest("[data-hand-pad]").setPointerCapture(e.pointerId); } catch { /* ignore */ }
  setHolding(true);
});
["pointerup", "pointercancel"].forEach((ev) => handCard?.addEventListener(ev, () => setHolding(false)));
handCard?.addEventListener("contextmenu", (e) => { if (e.target.closest("[data-hand-pad]")) e.preventDefault(); });
document.addEventListener("visibilitychange", () => { if (document.hidden) setHolding(false); });

handCard?.addEventListener("click", async (e) => {
  const reach = e.target.closest("[data-hand-reach]");
  const grab = e.target.closest("[data-hand-grab]");
  if (!reach && !grab) return;
  const b = reach || grab;
  b.disabled = true;
  if (location.hash.startsWith("#demo")) {
    if (reach) reaches.unshift({ id: Date.now(), from_id: myId, created_at: new Date().toISOString() });
    else { const r = reaches.find((x) => String(x.id) === grab.dataset.handGrab); if (r) { r.grabbed_at = new Date().toISOString(); r.grabbed_by = myId; } }
    lastHandsHtml = ""; renderHands(); return;
  }
  try {
    await callFn("send-kiss", reach ? { reach: true } : { grab: grab.dataset.handGrab });
    if (grab) handsBurst();
    await loadHands();
  } catch (err) {
    b.disabled = false;
    eggToast(err.message);
  }
});
function handsBurst() {
  const pad = document.querySelector("[data-hand-pad]");
  if (!pad) return;
  for (let i = 0; i < 10; i++) {
    const h = document.createElement("span");
    h.className = "pa-heart";
    h.innerHTML = SCORE_ICON.kiss;
    h.style.left = `${50 + (i % 5 - 2) * 8}%`;
    h.style.top = "45%";
    h.style.animationDelay = `${i * 0.07}s`;
    h.style.setProperty("--dx", `${(i * 29) % 60 - 30}px`);
    h.style.setProperty("--s", `${0.6 + (i % 3) * 0.2}`);
    pad.appendChild(h);
    setTimeout(() => h.remove(), 2400);
  }
}
setInterval(() => { if (!document.hidden && !liveStart && document.getElementById("hand-card")?.offsetParent) renderHands(); }, 30000);

// ---------- VOICE NOTES ----------
// Record up to 60 seconds. On a postcard, or on its own ("Voice" by Kiss, Hug, Punch).
// iPhone records MP4 audio; Android Chrome records MP4 when it can, or WebM. Both phones can play MP4.

const VOICE_MAX = 60;
const MIC_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor"/><path d="M6 11a6 6 0 0 0 12 0M12 17v4M9 21h6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>`;
const PLAY_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>`;
const PAUSE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"/></svg>`;
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

function pickAudioType() {
  if (!window.MediaRecorder) return null;
  for (const t of ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/aac", "audio/webm;codecs=opus", "audio/webm"]) {
    try { if (MediaRecorder.isTypeSupported(t)) return t; } catch { /* try the next */ }
  }
  return "";
}
const audioExt = (type) => (type || "").includes("webm") ? "webm" : (type || "").includes("aac") ? "aac" : "m4a";

// A recorder inside any box: tap to start, tap to stop, play it back, redo
function mountRecorder(box, onChange) {
  let rec = null, chunks = [], stream = null, started = 0, tick = null, blob = null, url = null, secs = 0;
  const draw = (state) => {
    if (state === "idle") box.innerHTML = `<button type="button" class="vr-rec" data-vr="start">${MIC_ICON}<span>Record a voice memo</span></button>`;
    if (state === "rec") box.innerHTML = `<button type="button" class="vr-rec on" data-vr="stop"><span class="vr-dot"></span><span class="vr-time">0:00</span><span>Tap to stop · ${VOICE_MAX}s max</span></button>`;
    if (state === "done") box.innerHTML = `
      <div class="vr-done">
        ${playerHtml({ src: url, seconds: secs })}
        <button type="button" class="link-button" data-vr="redo">Redo</button>
      </div>`;
  };
  const stopAll = () => { clearInterval(tick); stream?.getTracks().forEach((t) => t.stop()); stream = null; };
  box.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-vr]");
    if (!b) return;
    if (b.dataset.vr === "start") {
      const type = pickAudioType();
      if (type === null || !navigator.mediaDevices?.getUserMedia) { eggToast("This phone can't record here"); return; }
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
      catch { eggToast("Allow the microphone to record"); return; }
      chunks = [];
      rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      rec.ondataavailable = (ev) => { if (ev.data.size) chunks.push(ev.data); };
      rec.onstop = () => {
        stopAll();
        blob = new Blob(chunks, { type: rec.mimeType || type || "audio/mp4" });
        secs = Math.max(1, Math.round((Date.now() - started) / 1000));
        if (url) URL.revokeObjectURL(url);
        url = URL.createObjectURL(blob);
        draw("done");
        onChange({ blob, seconds: secs, type: blob.type });
      };
      rec.start();
      started = Date.now();
      draw("rec");
      tick = setInterval(() => {
        const s = (Date.now() - started) / 1000;
        const t = box.querySelector(".vr-time");
        if (t) t.textContent = mmss(s);
        if (s >= VOICE_MAX && rec.state === "recording") rec.stop();
      }, 250);
    } else if (b.dataset.vr === "stop") {
      if (rec?.state === "recording") rec.stop();
    } else if (b.dataset.vr === "redo") {
      blob = null; onChange(null); draw("idle");
    }
  });
  draw("idle");
  return { stop: () => { if (rec?.state === "recording") rec.stop(); stopAll(); } };
}

// A small player: play/pause, a progress bar, and the length
function playerHtml({ path = "", src = "", seconds = 0, noteId = "" }) {
  return `
    <div class="vp" data-vp-path="${escapeHtml(path)}" data-vp-src="${escapeHtml(src)}" data-vp-note="${noteId}">
      <button type="button" class="vp-btn" aria-label="Play">${PLAY_ICON}</button>
      <div class="vp-bar"><div class="vp-fill"></div></div>
      <span class="vp-time">${mmss(seconds || 0)}</span>
    </div>`;
}
const voiceUrls = {};
async function voiceUrl(path) {
  if (voiceUrls[path]) return voiceUrls[path];
  const { data } = await supabase.storage.from("voice").createSignedUrl(path, 60 * 60 * 6);
  if (data?.signedUrl) voiceUrls[path] = data.signedUrl;
  return voiceUrls[path] || null;
}
let nowPlaying = null;          // { audio, el }
function stopPlaying() {
  if (!nowPlaying) return;
  nowPlaying.audio.pause();
  nowPlaying.el.querySelector(".vp-btn").innerHTML = PLAY_ICON;
  nowPlaying.el.classList.remove("playing");
  nowPlaying = null;
}
document.addEventListener("click", async (e) => {
  const btn = e.target.closest(".vp-btn");
  if (!btn) return;
  const el = btn.closest(".vp");
  if (nowPlaying?.el === el) { stopPlaying(); return; }
  stopPlaying();
  const src = el.dataset.vpSrc || (el.dataset.vpPath ? await voiceUrl(el.dataset.vpPath) : null);
  if (!src) { eggToast("Couldn't load it"); return; }
  const audio = new Audio(src);
  nowPlaying = { audio, el };
  el.classList.add("playing");
  btn.innerHTML = PAUSE_ICON;
  const fill = el.querySelector(".vp-fill"), time = el.querySelector(".vp-time");
  audio.addEventListener("timeupdate", () => {
    const d = isFinite(audio.duration) ? audio.duration : Number(time.dataset.total || 0) || 1;
    fill.style.width = `${Math.min(100, (audio.currentTime / d) * 100)}%`;
    time.textContent = mmss(audio.currentTime);
  });
  audio.addEventListener("ended", () => { fill.style.width = "0%"; stopPlaying(); });
  audio.play().catch(() => { stopPlaying(); eggToast("Couldn't play it on this phone"); });
  if (el.dataset.vpNote) markListened(el.dataset.vpNote);
});

async function uploadVoice(rec) {
  const path = `${myId}/${Date.now()}.${audioExt(rec.type)}`;
  const { error } = await supabase.storage.from("voice").upload(path, rec.blob, { contentType: rec.type || "audio/mp4" });
  if (error) throw error;
  return path;
}

// ----- Voice notes on their own -----
let voiceNotes = [];
async function loadVoiceNotes() {
  const el = document.getElementById("voice-card");
  if (!el || isFamily) return;
  const { data, error } = await supabase.from("voice_notes").select("*").order("created_at", { ascending: false }).limit(30);
  if (error) { el.classList.add("hidden"); return; }        // the voice table isn't made yet
  voiceNotes = data || [];
  if (voiceNotes.some((v) => v.sender_id !== myId && !v.listened_at)) tabDot("us", true);
  if (!voiceNotes.length) { el.classList.add("hidden"); return; }
  const rows = voiceNotes.slice(0, 3).map(voiceRowHtml).join("");
  el.innerHTML = `
    <div class="section-row">
      <h2 class="section-title">Voice notes</h2>
      ${voiceNotes.length > 3 ? `<button type="button" class="link-button see-all" data-voice-all>See all (${voiceNotes.length})</button>` : ""}
    </div>
    <div class="card voice-list">${rows}</div>`;
  el.classList.remove("hidden");
  paintVoiceAvatars(el);
}
function voiceRowHtml(v) {
  const name = (v.sender_name || "").toLowerCase() === "josh" ? "Josh" : "Arc";
  const isNew = v.sender_id !== myId && !v.listened_at;
  return `
    <div class="voice-row${isNew ? " new" : ""}">
      <span class="avatar small" data-vn-who="${name}" data-vn-id="${v.sender_id}">${name.slice(0, 1)}</span>
      <div class="voice-main">
        <span class="voice-meta"><b>${v.sender_id === myId ? "You" : name}</b> · ${whenLabel(v.created_at)}${isNew ? ` <span class="voice-new">New</span>` : ""}</span>
        ${playerHtml({ path: v.path, seconds: v.seconds, noteId: v.sender_id !== myId && !v.listened_at ? v.id : "" })}
      </div>
    </div>`;
}
function paintVoiceAvatars(box) {
  box.querySelectorAll("[data-vn-who]").forEach((a) => {
    const p = profiles.find((x) => x.id === a.dataset.vnId) || (a.dataset.vnWho === "Josh" ? joshProfile() : arcProfile());
    paintAvatar(a, p, a.dataset.vnWho);
  });
}
async function markListened(id) {
  const v = voiceNotes.find((x) => String(x.id) === String(id));
  if (!v || v.listened_at || location.hash.startsWith("#demo")) return;
  v.listened_at = new Date().toISOString();
  document.querySelectorAll(`[data-vp-note="${id}"]`).forEach((el) => {
    el.dataset.vpNote = "";
    el.closest(".voice-row")?.classList.remove("new");
    el.closest(".voice-row")?.querySelector(".voice-new")?.remove();
  });
  await supabase.from("voice_notes").update({ listened_at: v.listened_at }).eq("id", id);
}

let voiceRecorder = null, voiceTake = null;
function openVoiceComposer() {
  voiceTake = null;
  openSheet(`
    <p class="sheet-kicker">Voice note</p>
    <h2 class="sheet-title">Send ${otherName()} your voice</h2>
    <div class="vr-box" id="vn-rec"></div>
    <button type="button" class="vn-send" id="vn-send" disabled>Send</button>
    <p class="error" id="vn-error"></p>`);
  voiceRecorder = mountRecorder(document.getElementById("vn-rec"), (take) => {
    voiceTake = take;
    document.getElementById("vn-send").disabled = !take;
  });
}
document.addEventListener("click", async (e) => {
  if (e.target.closest("[data-voice-new]")) return openVoiceComposer();
  if (e.target.closest("[data-voice-all]")) {
    openSheet(`<p class="sheet-kicker">${voiceNotes.length} voice notes</p><h2 class="sheet-title">Voice notes</h2>
      <div class="voice-list">${voiceNotes.map(voiceRowHtml).join("")}</div>`);
    paintVoiceAvatars(document.getElementById("sheet-body"));
    return;
  }
  const send = e.target.closest("#vn-send");
  if (!send || !voiceTake) return;
  if (location.hash.startsWith("#demo")) { closeSheet(); eggToast("Preview: voice note not sent"); return; }
  send.disabled = true; send.textContent = "Sending…";
  try {
    const path = await uploadVoice(voiceTake);
    const { data, error } = await supabase.from("voice_notes")
      .insert({ sender_name: myName, path, seconds: voiceTake.seconds }).select("id").single();
    if (error) throw error;
    supabase.functions.invoke("send-kiss", { body: { voice: data.id } }).catch(() => {});
    closeSheet();
    eggToast("Voice note sent");
    loadVoiceNotes();
  } catch (ex) {
    document.getElementById("vn-error").textContent = "Didn't send. " + (ex.message || ex);
    send.disabled = false; send.textContent = "Send";
  }
});
// Stop the microphone and any playback when a sheet closes
sheet.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) { voiceRecorder?.stop(); pcRecorder?.stop(); stopPlaying(); } });

// ----- Voice memo on a postcard -----
let pcRecorder = null, pcVoice = null;

// ================= 4.1: TABS, TIMEOUT, SETTINGS, ARM COLORS, SWIPE-DOWN SHEETS =================

// ---------- TABS ----------
// Where (the tracker) · Us (send things, hands, water, voice, timeout) · Memories · Settings
let currentTab = "home";
function switchTab(tab) {
  if (isFamily && (tab === "us" || tab === "memories")) tab = "home";
  currentTab = tab;
  document.body.dataset.tab = tab;
  document.querySelectorAll("#tabbar .tab").forEach((b) => {
    const on = b.dataset.go === tab;
    b.classList.toggle("on", on);
    b.setAttribute("aria-current", on ? "page" : "false");
  });
  window.scrollTo(0, 0);
  if (tab === "home" && map) setTimeout(() => map.invalidateSize(), 60);   // the map was hidden: let it re-measure
  if (tab === "settings") renderSettings();
  if (tab === "us") document.querySelector(".tab-us .tab-dot")?.classList.add("hidden");
  if (tab === "memories") document.querySelector(".tab-memories .tab-dot")?.classList.add("hidden");
}
document.body.dataset.tab = "home";
document.getElementById("tabbar").addEventListener("click", (e) => {
  const b = e.target.closest("[data-go]");
  if (b) switchTab(b.dataset.go);
});
// A small dot on a tab when something new is there and you're on another tab
function tabDot(tab, on) {
  if (currentTab === tab) on = false;
  document.querySelector(`.tab-${tab} .tab-dot`)?.classList.toggle("hidden", !on);
}
// Opening the app from an alert goes to the right tab ("#tab=us")
function tabFromHash() {
  const m = location.hash.match(/^#tab=(\w+)/);
  if (!m) return;
  switchTab(m[1]);
  history.replaceState(null, "", location.pathname + location.search);
}
navigator.serviceWorker?.addEventListener("message", (e) => { if (e.data?.tab) switchTab(e.data.tab); });

// ---------- SWIPE DOWN TO CLOSE A SHEET ----------
// Drag the bar at the top (or the sheet itself, when it's scrolled to the top) down to close it.
(() => {
  const panel = sheet.querySelector(".sheet-panel");
  const body = document.getElementById("sheet-body");
  let startY = null, dy = 0, fromBody = false, startT = 0;
  const begin = (y, target) => {
    fromBody = !target.closest(".sheet-grip");
    if (fromBody && (body.scrollTop > 0 || target.closest("input, textarea, .vp, .vr-box, .chips"))) { startY = null; return; }
    startY = y; dy = 0; startT = Date.now();
    panel.style.transition = "none";
  };
  const move = (y, e) => {
    if (startY == null) return;
    dy = Math.max(0, y - startY);
    if (fromBody && dy < 8) return;
    if (e.cancelable) e.preventDefault();
    panel.style.transform = `translateY(${dy}px)`;
  };
  const end = () => {
    if (startY == null) return;
    startY = null;
    const fast = dy > 40 && dy / Math.max(1, Date.now() - startT) > 0.6;
    panel.style.transition = "transform 0.22s ease";
    if (dy > 110 || fast) {
      panel.style.transform = "translateY(100%)";
      setTimeout(() => {
        closeSheet(); voiceRecorder?.stop(); pcRecorder?.stop(); stopPlaying();
        panel.style.transition = "none"; panel.style.transform = "";
      }, 220);
    } else {
      panel.style.transform = "";
    }
  };
  panel.addEventListener("touchstart", (e) => begin(e.touches[0].clientY, e.target), { passive: true });
  panel.addEventListener("touchmove", (e) => move(e.touches[0].clientY, e), { passive: false });
  panel.addEventListener("touchend", end);
  panel.addEventListener("touchcancel", end);
  // Mouse (computer): drag the bar
  const grip = sheet.querySelector(".sheet-grip");
  grip.addEventListener("mousedown", (e) => {
    begin(e.clientY, e.target);
    const mm = (ev) => move(ev.clientY, ev);
    const mu = () => { end(); window.removeEventListener("mousemove", mm); window.removeEventListener("mouseup", mu); };
    window.addEventListener("mousemove", mm);
    window.addEventListener("mouseup", mu);
  });
})();

// ---------- TIMEOUT ----------
// Arc can put Josh in timeout for a set time. While he's in it, only Kiss and Hug work for him.
let timeoutNow = null;      // the active timeout, or null
const tLeft = () => timeoutNow ? Math.max(0, new Date(timeoutNow.ends_at).getTime() - Date.now()) : 0;
const fmtLeft = (ms) => {
  const s = Math.ceil(ms / 1000), d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (d) return `${d}d ${h}h ${m}m`;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
};
const lenText = (min) => min >= 1440 ? `${Math.round(min / 1440 * 10) / 10} day${min >= 2880 ? "s" : ""}` : min >= 60 ? `${Math.round(min / 6) / 10} hour${min >= 120 ? "s" : ""}` : `${min} minute${min === 1 ? "" : "s"}`;
const TIMEOUT_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="13" r="8" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M12 9v4l2.5 2M9 2.5h6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>`;

async function loadTimeout() {
  if (isFamily) return;
  if (location.hash === "#demo-timeout") {
    timeoutNow = { id: 1, minutes: 30, reason: "You know what you did.", started_at: new Date().toISOString(), ends_at: new Date(Date.now() + 30 * 60000).toISOString(), beg_count: 0 };
  } else {
    const { data, error } = await supabase.from("timeouts").select("*").is("ended_at", null)
      .gt("ends_at", new Date().toISOString()).order("started_at", { ascending: false }).limit(1);
    if (error) { document.getElementById("timeout-card").classList.add("hidden"); return; }   // table not made yet
    timeoutNow = data?.[0] || null;
  }
  renderTimeout();
}

function renderTimeout() {
  const banner = document.getElementById("timeout-banner");
  const card = document.getElementById("timeout-card");
  const josh = isJoshMe();
  const active = !!timeoutNow && tLeft() > 0;
  document.body.classList.toggle("in-timeout", josh && active);
  if (active) {
    banner.innerHTML = `
      <div class="card timeout-banner">
        <span class="to-icon">${TIMEOUT_ICON}</span>
        <div class="to-main">
          <strong>${josh ? "You're in timeout" : "Josh is in timeout"}</strong>
          <span class="to-left" data-to-left>${fmtLeft(tLeft())} left</span>
          ${timeoutNow.reason ? `<span class="to-reason">“${escapeHtml(timeoutNow.reason)}”</span>` : ""}
          ${josh ? `<span class="to-note">Only Kiss and Hug work until it's over.</span>` : timeoutNow.beg_count ? `<span class="to-note">He has begged ${timeoutNow.beg_count} time${timeoutNow.beg_count === 1 ? "" : "s"}.</span>` : ""}
        </div>
        <div class="to-actions">
          ${josh
            ? `<button type="button" class="small" data-to="beg">Beg for early release</button>`
            : `<button type="button" class="small ghost" data-to="add">+15 min</button><button type="button" class="small" data-to="release">Let him out</button>`}
        </div>
      </div>`;
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden"); banner.innerHTML = "";
  }
  // Arc's card on the Us tab: put Josh in timeout (hidden while he's already in one)
  if (!josh && !active) {
    card.innerHTML = `
      <div class="card timeout-card">
        <span class="to-icon">${TIMEOUT_ICON}</span>
        <div class="to-main"><strong>Timeout</strong><span class="to-note">Josh misbehaving? Put him in timeout.</span></div>
        <button type="button" class="small ghost" data-to="open">Put Josh in timeout</button>
      </div>`;
    card.classList.remove("hidden");
  } else {
    card.classList.add("hidden");
  }
}
function tickTimeout() {
  if (!timeoutNow) return;
  const left = tLeft();
  const el = document.querySelector("[data-to-left]");
  if (el) el.textContent = `${fmtLeft(left)} left`;
  if (left <= 0) { timeoutNow = null; renderTimeout(); if (isJoshMe()) eggToast("Timeout's over. Behave."); }
}

function openTimeoutSheet() {
  openSheet(`
    <p class="sheet-kicker">Timeout</p>
    <h2 class="sheet-title">Put Josh in timeout</h2>
    <p class="sheet-note" style="margin-top:0">While he's in timeout, he can only send kisses and hugs.</p>
    <div class="chips" id="to-chips">
      ${[[5, "5 min"], [15, "15 min"], [30, "30 min"], [60, "1 hour"], [180, "3 hours"], [1440, "1 day"]].map(([m, l]) => `<button type="button" class="chip${m === 30 ? " on" : ""}" data-to-min="${m}">${l}</button>`).join("")}
    </div>
    <form class="pc-form" id="to-form">
      <label class="field"><span>Or how many minutes</span><input id="to-minutes" type="number" inputmode="numeric" min="1" max="10080" value="30" required></label>
      <label class="field"><span>Why? (optional, he'll see it)</span><input id="to-reason" type="text" maxlength="80" placeholder="You know what you did."></label>
      <button type="submit">Start timeout</button>
      <p class="error" id="to-error"></p>
    </form>`);
}
document.addEventListener("click", async (e) => {
  const chip = e.target.closest("[data-to-min]");
  if (chip) {
    document.querySelectorAll("#to-chips .chip").forEach((c) => c.classList.toggle("on", c === chip));
    document.getElementById("to-minutes").value = chip.dataset.toMin;
    return;
  }
  const b = e.target.closest("[data-to]");
  if (!b) return;
  const what = b.dataset.to;
  if (what === "open") return openTimeoutSheet();
  if (location.hash.startsWith("#demo")) { eggToast("Preview: nothing sent"); return; }
  b.disabled = true;
  try {
    if (what === "beg") { await callFn("send-kiss", { beg: true }); eggToast("Begging sent. Good luck."); }
    if (what === "release") { await callFn("send-kiss", { release: true }); eggToast("He's free"); }
    if (what === "add") { await callFn("send-kiss", { timeoutAdd: 15 }); eggToast("+15 minutes"); }
    await loadTimeout();
  } catch (err) {
    eggToast(err.message);
  } finally { b.disabled = false; }
});
document.addEventListener("submit", async (e) => {
  if (e.target.id !== "to-form") return;
  e.preventDefault();
  const minutes = Math.round(Number(document.getElementById("to-minutes").value));
  const reason = document.getElementById("to-reason").value.trim();
  const err = document.getElementById("to-error");
  if (!(minutes >= 1 && minutes <= 10080)) { err.textContent = "Pick 1 minute to 7 days."; return; }
  if (location.hash.startsWith("#demo")) { closeSheet(); eggToast(`Preview: ${lenText(minutes)} timeout`); return; }
  const btn = e.target.querySelector("button[type=submit]");
  btn.disabled = true;
  try {
    await callFn("send-kiss", { timeout: { minutes, reason } });
    closeSheet();
    eggToast(`Josh is in timeout for ${lenText(minutes)}`);
    await loadTimeout();
  } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
});

// ---------- ARM COLORS (hand holding) ----------
const ARM_COLORS = ["#ff4545", "#ff6f91", "#ff9f43", "#ffd84a", "#3ddc84", "#2ec4b6", "#4aa8ff", "#5b6cff", "#a66bff", "#e8e8ee", "#2b2b30"];
const armColor = (p, fallback) => p?.arm_color || fallback;
const joshArm = () => armColor(joshProfile(), "#ff4545");
const arcArm = () => armColor(arcProfile(), "#4aa8ff");

// ---------- SETTINGS ----------
const settingRow = (label, value, action, extra = "") => `
  <div class="set-row">
    <div class="set-main"><span class="set-label">${label}</span>${value ? `<span class="set-value">${value}</span>` : ""}</div>
    ${action || ""}
  </div>${extra}`;

async function renderSettings() {
  const el = document.getElementById("settings-body");
  if (!el) return;
  const me = profiles.find((p) => p.id === myId);
  const mine = isJoshMe() ? joshArm() : arcArm();
  let alertsOn = false;
  try {
    const reg = await navigator.serviceWorker?.ready;
    alertsOn = !!(await reg?.pushManager?.getSubscription()) && Notification.permission === "granted";
  } catch { /* not supported */ }
  const rows = [];
  rows.push(settingRow("Profile photo", "Shows next to your name, on both phones",
    `<button type="button" class="set-avatar avatar" data-set="photo" aria-label="Change your photo">${escapeHtml((myName || "?").slice(0, 1))}</button>`));
  rows.push(settingRow("Alerts", alertsOn ? "On for this phone" : "Off for this phone",
    alertsOn ? `<span class="set-on">On</span>` : `<button type="button" class="small" data-set="alerts">Turn on</button>`));
  if (!isFamily) {
    rows.push(settingRow("Water bottle", myBottle ? `${ozText(myBottle)} oz per tap` : "Not set yet",
      `<button type="button" class="small ghost" data-water-bottle>Change</button>`));
    rows.push(settingRow("Your arm color", "For holding hands",
      "", `
      <div class="set-arms">
        <div class="set-hands">${handsSvg()}</div>
        <div class="swatches">${ARM_COLORS.map((c) => `<button type="button" class="swatch${c === mine ? " on" : ""}" style="--c:${c}" data-arm="${c}" aria-label="Arm color ${c}"></button>`).join("")}</div>
      </div>`));
    rows.push(settingRow("Easter eggs", eggsFound.size ? `${eggsFound.size} of ${eggTotal()} found` : "None found yet", `<button type="button" class="small ghost" data-set="eggs">Open</button>`));
    if (isJoshMe()) rows.push(settingRow("Silly photo", joshProfile()?.silly_path ? "Picked" : "Not picked yet", `<button type="button" class="small ghost" data-set="silly">${joshProfile()?.silly_path ? "Change" : "Pick"}</button>`));
    rows.push(settingRow("What's new", `JoshTracker ${APP_VERSION}`, `<button type="button" class="small ghost" data-set="whatsnew">Show</button>`));
  }
  el.innerHTML = `<div class="card set-list">${rows.join("")}</div>`;
  paintAvatar(el.querySelector(".set-avatar"), me, myName);
  document.getElementById("app-version").textContent = `JoshTracker ${APP_VERSION}`;
}
document.getElementById("settings-body").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-set], [data-arm]");
  if (!b) return;
  if (b.dataset.arm) {
    const c = b.dataset.arm;
    const me = profiles.find((p) => p.id === myId);
    if (me) me.arm_color = c;
    renderSettings();
    lastHandsHtml = ""; renderHands();
    if (!location.hash.startsWith("#demo")) {
      const { error } = await supabase.from("profiles").update({ arm_color: c }).eq("id", myId);
      if (error) eggToast("Couldn't save the color. " + error.message);
    }
    return;
  }
  const what = b.dataset.set;
  if (what === "photo") photoInput.click();
  if (what === "alerts") { alertsButton.click(); setTimeout(renderSettings, 3000); }
  if (what === "eggs") openEggList();
  if (what === "silly") sillyInput.click();
  if (what === "whatsnew") showIntro("whatsnew");
});

// ---------- PROFILE CARD ----------
// Tap someone's photo (scoreboard, recent, kiss back): their photo, name, email, and their numbers.
let profileTimer = null;
function profileTapped(who) {
  clearTimeout(profileTimer);
  // Wait a moment: 10 fast taps on Josh's photo is an easter egg, so don't open on the first tap
  profileTimer = setTimeout(() => openProfile(who), 450);
}
async function openProfile(who) {
  if (document.querySelector(".silly")) return;              // the egg opened instead
  const p = who === "Josh" ? joshProfile() : arcProfile();
  const josh = who === "Josh";
  const name = josh ? "Josh" : ARC_NAME;
  openSheet(`
    <div class="prof">
      <button type="button" class="prof-photo avatar" data-prof-photo aria-label="See ${name}'s photo">${name.slice(0, 1)}</button>
      <h2 class="sheet-title prof-name">${escapeHtml(p?.name || name)}</h2>
      ${p?.email ? `<a class="prof-email" href="mailto:${escapeHtml(p.email)}">${escapeHtml(p.email)}</a>` : `<span class="prof-email muted">Email shows after ${name} opens the app once</span>`}
      <div class="prof-stats" id="prof-stats"><p class="sheet-note">Counting…</p></div>
    </div>`);
  const photoEl = document.querySelector("[data-prof-photo]");
  paintAvatar(photoEl, p, name);
  photoEl.addEventListener("click", async () => {
    const url = await photoUrl(p);
    if (!url) return;
    const el = document.createElement("div");
    el.className = "silly prof-big";
    el.innerHTML = `<div class="silly-inner"><div class="silly-frame prof-frame"><img src="${url}" alt=""></div><span class="silly-sub">Tap anywhere to close</span></div>`;
    document.body.appendChild(el);
    el.addEventListener("click", () => el.remove());
  });

  // Their numbers
  const sent = (type) => {
    let q = supabase.from("pings").select("id", { count: "exact", head: true }).eq("type", type);
    q = josh ? q.ilike("sender_name", "josh") : q.not("sender_name", "ilike", "josh");
    return q.then(({ count }) => count || 0);
  };
  const id = p?.id;
  const sumOz = async (since) => {
    if (!id) return 0;
    let q = supabase.from("water_logs").select("oz").eq("user_id", id).limit(10000);
    if (since) q = q.gte("created_at", since.toISOString());
    const { data } = await q;
    return (data || []).reduce((t, r) => t + Number(r.oz), 0);
  };
  const countRows = (table, col) => id
    ? supabase.from(table).select("id", { count: "exact", head: true }).eq(col, id).then(({ count }) => count || 0)
    : Promise.resolve(0);
  const [k, h, pu, wToday, wWeek, wAll, cards, voices] = await Promise.all([
    sent("kiss"), sent("hug"), sent("punch"),
    sumOz(etMidnight(dayKeyET(Date.now()))), sumOz(weekStartET()), sumOz(null),
    countRows("postcards", "sender_id"), countRows("voice_notes", "sender_id"),
  ]);
  const box = document.getElementById("prof-stats");
  if (!box) return;
  const stat = (icon, num, label) => `<div class="prof-stat">${icon}<strong>${num}</strong><span>${label}</span></div>`;
  const oz = (n) => `${Math.round(n)}`;
  box.innerHTML = `
    <p class="prof-head">Sent, all time</p>
    <div class="prof-grid">
      ${stat(SCORE_ICON.kiss, k, k === 1 ? "kiss" : "kisses")}
      ${stat(SCORE_ICON.hug, h, h === 1 ? "hug" : "hugs")}
      ${stat(SCORE_ICON.punch, pu, pu === 1 ? "punch" : "punches")}
    </div>
    <p class="prof-head">Water</p>
    <div class="prof-grid">
      ${stat("", oz(wToday), "oz today")}
      ${stat("", oz(wWeek), "oz this week")}
      ${stat("", oz(wAll), "oz all time")}
    </div>
    <p class="prof-head">Also</p>
    <div class="prof-grid two">
      ${stat(MIC_ICON, voices, voices === 1 ? "voice note" : "voice notes")}
      ${stat("", cards, cards === 1 ? "postcard" : "postcards")}
    </div>`;
}
document.addEventListener("click", (e) => {
  const a = e.target.closest("[data-score-avatar], [data-who], [data-vn-who]");
  if (!a || isFamily || a.closest("#who-switch") || a.closest(".sheet")) return;
  const who = a.dataset.scoreAvatar || a.dataset.who || a.dataset.vnWho;
  if (who === "Josh" || who === "Arc") profileTapped(who);
});

// ---------- LANDING CELEBRATION ----------
// Once per phone, when Josh's flight home has landed in the last 12 hours.

function confettiBurst() {
  const box = document.getElementById("confetti");
  box.innerHTML = "";
  const colors = ["#ff4545", "#ff6f91", "#ffb547", "#ffffff", "#ff9494"];
  for (let i = 0; i < 90; i++) {
    const p = document.createElement("span");
    p.className = "confetto";
    p.style.left = `${Math.random() * 100}%`;
    p.style.background = colors[i % colors.length];
    p.style.animationDelay = `${Math.random() * 0.8}s`;
    p.style.animationDuration = `${2.2 + Math.random() * 1.6}s`;
    p.style.setProperty("--spin", `${Math.random() * 720 - 360}deg`);
    p.style.setProperty("--drift", `${Math.random() * 120 - 60}px`);
    box.appendChild(p);
  }
}

function maybeCelebrate(demo) {
  const now = Date.now();
  const f = (demo ? flights : allFlights.filter((x) => travelerOf(x) !== meTraveler())).find((x) =>
    HOME_AIRPORTS.includes(x.destination) && phaseOf(x) === "landed" &&
    now - new Date(arrivalTime(x)).getTime() < 12 * 3600000
  );
  if (!f) return;
  const key = `celebrated-${f.flightNumber}-${f.date}`;
  if (!demo) {
    try { if (localStorage.getItem(key)) return; } catch { /* storage blocked: still celebrate */ }
  }
  document.getElementById("celebrate-title").textContent = `${nameOf(f)} is home!`;
  document.getElementById("celebrate-sub").textContent =
    `Landed at ${f.destination} · ${formatAt(arrivalTime(f), null, false)}`;
  document.getElementById("celebrate").classList.remove("hidden");
  confettiBurst();
  document.getElementById("celebrate-close").onclick = () => {
    document.getElementById("celebrate").classList.add("hidden");
    if (!demo) { try { localStorage.setItem(key, "1"); } catch { /* ignore */ } }
  };
}

// ---------- DATA ----------

// ---------- DEMO MODE ----------
// Add #demo to the address to see fake flights instead of real ones:
//   #demo         = in the air right now (BWI → LAX)
//   #demo-home    = just landed back home (shows the celebration)
//   #demo-before  = flight leaves in about 2 hours
//   #demo-landed  = just landed
//   #demo-hotel   = staying at a hotel on a driving trip
// Nothing is saved and no alerts are sent. Only you see it, on your own screen.

const DEMO_START = Date.now();

function demoStays(mode) {
  if (mode !== "hotel") return [];
  const day = 86400000;
  return [{
    id: "demo-stay", hotel: "DoubleTree by Hilton Hotel Reading", city: "Reading", state: "PA",
    lat: 40.3356, lon: -75.9269,
    check_in: new Date(DEMO_START - 0.8 * day).toISOString(),
    check_out: new Date(DEMO_START + 1.2 * day).toISOString(),
  }];
}

function demoFlights(mode) {
  if (mode === "hotel") return [];
  if (mode === "home") {
    const dep = new Date(DEMO_START - 330 * 60000).toISOString();
    const arr = new Date(DEMO_START - 25 * 60000).toISOString();
    return [{
      id: "demo-3", flightNumber: "WN2477", origin: "LAX", destination: "BWI", date: dep.slice(0, 10),
      originLat: 33.9425, originLon: -118.408, destinationLat: 39.1754, destinationLon: -76.6683,
      departureUtc: dep, departureLocal: dep.slice(0, 16).replace("T", " ") + "-07:00",
      arrivalUtc: arr, arrivalLocal: arr.slice(0, 16).replace("T", " ") + "-04:00",
      actualDepartureUtc: dep, actualArrivalUtc: arr, status: "Arrived", lastCheckedUtc: arr,
    }];
  }
  const min = 60000;
  const at = (offsetMin) => new Date(DEMO_START + offsetMin * min).toISOString();
  const local = (iso, offsetHours) => {
    const d = new Date(new Date(iso).getTime() + offsetHours * 3600000);
    const sign = offsetHours < 0 ? "-" : "+";
    const hh = String(Math.abs(offsetHours)).padStart(2, "0");
    return d.toISOString().slice(0, 16).replace("T", " ") + `${sign}${hh}:00`;
  };

  // Departure time relative to now for each mode
  const depOffset = mode === "before" ? 120 : mode === "landed" ? -340 : -120;
  const dep = at(depOffset);
  const arr = at(depOffset + 320);

  const outbound = {
    id: "demo-1", flightNumber: "WN1045", origin: "BWI", destination: "LAX",
    date: dep.slice(0, 10),
    originLat: 39.1754, originLon: -76.6683, destinationLat: 33.9425, destinationLon: -118.408,
    departureUtc: dep, departureLocal: local(dep, -4),
    arrivalUtc: arr, arrivalLocal: local(arr, -7),
    revisedDepartureUtc: at(depOffset + 20),      // a 20-minute delay, so the badge shows
    predictedArrivalUtc: at(depOffset + 335),
    status: "Expected",
    lastCheckedUtc: at(-4),
  };
  if (mode === "air" || mode === "landed") {
    outbound.actualDepartureUtc = at(depOffset + 20);
    outbound.status = "EnRoute";
  }
  if (mode === "landed") {
    outbound.actualArrivalUtc = at(depOffset + 330);
    outbound.status = "Arrived";
  }

  const back = at(3 * 1440 + 600);
  const backArr = at(3 * 1440 + 600 + 290);
  const inbound = {
    id: "demo-2", flightNumber: "WN2477", origin: "LAX", destination: "BWI",
    date: back.slice(0, 10),
    originLat: 33.9425, originLon: -118.408, destinationLat: 39.1754, destinationLon: -76.6683,
    departureUtc: back, departureLocal: local(back, -7),
    arrivalUtc: backArr, arrivalLocal: local(backArr, -4),
    status: "Expected",
  };
  return [outbound, inbound];
}

function demoMode() {
  const h = location.hash.replace("#", "");
  if (h === "demo" || h === "demo-almost" || h === "demo-arc") return "air";
  if (h === "demo-before") return "before";
  if (h === "demo-landed") return "landed";
  if (h === "demo-home") return "home";
  if (h === "demo-hotel") return "hotel";
  return null;
}

async function loadFlights() {
  const mode = demoMode();
  document.body.classList.toggle("demo", !!mode);
  if (mode) {
    allFlights = demoFlights(mode);
    joshStays = demoStays(mode);
    if (location.hash === "#demo-arc") {          // preview: Arc flying home, Josh at home
      allFlights = demoFlights("air").map((f) => ({ ...f, traveler: "arc", origin: "MCO", destination: "BWI", originLat: 28.4312, originLon: -81.3081, destinationLat: 39.1754, destinationLon: -76.6683, lat: 33.9, lon: -79.2, heading: 25 }));
      joshStays = [];
    }
    applyFocus();
    render();
    renderMap(pickHero(flights));
    if (mode === "home") maybeCelebrate(true);
    if (location.hash === "#demo-almost") maybeAlmostThere(true);
    return;
  }

  const { data, error } = await supabase
    .from("flights")
    .select("*")
    .order("departureUtc", { ascending: true });

  if (error) {
    document.getElementById("hero").innerHTML = `<p class="error">${error.message}</p>`;
    return;
  }
  // Mom (family) only follows Josh
  const visible = data.filter((f) => !isFamily || travelerOf(f) === "josh");
  hiddenFlights = visible.filter((f) => f.hidden && (isJoshMe() || travelerOf(f) === "arc"));   // removed in the app
  allFlights = visible.filter((f) => !f.hidden);
  const since = new Date(Date.now() - 86400000).toISOString();
  const stayRes = await supabase.from("stays").select("*").gt("check_out", since).order("check_in");
  const allStays = stayRes.error ? [] : stayRes.data;        // no stays table yet = no stays
  hiddenStays = allStays.filter((s) => s.hidden);            // removed in the app
  joshStays = dropOverlaps(allStays.filter((s) => !s.hidden));
  applyFocus();
  saveSnapshot();
  render();
  renderMap(pickHero(flights)); // the map only redraws when new data comes in
  maybeCelebrate(false);
  maybeAlmostThere();
  renderFlightTools();
}

// ---------- COUPON WALLET ----------
// Unlocked coupons live on a card under the scoreboard. Arc taps one to use it; Josh gets an alert.

let coupons = [];
async function loadCoupons() {
  if (isFamily) return;
  if (location.hash === "#demo-coupons") {
    coupons = [
      { id: 1, type: "kiss", count: 50, coupon: "Nails on me", coupon_details: "Good for one nail appointment of your choice. Josh pays.", redeemed_at: null },
      { id: 4, type: "hug", count: 50, coupon: "Movie night, your pick", coupon_details: "Snacks included. No complaining.", redeemed_at: new Date().toISOString() },
    ];
  } else {
    const { data, error } = await supabase.from("milestones")
      .select("id, type, count, coupon, coupon_details, redeemed_at")
      .not("coupon", "is", null).order("unlocked_at");
    coupons = error ? [] : data;
  }
  renderCoupons();
}

function renderCoupons() {
  const el = document.getElementById("coupon-card");
  if (!coupons.length) { el.innerHTML = ""; return; }
  const open = coupons.filter((c) => !c.redeemed_at).length;
  const mine = myName.toLowerCase() !== "josh";
  el.innerHTML = `
    <h2 class="section-title coupons-title"><span>${mine ? "Your coupons" : `${otherName()}'s coupons`}</span><span>${open} to use</span></h2>
    <div class="card coupons">
      ${coupons.map((c) => `
        <button type="button" class="coupon-row${c.redeemed_at ? " used" : ""}" data-coupon="${c.id}">
          <span class="coupon-dot"></span>
          <span class="coupon-name">${escapeHtml(c.coupon)}</span>
          <span class="coupon-state">${c.redeemed_at ? "Used" : "Ready"}</span>
        </button>`).join("")}
    </div>`;
}

document.getElementById("coupon-card").addEventListener("click", (e) => {
  const id = e.target.closest("[data-coupon]")?.dataset.coupon;
  const c = coupons.find((x) => String(x.id) === id);
  if (!c) return;
  // Only Arc can cash in. In the #demo-coupons preview, anyone can try it (nothing is saved).
  const canUse = !c.redeemed_at && (myName.toLowerCase() !== "josh" || location.hash === "#demo-coupons");
  openSheet(`
    ${ticketHtml(c)}
    ${canUse ? `<button type="button" class="coupon-use" data-use="${c.id}">Use it now</button>
      <p class="sheet-note">Josh gets an alert that you're cashing it in.</p>` : ""}`);
  const btn = document.querySelector("[data-use]");
  if (!btn) return;
  let armed = false;
  btn.addEventListener("click", async () => {
    if (!armed) { armed = true; btn.textContent = "Tap again to confirm"; btn.classList.add("armed"); return; }
    btn.disabled = true; btn.textContent = "Cashing in…";
    if (location.hash === "#demo-coupons") { c.redeemed_at = new Date().toISOString(); }
    else {
      const { data, error } = await supabase.functions.invoke("send-kiss", { body: { redeem: c.id } });
      if (error || !data?.ok) { btn.disabled = false; btn.textContent = "Didn't work. Try again."; armed = false; return; }
      c.redeemed_at = new Date().toISOString();
    }
    document.getElementById("sheet-body").innerHTML = `${ticketHtml(c)}<p class="sheet-note">Josh got the alert. Enjoy.</p>`;
    renderCoupons();
  });
});

// ---------- APP ICON BADGE ----------
// A new kiss/hug/punch puts a number on the app icon (set by sw.js). Opening the app clears it.
function clearBadge() {
  try { navigator.clearAppBadge?.(); } catch { /* not supported */ }
  // Also clear ping alerts still sitting in the notification list
  navigator.serviceWorker?.ready.then((reg) => reg.getNotifications())
    .then((list) => list.forEach((n) => { if ((n.tag || "").startsWith("ping-")) n.close(); }))
    .catch(() => {});
}

// ---------- INSTANT OPEN ----------
// The last data is saved on the phone, so the app shows it at once,
// then swaps in fresh data a moment later (or keeps it if there is no signal).
const SNAPSHOT_KEY = "jt-snapshot-v1";
function saveSnapshot() {
  try { localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ flights: allFlights, stays: joshStays, at: Date.now() })); } catch { /* storage off */ }
}
function showSnapshot() {
  try {
    const snap = JSON.parse(localStorage.getItem(SNAPSHOT_KEY) || "null");
    if (!snap || demoMode()) return false;
    allFlights = (snap.flights || []).filter((f) => !isFamily || travelerOf(f) === "josh");
    joshStays = dropOverlaps(snap.stays || []);
    applyFocus();
    render();
    return true;
  } catch { return false; }
}

// ---------- REALTIME ----------
// Supabase tells the open app the moment a row changes, so there is no wait for the next refresh.
let channel = null;
function debounce(fn, ms = 400) { let t; return () => { clearTimeout(t); t = setTimeout(fn, ms); }; }
let pcChannel = null;
function startRealtime() {
  stopRealtime();
  const flightsChanged = debounce(() => { if (!demoMode()) loadFlights(); });
  channel = supabase.channel("joshtracker")
    .on("postgres_changes", { event: "*", schema: "public", table: "flights" }, flightsChanged)
    .on("postgres_changes", { event: "*", schema: "public", table: "stays" }, flightsChanged);
  if (!isFamily) {
    channel
      .on("postgres_changes", { event: "*", schema: "public", table: "pings" }, debounce(() => { loadScores(); loadRecent(); }))
      .on("postgres_changes", { event: "*", schema: "public", table: "next_visit" }, debounce(loadVisit))
      .on("postgres_changes", { event: "*", schema: "public", table: "milestones" }, debounce(() => { checkMilestones(); loadCoupons(); }));
  }
  channel.subscribe();
  // Postcards on their own channel, so the rest still works before the postcards table exists
  if (!isFamily) {
    pcChannel = supabase.channel("joshtracker-postcards")
      .on("postgres_changes", { event: "*", schema: "public", table: "postcards" }, debounce(loadPostcards))
      .on("postgres_changes", { event: "*", schema: "public", table: "postcard_likes" }, debounce(loadPostcards))
      .on("postgres_changes", { event: "*", schema: "public", table: "postcard_comments" }, debounce(() => { loadPostcards(); loadComments(); }))
      .on("postgres_changes", { event: "*", schema: "public", table: "water_logs" }, debounce(loadWater))
      .on("postgres_changes", { event: "*", schema: "public", table: "hand_holds" }, debounce(loadHands))
      .on("postgres_changes", { event: "*", schema: "public", table: "voice_notes" }, debounce(loadVoiceNotes))
      .on("postgres_changes", { event: "*", schema: "public", table: "timeouts" }, debounce(loadTimeout))
      .subscribe();
  }
}
function stopRealtime() {
  if (channel) { supabase.removeChannel(channel); channel = null; }
  if (pcChannel) { supabase.removeChannel(pcChannel); pcChannel = null; }
  leaveHandsRoom();
}

// ---------- MILESTONE NOTES ----------
// When Arc sends her 50th or 100th kiss, hug, or punch, Josh's note for it pops up.

const MILESTONE_WORD = { kiss: ["kiss", "kisses"], hug: ["hug", "hugs"], punch: ["punch", "punches"] };
const milestoneEl = document.createElement("div");
milestoneEl.className = "milestone hidden";
milestoneEl.setAttribute("role", "dialog");
milestoneEl.setAttribute("aria-modal", "true");
document.body.appendChild(milestoneEl);
let milestoneShowing = null;

function showMilestone(m) {
  if (!m || milestoneShowing) return;
  milestoneShowing = m;
  const icon = document.querySelector(`.ping-${m.type} .ping-orb svg`)?.outerHTML || "";
  const [one, many] = MILESTONE_WORD[m.type] || ["", ""];
  const floaters = Array.from({ length: 26 }, (_, i) =>
    `<span class="m-float" style="left:${(i * 37) % 100}%;animation-delay:${(i % 9) * 0.35}s;animation-duration:${4 + (i % 5)}s;--s:${0.6 + (i % 4) * 0.25}">${icon}</span>`).join("");
  milestoneEl.innerHTML = `
    <div class="m-floaters" aria-hidden="true">${floaters}</div>
    <div class="m-inner">
      <div class="m-badge"><span class="m-icon">${icon}</span></div>
      <p class="m-kicker">Milestone unlocked</p>
      <h1 class="m-count"><span class="m-num" data-to="${m.count}">0</span> ${m.count === 1 ? one : many}</h1>
      <div class="m-card">
        <p class="m-note">${escapeHtml(m.note).replace(/\n/g, "<br>")}</p>
        <p class="m-sign">Josh</p>
      </div>
      ${m.coupon ? `<div class="m-ticket-wrap">${ticketHtml(m)}</div>` : ""}
      <button type="button" class="m-close">Here's to the next ${m.count}!</button>
    </div>`;
  milestoneEl.classList.remove("hidden");
  // Count up 0 → 50
  const num = milestoneEl.querySelector(".m-num");
  const to = m.count, start = performance.now();
  const tick = (t) => {
    const k = Math.min(1, (t - start) / 1400);
    num.textContent = Math.round(to * (1 - Math.pow(1 - k, 3)));
    if (k < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  if (navigator.vibrate) navigator.vibrate([60, 40, 60, 40, 120]);
  milestoneEl.querySelector(".m-close").addEventListener("click", closeMilestone);
}

// A coupon, drawn as a ticket with notched sides
function ticketHtml(c, opts = {}) {
  const used = c.redeemed_at;
  return `
    <div class="ticket${used ? " used" : ""}">
      <div class="ticket-top">
        <span class="ticket-kicker">Coupon · ${c.count} ${(MILESTONE_WORD[c.type] || ["", ""])[1]}</span>
        <span class="ticket-title">${escapeHtml(c.coupon)}</span>
        ${c.coupon_details ? `<span class="ticket-details">${escapeHtml(c.coupon_details)}</span>` : ""}
      </div>
      <div class="ticket-bottom">
        <span>${used ? `Used ${formatDay(c.redeemed_at)}` : "Show this to Josh"}</span>
        <span class="ticket-no">No. ${String(c.id || 0).padStart(3, "0")}</span>
      </div>
      ${used ? `<span class="ticket-stamp">Used</span>` : ""}
    </div>`;
}

async function closeMilestone() {
  const m = milestoneShowing;
  milestoneEl.classList.add("hidden");
  milestoneShowing = null;
  if (m?.id) await supabase.from("milestones").update({ seen_at: new Date().toISOString() }).eq("id", m.id);
  checkMilestones(); // another one waiting?
  loadCoupons();
}

// Preview the screen with a sample note: #demo-milestone-kiss, -hug, or -punch (add -100 for the 100th)
function previewMilestone() {
  const m = location.hash.match(/^#demo-milestone-(kiss|hug|punch)(-100)?$/);
  if (!m) return;
  showMilestone({ type: m[1], count: m[2] ? 100 : 50,
    note: "This is a preview. Your real note for this milestone shows here, word for word.\n\nNew lines show like this.",
    coupon: "Nails on me", coupon_details: "Good for one nail appointment of your choice. Josh pays." });
}

// Any unlocked note she has not seen yet (e.g. unlocked on another phone)? Only Arc's app shows them.
async function checkMilestones() {
  if (isFamily || myName.toLowerCase() === "josh" || milestoneShowing) return;
  const { data } = await supabase.from("milestones").select("id, type, count, title, note, coupon, coupon_details")
    .is("seen_at", null).order("unlocked_at").limit(1);
  if (data?.[0]) showMilestone(data[0]);
}

// ---------- ALERTS (push notifications) ----------

const alertsCard = document.getElementById("alerts-card");
const alertsText = document.getElementById("alerts-text");
const alertsButton = document.getElementById("alerts-button");

// Start the background service worker
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js");
}

// The VAPID key is text; the browser wants raw bytes
function keyToBytes(base64) {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

// Save this phone's address so the server can reach it
async function saveSubscription(subscription) {
  const json = subscription.toJSON();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { error } = await supabase.from("push_subscriptions").upsert(
    {
      user_id: user.id,
      endpoint: json.endpoint,
      p256dh: json.keys.p256dh,
      auth: json.keys.auth,
      user_agent: navigator.userAgent,
    },
    { onConflict: "endpoint" }
  );
  return error;
}

// Show or hide the "Turn on alerts" card
async function refreshAlertsCard() {
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const isIPhone = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const installed = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

  if (!supported) {
    if (isIPhone && !installed) {
      alertsText.textContent = "To get alerts: tap Share, then Add to Home Screen. Then open JoshTracker from your home screen.";
      alertsButton.classList.add("hidden");
      alertsCard.classList.remove("hidden");
    } else {
      alertsCard.classList.add("hidden");
    }
    return;
  }

  if (Notification.permission === "denied") {
    alertsText.textContent = "Alerts are blocked. Turn them on for this site in your phone's settings.";
    alertsButton.classList.add("hidden");
    alertsCard.classList.remove("hidden");
    return;
  }

  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (subscription && Notification.permission === "granted") {
    alertsCard.classList.add("hidden"); // already on
    saveSubscription(subscription);     // re-save each time, in case the server lost it
    return;
  }

  alertsText.textContent = "Get a ping when Josh boards, lands, or is delayed, and when he sends you something.";
  alertsButton.classList.remove("hidden");
  alertsCard.classList.remove("hidden");
}

// "Turn on" was tapped
alertsButton.addEventListener("click", async () => {
  alertsButton.disabled = true;
  try {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") return;

    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyToBytes(VAPID_PUBLIC_KEY),
    });

    const error = await saveSubscription(subscription);
    if (error) alert("Could not save alerts: " + error.message);
  } catch (err) {
    alert("Could not turn on alerts: " + err.message);
  } finally {
    alertsButton.disabled = false;
    refreshAlertsCard();
  }
});

// ---------- KISS / HUG / PUNCH ----------

const pingButtons = [...document.querySelectorAll(".ping")];
const pingStatus = document.getElementById("ping-status");
const PING_DONE = { kiss: "Kiss sent ♥", hug: "Hug sent", punch: "Punch landed. Ouch." };

// Kiss: little hearts float up from the button
function heartBurst(button) {
  const box = button.getBoundingClientRect();
  for (let i = 0; i < 12; i++) {
    const h = document.createElement("span");
    h.className = "float-heart";
    h.textContent = "♥";
    h.style.left = `${box.left + box.width / 2 + (Math.random() - 0.5) * box.width}px`;
    h.style.top = `${box.top + window.scrollY}px`;
    h.style.animationDelay = `${Math.random() * 0.3}s`;
    h.style.fontSize = `${14 + Math.random() * 16}px`;
    document.body.appendChild(h);
    setTimeout(() => h.remove(), 1800);
  }
}

// Hug: two glowing arms sweep in from the sides, wrap around a heart, squeeze, and fade
function hugEffect() {
  const overlay = document.createElement("div");
  overlay.className = "hug-overlay";
  overlay.innerHTML = `
    <div class="hug-glow"></div>
    <div class="hug-arm left"></div>
    <div class="hug-arm right"></div>
    <div class="hug-heart">♥</div>
    <div class="hug-word">Hug</div>`;
  document.body.appendChild(overlay);
  setTimeout(() => overlay.remove(), 1900);
  document.body.classList.add("squeeze");
  setTimeout(() => document.body.classList.remove("squeeze"), 1300);
  if (navigator.vibrate) navigator.vibrate([40, 80, 40]);
}

// Punch: the screen shakes and a "POW!" pops out
function punchEffect(button) {
  const box = button.getBoundingClientRect();
  const pow = document.createElement("span");
  pow.className = "pow";
  pow.textContent = "POW!";
  pow.style.left = `${box.left + box.width / 2}px`;
  pow.style.top = `${box.top + window.scrollY - 10}px`;
  document.body.appendChild(pow);
  setTimeout(() => pow.remove(), 1000);
  document.body.classList.add("shake");
  setTimeout(() => document.body.classList.remove("shake"), 450);
  if (navigator.vibrate) navigator.vibrate(60);
}

const PING_EFFECT = { kiss: heartBurst, hug: hugEffect, punch: punchEffect };

pingButtons.forEach((button) => {
  button.addEventListener("click", async () => {
    if (button.disabled) return;
    const type = button.dataset.type;
    if (type === "punch" && document.body.classList.contains("in-timeout")) { eggToast("No punching in timeout"); return; }
    // What the big countdown showed at the moment of the tap (for the Bullseye egg)
    const clockBox = document.getElementById("clock");
    const clockAtTap = clockBox.classList.contains("hidden") ? "" : document.getElementById("clock-time").textContent.trim();
    button.disabled = true;
    PING_EFFECT[type](button);
    pingStatus.textContent = "Sending...";

    const { data, error } = await supabase.functions.invoke("send-kiss", { body: { type } });

    if (data?.error === "Slow down" || error?.context?.status === 429) {
      pingStatus.textContent = "Easy there. Try again in a minute.";
    } else if (error || !data?.ok) {
      pingStatus.textContent = "Didn't send. Try again.";
    } else if (data.sent === 0) {
      pingStatus.textContent = "Sent, but no phones have alerts on.";
    } else {
      pingStatus.textContent = PING_DONE[type];
      loadScores(); loadRecent();
      if (data.milestone) setTimeout(() => showMilestone(data.milestone), 600);
      if (data.ko) setTimeout(showKO, 300);           // her 10th punch today
      if (data.storm) setTimeout(showKissStorm, 300); // her 10th kiss today
      if (data.sync) setTimeout(showSync, 300);       // she and Josh sent within a minute
      if (data.streak) setTimeout(showStreak, 900);   // 7 days in a row
      checkTimeEggs(type, clockAtTap);                // 11:11, midnight, bullseye, our minute
    }

    // Short cooldown so a button can't be spammed by accident
    setTimeout(() => {
      button.disabled = false;
      pingStatus.textContent = "";
    }, 3000);
  });
});


// ---------- EASTER EGGS ----------
// Hidden on purpose. Nothing in the app points to them.
//   note   tap the headline 7 times
//   combo  tap Kiss, Hug, Punch in order, fast
//   roll   tap the plane on the map 5 times
//   meter  press and hold the "Live" chip
//   night  open the app between 2 and 4 AM
//   ko     10 punches in one day
//   storm  10 kisses in one day
//   early  open the app between 4 and 6 AM Eastern
//   sync   she sends within a minute of Josh (server)
//   home   tap Pennsylvania on the map 5 times
//   streak her sends on 7 days in a row (server)
//   photo  tap Josh's photo 10 times (shows his silly photo)
// Plus birthday mode on her birthday (set in the secrets table).

// 12 eggs, plus the retired shake punch if she found it before it was removed (it still counts)
const EGG_BASE = 23;
const eggTotal = () => EGG_BASE + (eggsFound.has("shake") ? 1 : 0);
let eggsFound = new Set();
let eggDates = {};          // egg -> when it was found
let secrets = null;

async function loadSecrets() {
  if (secrets || isFamily) return secrets || {};
  const { data } = await supabase.from("secrets").select("key, value");
  secrets = Object.fromEntries((data || []).map((r) => [r.key, r.value]));
  return secrets;
}

// Count: your own finds; on Josh's phone, Arc's finds
async function loadEggs() {
  if (isFamily) return;
  const who = myName.toLowerCase() === "josh" ? arcProfile()?.id : myId;
  if (!who) return renderEggCounter();
  const { data } = await supabase.from("easter_eggs").select("egg, found_at").eq("user_id", who);
  const known = new Set(EGG_LIST.map((e) => e.key));
  eggsFound = new Set((data || []).map((r) => r.egg).filter((k) => known.has(k)));
  eggDates = Object.fromEntries((data || []).map((r) => [r.egg, r.found_at]));
  renderEggCounter();
}

function renderEggCounter() {
  const el = document.getElementById("egg-counter");
  if (!el) return;
  if (isFamily || eggsFound.size === 0) { el.classList.add("hidden"); return; }
  el.textContent = myName.toLowerCase() === "josh"
    ? `${otherName()} found ${eggsFound.size} of ${eggTotal()} easter eggs`
    : `${eggsFound.size} of ${eggTotal()} easter eggs found`;
  el.classList.remove("hidden");
}

const toastEl = document.createElement("div");
toastEl.className = "egg-toast hidden";
document.body.appendChild(toastEl);
function eggToast(text) {
  toastEl.textContent = text;
  toastEl.classList.remove("hidden");
  toastEl.classList.remove("show"); void toastEl.offsetWidth; toastEl.classList.add("show");
  clearTimeout(eggToast.t);
  eggToast.t = setTimeout(() => toastEl.classList.add("hidden"), 3200);
}

async function eggFound(key, always = false) {
  if (isFamily) return;
  const mine = myName.toLowerCase() !== "josh";
  if (mine && eggsFound.has(key)) {                 // already found: no repeat toast
    if (always && !location.hash.startsWith("#demo")) supabase.functions.invoke("send-kiss", { body: { egg: key } }).catch(() => {});
    return;
  }
  if (mine) { eggsFound.add(key); eggDates[key] = new Date().toISOString(); renderEggCounter(); eggToast(`Easter egg found · ${eggsFound.size} of ${eggTotal()}`); }
  if (location.hash.startsWith("#demo")) return;    // previews save nothing
  supabase.functions.invoke("send-kiss", { body: { egg: key } }).catch(() => {});
}

// Count fast taps: returns true on the Nth tap within the time window
function tapCounter(n, ms) {
  let times = [];
  return () => {
    const now = Date.now();
    times = times.filter((t) => now - t < ms);
    times.push(now);
    if (times.length >= n) { times = []; return true; }
    return false;
  };
}

// 1. Secret note: tap the headline 7 times
const headlineTaps = tapCounter(7, 3000);
document.getElementById("headline-title").addEventListener("click", async () => {
  if (isFamily || !headlineTaps()) return;
  const sec = await loadSecrets();
  const note = sec.secret_note || "You found the secret note. Josh hasn't written it yet ;)";
  openSheet(`
    <p class="sheet-kicker">Shh</p>
    <h2 class="sheet-title">A secret note</h2>
    <div class="m-card egg-note"><p class="m-note">${escapeHtml(note).replace(/\n/g, "<br>")}</p><p class="m-sign">Josh</p></div>`);
  eggFound("note");
});

// 2. The combo: Kiss, Hug, Punch in order within 3 seconds
let comboSeq = [];
pingButtons.forEach((b) => b.addEventListener("pointerdown", () => {
  const now = Date.now();
  comboSeq = comboSeq.filter((c) => now - c.t < 3000);
  comboSeq.push({ type: b.dataset.type, t: now });
  const last = comboSeq.slice(-3).map((c) => c.type).join(",");
  if (last === "kiss,hug,punch") { comboSeq = []; setTimeout(showCombo, 250); }
}));
function showCombo() {
  const el = document.createElement("div");
  el.className = "combo";
  el.innerHTML = `<span class="combo-word">COMBO!</span><span class="combo-sub">Kiss · Hug · Punch</span>`;
  document.body.appendChild(el);
  if (navigator.vibrate) navigator.vibrate([40, 30, 40, 30, 120]);
  setTimeout(() => el.remove(), 1900);
  eggFound("combo");
}

// 3. Barrel roll: tap the plane on the map 5 times
const planeTaps = tapCounter(5, 3000);
document.getElementById("map").addEventListener("click", (e) => {
  const plane = e.target.closest(".map-plane");
  if (!plane || !planeTaps()) return;
  plane.classList.remove("roll"); void plane.offsetWidth; plane.classList.add("roll");
  setTimeout(() => plane.classList.remove("roll"), 1400);
  eggFound("roll");
});

// 5. Love meter: press and hold the "Live" chip
const liveChip = document.querySelector(".live");
let holdTimer = null;
liveChip.addEventListener("pointerdown", () => { holdTimer = setTimeout(showLoveMeter, 700); });
["pointerup", "pointerleave", "pointercancel"].forEach((ev) => liveChip.addEventListener(ev, () => clearTimeout(holdTimer)));
liveChip.addEventListener("contextmenu", (e) => e.preventDefault());

function showLoveMeter() {
  const who = isFamily ? "Josh" : otherName();
  const el = document.createElement("div");
  el.className = "meter";
  el.innerHTML = `
    <div class="meter-card">
      <p class="meter-kicker">Live reading</p>
      <p class="meter-title">${escapeHtml(who)} is thinking about you</p>
      <div class="meter-bar"><div class="meter-fill"></div></div>
      <p class="meter-num"><span>0</span>%</p>
      <p class="meter-sub"></p>
    </div>`;
  document.body.appendChild(el);
  const num = el.querySelector(".meter-num span"), fill = el.querySelector(".meter-fill"), sub = el.querySelector(".meter-sub");
  const start = performance.now();
  const tick = (t) => {
    const k = (t - start) / 1000;
    let v;
    if (k < 1.6) v = Math.round(100 * (1 - Math.pow(1 - k / 1.6, 3)));       // ease up to 100
    else v = Math.round(100 + Math.pow((k - 1.6) * 6, 2.6));                    // then it breaks
    if (v > 9999) {
      num.parentElement.innerHTML = "∞";
      sub.textContent = "Meter broken. Too much love.";
      el.classList.add("broken");
      if (navigator.vibrate) navigator.vibrate([30, 30, 30, 30, 200]);
      return;
    }
    num.textContent = v;
    fill.style.width = `${Math.min(100, v)}%`;
    if (v > 100) el.classList.add("over");
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  el.addEventListener("click", () => el.remove());
  if (!isFamily) eggFound("meter");
}



// 7 + 8. K.O. and Kiss storm: her 10th punch (or kiss) of the day. The server counts and tells the app.
function showKO() {
  const stars = Array.from({ length: 5 }, (_, i) =>
    `<span class="ko-star" style="--a:${i * 72}deg">★</span>`).join("");
  const el = document.createElement("div");
  el.className = "ko";
  el.innerHTML = `
    <div class="ko-inner">
      <div class="ko-stars">${stars}</div>
      <span class="ko-word">K.O.!</span>
      <span class="ko-sub">Josh is down for the count</span>
      <span class="ko-count">10 · 9 · 8 · 7 · …</span>
    </div>`;
  document.body.appendChild(el);
  if (navigator.vibrate) navigator.vibrate([200, 60, 200, 60, 400]);
  el.addEventListener("click", () => el.remove());
  setTimeout(() => el.remove(), 4200);
  // The server already saved the find and alerted Josh; just update this phone
  if (myName.toLowerCase() !== "josh" && !eggsFound.has("ko") && !location.hash.startsWith("#demo")) {
    eggsFound.add("ko"); eggDates.ko = new Date().toISOString(); renderEggCounter();
    eggToast(`Easter egg found · ${eggsFound.size} of ${eggTotal()}`);
  }
}

function showKissStorm() {
  const heart = document.querySelector(".ping-kiss .ping-orb svg")?.outerHTML || "♥";
  const hearts = Array.from({ length: 60 }, (_, i) =>
    `<span class="storm-heart" style="left:${(i * 53) % 100}%;animation-delay:${(i % 15) * 0.12}s;animation-duration:${1.8 + (i % 6) * 0.35}s;--s:${0.5 + (i % 5) * 0.3};--r:${(i * 37) % 60 - 30}deg">${heart}</span>`).join("");
  const el = document.createElement("div");
  el.className = "storm";
  el.innerHTML = `${hearts}<div class="storm-text"><span class="storm-word">Kiss storm</span><span class="storm-sub">Josh's phone is having a moment</span></div>`;
  document.body.appendChild(el);
  if (navigator.vibrate) navigator.vibrate([30, 30, 30, 30, 30, 30, 30, 30, 200]);
  el.addEventListener("click", () => el.remove());
  setTimeout(() => el.remove(), 4500);
  // The server already saved the find and alerted Josh; just update this phone
  if (myName.toLowerCase() !== "josh" && !eggsFound.has("storm") && !location.hash.startsWith("#demo")) {
    eggsFound.add("storm"); eggDates.storm = new Date().toISOString(); renderEggCounter();
    eggToast(`Easter egg found · ${eggsFound.size} of ${eggTotal()}`);
  }
}

// 9. Night owl: opening the app between 2 and 4 AM (on her phone's clock), once a night
function maybeNightOwl(force = false) {
  if (isFamily) return;
  const now = new Date();
  if (!force && (now.getHours() < 2 || now.getHours() >= 4)) return;
  const night = now.toDateString();
  let shown = null;
  try { shown = localStorage.getItem("jt-nightowl"); } catch { /* storage off */ }
  if (!force && shown === night) return;
  try { localStorage.setItem("jt-nightowl", night); } catch { /* storage off */ }
  const twinkles = Array.from({ length: 40 }, (_, i) =>
    `<span class="owl-star" style="left:${(i * 47) % 100}%;top:${(i * 29) % 70}%;animation-delay:${(i % 10) * 0.3}s"></span>`).join("");
  const el = document.createElement("div");
  el.className = "owl";
  el.innerHTML = `
    ${twinkles}
    <div class="owl-inner">
      <svg class="owl-moon" viewBox="0 0 24 24" aria-hidden="true"><path fill="#ffe7a3" d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/></svg>
      <p class="owl-time">${now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}</p>
      <h1 class="owl-title">Why are you awake?</h1>
      <p class="owl-text">Go to sleep. I'll still be here in the morning.</p>
      <p class="owl-sign">— Josh</p>
      <button type="button" class="owl-close">Okay, goodnight</button>
    </div>`;
  document.body.appendChild(el);
  el.querySelector(".owl-close").addEventListener("click", () => el.remove());
  eggFound("night");
}

// 10. Early bird: opening the app between 4 and 6 AM Eastern, once a morning
function maybeEarlyBird(force = false) {
  if (isFamily) return;
  const now = new Date();
  const hour = Number(now.toLocaleString("en-US", { hour: "numeric", hourCycle: "h23", timeZone: TIME_ZONE }));
  if (!force && (hour < 4 || hour >= 6)) return;
  const morning = dayKeyET(now);
  let shown = null;
  try { shown = localStorage.getItem("jt-earlybird"); } catch { /* storage off */ }
  if (!force && shown === morning) return;
  try { localStorage.setItem("jt-earlybird", morning); } catch { /* storage off */ }
  const rays = Array.from({ length: 12 }, (_, i) => `<span class="bird-ray" style="--a:${i * 30}deg"></span>`).join("");
  const el = document.createElement("div");
  el.className = "bird";
  el.innerHTML = `
    <div class="bird-inner">
      <div class="bird-sun">${rays}<span class="bird-core"></span></div>
      <p class="bird-time">${formatAt(now, null, false)}</p>
      <h1 class="bird-title">Up before the sun?</h1>
      <p class="bird-text">Good morning. Have a great day. I'm already thinking about you.</p>
      <p class="bird-sign">— Josh</p>
      <button type="button" class="bird-close">Good morning</button>
    </div>`;
  document.body.appendChild(el);
  el.querySelector(".bird-close").addEventListener("click", () => el.remove());
  eggFound("early");
}

// Mark a server-found egg on this phone (the server already saved it and told Josh)
function serverEgg(key) {
  if (myName.toLowerCase() === "josh" || eggsFound.has(key) || location.hash.startsWith("#demo")) return;
  eggsFound.add(key); eggDates[key] = new Date().toISOString(); renderEggCounter();
  eggToast(`Easter egg found · ${eggsFound.size} of ${eggTotal()}`);
}

// 11. Great minds: she sends within a minute of Josh (either order). The server checks.
function showSync() {
  const heart = SCORE_ICON.kiss;
  const el = document.createElement("div");
  el.className = "sync";
  const other = myName.toLowerCase() === "josh" ? otherName() : "Josh";
  el.innerHTML = `
    <div class="sync-inner">
      <div class="sync-hearts"><span class="sync-l">${heart}</span><span class="sync-r">${heart}</span></div>
      <span class="sync-word">Great minds</span>
      <span class="sync-sub">You and ${escapeHtml(other)} sent at the same time</span>
    </div>`;
  document.body.appendChild(el);
  if (navigator.vibrate) navigator.vibrate([40, 80, 40]);
  el.addEventListener("click", () => el.remove());
  setTimeout(() => el.remove(), 4200);
  serverEgg("sync");
}

// 12. Home state: tap Pennsylvania on the map 5 times. Hearts rise from it.
let paShape = null;
fetch("us-states.json").then((r) => r.json()).then((geo) => {
  paShape = geo.features.find((f) => f.properties?.name === "Pennsylvania")?.geometry || null;
}).catch(() => {});
const paTaps = tapCounter(5, 4000);
function paHearts(point) {
  const box = document.getElementById("map");
  const heart = SCORE_ICON.kiss;
  for (let i = 0; i < 14; i++) {
    const h = document.createElement("span");
    h.className = "pa-heart";
    h.innerHTML = heart;
    h.style.left = `${point.x + (i % 7 - 3) * 9}px`;
    h.style.top = `${point.y}px`;
    h.style.animationDelay = `${i * 0.08}s`;
    h.style.setProperty("--dx", `${(i * 37) % 60 - 30}px`);
    h.style.setProperty("--s", `${0.6 + (i % 4) * 0.2}`);
    box.appendChild(h);
    setTimeout(() => h.remove(), 2600);
  }
}
function paFromList() {
  if (!map || document.getElementById("map-card").classList.contains("hidden")) return eggToast("Only while the map is showing");
  document.getElementById("map").scrollIntoView({ behavior: "smooth", block: "center" });
  setTimeout(() => paHearts(map.latLngToContainerPoint([40.9, -77.6])), 500);
}
function hookPaTaps() {
  if (!map || hookPaTaps.done) return;
  hookPaTaps.done = true;
  map.on("click", (e) => {
    if (!paShape || !inState(e.latlng.lat, e.latlng.lng, paShape) || !paTaps()) return;
    paHearts(e.containerPoint);
    if (!isFamily) eggFound("home");
  });
}

// 13. The streak: her sends on 7 days in a row (Eastern). The server checks.
function showStreak() {
  const dots = Array.from({ length: 7 }, (_, i) => `<span class="streak-dot" style="animation-delay:${0.3 + i * 0.18}s"></span>`).join("");
  const el = document.createElement("div");
  el.className = "streak";
  el.innerHTML = `
    <div class="streak-inner">
      <span class="streak-num">7</span>
      <span class="streak-word">days in a row</span>
      <div class="streak-dots">${dots}</div>
      <span class="streak-sub">A whole week without missing a day. Josh noticed.</span>
    </div>`;
  document.body.appendChild(el);
  if (navigator.vibrate) navigator.vibrate([30, 40, 30, 40, 30, 40, 200]);
  el.addEventListener("click", () => el.remove());
  setTimeout(() => el.remove(), 5000);
  serverEgg("streak");
}

// 14. Photo tap: tap Josh's photo 10 times. Shows the silly photo he uploaded.
const photoTaps = tapCounter(10, 5000);
document.addEventListener("click", (e) => {
  const a = e.target.closest('[data-score-avatar="Josh"], [data-who="Josh"]');
  if (!a || isFamily) return;
  a.classList.remove("wiggle"); void a.offsetWidth; a.classList.add("wiggle");
  if (photoTaps()) { clearTimeout(profileTimer); showSillyPhoto(); }
});
async function sillyUrl() {
  const p = joshProfile();
  if (!p?.silly_path) return null;
  const { data } = await supabase.storage.from("avatars").createSignedUrl(p.silly_path, 60 * 60);
  return data?.signedUrl || null;
}
async function showSillyPhoto() {
  const url = location.hash === "#demo-photo" ? null : await sillyUrl();
  const el = document.createElement("div");
  el.className = "silly";
  el.innerHTML = `
    <div class="silly-inner">
      <div class="silly-frame">${url ? `<img src="${url}" alt="">` : `<span class="silly-none">J</span>`}</div>
      <span class="silly-word">${url ? "You weren't supposed to see this" : "Josh hasn't picked his silly photo yet"}</span>
      <span class="silly-sub">Tap anywhere to un-see it</span>
    </div>`;
  document.body.appendChild(el);
  el.addEventListener("click", () => el.remove());
  eggFound("photo");
}

// Josh picks the silly photo from the egg list
const sillyInput = document.createElement("input");
sillyInput.type = "file";
sillyInput.accept = "image/*";
sillyInput.hidden = true;
document.body.appendChild(sillyInput);
sillyInput.addEventListener("change", async () => {
  const file = sillyInput.files?.[0];
  sillyInput.value = "";
  if (!file || !myId) return;
  eggToast("Saving your silly photo…");
  try {
    const blob = await squarePhoto(file, 640);
    const path = `${myId}-silly.jpg`;
    const { error } = await supabase.storage.from("avatars").upload(path, blob, { upsert: true, contentType: "image/jpeg" });
    if (error) throw error;
    const { error: e2 } = await supabase.from("profiles").update({ silly_path: path, updated_at: new Date().toISOString() }).eq("id", myId);
    if (e2) throw e2;
    await loadProfiles();
    eggToast("Silly photo saved");
  } catch (err) {
    alert("Couldn't save the silly photo. Try again.\n" + (err.message || err));
  }
});

// ---------- ALMOST THERE ----------
// Not an easter egg: a pop-up once per flight, while Josh's flight home is in the air.
const meTraveler = () => (isJoshMe() ? "josh" : isFamily ? "family" : "arc");
const nameOf = (f) => (travelerOf(f) === "arc" ? ARC_NAME : "Josh");
const hisOf = (f) => (travelerOf(f) === "arc" ? "her" : "his");
function maybeAlmostThere(force = false) {
  const list = force ? flights : allFlights.filter((x) => travelerOf(x) !== meTraveler());   // someone else flying home
  const f = list.find((x) => phaseOf(x) === "air" && (force || HOME_AIRPORTS.includes(x.destination)));
  if (!f || document.querySelector(".almost")) return;
  const key = `jt-almost-${f.flightNumber}-${f.date}`;
  if (!force) {
    try { if (localStorage.getItem(key)) return; localStorage.setItem(key, "1"); } catch { return; }
  }
  const mins = Math.max(0, Math.round((new Date(arrivalTime(f)).getTime() - Date.now()) / 60000));
  const left = mins >= 60 ? `${Math.floor(mins / 60)} hr ${mins % 60} min` : `${mins} min`;
  const el = document.createElement("div");
  el.className = "almost";
  el.innerHTML = `
    <div class="almost-inner">
      <div class="almost-track">
        <span class="almost-line"></span>
        <span class="almost-plane">${PLANE_SVG}</span>
        <span class="almost-home">${SCORE_ICON.kiss}</span>
      </div>
      <h1 class="almost-title">Almost there</h1>
      <p class="almost-text">${nameOf(f)} is in the air and on ${hisOf(f)} way home.</p>
      <p class="almost-eta">Lands at ${escapeHtml(f.destination)} at ${formatAt(arrivalTime(f), null, false)}<br>in ${left}</p>
      <button type="button" class="almost-close">Can't wait</button>
    </div>`;
  document.body.appendChild(el);
  el.querySelector(".almost-close").addEventListener("click", () => el.remove());
}

// A simple full-screen pop-up for the eggs below. Tap to close.
function eggPop(cls, inner, ms = 4500) {
  const el = document.createElement("div");
  el.className = `egg-pop ${cls}`;
  el.innerHTML = `<div class="egg-pop-inner">${inner}</div>`;
  document.body.appendChild(el);
  el.addEventListener("click", () => el.remove());
  setTimeout(() => el.remove(), ms);
  return el;
}
const etClock = () => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, hourCycle: "h23", hour: "2-digit", minute: "2-digit" })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { h: Number(p.hour), m: Number(p.minute) };
};

// 15. Scrapbook: she saves 5 different postcards from Josh (counted on her phone)
function noteSavedPostcard(p) {
  if (isJoshMe() || (p.sender_name || "").toLowerCase() !== "josh") return;
  let ids = [];
  try { ids = JSON.parse(localStorage.getItem("jt-saved-postcards") || "[]"); } catch { /* storage off */ }
  if (!ids.includes(p.id)) ids.push(p.id);
  try { localStorage.setItem("jt-saved-postcards", JSON.stringify(ids)); } catch { /* storage off */ }
  if (ids.length >= 5 && !eggsFound.has("scrapbook")) setTimeout(showScrapbook, 800);
}
function showScrapbook() {
  const cards = Array.from({ length: 5 }, (_, i) =>
    `<span class="sb-card" style="--r:${(i - 2) * 9}deg;--d:${i * 0.12}s">${SCORE_ICON.kiss}</span>`).join("");
  eggPop("scrapbook", `
    <div class="sb-stack">${cards}</div>
    <span class="egg-pop-word">Scrapbook</span>
    <span class="egg-pop-sub">5 postcards saved. You're keeping all of them, aren't you?</span>`);
  eggFound("scrapbook");
}

// 16. Make a wish: send anything at 11:11 (AM or PM, Eastern)
function showWish() {
  eggPop("wish", `
    <span class="wish-star"></span>
    <span class="egg-pop-word">11:11</span>
    <span class="egg-pop-sub">Make a wish. (Mine already came true.)</span>`, 5000);
  eggFound("wish");
}

// 17. The early shift: send a kiss in the first minute after midnight (Eastern)
function showMidnight() {
  eggPop("midnight", `
    <span class="mid-heart">${SCORE_ICON.kiss}</span>
    <span class="egg-pop-word">The early shift</span>
    <span class="egg-pop-sub">Clocked in at midnight. The first kiss of the day is mine.</span>`, 5000);
  eggFound("midnight");
}
function checkTimeEggs(type, clockAtTap = "") {
  if (isJoshMe() || isFamily) return;
  const { h, m } = etClock();
  if (m === 11 && (h === 11 || h === 23)) setTimeout(showWish, 400);
  if (type === "kiss" && h === 0 && m === 0) setTimeout(showMidnight, 400);
  if (/(^|\s)\d{2}:00:00$/.test(clockAtTap) && !/^00:00:00$/.test(clockAtTap)) setTimeout(showBullseye, 600);
  checkOurMinute(h, m);
  if (dayKeyET(Date.now()).slice(5) === "03-14" && (h === 3 || h === 15) && m === 14) setTimeout(showPi, 500);
}
// 23. Stamp collector: press and hold the stamp on a postcard. It peels back to a hidden note.
let stampTimer = null, stampStart = null;
document.addEventListener("pointerdown", (e) => {
  const st = e.target.closest(".pc-stamp");
  if (!st || isFamily) return;
  stampStart = { x: e.clientX, y: e.clientY };
  st.classList.add("pressing");
  stampTimer = setTimeout(() => { st.classList.remove("pressing"); st.classList.add("peel"); setTimeout(() => st.classList.remove("peel"), 1200); showStampNote(); }, 900);
});
const stopStamp = () => {
  clearTimeout(stampTimer); stampStart = null;
  document.querySelectorAll(".pc-stamp.pressing").forEach((s) => s.classList.remove("pressing"));
};
document.addEventListener("pointerup", stopStamp);
document.addEventListener("pointercancel", stopStamp);
document.addEventListener("pointermove", (e) => {      // moving the finger (scrolling) cancels the hold
  if (stampStart && Math.hypot(e.clientX - stampStart.x, e.clientY - stampStart.y) > 10) stopStamp();
});
document.addEventListener("contextmenu", (e) => { if (e.target.closest(".pc-stamp")) e.preventDefault(); });
async function showStampNote() {
  const sec = await loadSecrets();
  const note = sec.stamp_note || "You found the note under the stamp. Josh hasn't written it yet ;)";
  setTimeout(() => {
    eggPop("stamp", `
      <span class="st-big">${SCORE_ICON.kiss}</span>
      <span class="egg-pop-word">Stamp collector</span>
      <div class="m-card st-note"><p class="m-note">${escapeHtml(note).replace(/\n/g, "<br>")}</p><p class="m-sign">Josh</p></div>`, 15000);
    eggFound("stamp");
  }, 500);
}

// 24. Pi day: send something at 3:14 on March 14 (Eastern)
function showPi() {
  eggPop("pi", `
    <span class="pi-sign">π</span>
    <span class="egg-pop-word">3.14</span>
    <span class="egg-pop-sub">My love for you goes on forever. Like pi, but less irrational.</span>`, 6000);
  eggFound("pi");
}

// 25. Touchdown: the app is open the second the countdown hits 00:00:00 while Josh is landing
function maybeTouchdown(hero, msLeft) {
  if (isFamily || isJoshMe() || travelerOf(hero) !== "josh" || document.hidden || msLeft > 0 || msLeft < -5000) return;
  const key = `jt-touchdown-${hero.flightNumber}-${hero.date}`;
  try { if (localStorage.getItem(key)) return; localStorage.setItem(key, "1"); } catch { return; }
  eggPop("touchdown", `
    <span class="td-plane">${PLANE_SVG}</span>
    <span class="egg-pop-word">Touchdown</span>
    <span class="egg-pop-sub">You watched the clock all the way down to zero. I'm on the ground.</span>`, 6000);
  eggFound("touchdown");
}

// 19. Full moon: open the app at night (7 PM to 5 AM Eastern) on a full-moon night
function moonAge(t = Date.now()) {          // days since the last new moon (0 to 29.5)
  const SYNODIC = 29.530588853, NEW_MOON = Date.UTC(2000, 0, 6, 18, 14);
  return ((((t - NEW_MOON) / 86400000) % SYNODIC) + SYNODIC) % SYNODIC;
}
function maybeFullMoon(force = false) {
  if (isFamily) return;
  const { h } = etClock();
  const full = Math.abs(moonAge() - 14.77) < 1;
  if (!force && (!full || (h >= 5 && h < 19))) return;
  const night = dayKeyET(Date.now() - 6 * 3600000);        // after midnight still counts as the same night
  let shown = null;
  try { shown = localStorage.getItem("jt-fullmoon"); } catch { /* storage off */ }
  if (!force && shown === night) return;
  try { localStorage.setItem("jt-fullmoon", night); } catch { /* storage off */ }
  const stars = Array.from({ length: 40 }, (_, i) =>
    `<span class="owl-star" style="left:${(i * 41) % 100}%;top:${(i * 23) % 75}%;animation-delay:${(i % 8) * 0.35}s"></span>`).join("");
  const el = eggPop("fullmoon", `
    <span class="fm-moon"></span>
    <span class="egg-pop-word">Full moon</span>
    <span class="egg-pop-sub">Wherever I am tonight, I'm looking at the same moon you are.</span>`, 7000);
  el.insertAdjacentHTML("afterbegin", stars);
  eggFound("moon");
}

// 20. Rewind: at the very bottom of the page, pull up hard 3 times. Shows her very first send.
let rewindPulls = [], pullStart = null;
const atPageBottom = () => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
function countRewindPull() {
  if (document.body.classList.contains("sheet-open") || isFamily) return;
  const now = Date.now();
  rewindPulls = rewindPulls.filter((t) => now - t < 6000);
  rewindPulls.push(now);
  if (rewindPulls.length >= 3) { rewindPulls = []; showRewind(); }
}
window.addEventListener("touchstart", (e) => {
  pullStart = atPageBottom() ? e.touches[0].clientY : null;
}, { passive: true });
window.addEventListener("touchend", (e) => {
  if (pullStart == null) return;
  const dy = e.changedTouches[0].clientY - pullStart;
  pullStart = null;
  if (dy < -90 && atPageBottom()) countRewindPull();
}, { passive: true });
let lastWheelPull = 0;
window.addEventListener("wheel", (e) => {                  // on a computer: scroll down hard at the bottom
  if (e.deltaY < 40 || !atPageBottom() || Date.now() - lastWheelPull < 600) return;
  lastWheelPull = Date.now();
  countRewindPull();
}, { passive: true });
async function showRewind() {
  const { data } = await supabase.from("pings").select("type, created_at")
    .not("sender_name", "ilike", "josh").order("created_at", { ascending: true }).limit(1);
  const { count } = await supabase.from("pings").select("id", { count: "exact", head: true })
    .not("sender_name", "ilike", "josh");
  const first = data?.[0];
  const her = isJoshMe() ? `${otherName()}'s` : "Your";
  const word = { kiss: "kiss", hug: "hug", punch: "punch" }[first?.type] || "one";
  const when = first ? new Date(first.created_at) : null;
  eggPop("rewind", `
    <span class="rw-icon">${SCORE_ICON[first?.type] || SCORE_ICON.kiss}</span>
    <span class="egg-pop-word">Rewind</span>
    <span class="egg-pop-sub">${first
      ? `${her} very first ${word}: ${when.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: TIME_ZONE })} at ${formatAt(first.created_at, null, false)}.${(count || 1) > 1 ? `<br><br>${((count || 1) - 1).toLocaleString()} more since. Look how far we've come.` : ""}`
      : "The very first one hasn't happened yet."}</span>`, 9000);
  eggFound("rewind");
}

// 21. Bullseye: send something the moment the big countdown reads a round hour (like 1:00:00)
function showBullseye() {
  eggPop("bullseye", `
    <span class="be-target"><span></span></span>
    <span class="egg-pop-word">Bullseye</span>
    <span class="egg-pop-sub">Right on the hour. Not a second early, not a second late.</span>`, 5000);
  eggFound("bullseye");
}

// 22. Our minute: send something when the clock matches the anniversary date (saved in the secrets table)
async function checkOurMinute(h, m) {
  const sec = await loadSecrets();
  const [mo, day] = String(sec.anniversary || "").split("-").map(Number);   // "09-04"
  if (!mo || !day || m !== day || (h % 12 || 12) !== (mo % 12 || 12)) return;
  const label = `${mo}:${String(day).padStart(2, "0")}`;
  const date = new Date(Date.UTC(2000, mo - 1, day)).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
  setTimeout(() => {
    eggPop("ourminute", `
      <span class="om-clock">${label}</span>
      <span class="egg-pop-word">Our minute</span>
      <span class="egg-pop-sub">${date}. Twice a day, the clock remembers too.</span>`, 7000);
    eggFound("ourminute");
  }, 500);
}


// 18. Seen from space: pinch the map all the way out
function hookSpaceEgg() {
  if (!map || hookSpaceEgg.done) return;
  hookSpaceEgg.done = true;
  map.on("zoomend", () => {
    if (map.getZoom() > 2 || isFamily) return;
    if (showSpace.shown) return;
    showSpace.shown = true;
    setTimeout(() => { showSpace.shown = false; }, 10000);
    showSpace();
  });
}
function showSpace() {
  const stars = Array.from({ length: 50 }, (_, i) =>
    `<span class="owl-star" style="left:${(i * 37) % 100}%;top:${(i * 53) % 100}%;animation-delay:${(i % 9) * 0.3}s"></span>`).join("");
  const el = eggPop("space", `
    <span class="space-earth"></span>
    <span class="egg-pop-word">Seen from space</span>
    <span class="egg-pop-sub">Even from up here, I can find you.</span>`, 5500);
  el.insertAdjacentHTML("afterbegin", stars);
  eggFound("space");
}

// The list of eggs: tap the counter line to open it
const EGG_LIST = [
  { key: "note",  name: "Secret note",  how: "Tap the headline 7 times.",          does: "Opens a hidden note from Josh.",       hint: "The headline has more to say. Be persistent." },
  { key: "combo", name: "The combo",    how: "Tap Kiss, Hug, Punch fast, in order.", does: "COMBO!",                              hint: "Some things are better in the right order." },
  { key: "roll",  name: "Barrel roll",  how: "Tap the plane on the map 5 times.",  does: "The plane does a loop-the-loop.",      hint: "Pilots love to show off." },
  { key: "meter", name: "Love meter",   how: "Press and hold the Live chip.",      does: "Measures how much Josh is thinking about you.", hint: "Hold on to what's live." },
  { key: "night", name: "Night owl",    how: "Open the app between 2 and 4 AM.",   does: "Josh tells you to go to sleep.",       hint: "Some things only happen when you should be asleep." },
  { key: "ko",    name: "K.O.",         how: "Send 10 punches in one day.",        does: "Knocks Josh out cold.",                hint: "Float like a butterfly…" },
  { key: "storm", name: "Kiss storm",   how: "Send 10 kisses in one day.",         does: "A storm of hearts, and Josh hears about it.", hint: "Some days one kiss isn't enough." },
  { key: "early", name: "Early bird",   how: "Open the app between 4 and 6 AM.",   does: "Josh says good morning.",              hint: "Some things only happen before the sun comes up." },
  { key: "sync",  name: "Great minds",  how: "Send one within a minute of Josh.",  does: "You were thinking the same thing.",    hint: "Timing is everything." },
  { key: "home",  name: "Home state",   how: "Tap Pennsylvania on the map 5 times.", does: "Hearts rise from Josh's home.",      hint: "There's no place like home. The map knows where it is." },
  { key: "streak", name: "The streak",  how: "Send something 7 days in a row.",    does: "A whole week without missing a day.", hint: "Don't skip a day. Not even one." },
  { key: "photo", name: "Photo tap",    how: "Tap Josh's photo 10 times.",         does: "A photo Josh didn't want you to see.", hint: "Josh's face is very tappable." },
  { key: "scrapbook", name: "Scrapbook", how: "Save 5 of Josh's postcards.",       does: "Proof you keep every one.",            hint: "Some things are worth keeping. Five of them." },
  { key: "wish",  name: "Make a wish",  how: "Send something at 11:11.",           does: "A wish, and Josh's answer.",           hint: "Look at the clock. Then look again." },
  { key: "midnight", name: "The early shift", how: "Send a kiss right at midnight.", does: "The first kiss of the day.",          hint: "Clock in before anyone else." },
  { key: "moon",  name: "Full moon",    how: "Open the app at night when the moon is full.", does: "The same moon over both of you.", hint: "Look up. Only on certain nights." },
  { key: "rewind", name: "Rewind",      how: "At the very bottom, pull up hard 3 times.", does: "Your very first one, and how many since.", hint: "The end is only the beginning. Pull harder." },
  { key: "bullseye", name: "Bullseye",  how: "Send one when the countdown hits a round hour.", does: "Right on the hour.",          hint: "Perfectly round. Not a second off." },
  { key: "stamp", name: "Stamp collector", how: "Press and hold the stamp on a postcard.", does: "A note hidden under the stamp.", hint: "Every postcard has something stuck to it." },
  { key: "pi",    name: "Pi day",       how: "Send something at 3:14 on March 14.",   does: "Love that goes on forever.",         hint: "Some numbers never end. Neither does this. Once a year." },
  { key: "touchdown", name: "Touchdown", how: "Be watching when the countdown hits zero as Josh lands.", does: "You watched him land.", hint: "Watch until the very last second." },
  { key: "ourminute", name: "Our minute", how: "Send one when the clock matches our day.", does: "Twice a day, the clock remembers.", hint: "Some minutes mean more than others." },
  { key: "space", name: "Seen from space", how: "Pinch the map all the way out.",  does: "Even from space, he can find you.",    hint: "Step back. Way, way back." },
  // Retired: only listed (and counted) if she found it before it was removed
  { key: "shake", name: "Shake punch",  how: "Shook the phone to punch Josh.",     does: "Retired, but it still counts.",        hint: "", retired: true },
];

function birthdaySeen() {
  try { return !!localStorage.getItem("jt-birthday"); } catch { return false; }
}

function openEggList() {
  const josh = myName.toLowerCase() === "josh";
  const lock = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3"/></svg>`;
  const egg = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M12 3c3.6 0 6.5 5.4 6.5 10a6.5 6.5 0 0 1-13 0C5.5 8.4 8.4 3 12 3z"/></svg>`;
  const rows = EGG_LIST.filter((e) => !e.retired || eggsFound.has(e.key)).map((e) => {
    const found = eggsFound.has(e.key);
    const when = found && eggDates[e.key] ? ` · found ${formatDay(eggDates[e.key])}` : "";
    if (found) {
      return `<button type="button" class="egg-row${found ? " found" : ""}" data-egg="${e.key}">
        <span class="egg-icon">${found ? egg : lock}</span>
        <span class="egg-text"><strong>${e.name}</strong><span>${e.how} ${e.does}${when}</span></span>
      </button>`;
    }
    return `<div class="egg-row locked">
        <span class="egg-icon">${lock}</span>
        <span class="egg-text"><strong>???</strong><span>${e.hint}</span></span>
      </div>`;
  }).join("");
  openSheet(`
    <p class="sheet-kicker">${josh ? `${otherName()} has found ${eggsFound.size} of ${eggTotal()}` : `${eggsFound.size} of ${eggTotal()} found`}</p>
    <h2 class="sheet-title">Easter eggs</h2>
    <div class="egg-list">${rows}</div>
    ${josh
      ? `<button type="button" class="ghost small silly-pick">${joshProfile()?.silly_path ? "Change" : "Pick"} your silly photo</button>
         <p class="sheet-note">The silly photo shows when she taps your photo 10 times.</p>`
      : `<p class="sheet-note">Tap one you've found to see it again.</p>`}`);
}

// Replay a found egg from the list
document.getElementById("sheet-body").addEventListener("click", (e) => {
  if (e.target.closest(".silly-pick")) { sillyInput.click(); return; }
  const key = e.target.closest(".egg-row.found[data-egg]")?.dataset.egg;
  if (!key) return;
  closeSheet();
  if (key === "note") { for (let i = 0; i < 7; i++) document.getElementById("headline-title").click(); }
  else if (key === "combo") showCombo();
  else if (key === "meter") showLoveMeter();
  else if (key === "night") maybeNightOwl(true);
  else if (key === "ko") showKO();
  else if (key === "storm") showKissStorm();
  else if (key === "early") maybeEarlyBird(true);
  else if (key === "sync") showSync();
  else if (key === "home") paFromList();
  else if (key === "streak") showStreak();
  else if (key === "photo") showSillyPhoto();
  else if (key === "scrapbook") showScrapbook();
  else if (key === "wish") showWish();
  else if (key === "midnight") showMidnight();
  else if (key === "space") showSpace();
  else if (key === "stamp") showStampNote();
  else if (key === "pi") showPi();
  else if (key === "touchdown") eggPop("touchdown", `<span class="td-plane">${PLANE_SVG}</span><span class="egg-pop-word">Touchdown</span><span class="egg-pop-sub">You watched the clock all the way down to zero. I'm on the ground.</span>`, 6000);
  else if (key === "moon") maybeFullMoon(true);
  else if (key === "rewind") showRewind();
  else if (key === "bullseye") showBullseye();
  else if (key === "ourminute") { loadSecrets().then((sec) => { const [mo, d] = String(sec.anniversary || "").split("-").map(Number); if (mo) checkOurMinute(mo % 12 || 12, d); }); }
  else if (key === "shake") eggToast("This one's retired, but it still counts");
  else if (key === "roll") {
    const plane = document.querySelector(".map-plane");
    if (plane) { plane.classList.remove("roll"); void plane.offsetWidth; plane.classList.add("roll"); plane.scrollIntoView({ behavior: "smooth", block: "center" }); }
    else eggToast("Only while Josh is flying");
  }
});

const eggCounterEl = document.getElementById("egg-counter");
eggCounterEl.setAttribute("role", "button");
eggCounterEl.setAttribute("tabindex", "0");
eggCounterEl.addEventListener("click", openEggList);
eggCounterEl.addEventListener("keydown", (e) => { if (e.key === "Enter") openEggList(); });

// 6. Birthday mode: on her birthday (Eastern), once that day
async function maybeBirthday(force = false) {
  if (isFamily) return;
  if (!force && myName.toLowerCase() === "josh") return;
  const sec = { ...(await loadSecrets()) };
  if (force && !sec.birthday_message) sec.birthday_message = "No birthday message saved yet. Run easter-eggs.sql in Supabase.";
  const today = dayKeyET(Date.now());                       // "2026-03-14"
  if (!force && sec.birthday !== today.slice(5)) return;
  let shown = null;
  try { shown = localStorage.getItem("jt-birthday"); } catch { /* storage off */ }
  if (!force && shown === today) return;
  try { localStorage.setItem("jt-birthday", today); } catch { /* storage off */ }

  const cake = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="11" width="16" height="9" rx="2" fill="#ff6f91"/><path d="M4 14.5q2 1.6 4 0t4 0 4 0 4 0" fill="none" stroke="#fff" stroke-width="1.4"/><rect x="11.2" y="6" width="1.6" height="5" rx=".8" fill="#ffb547"/><path d="M12 2.5c1 1.2 1 2.2 0 3-1-.8-1-1.8 0-3z" fill="#ff4545"/></svg>`;
  const floaters = Array.from({ length: 24 }, (_, i) =>
    `<span class="m-float" style="left:${(i * 41) % 100}%;animation-delay:${(i % 8) * 0.4}s;animation-duration:${4 + (i % 5)}s;--s:${0.6 + (i % 4) * 0.25}">${cake}</span>`).join("");
  const el = document.createElement("div");
  el.className = "milestone birthday";
  el.innerHTML = `
    <div class="m-floaters" aria-hidden="true">${floaters}</div>
    <div class="m-inner">
      <div class="m-badge"><span class="m-icon">${cake}</span></div>
      <p class="m-kicker">Today is your day</p>
      <h1 class="m-count">Happy Birthday, ${escapeHtml(myName.toLowerCase() === "josh" ? "Arc" : myName)}</h1>
      <div class="m-card"><p class="m-note">${escapeHtml(sec.birthday_message || "Happy birthday!").replace(/\n/g, "<br>")}</p><p class="m-sign">Josh</p></div>
      <button type="button" class="m-close">Best day ever</button>
    </div>`;
  document.body.appendChild(el);
  if (navigator.vibrate) navigator.vibrate([60, 40, 60, 40, 160]);
  el.querySelector(".m-close").addEventListener("click", () => el.remove());
}

// ---------- WELCOME NOTE ----------
// Shows once when the user has "showWelcome": true in their account (set with SQL).
// The note text lives in the welcome_note table, so it never appears in the public code.

const welcome = document.getElementById("welcome");
const steps = [...welcome.querySelectorAll(".step")];
const dots = document.getElementById("welcome-dots");
const backBtn = document.getElementById("welcome-back");
const nextBtn = document.getElementById("welcome-next");
let stepIndex = 0;
let markSeenOnClose = false;

function showStep(i) {
  stepIndex = i;
  steps.forEach((s, n) => s.classList.toggle("hidden", n !== i));
  dots.innerHTML = steps.map((_, n) => `<span class="dot${n === i ? " on" : ""}"></span>`).join("");
  backBtn.classList.toggle("invisible", i === 0);
  nextBtn.textContent = i === steps.length - 1 ? "Let's go ♥" : "Next";
  if (i === 2) renderWelcomeAlerts();
  welcome.scrollTop = 0;
}

// Step 3: show whether alerts are on, with a button if they're not
function renderWelcomeAlerts() {
  const box = document.getElementById("welcome-alerts");
  const cardShowing = !alertsCard.classList.contains("hidden");
  const buttonShowing = !alertsButton.classList.contains("hidden");
  if (!cardShowing) {
    box.innerHTML = `<p class="alerts-on">✓ Alerts are on</p>`;
  } else if (buttonShowing) {
    box.innerHTML = `<button type="button" id="welcome-alerts-btn">Turn on alerts</button>`;
    document.getElementById("welcome-alerts-btn").addEventListener("click", () => {
      alertsButton.click();
      setTimeout(renderWelcomeAlerts, 1500);
    });
  } else {
    box.innerHTML = `<p class="welcome-small">${alertsText.textContent}</p>`;
  }
}

async function loadNote() {
  const { data } = await supabase.from("welcome_note").select("*").eq("id", 1).maybeSingle();
  if (data) {
    document.getElementById("welcome-title").textContent = data.title || "Happy anniversary";
    document.getElementById("welcome-message").textContent = data.message || "";
    document.getElementById("welcome-signoff").textContent = data.signoff || "";
  }
}

async function openWelcome(markSeen) {
  markSeenOnClose = markSeen;
  await loadNote();
  showStep(0);
  welcome.classList.remove("hidden");
  document.body.classList.add("no-scroll");
}

async function closeWelcome() {
  welcome.classList.add("hidden");
  document.body.classList.remove("no-scroll");
  if (markSeenOnClose) {
    await supabase.auth.updateUser({ data: { showWelcome: false } });
    markSeenOnClose = false;
  }
}

backBtn.addEventListener("click", () => stepIndex > 0 && showStep(stepIndex - 1));
nextBtn.addEventListener("click", () => {
  if (stepIndex < steps.length - 1) showStep(stepIndex + 1);
  else closeWelcome();
});
document.getElementById("open-welcome").addEventListener("click", () => openWelcome(false));

// Called after sign-in: open the note if this account is flagged for it
async function maybeShowWelcome() {
  const { data: { user } } = await supabase.auth.getUser(); // fresh from the server
  if (user?.user_metadata?.showWelcome && user?.app_metadata?.role !== "family") { openWelcome(true); return; }
  maybeShowIntro();
}

// ---------- WHAT'S NEW (Arc) / WELCOME (Mom) ----------
// Shows once per phone. Change APP_VERSION to show a new "What's new" after a future update.

const APP_VERSION = "4.1";
const INTRO_ICON = {
  heart: `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M12 20C7 16 4 13 4 9.5 4 7 6 5 8.3 5c1.6 0 3 1 3.7 2.4"/><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-dasharray="0.1 3.2" d="M12 7.4C12.7 6 14.1 5 15.7 5 18 5 20 7 20 9.5c0 3.5-3 6.5-8 10.5"/></svg>`,
  bed: ICON.bed, cal: ICON.calendar, clock: ICON.clock, pin: ICON.pin, home: ICON.home,
  plane: ICON.plane(45),
  bolt: `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M13 3L5 13h6l-1 8 8-10h-6l1-8z"/></svg>`,
  mail: `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M3 6h18v12H3z"/><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M14 10h4M14 13h3M6 9h5v5H6z"/></svg>`,
  back: `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M9 7L4 12l5 5M4 12h11a5 5 0 0 1 5 5v1"/></svg>`,
  list: `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/></svg>`,
  trophy: `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M7 4h10v4a5 5 0 0 1-10 0zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3M12 13v4M8 20h8M9 17h6"/></svg>`,
  egg: `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" d="M12 3c3.5 0 7 6 7 11a7 7 0 0 1-14 0c0-5 3.5-11 7-11z"/></svg>`,
  gift: `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M4 11h16v9H4zM3 7h18v4H3zM12 7v13M12 7c-1.5-3-5-3-5-1s3 1 5 1zm0 0c1.5-3 5-3 5-1s-3 1-5 1z"/></svg>`,
};

const introEl = document.createElement("div");
introEl.className = "welcome intro hidden";
introEl.setAttribute("role", "dialog");
introEl.setAttribute("aria-modal", "true");
document.body.appendChild(introEl);

function introItem(icon, title, text) {
  return `<li><span class="tour-icon">${icon}</span><div><strong>${title}</strong><span>${text}</span></div></li>`;
}

function showIntro(kind) {
  const installed = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const isAndroid = /Android/.test(navigator.userAgent);
  const body = kind === "mom" ? `
      <p class="kicker">Welcome</p>
      <h2>Hi Mom</h2>
      <p class="intro-lead">Now you can always see where I am and where I'm headed. It updates by itself from my calendar.</p>
      <ul class="tour">
        ${introItem(INTRO_ICON.pin, "The headline", "Where I am right now: home, on the road, at a hotel, or in the air.")}
        ${introItem(INTRO_ICON.clock, "The countdown", "When I take off or land, with any delays, in your time.")}
        ${introItem(INTRO_ICON.plane, "The map", "My plane moving across the country while I fly.")}
        ${introItem(INTRO_ICON.home, "Home in", "How long until I'm back home.")}
        ${introItem(INTRO_ICON.cal, "This week", "Where I'll be each day. Tap a day for the details.")}
      </ul>
      ${!installed && isAndroid ? `<p class="welcome-small">Tip: in Chrome, tap ⋮ (top right), then <strong>Install app</strong>. Then open JoshTracker from your home screen.</p>` : ""}
      <p class="welcome-small">Love, Josh</p>`
    : `
      <p class="kicker">JoshTracker ${APP_VERSION}</p>
      <h2>What's new</h2>
      <ul class="tour">
        ${introItem(INTRO_ICON.pin, "A cleaner app", "Four tabs at the bottom: Where, Us, Memories, and Settings.")}
        ${introItem(INTRO_ICON.clock, "Timeout", "Josh misbehaving? Put him in timeout from the Us tab. He can only send kisses and hugs until it's over.")}
        ${introItem(INTRO_ICON.heart, "Your arm color", "Pick the color of your arm for holding hands, in Settings.")}
        ${introItem(INTRO_ICON.list, "Settings", "Your photo, water bottle, alerts, and easter eggs, all in one place. Swipe down on any pop-up to close it.")}
      </ul>`;
  introEl.innerHTML = `
    <div class="welcome-inner">
      <section class="step">${body}</section>
      <button type="button" class="intro-done">${kind === "mom" ? "Got it" : "Love it"}</button>
    </div>`;
  introEl.classList.remove("hidden");
  introEl.querySelector(".intro-done").addEventListener("click", () => {
    introEl.classList.add("hidden");
    try { localStorage.setItem(`jt-intro-${kind}`, APP_VERSION); } catch { /* storage off */ }
  });
}

function maybeShowIntro() {
  const kind = isFamily ? "mom" : "whatsnew";
  if (location.hash === "#demo-whatsnew") return showIntro("whatsnew");   // previews
  if (location.hash === "#demo-momwelcome") return showIntro("mom");
  if (myName.toLowerCase() === "josh") return;                             // you know what's new
  let seen = null;
  try { seen = localStorage.getItem(`jt-intro-${kind}`); } catch { /* storage off */ }
  if (seen !== APP_VERSION) showIntro(kind);
}

// ---------- SIGN IN / SIGN OUT ----------

function startTimers() {
  stopTimers();
  timers.push(setInterval(render, 1000));        // update countdowns every second
  // Realtime brings changes at once; this slower refresh is only a safety net
  timers.push(setInterval(loadFlights, 5 * 60000));
  if (!isFamily) timers.push(setInterval(() => { loadVisit(); loadScores(); loadRecent(); loadWater(); }, 5 * 60000));
}
function stopTimers() {
  timers.forEach(clearInterval);
  timers = [];
}

async function showCorrectView() {
  const { data: { session } } = await supabase.auth.getSession();
  if (session) {
    loginView.classList.add("hidden");
    dashboardView.classList.remove("hidden");
    await loadMe();
    showSnapshot();            // last known data, on screen at once
    await loadFlights();       // then fresh data
    if (!isFamily) {
      loadVisit();
      loadScores(); loadRecent();
      loadPostcards();
      loadWater();
      loadHands();
      loadVoiceNotes();
      loadTimeout();
      checkMilestones();
      loadCoupons();
      loadEggs();
      if (location.hash === "#demo-birthday") maybeBirthday(true); else maybeBirthday();
      if (location.hash === "#demo-nightowl") maybeNightOwl(true); else maybeNightOwl();
      if (location.hash === "#demo-ko") showKO();
      if (location.hash === "#demo-storm") showKissStorm();
      if (location.hash === "#demo-early") maybeEarlyBird(true); else maybeEarlyBird();
      if (location.hash === "#demo-moon") maybeFullMoon(true); else maybeFullMoon();
      if (location.hash === "#demo-rewind") showRewind();
      if (location.hash === "#demo-bullseye") showBullseye();
      if (location.hash === "#demo-stamp") showStampNote();
      if (location.hash === "#demo-pi") showPi();
      if (location.hash === "#demo-sync") showSync();
      if (location.hash === "#demo-streak") showStreak();
      if (location.hash === "#demo-photo") showSillyPhoto();
    }
    switchTab(currentTab);
    tabFromHash();
    startTimers();
    startRealtime();
    previewMilestone();
    if (!isFamily) {
      await refreshAlertsCard();
      maybeShowWelcome();      // the welcome note, or else "What's new"
    } else {
      maybeShowIntro();        // Mom's one-time welcome
    }
    clearBadge();
  } else {
    stopTimers();
    stopRealtime();
    document.body.classList.remove("family");
    dashboardView.classList.add("hidden");
    loginView.classList.remove("hidden");
  }
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault(); // stop the page from reloading
  loginError.textContent = "";
  const { error } = await supabase.auth.signInWithPassword({
    email: document.getElementById("email").value,
    password: document.getElementById("password").value,
  });
  if (error) {
    loginError.textContent = error.message;
  } else {
    showCorrectView();
  }
});

logoutButton.addEventListener("click", async () => {
  await supabase.auth.signOut();
  showCorrectView();
});

// Refresh right away when she comes back to the app
document.addEventListener("visibilitychange", () => {
  if (document.hidden || !timers.length) return;
  clearBadge();
  if (document.body.classList.contains("sheet-open")) return;   // e.g. back from the photo picker: don't redraw behind the sheet
  maybeNightOwl();
  loadFlights();
  if (!isFamily) { loadScores(); loadRecent(); loadPostcards(); loadVisit(); checkMilestones(); loadWater(); loadHands(); loadVoiceNotes(); loadTimeout(); }
});
// The hands room: only while the app is on screen
document.addEventListener("visibilitychange", () => {
  if (!timers.length || isFamily) return;
  if (document.hidden) leaveHandsRoom(); else joinHandsRoom();
});

window.addEventListener("hashchange", () => { if (timers.length) loadFlights(); });

showCorrectView();
