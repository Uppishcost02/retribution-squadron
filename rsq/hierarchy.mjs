// Keep server IDs in Railway, never in the public repository.
const roleIds = (process.env.RSQ_ROLE_IDS || "")
  .split(",")
  .map((s) => s.trim());
export const [director, admin, botRole, reservist, allies, visitor] = roleIds;
export const ranks = {
  recruit: roleIds[6],
  squadmate: roleIds[7],
  seniorsquadmate: roleIds[8],
  officer: roleIds[9],
  firstofficer: roleIds[10],
  fleetcommander: roleIds[11],
};
export function checkConfig(env, ids = roleIds) {
  const issues = [];
  if (!env.RSQ_TOKEN?.trim()) issues.push("RSQ_TOKEN missing");
  if (!/^\d{17,20}$/.test(env.RSQ_GUILD || ""))
    issues.push("RSQ_GUILD must be a server ID");
  if (
    ids.length !== 12 ||
    new Set(ids).size !== 12 ||
    ids.some((id) => !/^\d{17,20}$/.test(id))
  )
    issues.push(
      "RSQ_ROLE_IDS requires 12 distinct IDs in the documented order",
    );
  if (env.RSQ_LIVE === "true" && !/^\d{17,20}$/.test(env.RSQ_LOG || ""))
    issues.push("RSQ_LOG must be a text channel ID in live mode");
  if (env.RSQ_ENFORCE === "true" && env.RSQ_LIVE !== "true")
    issues.push("Set RSQ_ENFORCE=false during preview");
  const days = Number(env.RSQ_DAYS || 30);
  if (!Number.isInteger(days) || days < 17)
    issues.push("RSQ_DAYS must be an integer of at least 17");
  return issues;
}
export function certificateMap(raw) {
  let data;
  try {
    data = JSON.parse(raw || "{}");
  } catch {
    return null;
  }
  return data &&
    typeof data === "object" &&
    !Array.isArray(data) &&
    Object.entries(data).every(
      ([k, v]) =>
        /^\d+$/.test(k) && typeof v === "string" && /^\d{17,20}$/.test(v),
    )
    ? data
    : null;
}
export const order = Object.keys(ranks);
export const blocked = [director, admin, botRole, allies, visitor];
export const protectedRole = (roles) => roles.has(director) || roles.has(admin);
export const ranked = (roles) =>
  Object.values(ranks).some((id) => roles.has(id));
export function rankKey(name) {
  const key = String(name || "")
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
  return Object.hasOwn(ranks, key) ? key : null;
}
export function validateHierarchy(guild, ids) {
  const me = guild.members.me;
  const roles = guild.roles.cache;
  if (!me?.roles.cache.has(botRole))
    return "Assign the RSQ bot role to the bot";
  if (new Set(ids).size !== ids.length) return "Duplicate managed role ID";
  for (const id of [director, admin]) {
    const role = roles.get(id);
    if (!role || role.comparePositionTo(me.roles.highest) <= 0)
      return "Both Director and Admin must be above every bot role";
  }
  for (const id of ids) {
    if (blocked.includes(id) || id === guild.id)
      return "Reserved role in managed roles: " + id;
    if (!roles.has(id)) return "Missing role: " + id;
  }
  return "";
}

// Discord permissions can change while connected. Re-evaluate before every write.
export function roleMode(guild, id) {
  const role = guild.roles.cache.get(id);
  if (!role || id === guild.id || blocked.includes(id)) return "invalid";
  if (role.permissions.any(["Administrator", "ManageRoles", "ManageGuild"])) {
    return Object.values(ranks).includes(id) ? "manual" : "invalid";
  }
  return role.editable ? "managed" : "invalid";
}

export function manualRank(guild, held, target) {
  // Keep the previous rank intact until staff complete a privileged transition.
  return Object.values(ranks).some(
    (id) =>
      (id === target || held.has(id)) && roleMode(guild, id) !== "managed",
  );
}
