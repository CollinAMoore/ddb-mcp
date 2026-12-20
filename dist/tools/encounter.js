import { randomUUID } from "crypto";
import { ddbFetch, unwrap } from "../api.js";
/*
 * The Encounter Builder stores encounters in encounter-service. These shapes
 * match what the builder itself sends (captured from its Save request):
 *
 * - monsters: one entry per creature, each with quantity 1, its own
 *   uniqueId, its name, its average hit points, and a groupId that names an
 *   entry in groups. The encounter's view page (/encounters/{id}) fails with
 *   "An error occurred" when entries lack a group, so every entry gets one.
 * - Text fields (description, flavorText, rewards, map, room) are strings,
 *   never null, as the builder sends them.
 * - difficulty is the builder's 2014-rules rating (1 Easy to 4 Deadly, null
 *   below Easy), which the My Encounters list shows.
 * - players: the campaign's characters as returned by
 *   /api/campaign/active-characters/{campaignId}, with type
 *   CHARACTER_TYPE_DDB, count 1 and zeroed hit points. A character with
 *   hidden: true is left out of the encounter. CHARACTER_TYPE_ABSTRACT entries
 *   are generic placeholder characters, which the builder counts toward
 *   party size and level, so these tools never add them.
 * - Saving is a PUT of the whole encounter to /v1/encounters/{id}; creating
 *   is a POST to /v1/encounters.
 */
const ENCOUNTERS_URL = "https://encounter-service.dndbeyond.com/v1/encounters";
const MONSTERS_URL = "https://monster-service.dndbeyond.com/v1/Monster";
const CAMPAIGNS_URL = "https://www.dndbeyond.com/api/campaign/active-campaigns";
const CAMPAIGN_CHARACTERS_URL = "https://www.dndbeyond.com/api/campaign/active-characters";
const CONFIG_URL = "https://www.dndbeyond.com/api/config/json";
// ─── Challenge ratings ───────────────────────────────────────────────────────
let crTable = null;
/** Monster records carry a challengeRatingId; the site config maps it to the CR and XP. */
async function challengeRatings(context) {
    if (crTable)
        return crTable;
    const table = new Map();
    try {
        const config = (await ddbFetch(context, CONFIG_URL));
        const list = (config?.challengeRatings ?? []);
        const fraction = { "0.125": "1/8", "0.25": "1/4", "0.5": "1/2" };
        for (const c of list) {
            const value = String(c.value);
            table.set(c.id, { cr: fraction[value] ?? value, xp: c.xp });
        }
    }
    catch {
        // Leave the table empty: results then show no CR rather than failing.
    }
    crTable = table;
    return table;
}
async function toHits(context, body) {
    const crs = await challengeRatings(context);
    const access = (body?.accessType ?? {});
    const data = (unwrap(body) ?? []);
    return data.map((m) => {
        const cr = crs.get(m.challengeRatingId);
        return {
            id: m.id,
            name: m.name,
            cr: cr?.cr,
            xp: cr?.xp,
            legacy: m.isLegacy ?? undefined,
            accessible: access[String(m.id)] !== 4,
            url: m.url,
            averageHitPoints: m.averageHitPoints,
        };
    });
}
async function queryMonsters(context, query, take = 20) {
    const url = `${MONSTERS_URL}?search=${encodeURIComponent(query)}&skip=0&take=${take}`;
    return toHits(context, await ddbFetch(context, url));
}
/** Look up monsters by ID (names, CR) in one request. */
async function monstersById(context, ids) {
    const unique = [...new Set(ids)];
    const map = new Map();
    if (!unique.length)
        return map;
    const url = `${MONSTERS_URL}?${unique.map((id) => `ids=${id}`).join("&")}`;
    for (const hit of await toHits(context, await ddbFetch(context, url)))
        map.set(hit.id, hit);
    return map;
}
export async function searchMonsters(context, query) {
    const hits = await queryMonsters(context, query);
    if (!hits.length)
        return `No monsters found for "${query}".`;
    return JSON.stringify(hits, null, 2);
}
/** Turn names into monster IDs. An exact name match is required; current (non-legacy) versions win. */
async function resolveMonsters(context, refs) {
    const resolved = [];
    for (const ref of refs) {
        if (!Number.isInteger(ref.quantity) || ref.quantity < 0) {
            throw new Error(`Quantity for ${ref.name ?? ref.id} must be a whole number.`);
        }
        if (ref.id) {
            resolved.push({ id: ref.id, quantity: ref.quantity });
            continue;
        }
        if (!ref.name)
            throw new Error("Each monster needs an id or a name.");
        const hits = await queryMonsters(context, ref.name, 50);
        const exact = hits.filter((h) => h.name.toLowerCase() === ref.name.toLowerCase());
        if (!exact.length) {
            const near = hits.slice(0, 8).map((h) => `${h.name} (id ${h.id}${h.legacy ? ", legacy" : ""})`).join(", ");
            throw new Error(`No monster named "${ref.name}".${near ? ` Close matches: ${near}.` : ""} Pass an id to pick one.`);
        }
        const pick = exact.find((h) => h.legacy === false && h.accessible) ?? exact.find((h) => h.legacy === false) ?? exact[0];
        resolved.push({ id: pick.id, quantity: ref.quantity });
    }
    return resolved;
}
/** One builder-style entry per creature. Group, name and hit points are filled in by finishMonsters. */
function monsterEntries(id, count) {
    return Array.from({ length: count }, () => ({
        groupId: null,
        id,
        uniqueId: randomUUID(),
        name: "",
        order: 1,
        quantity: 1,
        notes: null,
        index: null,
        currentHitPoints: 0,
        temporaryHitPoints: 0,
        maximumHitPoints: 0,
        initiative: 0,
    }));
}
/**
 * Bring every monster entry up to what the builder saves: a group (creating
 * one if the encounter has none), the monster's name, and its average hit
 * points as current and maximum HP. Entries that already have these, such as
 * monsters hurt in a running combat, are left as they are.
 */
