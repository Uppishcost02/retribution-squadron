import { ButtonBuilder, ButtonStyle, ActionRowBuilder } from "discord.js";
import { transact, validateStock } from "./logic.mjs";
const option = (type, name, description, required = true) => ({
  name,
  type,
  description,
  required,
});
const number = (name, description) => ({
  ...option(4, name, description),
  min_value: 1,
  max_value: 2147483647,
});
const stock = number("stock", "Stock ID from /inventory search");
const command = (name, description, options = []) => ({
  name,
  description,
  options,
});
export const commands = [
  command(
    "inventory",
    "RSQ warehouse",
    [
      command("search", "Browse by item, quality or location", [
        option(3, "query", "Name, quality or location", false),
        { ...number("page", "Page number"), required: false },
      ]),
      command("catalog", "Find catalog IDs", [
        option(3, "query", "Item name or quality", false),
        { ...number("page", "Page number"), required: false },
      ]),
      command("locations", "List warehouse location IDs", [
        { ...number("page", "Page number"), required: false },
      ]),
      command("open", "Create a zero balance stock entry", [
        number("catalog", "Catalog ID"),
        number("location", "Location ID"),
      ]),
      command("history", "View recent transactions", [stock]),
      ...["add", "remove", "transfer", "request"].map((name) =>
        command(name, name + " stock in catalog units", [
          stock,
          number("quantity", "Whole catalog units"),
          ...(name === "transfer"
            ? [number("destination", "Destination stock ID")]
            : []),
        ]),
      ),
    ].map((c) => ({ ...c, type: 1 })),
  ),
  command("activity", "Check your activity status"),
  command("reactivate", "Ask command to restore membership"),
  command("leave", "Request leave", [
    number("days", "Length in days, up to 180"),
  ]),
  command("personnel", "Command staff only", [
    option(6, "member", "Discord member"),
    {
      ...option(3, "action", "Action"),
      choices: ["status", "restore", "approve-leave", "end-leave", "deny"].map(
        (name) => ({ name, value: name }),
      ),
    },
  ]),
];
const pending = new Map();
const label = (s) =>
  `#${s.id} ${s.catalog?.name} ${s.catalog?.qualityLabel || ""} · ${s.location?.name} · ${s.quantityOnHand} ${s.catalog?.unit} (${s.quantityReserved} reserved)`;
