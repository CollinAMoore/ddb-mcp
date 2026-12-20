import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { getBrowser, getContext } from "./browser.js";
import { login } from "./auth.js";
import { getCharacter, downloadCharacter, scrapeCharacterSheet, listCharacters } from "./tools/character.js";
import { getCampaign, listMyCampaigns } from "./tools/campaign.js";
import { navigate, interact, getCurrentPageContent } from "./tools/navigate.js";
import { search } from "./tools/search.js";
import { listLibrary, readBook } from "./tools/library.js";
import {
  listEncounters,
  getEncounter,
  createEncounter,
  updateEncounter,
  deleteEncounter,
  searchMonsters,
} from "./tools/encounter.js";
import { startCapture, stopCapture } from "./tools/capture.js";

const server = new McpServer({
  name: "dndbeyond",
  version: "1.0.0",
});

// Lazy-initialized shared browser context
async function getSharedContext() {
  const browser = await getBrowser();
  const context = await getContext(browser);
  return context;
}

// ─── ddb_login ────────────────────────────────────────────────────────────────
server.tool(
  "ddb_login",
  "Launch a browser and log into D&D Beyond via Google OAuth. Run this once to save your session to disk. Subsequent tool calls restore the session automatically.",
  {},
  async () => {
    try {
      const context = await getSharedContext();
      const result = await login(context);
      return { content: [{ type: "text", text: result }] };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { content: [{ type: "text", text: `Login failed: ${msg}` }], isError: true };
    }
  }
);

// ─── ddb_list_characters ──────────────────────────────────────────────────────
server.tool(
  "ddb_list_characters",
  "List all characters in your D&D Beyond account, including their ID, level, race, and class.",
  {},
  async () => {
    try {
      const context = await getSharedContext();
      const result = await listCharacters(context);
      return { content: [{ type: "text", text: result }] };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { content: [{ type: "text", text: `Failed to list characters: ${msg}` }], isError: true };
    }
  }
);

// ─── ddb_get_character ────────────────────────────────────────────────────────
server.tool(
  "ddb_get_character",
  "Fetch full character data JSON from the D&D Beyond character service API. Requires character ID (the number in the character URL).",
  {
    character_id: z.string().describe("The D&D Beyond character ID (e.g. '12345678')"),
    fallback_scrape: z
      .boolean()
      .optional()
      .describe("If true, fall back to scraping the rendered character sheet HTML if the API fails"),
  },
  async ({ character_id, fallback_scrape }) => {
    try {
      const context = await getSharedContext();
      const data = await getCharacter(context, character_id);
      return { content: [{ type: "text", text: data }] };
    } catch (err) {
      if (fallback_scrape) {
        try {
          const context = await getSharedContext();
          const scraped = await scrapeCharacterSheet(context, character_id);
          return { content: [{ type: "text", text: scraped }] };
        } catch (scrapeErr) {
          const msg = scrapeErr instanceof Error ? scrapeErr.message : String(scrapeErr);
          return { content: [{ type: "text", text: `API and scrape both failed: ${msg}` }], isError: true };
        }
      }
      const msg = err instanceof Error ? err.message : String(err);
      return { content: [{ type: "text", text: `Failed to get character: ${msg}` }], isError: true };
    }
  }
);

// ─── ddb_download_character ───────────────────────────────────────────────────
server.tool(
  "ddb_download_character",
  "Download a character's full JSON data to a local file.",
  {
    character_id: z.string().describe("The D&D Beyond character ID"),
    output_path: z
      .string()
      .optional()
      .describe("Full file path to save to (defaults to ~/Downloads/{name}-{id}.json)"),
  },
  async ({ character_id, output_path }) => {
    try {
      const context = await getSharedContext();
      const result = await downloadCharacter(context, character_id, output_path);
      return { content: [{ type: "text", text: result }] };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { content: [{ type: "text", text: `Download failed: ${msg}` }], isError: true };
    }
  }
);

// ─── ddb_get_campaign ─────────────────────────────────────────────────────────
server.tool(
  "ddb_get_campaign",
  "Fetch campaign information including player characters, notes, and description from a D&D Beyond campaign page.",
  {
    campaign_id: z.string().describe("The D&D Beyond campaign ID (found in the campaign URL)"),
  },
  async ({ campaign_id }) => {
    try {
      const context = await getSharedContext();
      const data = await getCampaign(context, campaign_id);
      return { content: [{ type: "text", text: data }] };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { content: [{ type: "text", text: `Failed to get campaign: ${msg}` }], isError: true };
    }
  }
);

// ─── ddb_list_campaigns ───────────────────────────────────────────────────────
server.tool(
  "ddb_list_campaigns",
  "List all D&D Beyond campaigns you are part of (as DM or player).",
  {},
  async () => {
    try {
      const context = await getSharedContext();
      const data = await listMyCampaigns(context);
      return { content: [{ type: "text", text: data }] };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { content: [{ type: "text", text: `Failed to list campaigns: ${msg}` }], isError: true };
    }
  }
);

