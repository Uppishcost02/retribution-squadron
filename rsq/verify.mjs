import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  day,
  decision,
  touch,
  rolePlan,
  changes,
  validateStock,
  elapsed,
  publishable,
  activeOp,
  transact,
} from "./logic.mjs";
import { warehouse } from "./commands.mjs";
import { events } from "./events.mjs";
import { ChannelType } from "discord.js";
const now = Date.now(),
  policy = { now, limit: 30, enforce: true };
test("warning schedule and opt-in enforcement", () => {
  assert.deepEqual(
    [0, 14, 21, 27, 30].map((n) => decision({ idle: n * day }, policy)),
    ["hold", 16, 9, 3, "inactive"],
  );
  assert.equal(
    decision({ idle: 31 * day }, { ...policy, enforce: false }),
    "preview",
  );
});
test("leave, exemptions and offline time", () => {
  assert.equal(
    decision({ idle: 32 * day, leaveUntil: now + day }, policy),
    "hold",
  );
  assert.equal(
    decision({ idle: 32 * day }, { ...policy, exempt: true }),
    "hold",
  );
  assert.equal(elapsed(now - day, now), 0);
  assert.equal(elapsed(now - 60000, now), 60000);
  assert.equal(touch({ inactive: true }, now, "typing").inactive, true);
});
test("managed roles only, no automatic leadership restoration", () => {
  const opts = {
    active: "a",
    inactive: "i",
    ranks: { 1: "r" },
    certs: { 2: "c" },
    strip: ["leader"],
  };
  const profile = { rank_id: 1, certs: [{ id: 2 }] };
  const plan = rolePlan(
    new Set(["a", "r", "c", "leader", "unrelated"]),
    profile,
    { ...opts, restricted: true },
  );
  assert.deepEqual(plan, { add: ["i"], remove: ["a", "r", "c", "leader"] });
  assert.deepEqual(rolePlan(new Set(["i"]), profile, opts), {
    add: ["a", "r", "c"],
    remove: ["i"],
  });
});
test("no historical awards on startup or promotion for demotions", () => {
  const a = { rank_id: 1, certs: [] },
    b = {
      rank_id: 2,
      rank: { name: "Captain" },
      certs: [{ id: 1, name: "Pilot" }],
    };
  assert.deepEqual(changes(null, b, [1, 2]), []);
  assert.deepEqual(changes(a, b, [1, 2]), [
    "Promoted to Captain",
    "Certified in Pilot",
  ]);
  assert.deepEqual(changes(b, a, [1, 2]), []);
});
test("audience and time gates", () => {
  const n = {
    title: "[Discord] Test",
    audience: ["Member"],
    publish_date: new Date(now - 500).toISOString(),
  };
  assert.ok(publishable(n, now));
  assert.ok(!publishable({ ...n, audience: ["Admin"] }, now));
  assert.ok(!publishable({ ...n, title: "Internal" }, now));
  assert.ok(!publishable({ ...n, expiry_date: n.publish_date }, now));
  assert.ok(!activeOp({ status: "Active", clearance_level: 1 }, now, 0));
});
test("event rooms persist, then wait for occupants", async () => {
  const store = new Map(),
    rooms = new Map();
  store.keys = () => [...Map.prototype.keys.call(store)];
  store.del = (k) => store.delete(k);
  let ops = [
    {
      id: "1",
      status: "Scheduled",
      scheduled_start: new Date(now + 1000).toISOString(),
      name: "Test",
      clearance_level: 0,
    },
  ];
  const guild = {
    scheduledEvents: { fetch: async () => new Map() },
    channels: {
      fetch: async (id) =>
        id === "parent" ? { type: ChannelType.GuildCategory } : rooms.get(id),
      create: async (opts) => {
        const id = String(rooms.size + 1),
          room = {
            id,
            type: opts.type,
            parentId: opts.parent,
            members: new Set(),
            delete: async () => rooms.delete(id),
          };
        rooms.set(id, room);
        return room;
      },
    },
  };
  const ctx = {
    guild,
    store,
    env: { RSQ_VOICE_CATEGORY: "parent" },
    rows: async () => ops,
  };
  await events(ctx, now);
  await events(ctx, now + 100);
  assert.equal(rooms.size, 4);
  rooms.get("1").members.add("someone");
  ops = [];
  await events(ctx, now + 200);
  assert.equal(rooms.size, 4);
  await events(ctx, now + 901000);
  assert.equal(rooms.size, 1);
  rooms.get("1").members.clear();
  await events(ctx, now + 960000);
  assert.equal(rooms.size, 0);
});
const stock = {
  id: 5,
  catalogId: 8,
  catalog: { name: "Ore", unit: "mSCU" },
  quantityOnHand: 4,
  quantityReserved: 2,
};
test("quantity, transfer and reservation guards", () => {
  assert.ok(!validateStock("remove", stock, 3));
  assert.ok(!validateStock("add", stock, 0.1));
  assert.ok(!validateStock("transfer", stock, 1, { id: 7, catalogId: 9 }));
  assert.ok(validateStock("transfer", stock, 1, { id: 7, catalogId: 8 }));
});
test("warehouse permission, preview, confirmation, replay and actor attribution", async () => {
  const calls = [],
    responses = [],
    store = new Map();
  const db = {
    isOptionalFeatureEnabled: async () => true,
    listWarehouseStock: async () => [stock],
    adjustWarehouseStock: async (...args) => calls.push(args),
  };
  const ctx = { db, store, live: false, audit: async () => {} };
  const user = { id: 99, permissions: ["warehouse:view"] };
  const i = {
    id: "abc",
    user: { id: "42" },
    isButton: () => false,
    options: {
      getSubcommand: () => "add",
      getInteger: (n) => ({ stock: 5, quantity: 2 })[n],
    },
    editReply: (r) => responses.push(r),
  };
  await warehouse(i, user, ctx);
  assert.match(responses.at(-1).content, /permission/);
  user.permissions.push("warehouse:manage");
  await warehouse(i, user, ctx);
  assert.match(responses.at(-1).content, /Preview/);
  ctx.live = true;
  await warehouse(i, user, ctx);
  assert.equal(calls.length, 0);
  const b = { ...i, isButton: () => true, customId: "commit:abc" };
  await warehouse({ ...b, user: { id: "other" } }, user, ctx);
  assert.equal(calls.length, 0);
  await warehouse(b, user, ctx);
  await warehouse(b, user, ctx);
  assert.deepEqual(calls, [[5, 2, "restock", 99, "Discord abc"]]);
  await transact(db, user, { action: "remove", amount: 1, stock, ref: "X" });
  assert.equal(calls[1][1], -1);
});
test("persistent restriction survives restart, respects rollback flag", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rsq-"));
  process.env.RSQ_ENABLED = "true";
  process.env.RSQ_LIVE = "true";
  process.env.RSQ_ENFORCE = "true";
  process.env.RSQ_DIR = dir;
  const { rsqStore, restricted, openStore } = await import(
    "../dist-server/lib/rsq.js"
  );
  rsqStore.set("member:1", { inactive: true });
  assert.ok(restricted(1));
  assert.ok(!restricted(2));
  process.env.RSQ_ENFORCE = "false";
  assert.ok(!restricted(1));
  rsqStore.close();
  const reopened = openStore(dir);
  assert.ok(reopened.get("member:1").inactive);
  reopened.close();
  rmSync(dir, { recursive: true });
});

