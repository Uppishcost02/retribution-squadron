import {
  Client,
  GatewayIntentBits as G,
  PermissionsBitField as P,
  MessageFlags,
  Partials,
} from "discord.js";
import { getSystemRolesUncached } from "../dist-server/lib/db/common.js";
import * as db from "../dist-server/lib/db.js";
import { commands, warehouse } from "./commands.mjs";
import { day, touch, elapsed, decision, rolePlan, changes } from "./logic.mjs";
import { events } from "./events.mjs";
const list = (s) =>
  (s || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
const report = (e) =>
  console.error(
    "RSQ",
    e.name,
    e.code ||
      (/^(Invalid configuration|Invalid roles|Unsafe role mapping|System roles unavailable|Bad voice category|Bad channel)$/.test(
        e.message,
      )
        ? e.message
        : "failure"),
    e.stack
      ?.split("\n")
      .find((s) => s.includes("/rsq/"))
      ?.trim(),
  );
const env = process.env;
const live = env.RSQ_LIVE === "true",
  enforce = live && env.RSQ_ENFORCE === "true";
const limit = Number(env.RSQ_DAYS || 30);
const options = {
  active: env.RSQ_ACTIVE_ROLE,
  inactive: env.RSQ_INACTIVE_ROLE,
  strip: list(env.RSQ_STRIP),
  ranks: JSON.parse(env.RSQ_RANKS || "{}"),
  certs: JSON.parse(env.RSQ_CERTS || "{}"),
};
const order = list(env.RSQ_RANK_ORDER).map(Number);
const exempt = list(env.RSQ_EXEMPT);
async function rows(table, fields) {
  const all = [];
  for (let i = 0; ; i += 500) {
    const { data, error } = await db.supabase
      .from(table)
      .select(fields)
      .order("id")
      .range(i, i + 499);
    if (error) throw error;
    all.push(...data);
    if (data.length < 500) return all;
  }
}
const noPing = { parse: [] };
export async function start(store) {
  if (
    !env.RSQ_TOKEN ||
    !env.RSQ_GUILD ||
    !env.RSQ_ACTIVE_ROLE ||
    !env.RSQ_STAFF_ROLE ||
    !Number.isInteger(limit) ||
    limit < 17 ||
    (env.RSQ_ENFORCE === "true" && (!live || !options.inactive)) ||
    (live && !env.RSQ_LOG)
  )
    throw new Error("Invalid configuration");
  const client = new Client({
    intents: [
      G.Guilds,
      G.GuildMembers,
      G.GuildPresences,
      G.GuildVoiceStates,
      G.GuildMessages,
      G.GuildMessageTyping,
      G.GuildScheduledEvents,
    ],
    partials: [Partials.User, Partials.GuildMember],
    allowedMentions: noPing,
  });
  let guild,
    previous = 0,
    running = false;
  const links = new Map();
  async function send(id, content) {
    if (!live || !id) return;
    const c = await guild.channels.fetch(id);
    if (!c?.isTextBased()) throw Error("Bad channel");
    await c.send({ content: content.slice(0, 1950), allowedMentions: noPing });
  }
  const audit = async (text) => send(env.RSQ_LOG, text).catch(report);
  const ctx = { db, env, store, live, send, audit, rows };
  function mark(user, signal) {
    const key = links.get(user);
    if (!key) return;
    const m = store.get(key);
    if (m && Date.now() - (m.last || 0) > 30000)
      store.set(key, touch(m, Date.now(), signal));
  }
  client.on("messageCreate", (m) => {
    if (m.guildId === env.RSQ_GUILD && !m.author.bot && !m.webhookId)
      mark(m.author.id, "message");
  });
  client.on("typingStart", (t) => {
    if (t.guild?.id === env.RSQ_GUILD && !t.user.bot) mark(t.user.id, "typing");
  });
  client.on("shardDisconnect", () => {
    previous = 0;
  });
  client.on("error", report);
  const staff = (m) =>
    m.id === guild.ownerId || m.roles.cache.has(env.RSQ_STAFF_ROLE);
  const protectedMember = (m) =>
    staff(m) ||
    m.permissions.has(P.Flags.Administrator) ||
    exempt.includes(m.id);
  async function sync(member, p, key, dt, now) {
    let m = store.get(key) || { idle: 0, joined: now };
    const initial = m.profile;
    // A returning session must not count a long gap in observation.
    if (m.observed && now - m.observed > 180000) dt = 0;
    m.observed = now;
    if (m.discord && m.discord !== member.id) return;
    m.discord = member.id;
    const immune = protectedMember(member) || p.role_id === ctx.admin;
    const canObserve =
      member.roles.cache.has(options.active) || m.inactive || m.restore;
    if (!canObserve) return;
    links.set(member.id, key);
    const voice = member.voice.channelId;
    if (voice && voice !== guild.afkChannelId) m = touch(m, now, "voice");
    if (
      member.presence?.activities.some(
        (a) => a.type === 0 && /^star citizen$/i.test(a.name),
      )
    )
      m = touch(m, now, "Star Citizen");
    if (m.leaveUntil > now || immune) m.idle = 0;
    else if (!m.inactive) m.idle += dt;
    const result = decision(m, { now, limit, exempt: immune, enforce });
    if (result === "preview" && !m.previewed) {
      console.info("RSQ inactivity candidate", p.id);
      m.previewed = true;
    }
    const warn = typeof result === "number" && result !== m.warned;
    if (warn && live) m.warned = result;
    const isNew = result === "inactive";
    if (isNew) m.inactive = true;
    m.profile = { rank_id: p.rank_id, certs: p.certs };
    store.set(key, m);
    if (!live) return;
    if (warn || isNew) {
      await member
        .send(
          isNew
            ? "RSQ membership is inactive. Use /reactivate to request review."
            : `RSQ inactivity reminder. About ${result} days remain. Participate in Discord or use /leave.`,
        )
        .catch(() => audit("DM unavailable for " + member.id));
      await audit(
        `<@${member.id}> · ${isNew ? "Inactive" : result + " days until inactivity"}`,
      );
    }
    if (!m.inactive && initial)
      for (const title of changes(initial, p, order))
        await send(
          env.RSQ_AWARDS,
          `🎖️ Congratulations <@${member.id}>! **${title}**`,
        ).catch(report);
    if (immune || (!enforce && m.inactive)) return;
    const plan = rolePlan(member.roles.cache, p, {
      ...options,
      restricted: m.inactive,
    });
    if (member.roles.cache.has(options.inactive) && !m.inactive && !m.restore)
      return;
    if (!plan.add.length && !plan.remove.length && !m.restore) return;
    if (
      !member.manageable ||
      (!m.inactive &&
        (await db.findActiveBan({ userId: p.id, discordId: member.id })))
    )
      return;
    if (store.get(key).inactive !== m.inactive) return;
    for (const id of plan.remove)
      await member.roles.remove(id, "RSQ role reconciliation");
    for (const id of plan.add)
      await member.roles.add(id, "RSQ role reconciliation");
    if (m.restore) store.set(key, { ...store.get(key), restore: false });
    await audit(
      `<@${member.id}> · removed ${plan.remove.join(", ") || "none"} · added ${plan.add.join(", ") || "none"}`,
    );
  }
  async function tick() {
    if (running || !client.isReady() || !guild.available) return;
    running = true;
    try {
      const now = Date.now();
      const users = await rows(
        "users",
        "id,discord_id,deleted_at,role_id,rank_id,rank:ranks(id,name),awards:user_certifications!user_id(cert:certifications(id,name))",
      );
      const sys = await getSystemRolesUncached();
      if (!sys.admin || !sys.client) throw Error("System roles unavailable");
      ctx.admin = sys.admin.id;
      ctx.client = sys.client.id;
      const dt = elapsed(previous, now);
      previous = now;
      const current = new Set();
      for (const p of users) {
        const member = guild.members.cache.get(p.discord_id);
        if (
          !member ||
          member.user.bot ||
          p.deleted_at ||
          p.role_id === sys.client.id
        )
          continue;
        p.certs = p.awards.map((x) => x.cert).filter(Boolean);
        current.add(member.id);
        await sync(member, p, "member:" + p.id, dt, now).catch(report);
      }
      for (const id of links.keys()) if (!current.has(id)) links.delete(id);
      if (live) await events(ctx, now);
    } catch (e) {
      previous = 0;
      report(e);
    } finally {
      running = false;
    }
  }
  client.on("interactionCreate", async (i) => {
    if (
      !guild ||
      i.guildId !== guild.id ||
      (!i.isChatInputCommand() && !i.isButton())
    )
      return;
    try {
      if (i.isButton()) await i.deferUpdate();
      else await i.deferReply({ flags: MessageFlags.Ephemeral });
      const reply = (content) =>
        i.editReply({ content, components: [], allowedMentions: noPing });
      const key = links.get(i.user.id);
      if (!key)
        return await reply(
          "Link your website account and ask staff to verify your active role.",
        );
      const u = await db.getUserById(Number(key.slice(7)));
      if (
        !u ||
        u.roleId === ctx.client ||
        u.discordId !== i.user.id ||
        (await db.findActiveBan({ userId: u.id, discordId: i.user.id }))
      )
        return await reply("Account unavailable.");
      const m = store.get(key);
      if (
        !i.member.roles.cache.has(options.active) &&
        !m.inactive &&
        !m.restore
      )
        return await reply("Active role required.");
      const name = i.commandName;
      const status = (s) =>
        `${s.inactive ? "Inactive" : "Active"} · ${Math.floor(s.idle / day)} observed days idle · Last signal: ${s.last ? new Date(s.last).toISOString() + " " + s.signal : "none"} · Leave: ${s.leaveUntil > Date.now() ? new Date(s.leaveUntil).toISOString() : "none"} · Request: ${s.request || "none"}`;
      if (name === "activity") return await reply(status(m));
      if (name === "reactivate" || name === "leave") {
        if (!live) return await reply("Preview only.");
        if (name === "reactivate" && !m.inactive)
          return await reply("Already active.");
        if (name === "leave" && m.inactive)
          return await reply("Use /reactivate first.");
        if (m.request) return await reply("A request is pending.");
        m.request =
          name === "leave"
            ? Math.min(i.options.getInteger("days"), 180)
            : "reactivate";
        store.set(key, m);
        await audit(
          `<@${i.user.id}> requests ${name === "leave" ? m.request + " days leave" : "reactivation"} · use /personnel`,
        );
        return await reply("Request saved for command review.");
      }
      if (m.inactive) return await reply("Use /reactivate to request access.");
      if (name === "personnel") {
        if (!staff(i.member)) return await reply("Command staff only.");
        const id = i.options.getUser("member").id,
          action = i.options.getString("action"),
          target = links.get(id);
        if (!target) return await reply("Member not tracked.");
        const s = store.get(target);
        if (action === "status") return await reply(status(s));
        if (!live || id === i.user.id)
          return await reply("Preview or self-approval blocked.");
        if (action === "restore" && s.inactive) {
          s.inactive = false;
          s.restore = true;
          s.idle = 0;
          s.warned = 0;
        } else if (
          action === "approve-leave" &&
          typeof s.request === "number" &&
          !s.inactive
        ) {
          s.leaveUntil = Date.now() + day * s.request;
          s.idle = 0;
          s.warned = 0;
        } else if (action === "end-leave") s.leaveUntil = 0;
        else if (action !== "deny")
          return await reply("No matching request or status.");
        s.request = null;
        store.set(target, s);
        await audit(`<@${i.user.id}> · ${action} · <@${id}>`);
        return await reply("Recorded. Roles reconcile on the next cycle.");
      }
      mark(i.user.id, "command");
      await warehouse(i, u, ctx);
    } catch (e) {
      report(e);
      await i
        .editReply({
          content:
            "Unable to verify completion. Check history before retrying.",
          components: [],
        })
        .catch(report);
    }
  });
  client.once("clientReady", async () => {
    try {
      guild = await client.guilds.fetch(env.RSQ_GUILD);
      ctx.guild = guild;
      await guild.roles.fetch();
      const ids = [
        options.active,
        options.inactive,
        ...Object.values(options.ranks),
        ...Object.values(options.certs),
        ...options.strip,
      ].filter(Boolean);
      if (
        !guild.roles.cache.has(env.RSQ_STAFF_ROLE) ||
        env.RSQ_STAFF_ROLE === guild.id ||
        new Set(ids).size !== ids.length
      )
        throw Error("Invalid roles");
      for (const id of ids) {
        const r = guild.roles.cache.get(id);
        if (
          !r ||
          id === guild.id ||
          id === env.RSQ_STAFF_ROLE ||
          !r.editable ||
          r.permissions.any([
            P.Flags.Administrator,
            P.Flags.ManageRoles,
            P.Flags.ManageGuild,
          ])
        )
          throw Error("Unsafe role mapping");
      }
      await guild.members.fetch({ withPresences: true });
      if (live)
        await send(
          env.RSQ_LOG,
          "RSQ Command online. Inactivity enforcement " +
            (enforce ? "enabled" : "disabled") +
            ".",
        );
      for (const command of commands) await guild.commands.create(command);
      await tick();
      setInterval(tick, 60000);
      console.info("RSQ ready", { live, enforce });
    } catch (e) {
      report(e);
      await client.destroy();
    }
  });
  await client.login(env.RSQ_TOKEN);
}