// ─── ddb_navigate ─────────────────────────────────────────────────────────────
server.tool(
  "ddb_navigate",
  "Navigate to any D&D Beyond URL and return the page's text content. Only dndbeyond.com URLs are allowed.",
  {
    url: z
      .string()
      .describe("Full D&D Beyond URL to navigate to (must start with https://www.dndbeyond.com/)"),
  },
  async ({ url }) => {
    try {
      const context = await getSharedContext();
      const content = await navigate(context, url);
      return { content: [{ type: "text", text: content }] };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { content: [{ type: "text", text: `Navigation failed: ${msg}` }], isError: true };
    }
  }
);

// ─── ddb_interact ─────────────────────────────────────────────────────────────
server.tool(
  "ddb_interact",
  "Interact with the currently loaded D&D Beyond page by clicking, filling a form field, or taking a screenshot.",
  {
    action: z
      .enum(["click", "fill", "screenshot"])
      .describe("The action to perform: click an element, fill a text field, or take a screenshot"),
    selector: z.string().describe("CSS selector or text selector for the target element"),
    value: z
      .string()
      .optional()
      .describe("Value to type into the field (required for 'fill' action)"),
  },
  async ({ action, selector, value }) => {
    try {
      const context = await getSharedContext();
      const result = await interact(context, action, selector, value);
      return { content: [{ type: "text", text: result }] };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { content: [{ type: "text", text: `Interaction failed: ${msg}` }], isError: true };
    }
  }
);

// ─── ddb_current_page ─────────────────────────────────────────────────────────
server.tool(
  "ddb_current_page",
  "Return the text content of the currently loaded page in the browser.",
  {},
  async () => {
    try {
      const context = await getSharedContext();
      const content = await getCurrentPageContent(context);
      return { content: [{ type: "text", text: content }] };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { content: [{ type: "text", text: `Failed to get page content: ${msg}` }], isError: true };
    }
  }
);

// ─── ddb_search ───────────────────────────────────────────────────────────────
server.tool(
  "ddb_search",
  "Search D&D Beyond for spells, monsters, items (magic items and mundane equipment like weapons, armor, and gear), races, classes, or feats. Results marked legacy: true are older 5e (2014) versions.",
  {
    query: z.string().describe("The search query (e.g. 'Fireball', 'Beholder', 'Vorpal Sword', 'Battleaxe')"),
    category: z
      .enum(["spells", "monsters", "items", "magic-items", "equipment", "races", "classes", "feats", "all"])
      .optional()
      .describe(
        "Category to search within (defaults to 'all'). 'items' searches both magic items and equipment; 'magic-items' and 'equipment' search just one."
      ),
  },
  async ({ query, category }) => {
    try {
      const context = await getSharedContext();
      const results = await search(context, query, category ?? "all");
      return { content: [{ type: "text", text: results }] };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { content: [{ type: "text", text: `Search failed: ${msg}` }], isError: true };
    }
  }
);

// ─── ddb_list_library ─────────────────────────────────────────────────────────
server.tool(
  "ddb_list_library",
  "List all books and sourcebooks you own in your D&D Beyond library.",
  {},
  async () => {
    try {
      const context = await getSharedContext();
      const books = await listLibrary(context);
      return { content: [{ type: "text", text: books }] };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { content: [{ type: "text", text: `Failed to list library: ${msg}` }], isError: true };
    }
  }
);

// ─── ddb_read_book ────────────────────────────────────────────────────────────
server.tool(
  "ddb_read_book",
  "Read content from an owned D&D Beyond sourcebook. Provide the book slug (e.g. 'players-handbook') and optionally a chapter slug.",
  {
    book_slug: z
      .string()
      .describe("The book slug from the D&D Beyond URL (e.g. 'players-handbook', 'dungeon-masters-guide')"),
    chapter_slug: z
      .string()
      .optional()
      .describe(
        "Optional chapter or section slug (e.g. 'classes/ranger'). If omitted, returns the book's table of contents."
      ),
  },
  async ({ book_slug, chapter_slug }) => {
    try {
      const context = await getSharedContext();
      const content = await readBook(context, book_slug, chapter_slug);
      return { content: [{ type: "text", text: content }] };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { content: [{ type: "text", text: `Failed to read book: ${msg}` }], isError: true };
    }
  }
);

// ─── Encounters ───────────────────────────────────────────────────────────────

type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

async function run(label: string, fn: (context: Awaited<ReturnType<typeof getSharedContext>>) => Promise<string>): Promise<ToolResult> {
  try {
    const context = await getSharedContext();
    return { content: [{ type: "text", text: await fn(context) }] };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { content: [{ type: "text", text: `${label}: ${msg}` }], isError: true };
  }
}

const monsterRef = z.object({
  id: z.number().int().optional().describe("D&D Beyond monster ID (from ddb_search_monsters). Use it to pick an exact version."),
  name: z.string().optional().describe("Exact monster name, e.g. 'Goblin'. Current (2024) versions are preferred over legacy ones."),
  quantity: z.number().int().min(0).describe("How many of this monster"),
});

