export const day = 86400000;
export function elapsed(prev, now) {
  return prev && now > prev && now - prev < 180000 ? now - prev : 0;
}
export function decision(m, policy) {
  if (m.inactive || m.leaveUntil > policy.now || policy.exempt) return "hold";
  const days = m.idle / day;
  if (days >= policy.limit) return policy.enforce ? "inactive" : "preview";
  return [3, 9, 16].find((n) => days >= policy.limit - n) || "hold";
}
export function touch(m, now, signal) {
  return { ...m, last: now, signal, idle: 0, warned: 0 };
}
export function activeOp(op, now, lead) {
  if (!op || Number(op.clearance_level) !== 0 || op.is_joint) return false;
  if (op.status === "Active") return true;
  return (
    op.status === "Scheduled" &&
    Date.parse(op.scheduled_start) <= now + lead &&
    now <
      (Date.parse(op.scheduled_end) ||
        Date.parse(op.scheduled_start) + 6 * 3600000)
  );
}
export function publishable(n, now) {
  return (
    /^\[discord\]\s+/i.test(n.title) &&
    n.audience.includes("Member") &&
    Date.parse(n.publish_date) <= now &&
    (!n.expiry_date || Date.parse(n.expiry_date) > now)
  );
}
export function changes(before, after, order) {
  if (!before) return [];
  const events = [];
  const i = order.indexOf(before.rank_id),
    j = order.indexOf(after.rank_id);
  if (j >= 0 && (i >= 0 || before.rank_id == null) && j > i)
    events.push("Promoted to " + after.rank.name);
  for (const cert of after.certs)
    if (!before.certs.some((c) => c.id === cert.id))
      events.push("Certified in " + cert.name);
  return events;
}
export function rolePlan(have, profile, options) {
  const desired = new Set(
    [
      options.active,
      options.ranks[profile.rank_id],
      ...profile.certs.map((c) => options.certs[c.id]),
    ].filter(Boolean),
  );
  const managed = new Set(
    [
      options.active,
      options.inactive,
      ...Object.values(options.ranks),
      ...Object.values(options.certs),
    ].filter(Boolean),
  );
  if (options.restricted) {
    desired.clear();
    desired.add(options.inactive);
    for (const id of options.strip) managed.add(id);
  }
  return {
    remove: [...managed].filter((id) => have.has(id) && !desired.has(id)),
    add: [...desired].filter((id) => !have.has(id)),
  };
}
export function validateStock(action, stock, amount, to) {
  if (
    !stock?.catalog ||
    stock.catalog.archivedAt ||
    !Number.isSafeInteger(amount) ||
    amount < 1 ||
    amount > 2147483647
  )
    return false;
  if (
    action === "transfer" &&
    (!to || stock.id === to.id || stock.catalogId !== to.catalogId)
  )
    return false;
  return (
    action === "add" || amount <= stock.quantityOnHand - stock.quantityReserved
  );
}
export async function transact(db, u, op) {
  const { action, stock, amount, to, ref } = op;
  if (!validateStock(action, stock, amount, to)) throw Error("Invalid stock");
  const note = "Discord " + ref;
  switch (action) {
    case "add":
      return db.adjustWarehouseStock(stock.id, amount, "restock", u.id, note);
    case "remove":
      return db.adjustWarehouseStock(stock.id, -amount, "adjust", u.id, note);
    case "transfer":
      return db.transferWarehouseStock(stock.id, to.id, amount, u.id, note);
    case "request":
      return db.createWithdrawalRequest(u.id, {
        stockId: stock.id,
        requestedQuantity: amount,
        reasonCategory: "other",
        reasonNotes: note,
      });
    default:
      throw Error("Invalid action");
  }
}
