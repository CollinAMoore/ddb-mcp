import { BrowserContext } from "playwright";
import { ddbFetch, unwrap } from "../api.js";
import { getCampaign } from "./campaign.js";

const ENCOUNTERS_URL = "https://encounter-service.dndbeyond.com/v1/encounters";
const MONSTERS_URL = "https://monster-service.dndbeyond.com/v1/Monster";

type Json = Record<string, unknown>;

export interface MonsterRef {
  /** D&D Beyond monster ID. Takes priority over name. */
  id?: number;
  /** Monster name, matched exactly (case-insensitive) against D&D Beyond's monster list. */
  name?: string;
  quantity: number;
}

// ─── Monsters ────────────────────────────────────────────────────────────────

interface MonsterHit {
  id: number;
  name: string;
  challengeRating?: unknown;
  legacy?: boolean;
  source?: unknown;
  accessible: boolean;
  url?: string;
}

async function queryMonsters(context: BrowserContext, query: string, take = 20): Promise<MonsterHit[]> {
  const url = `${MONSTERS_URL}?search=${encodeURIComponent(query)}&skip=0&take=${take}`;
  const body = (await ddbFetch(context, url)) as Json;
  const access = (body?.accessType ?? {}) as Record<string, number>;
  const data = (unwrap<Json[]>(body) ?? []) as Json[];
  return data.map((m) => ({
    id: m.id as number,
    name: m.name as string,
    challengeRating: m.challengeRatingId,
    legacy: (m.isLegacy as boolean | undefined) ?? undefined,
    source: m.sourceId,
    accessible: access[String(m.id)] !== 4,
    url: m.url as string | undefined,
  }));
}

export async function searchMonsters(context: BrowserContext, query: string): Promise<string> {
  const hits = await queryMonsters(context, query);
  if (!hits.length) return `No monsters found for "${query}".`;
  return JSON.stringify(hits, null, 2);
}

