import { ddbFetch, unwrap } from "../api.js";
import { getCampaign } from "./campaign.js";
const ENCOUNTERS_URL = "https://encounter-service.dndbeyond.com/v1/encounters";
const MONSTERS_URL = "https://monster-service.dndbeyond.com/v1/Monster";
async function queryMonsters(context, query, take = 20) {
    const url = `${MONSTERS_URL}?search=${encodeURIComponent(query)}&skip=0&take=${take}`;
    const body = (await ddbFetch(context, url));
    const access = (body?.accessType ?? {});
    const data = (unwrap(body) ?? []);
    return data.map((m) => ({
        id: m.id,
        name: m.name,
        challengeRating: m.challengeRatingId,
        legacy: m.isLegacy ?? undefined,
        source: m.sourceId,
        accessible: access[String(m.id)] !== 4,
        url: m.url,
    }));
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
        if (!Number.isInteger(ref.quantity) || ref.quantity < 1) {
            throw new Error(`Quantity for ${ref.name ?? ref.id} must be a whole number of at least 1.`);
        }
        if (ref.id) {
            resolved.push({ id: ref.id, name: ref.name ?? "", quantity: ref.quantity });
            continue;
        }
        if (!ref.name)
            throw new Error("Each monster needs an id or a name.");
        const hits = await queryMonsters(context, ref.name, 50);
        const exact = hits.filter((h) => h.name.toLowerCase() === ref.name.toLowerCase());
        if (!exact.length) {
            const near = hits.slice(0, 8).map((h) => `${h.name} (id ${h.id})`).join(", ");
            throw new Error(`No monster named "${ref.name}".${near ? ` Close matches: ${near}.` : ""} Pass an id to pick one.`);
        }
        const pick = exact.find((h) => h.legacy === false) ?? exact[0];
        resolved.push({ id: pick.id, name: pick.name, quantity: ref.quantity });
    }
    return resolved;
}
// ─── Encounters ──────────────────────────────────────────────────────────────
/** A readable view of an encounter: just what a DM needs to check it. */
function summarize(e) {
    const monsters = Array.isArray(e.monsters) ? e.monsters : [];
    const players = Array.isArray(e.players) ? e.players : [];
    const campaign = e.campaign;
    return {
        id: e.id,
        name: e.name,
        campaign: campaign ? { id: campaign.id, name: campaign.name } : null,
        description: e.description || undefined,
        monsters: monsters.map((m) => ({ id: m.id, name: m.name, quantity: m.quantity ?? 1 })),
        party: players.map((p) => ({ id: p.id, name: p.name, level: p.level, included: p.hidden !== true })),
        difficulty: e.difficulty,
        url: e.id ? `https://www.dndbeyond.com/encounters/${e.id}/edit` : undefined,
    };
}
export async function listEncounters(context, campaignId) {
    const params = new URLSearchParams({ skip: "0", take: "100" });
    if (campaignId)
        params.set("campaignIds", campaignId);
    const body = await ddbFetch(context, `${ENCOUNTERS_URL}?${params}`);
    const list = (unwrap(body) ?? []);
    if (!list.length)
        return "No encounters found.";
    return JSON.stringify(list.map((e) => {
        const s = summarize(e);
        return { id: s.id, name: s.name, campaign: s.campaign, monsters: s.monsters, url: s.url };
    }), null, 2);
}
async function fetchEncounter(context, id) {
    return unwrap(await ddbFetch(context, `${ENCOUNTERS_URL}/${encodeURIComponent(id)}`));
}
export async function getEncounter(context, id, raw = false) {
    const e = await fetchEncounter(context, id);
    return JSON.stringify(raw ? e : summarize(e), null, 2);
}
/** The campaign's active characters, as encounter party entries. */
async function campaignParty(context, campaignId) {
    const info = JSON.parse(await getCampaign(context, campaignId));
    const players = (info.characters ?? [])
        .map((c) => ({ id: c.url.match(/\/characters\/(\d+)/)?.[1], name: c.character, userName: c.player }))
        .filter((p) => p.id)
        .map((p) => ({ id: p.id, name: p.name, userName: p.userName, type: "CHARACTER_TYPE_DDB", hidden: false }));
    return { campaign: { id: Number(campaignId), name: info.name ?? "" }, players };
}
/** Apply a party selection: include only the named characters (by name or ID). */
function selectParty(players, include) {
    if (!include)
        return players;
    const wanted = include.map((s) => s.toLowerCase());
    return players.map((p) => ({
        ...p,
        hidden: !wanted.some((w) => w === String(p.id) || w === String(p.name).toLowerCase()),
    }));
}
export async function createEncounter(context, input) {
    const monsters = await resolveMonsters(context, input.monsters ?? []);
    const body = {
        name: input.name,
        description: input.description ?? "",
        monsters: monsters.map((m) => ({ id: m.id, name: m.name, quantity: m.quantity })),
        players: [],
    };
    if (input.campaignId) {
        const { campaign, players } = await campaignParty(context, input.campaignId);
        body.campaign = campaign;
        body.players = selectParty(players, input.partyInclude);
    }
    const created = unwrap(await ddbFetch(context, ENCOUNTERS_URL, { method: "POST", body }));
    return JSON.stringify(summarize(created ?? body), null, 2);
}
export async function updateEncounter(context, input) {
    const e = await fetchEncounter(context, input.id);
    let monsters = Array.isArray(e.monsters) ? [...e.monsters] : [];
    if (input.name !== undefined)
        e.name = input.name;
    if (input.description !== undefined)
        e.description = input.description;
    const matches = (m, key) => key !== undefined && (String(m.id) === String(key) || String(m.name).toLowerCase() === String(key).toLowerCase());
    if (input.removeMonsters?.length) {
        monsters = monsters.filter((m) => !input.removeMonsters.some((k) => matches(m, k)));
    }
    if (input.setMonsterQuantities?.length) {
        for (const ref of input.setMonsterQuantities) {
            const existing = monsters.find((m) => matches(m, ref.id) || matches(m, ref.name));
            if (ref.quantity === 0) {
                if (existing)
                    monsters = monsters.filter((m) => m !== existing);
            }
            else if (existing) {
                existing.quantity = ref.quantity;
            }
            else {
                const [r] = await resolveMonsters(context, [ref]);
                monsters.push({ id: r.id, name: r.name, quantity: r.quantity });
            }
        }
    }
    if (input.addMonsters?.length) {
        for (const r of await resolveMonsters(context, input.addMonsters)) {
            const existing = monsters.find((m) => String(m.id) === String(r.id));
            if (existing)
                existing.quantity = (existing.quantity ?? 1) + r.quantity;
            else
                monsters.push({ id: r.id, name: r.name, quantity: r.quantity });
        }
    }
    e.monsters = monsters;
    let players = Array.isArray(e.players) ? e.players : [];
    const campaign = e.campaign;
    if (input.refreshParty) {
        if (!campaign?.id)
            throw new Error("This encounter has no campaign, so there is no party to read.");
        players = (await campaignParty(context, String(campaign.id))).players;
    }
    if (input.partyInclude)
        players = selectParty(players, input.partyInclude);
    e.players = players;
    const saved = unwrap(await ddbFetch(context, `${ENCOUNTERS_URL}/${encodeURIComponent(input.id)}`, { method: "PUT", body: e }));
    return JSON.stringify(summarize(saved ?? e), null, 2);
}
export async function deleteEncounter(context, id) {
    const e = await fetchEncounter(context, id);
    await ddbFetch(context, `${ENCOUNTERS_URL}/${encodeURIComponent(id)}`, { method: "DELETE" });
    return `Deleted encounter "${e.name}" (${id}).`;
}
//# sourceMappingURL=encounter.js.map