server.tool(
  "ddb_search_monsters",
  "Search D&D Beyond's monster list by name. Returns monster IDs, CR, XP, whether the monster is legacy (2014 rules), and whether you own its stat block. Use the IDs with the encounter tools.",
  { query: z.string().describe("Part of the monster's name, e.g. 'goblin'") },
  async ({ query }) => run("Monster search failed", (c) => searchMonsters(c, query))
);

server.tool(
  "ddb_list_encounters",
  "List your saved D&D Beyond encounters (from the Encounter Builder), optionally only those in one campaign.",
  { campaign_id: z.string().optional().describe("Only list encounters in this campaign") },
  async ({ campaign_id }) => run("Failed to list encounters", (c) => listEncounters(c, campaign_id))
);

server.tool(
  "ddb_get_encounter",
  "Read one saved encounter: name, campaign, monsters with quantities, and which party members are included.",
  {
    encounter_id: z.string().describe("The encounter ID (from ddb_list_encounters or the encounter URL)"),
    raw: z.boolean().optional().describe("Return D&D Beyond's full encounter JSON instead of the summary"),
  },
  async ({ encounter_id, raw }) => run("Failed to get encounter", (c) => getEncounter(c, encounter_id, raw))
);

server.tool(
  "ddb_create_encounter",
  "Create an encounter in the D&D Beyond Encounter Builder. With a campaign, the campaign's active characters are added as the party (all of them unless party_include is given).",
  {
    name: z.string().describe("Encounter name"),
    campaign_id: z.string().optional().describe("Campaign ID to attach the encounter to (from ddb_list_campaigns)"),
    description: z.string().optional().describe("Optional notes for the encounter"),
    monsters: z.array(monsterRef).optional().describe("Monsters to add, each by id or exact name, with a quantity"),
    party_include: z
      .array(z.string())
      .optional()
      .describe("Character names or IDs to include in the party; other campaign characters are left out"),
  },
  async ({ name, campaign_id, description, monsters, party_include }) =>
    run("Failed to create encounter", (c) =>
      createEncounter(c, { name, campaignId: campaign_id, description, monsters, partyInclude: party_include })
    )
);

server.tool(
  "ddb_update_encounter",
  "Change a saved encounter: rename it, add or remove monsters, set monster quantities, attach it to a campaign, or choose which party members are included.",
  {
    encounter_id: z.string().describe("The encounter ID"),
    name: z.string().optional().describe("New name"),
    description: z.string().optional().describe("New notes"),
    add_monsters: z.array(monsterRef).optional().describe("Monsters to add; adding one already present raises its quantity"),
    remove_monsters: z.array(z.string()).optional().describe("Monster names or IDs to remove entirely"),
    set_monster_quantities: z
      .array(monsterRef)
      .optional()
      .describe("Exact quantities to set; 0 removes the monster, and a monster not yet present is added"),
    campaign_id: z
      .string()
      .optional()
      .describe("Attach the encounter to this campaign (or move it), loading that campaign's characters as the party"),
    refresh_party: z.boolean().optional().describe("Re-read the campaign's active characters into the party"),
    party_include: z
      .array(z.string())
      .optional()
      .describe("Character names or IDs to include; everyone else in the party is left out"),
  },
  async (a) =>
    run("Failed to update encounter", (c) =>
      updateEncounter(c, {
        id: a.encounter_id,
        name: a.name,
        description: a.description,
        addMonsters: a.add_monsters,
        removeMonsters: a.remove_monsters,
        setMonsterQuantities: a.set_monster_quantities,
        campaignId: a.campaign_id,
        refreshParty: a.refresh_party,
        partyInclude: a.party_include,
      })
    )
);

server.tool(
  "ddb_delete_encounter",
  "Permanently delete a saved encounter from D&D Beyond. This cannot be undone: confirm with the user first.",
  { encounter_id: z.string().describe("The encounter ID") },
  async ({ encounter_id }) => run("Failed to delete encounter", (c) => deleteEncounter(c, encounter_id))
);

server.tool(
  "ddb_capture_requests",
  "Developer tool: record the API requests (fetch/XHR) the browser page makes, to learn how a D&D Beyond page talks to its services. Start, use the page with ddb_navigate/ddb_interact, then stop to see method, URL, bodies and status. Auth tokens are not recorded.",
  {
    action: z.enum(["start", "stop"]).describe("Start or stop recording"),
    url_filter: z.string().optional().describe("Only record requests whose URL contains this text (start only)"),
  },
  async ({ action, url_filter }) =>
    run("Capture failed", (c) => (action === "start" ? startCapture(c, url_filter) : stopCapture(c)))
);

// ─── Start server ─────────────────────────────────────────────────────────────
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write("D&D Beyond MCP server running on stdio\n");
}

main().catch((err) => {
  process.stderr.write(`Fatal error: ${err}\n`);
  process.exit(1);
});
