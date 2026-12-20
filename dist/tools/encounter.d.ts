import { BrowserContext } from "playwright";
export interface MonsterRef {
    /** D&D Beyond monster ID. Takes priority over name. */
    id?: number;
    /** Monster name, matched exactly (case-insensitive) against D&D Beyond's monster list. */
    name?: string;
    quantity: number;
}
export declare function searchMonsters(context: BrowserContext, query: string): Promise<string>;
export declare function listEncounters(context: BrowserContext, campaignId?: string): Promise<string>;
export declare function getEncounter(context: BrowserContext, id: string, raw?: boolean): Promise<string>;
export interface CreateEncounterInput {
    name: string;
    campaignId?: string;
    description?: string;
    monsters?: MonsterRef[];
    partyInclude?: string[];
}
export declare function createEncounter(context: BrowserContext, input: CreateEncounterInput): Promise<string>;
export interface UpdateEncounterInput {
    id: string;
    name?: string;
    description?: string;
    /** Monsters to add. Adding a monster already in the encounter raises its count. */
    addMonsters?: MonsterRef[];
    /** Monster IDs or names to take out entirely. */
    removeMonsters?: string[];
    /** Set exact counts, replacing what is there. A quantity of 0 removes the monster. */
    setMonsterQuantities?: MonsterRef[];
    /** Attach the encounter to a campaign (or move it to another), loading that campaign's party. */
    campaignId?: string;
    /** Re-read the campaign's characters into the party (all included unless partyInclude is given). */
    refreshParty?: boolean;
    /** Character names or IDs to include; everyone else in the party is left out. */
    partyInclude?: string[];
}
export declare function updateEncounter(context: BrowserContext, input: UpdateEncounterInput): Promise<string>;
export declare function deleteEncounter(context: BrowserContext, id: string): Promise<string>;
//# sourceMappingURL=encounter.d.ts.map