async function finishMonsters(context, e) {
    const monsters = e.monsters ?? [];
    let groups = Array.isArray(e.groups) ? e.groups : [];
    if (!groups.length) {
        groups = [{ id: randomUUID(), order: 1, name: "" }];
    }
    e.groups = groups;
    const groupIds = new Set(groups.map((g) => g.id));
    const defaultGroup = groups[0].id;
    const info = await monstersById(context, monsters.map((m) => m.id));
    for (const m of monsters) {
        if (!m.groupId || !groupIds.has(m.groupId))
            m.groupId = defaultGroup;
        const hit = info.get(m.id);
        if (!m.name && hit?.name)
            m.name = hit.name;
        if (!m.maximumHitPoints && hit?.averageHitPoints) {
            m.maximumHitPoints = hit.averageHitPoints;
            m.currentHitPoints = hit.averageHitPoints;
        }
        if (!m.order)
            m.order = 1;
    }
}
/** The text fields the builder always sends as strings. */
function fillTextFields(e) {
    for (const key of ["description", "flavorText", "rewards", "map", "room"]) {
        if (e[key] === null || e[key] === undefined)
            e[key] = "";
    }
}
// XP thresholds per character, 2014 DMG (Easy, Medium, Hard, Deadly), levels 1 to 20.
const THRESHOLDS_2014 = [
    [25, 50, 75, 100], [50, 100, 150, 200], [75, 150, 225, 400], [125, 250, 375, 500],
    [250, 500, 750, 1100], [300, 600, 900, 1400], [350, 750, 1100, 1700], [450, 900, 1400, 2100],
    [550, 1100, 1600, 2400], [600, 1200, 1900, 2800], [800, 1600, 2400, 3600], [1000, 2000, 3000, 4500],
    [1100, 2200, 3400, 5100], [1250, 2500, 3800, 5700], [1400, 2800, 4300, 6400], [1600, 3200, 4800, 7200],
    [2000, 3900, 5900, 8800], [2100, 4200, 6300, 9500], [2400, 4900, 7300, 10900], [2800, 5700, 8500, 12700],
];
const MULTIPLIERS = [0.5, 1, 1.5, 2, 2.5, 3, 4, 5];
/**
 * The builder's difficulty rating, using the 2014 rules it is built on:
 * 1 Easy, 2 Medium, 3 Hard, 4 Deadly, or null below Easy or with no monsters.
 */
