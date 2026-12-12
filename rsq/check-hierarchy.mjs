import test from "node:test";
import assert from "node:assert/strict";
process.env.RSQ_ROLE_IDS = Array.from({ length: 12 }, (_, i) =>
  String(100000000000000000n + BigInt(i)),
).join(",");
const {
  checkConfig,
  certificateMap,
  director,
  admin,
  botRole,
  allies,
  visitor,
  reservist,
  ranks,
  order,
  rankKey,
  ranked,
  protectedRole,
  blocked,
  validateHierarchy,
} = await import("./hierarchy.mjs");
import { rolePlan, changes } from "./logic.mjs";
const ids = [...Object.values(ranks), reservist];
const roles = new Map(
  [...ids, ...blocked].map((id) => [id, { comparePositionTo: () => 1 }]),
);
const guild = {
  members: { me: { roles: { cache: new Set([botRole]), highest: 1 } } },
  roles: { cache: roles },
};
test("The bot must have its assigned role and stay under both leaders", () => {
  assert.equal(validateHierarchy(guild, ids), "");
  for (const id of [admin, director]) {
    const cache = new Map(roles);
    cache.set(id, { comparePositionTo: () => -1 });
    assert.match(
      validateHierarchy({ ...guild, roles: { cache } }, ids),
      /above/,
    );
    assert.ok(protectedRole(new Set([id, ranks.recruit])));
  }
  assert.match(
    validateHierarchy(
      { ...guild, members: { me: { roles: { cache: new Set() } } } },
      ids,
    ),
    /Assign/,
  );
});
test("No management of protected, bot, visitor or ally IDs through other mappings", () => {
  for (const id of blocked)
    assert.match(validateHierarchy(guild, [...ids, id]), /Reserved/);
  assert.match(validateHierarchy(guild, [...ids, reservist]), /Duplicate/);
});
test("Six named ranks work without an extra active role", () => {
  const names = [
    "Recruit",
    "Squadmate",
    "Senior Squadmate",
    "Officer",
    "First Officer",
    "Fleet Commander",
  ];
  assert.deepEqual(names.map(rankKey), order);
  for (const name of names) {
    const key = rankKey(name),
      id = ranks[key];
    assert.ok(ranked(new Set([id])));
    const profile = { rank_id: key, certs: [] };
    const options = { ranks, certs: {}, inactive: reservist, strip: [] };
    const have = new Set([allies, visitor, id]);
    assert.deepEqual(rolePlan(have, profile, options), { add: [], remove: [] });
    assert.deepEqual(
      rolePlan(have, profile, { ...options, restricted: true }),
      { add: [reservist], remove: [id] },
    );
    assert.deepEqual(rolePlan(new Set([reservist]), profile, options), {
      add: [id],
      remove: [reservist],
    });
  }
  assert.equal(ranked(new Set([allies, visitor, reservist])), false);
  assert.equal(rankKey("Director"), null);
  assert.equal(rankKey("Admin"), null);
});
test("First Officer to Fleet Commander is a promotion", () => {
  const first = {
    rank_id: "firstofficer",
    rank: { name: "First Officer" },
    certs: [],
  };
  const top = {
    rank_id: "fleetcommander",
    rank: { name: "Fleet Commander" },
    certs: [],
  };
  assert.deepEqual(changes(first, top, order), ["Promoted to Fleet Commander"]);
  assert.deepEqual(changes(top, first, order), []);
});

test("preview can start without any obsolete role variables", () => {
  const env = { RSQ_TOKEN: "dummy", RSQ_GUILD: "123456789012345678" };
  assert.deepEqual(checkConfig(env), []);
  assert.match(checkConfig({ ...env, RSQ_LIVE: "true" }).join(), /RSQ_LOG/);
  assert.match(
    checkConfig({ ...env, RSQ_ENFORCE: "true" }).join(),
    /RSQ_ENFORCE/,
  );
  assert.match(checkConfig(env, ["bad"]).join(), /RSQ_ROLE_IDS/);
  assert.ok(
    !checkConfig({ ...env, RSQ_DAYS: "1" })
      .join()
      .includes(env.RSQ_TOKEN),
  );
  assert.equal(certificateMap("bad"), null);
  assert.deepEqual(certificateMap("{}"), {});
});
