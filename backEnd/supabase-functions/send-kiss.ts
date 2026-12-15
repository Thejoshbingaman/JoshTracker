import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3";

// Lets the website (a different address) call this function
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const admin = createClient(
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

const PER_MINUTE_LIMIT = 20;          // more than this in 60 seconds = refused
const MILESTONES = [50, 100, 150];    // Arc's 50th, 100th, and 150th of each button unlock a note (rows in the milestones table)

const MESSAGES: Record<string, (name: string) => { title: string; body: string }> = {
  kiss: (n) => ({ title: `${n} sent you a kiss ♥`, body: "Mwah." }),
  hug: (n) => ({ title: `${n} sent you a hug`, body: "A long one. Squeeze back?" }),
  punch: (n) => ({ title: `${n} punched you`, body: "Right in the arm. You probably deserved it." }),
};
const PLURAL: Record<string, string> = { kiss: "kisses", hug: "hugs", punch: "punches" };

// Family accounts (Mom) never get kisses, hugs, or punches
async function familyIds() {
  const { data } = await admin.auth.admin.listUsers();
  return new Set((data?.users || []).filter((u: any) => u.app_metadata?.role === "family").map((u: any) => u.id));
}

async function push(subs: any[], payload: any) {
  let sent = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(payload),
        PUSH_OPTIONS
      );
      sent++;
    } catch (err: any) {
      // 404 / 410 = that phone turned alerts off; forget it
      if (err.statusCode === 404 || err.statusCode === 410) {
        await admin.from("push_subscriptions").delete().eq("id", s.id);
      }
    }
  }
  return sent;
}