async function rateDifficulty(context, e) {
    const monsters = e.monsters ?? [];
    const party = (e.players ?? []).filter((p) => p.hidden !== true);
    if (!monsters.length || !party.length)
        return null;
    const info = await monstersById(context, monsters.map((m) => m.id));
    let xp = 0;
    let count = 0;
    for (const m of monsters) {
        const q = m.quantity || 1;
        xp += (info.get(m.id)?.xp ?? 0) * q;
        count += q;
    }
    const thresholds = [0, 0, 0, 0];
    let size = 0;
    for (const p of party) {
        const n = p.count || 1;
        const level = Math.min(20, Math.max(1, p.level || 1));
        THRESHOLDS_2014[level - 1].forEach((t, i) => (thresholds[i] += t * n));
        size += n;
    }
    let step = count === 1 ? 1 : count === 2 ? 2 : count <= 6 ? 3 : count <= 10 ? 4 : count <= 14 ? 5 : 6;
    if (size < 3)
        step += 1;
    else if (size >= 6)
        step -= 1;
    const adjusted = xp * MULTIPLIERS[Math.max(0, Math.min(MULTIPLIERS.length - 1, step))];
    let rating = null;
    thresholds.forEach((t, i) => {
        if (adjusted >= t)
            rating = i + 1;
    });
    return rating;
}
/** Everything the builder does to an encounter before it saves it. */
async function prepareForSave(context, e) {
    await finishMonsters(context, e);
    fillTextFields(e);
    e.difficulty = await rateDifficulty(context, e);
}
/** Count creatures per monster ID, whether stored one per entry or with a quantity. */
function countMonsters(monsters) {
    const counts = new Map();
    for (const m of monsters) {
        const id = m.id;
        counts.set(id, (counts.get(id) ?? 0) + (m.quantity || 1));
    }
    return counts;
}
/** Rebuild the monster list from per-ID counts, keeping existing entries (and their uniqueIds) where possible. */
function applyCounts(existing, counts) {
    const result = [];
    for (const [id, want] of counts) {
        if (want <= 0)
            continue;
        const kept = [];
        let have = 0;
        for (const m of existing.filter((e) => e.id === id)) {
            if (have >= want)
                break;
            const q = m.quantity || 1;
            if (have + q <= want) {
                kept.push(m);
                have += q;
            }
        }
        result.push(...kept, ...monsterEntries(id, want - have));
    }
    return result;
}
// ─── Party ───────────────────────────────────────────────────────────────────
async function campaignInfo(context, campaignId) {
    const list = (unwrap(await ddbFetch(context, CAMPAIGNS_URL)) ?? []);
    const campaign = list.find((c) => String(c.id) === String(campaignId));
    if (!campaign) {
        const names = list.map((c) => `${c.name} (${c.id})`).join(", ");
        throw new Error(`Campaign ${campaignId} is not one of your active campaigns${names ? `: ${names}` : ""}.`);
    }
    return campaign;
}
/** The campaign's active characters, as encounter party entries (all included). */
async function campaignPlayers(context, campaignId) {
    const url = `${CAMPAIGN_CHARACTERS_URL}/${encodeURIComponent(campaignId)}`;
    const chars = (unwrap(await ddbFetch(context, url)) ?? []);
    return chars.map((c) => ({
        type: "CHARACTER_TYPE_DDB",
        count: 1,
        ...c,
        hidden: false,
        currentHitPoints: 0,
        temporaryHitPoints: 0,
        maximumHitPoints: 0,
    }));
}
/** Include only the named characters (by name or ID); everyone else is hidden. */
function selectParty(players, include) {
    if (!include)
        return players;
    const wanted = include.map((s) => s.trim().toLowerCase());
    const known = players.filter((p) => p.type !== "CHARACTER_TYPE_ABSTRACT");
    const unknown = wanted.filter((w) => !known.some((p) => w === String(p.id) || w === String(p.name).toLowerCase()));
    if (unknown.length) {
        const names = known.map((p) => p.name).join(", ");
        throw new Error(`Not in this campaign's party: ${unknown.join(", ")}. Party: ${names}.`);
    }
    return players.map((p) => ({
        ...p,
        hidden: !wanted.some((w) => w === String(p.id) || w === String(p.name).toLowerCase()),
    }));
}
// ─── Encounters ──────────────────────────────────────────────────────────────
/** A readable view of an encounter: just what a DM needs to check it. */
async function summarize(context, e) {
    const monsters = Array.isArray(e.monsters) ? e.monsters : [];
    const players = (Array.isArray(e.players) ? e.players : []).filter((p) => p.type !== "CHARACTER_TYPE_ABSTRACT");
    const generic = (Array.isArray(e.players) ? e.players : []).filter((p) => p.type === "CHARACTER_TYPE_ABSTRACT" && p.hidden !== true);
    const counts = countMonsters(monsters);
    const info = await monstersById(context, [...counts.keys()]).catch(() => new Map());
    const campaign = e.campaign;
    const included = players.filter((p) => p.hidden !== true);
    const totalXp = [...counts].reduce((sum, [id, n]) => sum + (info.get(id)?.xp ?? 0) * n, 0);
    return {
        id: e.id,
        name: e.name,
        campaign: campaign ? { id: campaign.id, name: campaign.name } : null,
        description: e.description || undefined,
        monsters: [...counts].map(([id, quantity]) => ({
            id,
            name: info.get(id)?.name ?? "",
            cr: info.get(id)?.cr,
            quantity,
        })),
        totalXp: totalXp || undefined,
        difficulty: ["Easy", "Medium", "Hard", "Deadly"][(e.difficulty ?? 0) - 1] ?? "Trivial (2014 rules)",
        party: players.map((p) => ({ id: String(p.id), name: p.name, level: p.level, included: p.hidden !== true })),
        partySize: included.length + generic.length,
        genericCharacters: generic.length ? generic.map((g) => ({ level: g.level, count: g.count })) : undefined,
        url: e.id ? `https://www.dndbeyond.com/encounters/${e.id}` : undefined,
        editUrl: e.id ? `https://www.dndbeyond.com/encounters/${e.id}/edit` : undefined,
    };
}
export async function listEncounters(context, campaignId) {
    const params = new URLSearchParams({ skip: "0", take: "100" });
    if (campaignId)
        params.set("campaignIds", campaignId);
    const list = (unwrap(await ddbFetch(context, `${ENCOUNTERS_URL}?${params}`)) ?? []);
    if (!list.length)
        return "No encounters found.";
    const ids = list.flatMap((e) => (Array.isArray(e.monsters) ? e.monsters.map((m) => m.id) : []));
    const info = await monstersById(context, ids).catch(() => new Map());
    return JSON.stringify(list.map((e) => {
        const campaign = e.campaign;
        const counts = countMonsters(Array.isArray(e.monsters) ? e.monsters : []);
        return {
            id: e.id,
            name: e.name,
            campaign: campaign ? { id: campaign.id, name: campaign.name } : null,
            monsters: [...counts].map(([id, quantity]) => ({ name: info.get(id)?.name ?? String(id), quantity })),
            url: `https://www.dndbeyond.com/encounters/${e.id}/edit`,
        };
    }), null, 2);
}
async function fetchEncounter(context, id) {
    return unwrap(await ddbFetch(context, `${ENCOUNTERS_URL}/${encodeURIComponent(id)}`));
}
export async function getEncounter(context, id, raw = false) {
    const e = await fetchEncounter(context, id);
    return JSON.stringify(raw ? e : await summarize(context, e), null, 2);
}
export async function createEncounter(context, input) {
    const counts = new Map();
    for (const r of await resolveMonsters(context, input.monsters ?? [])) {
        counts.set(r.id, (counts.get(r.id) ?? 0) + r.quantity);
    }
    const body = {
        name: input.name,
        description: input.description ?? "",
        flavorText: "",
        monsters: applyCounts([], counts),
        groups: [],
        rewards: "",
        map: "",
        room: "",
        manualEntries: [],
        players: [],
        campaign: null,
        inProgress: false,
        roundNum: 0,
        turnNum: 0,
    };
    if (input.campaignId) {
        body.campaign = await campaignInfo(context, input.campaignId);
        body.players = selectParty(await campaignPlayers(context, input.campaignId), input.partyInclude);
    }
    else if (input.partyInclude) {
        throw new Error("party_include needs a campaign_id.");
    }
    await prepareForSave(context, body);
    const created = unwrap(await ddbFetch(context, ENCOUNTERS_URL, { method: "POST", body }));
    return JSON.stringify(await summarize(context, created ?? body), null, 2);
}
export async function updateEncounter(context, input) {
    const e = await fetchEncounter(context, input.id);
    const existing = Array.isArray(e.monsters) ? e.monsters : [];
    const counts = countMonsters(existing);
    if (input.name !== undefined)
        e.name = input.name;
    if (input.description !== undefined)
        e.description = input.description;
    if (input.removeMonsters?.length) {
        const info = await monstersById(context, [...counts.keys()]);
        for (const key of input.removeMonsters) {
            const k = key.trim().toLowerCase();
            const id = [...counts.keys()].find((i) => String(i) === k || info.get(i)?.name.toLowerCase() === k);
            if (id === undefined)
                throw new Error(`"${key}" is not in this encounter.`);
            counts.delete(id);
        }
    }
    if (input.setMonsterQuantities?.length) {
        const info = await monstersById(context, [...counts.keys()]);
        for (const ref of input.setMonsterQuantities) {
            const present = [...counts.keys()].find((i) => i === ref.id || (ref.name && info.get(i)?.name.toLowerCase() === ref.name.toLowerCase()));
            const id = present ?? (await resolveMonsters(context, [ref]))[0].id;
            counts.set(id, ref.quantity);
        }
    }
    if (input.addMonsters?.length) {
        for (const r of await resolveMonsters(context, input.addMonsters)) {
            counts.set(r.id, (counts.get(r.id) ?? 0) + r.quantity);
        }
    }
    e.monsters = applyCounts(existing, counts);
    let players = Array.isArray(e.players) ? e.players : [];
    let campaign = e.campaign;
    if (input.campaignId && String(campaign?.id) !== String(input.campaignId)) {
        campaign = await campaignInfo(context, input.campaignId);
        e.campaign = campaign;
        players = await campaignPlayers(context, input.campaignId);
    }
    else if (input.refreshParty) {
        if (!campaign?.id)
            throw new Error("This encounter has no campaign, so there is no party to read. Pass campaign_id.");
        players = await campaignPlayers(context, String(campaign.id));
    }
    if (input.partyInclude)
        players = selectParty(players, input.partyInclude);
    e.players = players;
    await prepareForSave(context, e);
    const saved = unwrap(await ddbFetch(context, `${ENCOUNTERS_URL}/${encodeURIComponent(input.id)}`, { method: "PUT", body: e }));
    return JSON.stringify(await summarize(context, saved ?? e), null, 2);
}
export async function deleteEncounter(context, id) {
    const e = await fetchEncounter(context, id);
    await ddbFetch(context, `${ENCOUNTERS_URL}/${encodeURIComponent(id)}`, { method: "DELETE" });
    return `Deleted encounter "${e.name}" (${id}).`;
}
//# sourceMappingURL=encounter.js.map