export async function warehouse(i, u, ctx) {
  const { db, store, live, audit } = ctx;
  const reply = (content, components = []) =>
    i.editReply({
      content: content.slice(0, 1950),
      components,
      allowedMentions: { parse: [] },
    });
  let op;
  if (i.isButton()) {
    const [prefix, id] = i.customId.split(":");
    op = pending.get(id);
    if (!op || op.user !== i.user.id || op.until < Date.now())
      return reply("Confirmation expired. Run the command again.");
    pending.delete(id);
    if (prefix !== "commit") return reply("Cancelled.");
  } else {
    op = {
      action: i.options.getSubcommand(),
      user: i.user.id,
      ref: i.id,
      until: Date.now() + 60000,
      catalog: i.options.getInteger("catalog"),
      location: i.options.getInteger("location"),
      id: i.options.getInteger("stock"),
      target: i.options.getInteger("destination"),
      amount: i.options.getInteger("quantity"),
    };
  }
  const a = op.action;
  const required = ["history", "search", "catalog", "locations"].includes(a)
    ? "view"
    : a === "request"
      ? "request"
      : "manage";
  if (
    !u.permissions?.includes("warehouse:" + required) ||
    !u.permissions.includes("warehouse:view") ||
    !(await db.isOptionalFeatureEnabled("warehouse"))
  )
    return reply("Warehouse disabled or missing website permission.");
  if (a === "history") {
    const rows = await db.listWarehouseMovements({ stockId: op.id, limit: 10 });
    return reply(
      rows.map((r) => `${r.createdAt} · ${r.reason} · ${r.delta}`).join("\n") ||
        "No movements.",
    );
  }
  const catalog = a === "catalog" || a === "open";
  const rows = [];
  for (let offset = 0; ; offset += 500) {
    if (a === "locations") {
      rows.push(...(await db.listQmLocations()));
      break;
    }
    const page = await (
      catalog ? db.listWarehouseCatalog : db.listWarehouseStock
    )({ offset, limit: 500 });
    rows.push(...page);
    if (page.length < 500) break;
    if (offset >= 9500)
      return reply("Warehouse too large for the bot. Use the website.");
  }
  if (a === "catalog" || a === "locations") {
    const q = i.options.getString("query")?.toLowerCase() || "",
      page = i.options.getInteger("page") || 1;
    const result = rows
      .filter((r) => !r.archivedAt)
      .map((r) =>
        ["#" + r.id, r.name, r.qualityLabel, r.unit]
          .filter(Boolean)
          .join(" · "),
      )
      .filter((t) => t.toLowerCase().includes(q));
    return reply(
      result.slice((page - 1) * 8, page * 8).join("\n") || "No matches.",
    );
  }
  if (a === "search") {
    const q = i.options.getString("query")?.toLowerCase() || "",
      page = i.options.getInteger("page") || 1;
    const result = rows.filter(
      (s) => !s.catalog?.archivedAt && label(s).toLowerCase().includes(q),
    );
    return reply(
      `${result.length} matches · page ${page}/${Math.max(1, Math.ceil(result.length / 8))}\n` +
        result
          .slice((page - 1) * 8, page * 8)
          .map(label)
          .join("\n"),
    );
  }
  let summary, stock, to;
  if (a === "open") {
    const product = rows.find((r) => r.id === op.catalog && !r.archivedAt);
    const location = (await db.listQmLocations()).find(
      (r) => r.id === op.location,
    );
    if (!product || !location)
      return reply("Unknown catalog item or location.");
    summary = [
      "Open empty stock",
      product.name,
      product.qualityLabel,
      product.unit,
      location.name,
    ]
      .filter(Boolean)
      .join(" · ");
  } else {
    stock = rows.find((s) => s.id === op.id);
    to = rows.find((s) => s.id === op.target);
    if (!validateStock(a, stock, op.amount, to))
      return reply(
        "Check stock IDs, available balance and matching catalog items.",
      );
    summary = `${a} ${op.amount} ${stock.catalog.unit}\n${label(stock)}${to ? "\nTo " + label(to) : ""}`;
  }
  if (!live) return reply("Preview only. No changes.\n" + summary);
  if (!i.isButton()) {
    for (const [id, v] of pending) if (v.until < Date.now()) pending.delete(id);
    pending.set(i.id, { ...op, summary });
    return reply(summary, [
      new ActionRowBuilder().addComponents(
        ...["commit", "cancel"].map((name, k) =>
          new ButtonBuilder()
            .setCustomId(name + ":" + i.id)
            .setLabel(k ? "Cancel" : "Confirm")
            .setStyle(k ? ButtonStyle.Secondary : ButtonStyle.Primary),
        ),
      ),
    ]);
  }
  if (summary !== op.summary || store.get("txn:" + op.ref))
    return reply("Changed or already submitted. Check history.");
  store.set("txn:" + op.ref, { status: "pending", actor: u.id, summary });
  const result =
    a === "open"
      ? await db.createWarehouseStock({
          catalogId: op.catalog,
          locationId: op.location,
          notes: "Discord " + op.ref,
        })
      : await transact(db, u, { ...op, stock, to });
  store.set("txn:" + op.ref, {
    status: "recorded",
    actor: u.id,
    summary,
    id: result?.id ?? result,
  });
  await reply(
    (a === "open" ? "Stock #" + result.id + " · " : "Recorded · ") +
      summary.split("\n")[0] +
      " · Reference " +
      op.ref,
  );
  await audit(`<@${i.user.id}> · ${summary} · ${op.ref}`);
}