// Midnight today in New York, as a UTC time (handles daylight saving)
function easternMidnight() {
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" }); // "2026-10-14"
  const guess = Date.parse(`${day}T00:00:00Z`);
  const asUtc = Date.parse(new Date(guess).toLocaleString("en-US", { timeZone: "UTC" }));
  const asNY = Date.parse(new Date(guess).toLocaleString("en-US", { timeZone: "America/New_York" }));
  return new Date(guess + (asUtc - asNY)).toISOString();
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    // 1. Who is sending? (read from their login token)
    const token = (req.headers.get("Authorization") || "").replace("Bearer ", "");
    const { data: { user } } = await admin.auth.getUser(token);
    if (!user) {
      return Response.json({ ok: false, error: "Not signed in" }, { status: 401, headers: cors });
    }
    if (user.app_metadata?.role === "family") {
      return Response.json({ ok: false, error: "Not available" }, { status: 403, headers: cors });
    }
    const name = user.user_metadata?.name || "Someone special";
    const adminId = Deno.env.get("ADMIN_USER_ID");
    const isJosh = user.id === adminId;

    // Cashing in a milestone coupon: {"redeem": <milestone id>}
    let body: any = {};
    try { body = await req.json(); } catch { /* no body */ }
    if (body.redeem) {
      const { data: used } = await admin.from("milestones")
        .update({ redeemed_at: new Date().toISOString() })
        .eq("id", body.redeem).not("unlocked_at", "is", null).not("coupon", "is", null).is("redeemed_at", null)
        .select("coupon, coupon_details").maybeSingle();
      if (!used) return Response.json({ ok: false, error: "Coupon not available" }, { status: 400, headers: cors });
      const { data: joshSubs } = await admin.from("push_subscriptions").select("*").eq("user_id", adminId);
      await push(joshSubs || [], {
        title: `${name} is cashing in a coupon`,
        body: `${used.coupon}. ${used.coupon_details || ""}`.trim(),
        tag: `coupon-${body.redeem}`,
      });
      return Response.json({ ok: true, redeemed: used }, { headers: cors });
    }

    // A new postcard: {"postcard": 12}. Tell the other person (never family).
    if (body.postcard) {
      const { data: card } = await admin.from("postcards").select("id, sender_id, city, message")
        .eq("id", body.postcard).maybeSingle();
      if (!card || card.sender_id !== user.id) {
        return Response.json({ ok: false, error: "Not your postcard" }, { status: 400, headers: cors });
      }
      const family = await familyIds();
      const { data: all } = await admin.from("push_subscriptions").select("*");
      const subs = (all || []).filter((s: any) => s.user_id !== user.id && !family.has(s.user_id));
      const text = card.message.length > 120 ? card.message.slice(0, 117) + "…" : card.message;
      const sent = await push(subs, {
        title: card.city ? `Postcard from ${card.city}` : `A postcard from ${name}`,
        body: `${name}: ${text}`,
        tag: `postcard-${card.id}`,
      });
      return Response.json({ ok: true, sent }, { headers: cors });
    }

    // The other person's phones (never family)
    const partnerSubs = async () => {
      const family = await familyIds();
      const { data: all } = await admin.from("push_subscriptions").select("*");
      return (all || []).filter((s: any) => s.user_id !== user.id && !family.has(s.user_id));
    };

    // ---------- 4.1: timeout (Arc puts Josh in timeout) ----------
    const activeTimeout = async () => {
      const { data } = await admin.from("timeouts").select("*").is("ended_at", null)
        .gt("ends_at", new Date().toISOString()).order("started_at", { ascending: false }).limit(1);
      return data?.[0] || null;
    };
    const joshSubsNow = async () => (await admin.from("push_subscriptions").select("*").eq("user_id", adminId)).data || [];
    const fmtLen = (min: number) => min >= 1440 ? `${Math.round(min / 144) / 10} day${min >= 2880 ? "s" : ""}`
      : min >= 60 ? `${Math.round(min / 6) / 10} hour${min >= 120 ? "s" : ""}` : `${min} minute${min === 1 ? "" : "s"}`;

    // Start: {"timeout": {"minutes": 30, "reason": "..."}}  (Arc only)
    if (body.timeout) {
      if (isJosh) return Response.json({ ok: false, error: "Nice try" }, { status: 403, headers: cors });
      const minutes = Math.round(Number(body.timeout.minutes));
      if (!(minutes >= 1 && minutes <= 10080)) return Response.json({ ok: false, error: "Pick 1 minute to 7 days" }, { status: 400, headers: cors });
      const reason = String(body.timeout.reason || "").slice(0, 80).trim() || null;
      const now = new Date();
      await admin.from("timeouts").update({ ended_at: now.toISOString(), end_notified: true }).is("ended_at", null);   // replaces any old one
      const { error } = await admin.from("timeouts").insert({
        user_id: adminId, set_by: user.id, minutes, reason,
        started_at: now.toISOString(), ends_at: new Date(now.getTime() + minutes * 60000).toISOString(),
      });
      if (error) return Response.json({ ok: false, error: error.message }, { status: 400, headers: cors });
      await push(await joshSubsNow(), {
        title: `${name} put you in timeout`,
        body: `${fmtLen(minutes)}. ${reason ? `"${reason}"` : "Think about what you did."} Only kisses and hugs until then.`,
        tag: "timeout",
      });
      return Response.json({ ok: true }, { headers: cors });
    }
    // Let him out early: {"release": true}  /  add time: {"timeoutAdd": 15}  (Arc only)
    if (body.release || body.timeoutAdd) {
      if (isJosh) return Response.json({ ok: false, error: "Nice try" }, { status: 403, headers: cors });
      const t = await activeTimeout();
      if (!t) return Response.json({ ok: false, error: "He isn't in timeout" }, { status: 400, headers: cors });
      if (body.release) {
        await admin.from("timeouts").update({ ended_at: new Date().toISOString(), end_notified: true }).eq("id", t.id);
        await push(await joshSubsNow(), { title: "You're out of timeout", body: `${name} let you out early. Behave.`, tag: "timeout" });
      } else {
        const add = Math.min(1440, Math.max(1, Math.round(Number(body.timeoutAdd))));
        const ends = new Date(new Date(t.ends_at).getTime() + add * 60000).toISOString();
        await admin.from("timeouts").update({ ends_at: ends, minutes: t.minutes + add }).eq("id", t.id);
        await push(await joshSubsNow(), { title: `${name} added ${add} minutes to your timeout`, body: "Keep it up and she'll add more.", tag: "timeout" });
      }
      return Response.json({ ok: true }, { headers: cors });
    }
    // Beg for early release: {"beg": true}  (Josh only, once every 5 minutes)
    if (body.beg) {
      if (!isJosh) return Response.json({ ok: false, error: "Only Josh can beg" }, { status: 403, headers: cors });
      const t = await activeTimeout();
      if (!t) return Response.json({ ok: false, error: "You're not in timeout" }, { status: 400, headers: cors });
      if (t.last_beg_at && Date.now() - new Date(t.last_beg_at).getTime() < 5 * 60000) {
        return Response.json({ ok: false, error: "You just begged. Wait 5 minutes." }, { status: 429, headers: cors });
      }
      const begs = (t.beg_count || 0) + 1;
      await admin.from("timeouts").update({ beg_count: begs, last_beg_at: new Date().toISOString() }).eq("id", t.id);
      await push(await partnerSubs(), {
        title: `${name} is begging to get out of timeout`,
        body: begs === 1 ? "Let him out early, or let him wait." : `That's beg number ${begs}. Let him out, or let him wait.`,
        tag: `timeout-beg-${Date.now()}`,
      });
      return Response.json({ ok: true }, { headers: cors });
    }
    // While Josh is in timeout, only kisses and hugs work for him
    if (isJosh && (body.reach || body.grab || body.held || body.voice || body.type === "punch") && await activeTimeout()) {
      return Response.json({ ok: false, error: "You're in timeout. Only kisses and hugs." }, { status: 403, headers: cors });
    }

    // ---------- 4.0: hands, water, voice notes ----------

    // Reach for the other person's hand: {"reach": true}
    if (body.reach) {
      const { data: last } = await admin.from("hand_holds").select("created_at").eq("from_id", user.id)
        .order("created_at", { ascending: false }).limit(1);
      if (last?.[0] && Date.now() - new Date(last[0].created_at).getTime() < 60000) {
        return Response.json({ ok: false, error: "You just reached out. Give it a minute." }, { status: 429, headers: cors });
      }
      const { data: row, error } = await admin.from("hand_holds").insert({ from_id: user.id, from_name: name }).select("id").single();
      if (error) return Response.json({ ok: false, error: error.message }, { status: 400, headers: cors });
      const sent = await push(await partnerSubs(), {
        title: `${name} is reaching for your hand`, body: "Open JoshTracker to grab it.", tag: `hand-${row.id}`,
      });
      return Response.json({ ok: true, sent }, { headers: cors });
    }

    // Grab a hand that was reached out: {"grab": 12} ("quiet": no alert, when you were both holding live)
    if (body.grab) {
      const { data: row } = await admin.from("hand_holds")
        .update({ grabbed_at: new Date().toISOString(), grabbed_by: user.id })
        .eq("id", body.grab).neq("from_id", user.id).is("grabbed_at", null)
        .select("id, from_id").maybeSingle();
      if (!row) return Response.json({ ok: false, error: "That hand isn't there anymore" }, { status: 400, headers: cors });
      if (!body.quiet) {
        const { data: subs } = await admin.from("push_subscriptions").select("*").eq("user_id", row.from_id);
        await push(subs || [], { title: `${name} grabbed your hand`, body: "Holding hands ♥", tag: `hand-${row.id}` });
      }
      return Response.json({ ok: true }, { headers: cors });
    }

    // A live hold just ended: {"held": 95} (seconds)
    if (body.held) {
      const secs = Math.min(4 * 3600, Math.max(1, Math.round(Number(body.held) || 0)));
      const now = new Date().toISOString();
      await admin.from("hand_holds").insert({ from_id: user.id, from_name: name, grabbed_at: now, grabbed_by: user.id, live_seconds: secs });
      return Response.json({ ok: true }, { headers: cors });
    }

    // Water was logged: {"water": 24}. If that put you in the lead for today, tell the other person.
    if (body.water) {
      const start = easternMidnight();
      const { data: rows } = await admin.from("water_logs").select("user_id, oz").gte("created_at", start);
      const mine = (rows || []).filter((r: any) => r.user_id === user.id).reduce((t: number, r: any) => t + Number(r.oz), 0);
      const theirs = (rows || []).filter((r: any) => r.user_id !== user.id).reduce((t: number, r: any) => t + Number(r.oz), 0);
      const before = mine - Number(body.water || 0);
      let sent = 0;
      if (theirs > 0 && before <= theirs && mine > theirs) {
        sent = await push(await partnerSubs(), {
          title: `${name} just took the lead in water`,
          body: `${Math.round(mine)} oz to your ${Math.round(theirs)} oz today. Drink up.`,
          tag: `water-${Date.now()}`,
        });
      }
      return Response.json({ ok: true, sent }, { headers: cors });
    }

    // A voice note was sent: {"voice": 12}
    if (body.voice) {
      const { data: v } = await admin.from("voice_notes").select("id, sender_id, seconds").eq("id", body.voice).maybeSingle();
      if (!v || v.sender_id !== user.id) return Response.json({ ok: false, error: "Not your voice note" }, { status: 400, headers: cors });
      const len = `${Math.floor((v.seconds || 0) / 60)}:${String((v.seconds || 0) % 60).padStart(2, "0")}`;
      const sent = await push(await partnerSubs(), { title: `${name} sent you a voice note`, body: `${len}. Tap to listen.`, tag: `voice-${v.id}` });
      return Response.json({ ok: true, sent }, { headers: cors });
    }

    // A like or a comment on a postcard: {"postcardLike": 12} or {"postcardComment": 34}. Tell the other person.
    if (body.postcardLike || body.postcardComment) {
      let postcardId = body.postcardLike, text = "";
      if (body.postcardComment) {
        const { data: c } = await admin.from("postcard_comments").select("postcard_id, sender_id, body")
          .eq("id", body.postcardComment).maybeSingle();
        if (!c || c.sender_id !== user.id) return Response.json({ ok: false, error: "Not your comment" }, { status: 400, headers: cors });
        postcardId = c.postcard_id; text = c.body;
      } else {
        const { data: l } = await admin.from("postcard_likes").select("user_id")
          .eq("postcard_id", postcardId).eq("user_id", user.id).maybeSingle();
        if (!l) return Response.json({ ok: false, error: "No like" }, { status: 400, headers: cors });
      }
      const { data: card } = await admin.from("postcards").select("id, city").eq("id", postcardId).maybeSingle();
      if (!card) return Response.json({ ok: false, error: "No postcard" }, { status: 400, headers: cors });
      const family = await familyIds();
      const { data: all } = await admin.from("push_subscriptions").select("*");
      const subs = (all || []).filter((s: any) => s.user_id !== user.id && !family.has(s.user_id));
      const where = card.city ? `the ${card.city} postcard` : "your postcard";
      const sent = await push(subs, body.postcardComment
        ? { title: `${name} commented on ${where}`, body: text.length > 120 ? text.slice(0, 117) + "…" : text, tag: `pc-comment-${card.id}-${Date.now()}` }
        : { title: `${name} liked ${where}`, body: "Tap to see it.", tag: `pc-like-${card.id}` });
      return Response.json({ ok: true, sent }, { headers: cors });
    }

    // Found an easter egg: {"egg": "combo"}. Saved once; Josh gets an alert when Arc finds one.
    const EGGS: Record<string, string> = {
      note: "the secret note", combo: "the combo", roll: "the barrel roll",
      shake: "the shake punch", meter: "the love meter", night: "the night owl",
      ko: "the K.O.", storm: "the kiss storm",
      early: "the early bird", sync: "great minds", home: "home state",
      streak: "the 7-day streak", photo: "your silly photo",
      scrapbook: "the scrapbook", wish: "the 11:11 wish", midnight: "the early shift (a kiss at midnight)", moon: "the full moon", rewind: "rewind", bullseye: "the bullseye", ourminute: "our minute", stamp: "the note under the stamp", pi: "pi day", touchdown: "touchdown", space: "seen from space",
    };
    // These two alert Josh every time, not just the first time
    const EVERY_TIME: Record<string, { title: string; body: string }> = {
    };
    if (body.egg) {
      if (!EGGS[body.egg]) return Response.json({ ok: false, error: "Unknown egg" }, { status: 400, headers: cors });
      const { data: added } = await admin.from("easter_eggs")
        .upsert({ user_id: user.id, egg: body.egg }, { onConflict: "user_id,egg", ignoreDuplicates: true })
        .select("egg");
      const { count: found } = await admin.from("easter_eggs").select("egg", { count: "exact", head: true })
        .eq("user_id", user.id).in("egg", Object.keys(EGGS));
      const isNew = (added || []).length > 0;
      // 23 eggs, plus the retired shake punch if she found it before it was removed
      const { count: hasShake } = await admin.from("easter_eggs").select("egg", { count: "exact", head: true })
        .eq("user_id", user.id).eq("egg", "shake");
      const total = 23 + (hasShake ? 1 : 0);
      if (EVERY_TIME[body.egg] && !isJosh) {
        const { data: joshSubs } = await admin.from("push_subscriptions").select("*").eq("user_id", adminId);
        await push(joshSubs || [], { ...EVERY_TIME[body.egg], tag: `egg-${body.egg}-${Date.now()}` });
      }
      if (isNew && !isJosh) {
        const { data: joshSubs } = await admin.from("push_subscriptions").select("*").eq("user_id", adminId);
        await push(joshSubs || [], {
          title: `${name} found an easter egg`,
          body: `She found ${EGGS[body.egg]}. That's ${found} of ${total}.`,
          tag: `egg-${body.egg}`,
        });
      }
      return Response.json({ ok: true, isNew, found, total }, { headers: cors });
    }

    // 2. Ping limit: a stuck button or a bug can't flood a phone
    const minuteAgo = new Date(Date.now() - 60000).toISOString();
    const { count: recent } = await admin.from("pings").select("id", { count: "exact", head: true })
      .eq("sender_id", user.id).gte("created_at", minuteAgo);
    if ((recent || 0) >= PER_MINUTE_LIMIT) {
      return Response.json({ ok: false, error: "Slow down" }, { status: 429, headers: cors });
    }

    // 3. Which button (old app versions send nothing = kiss)
    const type = MESSAGES[body.type] ? body.type : "kiss";
    const msg = MESSAGES[type](name);

    // 4. Count it on the scoreboard
    await admin.from("pings").insert({ sender_id: user.id, sender_name: name, type });

    // 5. Send to the partner's phones only (never to the sender, never to family)
    const family = await familyIds();
    const { data: all } = await admin.from("push_subscriptions").select("*");
    let subs = (all || []).filter((s: any) => s.user_id !== user.id && !family.has(s.user_id));
    let testMode = false;
    if (subs.length === 0) {
      // While you're the only one with alerts on, send it to yourself so you can test
      subs = (all || []).filter((s: any) => s.user_id === user.id);
      testMode = true;
    }
    const sent = await push(subs, {
      title: msg.title,
      body: testMode ? `${msg.body} (test: only you have alerts on)` : msg.body,
      tag: `ping-${type}-${Date.now()}`, // unique, so several in a row all show
    });

    // 6. Milestones: Arc's 50th / 100th of this button unlocks Josh's note.
    //    "At or past" the count, so a note is never skipped if she was already past it.
    let milestone: any = null;
    if (!isJosh) {
      const { count: total } = await admin.from("pings").select("id", { count: "exact", head: true })
        .eq("sender_id", user.id).eq("type", type);
      const { data: unlocked } = await admin.from("milestones")
        .update({ unlocked_at: new Date().toISOString() })
        .eq("type", type).lte("count", total || 0).is("unlocked_at", null)
        .select("id, type, count, title, note, coupon, coupon_details");
      if (unlocked && unlocked.length) {
        unlocked.sort((a: any, b: any) => a.count - b.count);
        milestone = unlocked[0];          // the app shows this one, then any others in a row
        const joshSubs = (all || []).filter((s: any) => s.user_id === adminId);
        await push(joshSubs, {
          title: `${name} just hit ${unlocked[unlocked.length - 1].count} ${PLURAL[type]}`,
          body: "Your note just opened on her phone.",
          tag: `milestone-${type}`,
        });
      }
    }

    // 7. Daily easter eggs: Arc's 10th punch (K.O.) or 10th kiss (Kiss storm) of the day, Eastern time
    const DAILY: Record<string, { egg: string; title: string; body: string; found: string }> = {
      punch: { egg: "ko", title: `${name} knocked you out`, body: "10 punches in one day. Down for the count.", found: "the K.O." },
      kiss: { egg: "storm", title: `${name} is being very needy right now`, body: "10 kisses in one day. Kiss storm incoming.", found: "the kiss storm" },
    };
    let ko = false, storm = false;
    const daily = DAILY[type];
    if (!isJosh && daily) {
      const { count: today } = await admin.from("pings").select("id", { count: "exact", head: true })
        .eq("sender_id", user.id).eq("type", type).gte("created_at", easternMidnight());
      if (today === 10) {
        if (type === "punch") ko = true; else storm = true;
        const joshSubs = (all || []).filter((s: any) => s.user_id === adminId);
        await push(joshSubs, { title: daily.title, body: daily.body, tag: `${daily.egg}-${Date.now()}` });
        const { data: added } = await admin.from("easter_eggs")
          .upsert({ user_id: user.id, egg: daily.egg }, { onConflict: "user_id,egg", ignoreDuplicates: true }).select("egg");
        if ((added || []).length) {
          await push(joshSubs, { title: `${name} found an easter egg`, body: `She found ${daily.found}.`, tag: `egg-${daily.egg}` });
        }
      }
    }

    // 8. Great minds: Arc and Josh both sent within 1 minute (either order). The egg is always hers.
    let sync = false;
    const { data: other } = await admin.from("pings").select("sender_id")
      .neq("sender_id", user.id).gte("created_at", minuteAgo).limit(1);
    if (other && other.length) {
      const herId = isJosh ? other[0].sender_id : user.id;
      const { data: added } = await admin.from("easter_eggs")
        .upsert({ user_id: herId, egg: "sync" }, { onConflict: "user_id,egg", ignoreDuplicates: true }).select("egg");
      if ((added || []).length) {
        sync = true;
        const joshSubs = (all || []).filter((s: any) => s.user_id === adminId);
        const herSubs = (all || []).filter((s: any) => s.user_id === herId);
        if (isJosh) {
          await push(herSubs, { title: "Great minds", body: "You and Josh sent at the same time. You found an easter egg.", tag: "egg-sync" });
        } else {
          await push(joshSubs, { title: `${name} found an easter egg`, body: "Great minds: you both sent within a minute.", tag: "egg-sync" });
        }
      }
    }

    // 9. The streak: Arc sent something on each of the last 7 days (Eastern), today included
    let streak = false;
    if (!isJosh) {
      const { count: has } = await admin.from("easter_eggs").select("egg", { count: "exact", head: true })
        .eq("user_id", user.id).eq("egg", "streak");
      if (!has) {
        const since = new Date(Date.now() - 8 * 86400000).toISOString();
        const { data: mine } = await admin.from("pings").select("created_at").eq("sender_id", user.id).gte("created_at", since);
        const etDay = (t: string | number) => new Date(t).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
        const days = new Set((mine || []).map((r: any) => etDay(r.created_at)));
        const today = Date.parse(`${etDay(Date.now())}T12:00:00Z`);   // step back by calendar day (safe across DST)
        let all7 = true;
        for (let i = 0; i < 7; i++) {
          if (!days.has(new Date(today - i * 86400000).toISOString().slice(0, 10))) { all7 = false; break; }
        }
        if (all7) {
          const { data: added } = await admin.from("easter_eggs")
            .upsert({ user_id: user.id, egg: "streak" }, { onConflict: "user_id,egg", ignoreDuplicates: true }).select("egg");
          if ((added || []).length) {
            streak = true;
            const joshSubs = (all || []).filter((s: any) => s.user_id === adminId);
            await push(joshSubs, { title: `${name} found an easter egg`, body: "7 days in a row. She hasn't missed a day.", tag: "egg-streak" });
          }
        }
      }
    }

    return Response.json({ ok: true, sent, testMode, milestone, ko, storm, sync, streak }, { headers: cors });
  } catch (err) {
    return Response.json({ ok: false, error: String(err) }, { status: 500, headers: cors });
  }
});