test("open a stock slot with confirmation and permission", async () => {
  const calls = [],
    responses = [];
  const db = {
    isOptionalFeatureEnabled: async () => true,
    listWarehouseCatalog: async () => [{ id: 3, name: "Ore" }],
    listQmLocations: async () => [{ id: 4, name: "Orison" }],
    createWarehouseStock: async (o) => {
      calls.push(o);
      return { id: 21 };
    },
  };
  const ctx = { db, store: new Map(), live: true, audit: async () => {} };
  const i = {
    id: "def",
    user: { id: "42" },
    isButton: () => false,
    options: {
      getSubcommand: () => "open",
      getInteger: (n) => ({ catalog: 3, location: 4 })[n],
    },
    editReply: (r) => responses.push(r),
  };
  const user = { id: 8, permissions: ["warehouse:view", "warehouse:manage"] };
  await warehouse(i, user, ctx);
  assert.equal(calls.length, 0);
  await warehouse(
    { ...i, isButton: () => true, customId: "commit:def" },
    user,
    ctx,
  );
  assert.equal(calls[0].locationId, 4);
  assert.match(responses.at(-1).content, /Stock #21/);
});
test("loads the compiled MyRSI data adapter and Discord entry point offline", async () => {
  process.env.SUPABASE_URL = "https://offline.invalid";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "offline";
  const db = await import("../dist-server/lib/db.js");
  const { start } = await import("./bot.mjs");
  assert.equal(typeof start, "function");
  for (const name of [
    "getUserById",
    "findActiveBan",
    "listWarehouseCatalog",
    "listWarehouseStock",
    "listQmLocations",
    "createWarehouseStock",
    "adjustWarehouseStock",
    "transferWarehouseStock",
    "createWithdrawalRequest",
    "isOptionalFeatureEnabled",
    "listWarehouseMovements",
  ])
    assert.equal(typeof db[name], "function", name);
});