/** Turn names into monster IDs. An exact name match is required; current (non-legacy) versions win. */
async function resolveMonsters(context: BrowserContext, refs: MonsterRef[]): Promise<Array<{ id: number; name: string; quantity: number }>> {
  const resolved: Array<{ id: number; name: string; quantity: number }> = [];
  for (const ref of refs) {
    if (!Number.isInteger(ref.quantity) || ref.quantity < 1) {
      throw new Error(`Quantity for ${ref.name ?? ref.id} must be a whole number of at least 1.`);
    }
    if (ref.id) {
      resolved.push({ id: ref.id, name: ref.name ?? "", quantity: ref.quantity });
      continue;
    }
    if (!ref.name) throw new Error("Each monster needs an id or a name.");
    const hits = await queryMonsters(context, ref.name, 50);
    const exact = hits.filter((h) => h.name.toLowerCase() === ref.name!.toLowerCase());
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
function summarize(e: Json): Json {
  const monsters = Array.isArray(e.monsters) ? (e.monsters as Json[]) : [];
  const players = Array.isArray(e.players) ? (e.players as Json[]) : [];
  const campaign = e.campaign as Json | null | undefined;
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

export async function listEncounters(context: BrowserContext, campaignId?: string): Promise<string> {
  const params = new URLSearchParams({ skip: "0", take: "100" });
  if (campaignId) params.set("campaignIds", campaignId);
  const body = await ddbFetch(context, `${ENCOUNTERS_URL}?${params}`);
  const list = (unwrap<Json[]>(body) ?? []) as Json[];
  if (!list.length) return "No encounters found.";
  return JSON.stringify(
    list.map((e) => {
      const s = summarize(e);
      return { id: s.id, name: s.name, campaign: s.campaign, monsters: s.monsters, url: s.url };
    }),
    null,
    2
  );
}

async function fetchEncounter(context: BrowserContext, id: string): Promise<Json> {
  return unwrap<Json>(await ddbFetch(context, `${ENCOUNTERS_URL}/${encodeURIComponent(id)}`));
}

export async function getEncounter(context: BrowserContext, id: string, raw = false): Promise<string> {
  const e = await fetchEncounter(context, id);
  return JSON.stringify(raw ? e : summarize(e), null, 2);
}

/** The campaign's active characters, as encounter party entries. */
async function campaignParty(context: BrowserContext, campaignId: string): Promise<{ campaign: Json; players: Json[] }> {
  const info = JSON.parse(await getCampaign(context, campaignId)) as {
    name?: string;
    characters?: Array<{ character: string; url: string; player: string }>;
  };
  const players = (info.characters ?? [])
    .map((c) => ({ id: c.url.match(/\/characters\/(\d+)/)?.[1], name: c.character, userName: c.player }))
    .filter((p) => p.id)
    .map((p) => ({ id: p.id, name: p.name, userName: p.userName, type: "CHARACTER_TYPE_DDB", hidden: false }));
  return { campaign: { id: Number(campaignId), name: info.name ?? "" }, players };
}

/** Apply a party selection: include only the named characters (by name or ID). */
function selectParty(players: Json[], include?: string[]): Json[] {
  if (!include) return players;
  const wanted = include.map((s) => s.toLowerCase());
  return players.map((p) => ({
    ...p,
    hidden: !wanted.some((w) => w === String(p.id) || w === String(p.name).toLowerCase()),
  }));
}

export interface CreateEncounterInput {
  name: string;
  campaignId?: string;
  description?: string;
  monsters?: MonsterRef[];
  partyInclude?: string[];
}

export async function createEncounter(context: BrowserContext, input: CreateEncounterInput): Promise<string> {
  const monsters = await resolveMonsters(context, input.monsters ?? []);
  const body: Json = {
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
  const created = unwrap<Json>(await ddbFetch(context, ENCOUNTERS_URL, { method: "POST", body }));
  return JSON.stringify(summarize(created ?? body), null, 2);
}

export interface UpdateEncounterInput {
  id: string;
  name?: string;
  description?: string;
  /** Monsters to add. Adding a monster already in the encounter raises its quantity. */
  addMonsters?: MonsterRef[];
  /** Monster IDs or names to take out entirely. */
  removeMonsters?: string[];
  /** Set exact quantities, replacing what is there. A quantity of 0 removes the monster. */
  setMonsterQuantities?: MonsterRef[];
  /** Re-read the campaign's characters into the party (all included unless partyInclude is given). */
  refreshParty?: boolean;
  /** Character names or IDs to include; everyone else in the party is left out. */
  partyInclude?: string[];
}

export async function updateEncounter(context: BrowserContext, input: UpdateEncounterInput): Promise<string> {
  const e = await fetchEncounter(context, input.id);
  let monsters = Array.isArray(e.monsters) ? [...(e.monsters as Json[])] : [];

  if (input.name !== undefined) e.name = input.name;
  if (input.description !== undefined) e.description = input.description;

  const matches = (m: Json, key: string | number | undefined) =>
    key !== undefined && (String(m.id) === String(key) || String(m.name).toLowerCase() === String(key).toLowerCase());

  if (input.removeMonsters?.length) {
    monsters = monsters.filter((m) => !input.removeMonsters!.some((k) => matches(m, k)));
  }

  if (input.setMonsterQuantities?.length) {
    for (const ref of input.setMonsterQuantities) {
      const existing = monsters.find((m) => matches(m, ref.id) || matches(m, ref.name));
      if (ref.quantity === 0) {
        if (existing) monsters = monsters.filter((m) => m !== existing);
      } else if (existing) {
        existing.quantity = ref.quantity;
      } else {
        const [r] = await resolveMonsters(context, [ref]);
        monsters.push({ id: r.id, name: r.name, quantity: r.quantity });
      }
    }
  }

  if (input.addMonsters?.length) {
    for (const r of await resolveMonsters(context, input.addMonsters)) {
      const existing = monsters.find((m) => String(m.id) === String(r.id));
      if (existing) existing.quantity = ((existing.quantity as number) ?? 1) + r.quantity;
      else monsters.push({ id: r.id, name: r.name, quantity: r.quantity });
    }
  }
  e.monsters = monsters;

  let players = Array.isArray(e.players) ? (e.players as Json[]) : [];
  const campaign = e.campaign as Json | null | undefined;
  if (input.refreshParty) {
    if (!campaign?.id) throw new Error("This encounter has no campaign, so there is no party to read.");
    players = (await campaignParty(context, String(campaign.id))).players;
  }
  if (input.partyInclude) players = selectParty(players, input.partyInclude);
  e.players = players;

  const saved = unwrap<Json>(
    await ddbFetch(context, `${ENCOUNTERS_URL}/${encodeURIComponent(input.id)}`, { method: "PUT", body: e })
  );
  return JSON.stringify(summarize(saved ?? e), null, 2);
}

export async function deleteEncounter(context: BrowserContext, id: string): Promise<string> {
  const e = await fetchEncounter(context, id);
  await ddbFetch(context, `${ENCOUNTERS_URL}/${encodeURIComponent(id)}`, { method: "DELETE" });
  return `Deleted encounter "${e.name}" (${id}).`;
}
