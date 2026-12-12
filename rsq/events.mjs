import { ChannelType } from "discord.js";
import { activeOp, publishable } from "./logic.mjs";
export async function events(ctx, now) {
  const { guild, store, rows, send, env } = ctx;
  const parent = env.RSQ_VOICE_CATEGORY;
  if (env.RSQ_NEWS) {
    const since = store.get("newsSince") ?? now;
    store.set("newsSince", since);
    for (const n of await rows(
      "announcements",
      "id,title,body,audience,publish_date,expiry_date",
    )) {
      if (
        !publishable(n, now) ||
        Date.parse(n.publish_date) < since ||
        store.get("news:" + n.id)
      )
        continue;
      await send(
        env.RSQ_NEWS,
        "**" + n.title.replace(/^\[discord\]\s+/i, "") + "**\n" + n.body,
      );
      store.set("news:" + n.id, true);
    }
  }
  if (!parent) return;
  const ops = await rows(
    "operations",
    "id,name,status,scheduled_start,scheduled_end,clearance_level,is_joint",
  );
  const active = new Map(
    ops
      .filter((o) => activeOp(o, now, 30 * 60000))
      .map((o) => ["op:" + o.id, o.name]),
  );
  for (const e of (await guild.scheduledEvents.fetch()).values()) {
    if (
      [1, 2].includes(e.status) &&
      !e.channelId &&
      (e.status === 2 ||
        (e.scheduledStartTimestamp <= now + 1800000 &&
          e.scheduledEndTimestamp > now))
    )
      active.set("event:" + e.id, e.name);
  }
  const category = await guild.channels.fetch(parent);
  if (category?.type !== ChannelType.GuildCategory)
    throw Error("Bad voice category");
  for (const [k, title] of active) {
    const key = "voice:" + k,
      state = store.get(key) || { rooms: {} };
    state.closed = null;
    for (const room of ["Staging", "Command", "Alpha", "Bravo"]) {
      if (state.rooms[room]) continue;
      const c = await guild.channels.create({
        name: (room + " · " + title).slice(0, 96),
        type: ChannelType.GuildVoice,
        parent,
        reason: "RSQ " + k,
      });
      state.rooms[room] = c.id;
      store.set(key, state);
    }
    store.set(key, state);
  }
  for (const key of store.keys("voice:")) {
    if (active.has(key.slice(6))) continue;
    const state = store.get(key);
    if (!state.closed) {
      store.set(key, { ...state, closed: now });
      continue;
    }
    if (now - state.closed < 900000) continue;
    for (const [name, id] of Object.entries(state.rooms)) {
      const c = await guild.channels.fetch(id, { force: true }).catch((e) => {
        if (e.code !== 10003) throw e;
      });
      if (
        c &&
        (c.type !== ChannelType.GuildVoice ||
          c.parentId !== parent ||
          c.members.size)
      )
        continue;
      if (c) await c.delete("RSQ event ended");
      delete state.rooms[name];
      store.set(key, state);
    }
    if (!Object.keys(state.rooms).length) store.del(key);
  }
}
