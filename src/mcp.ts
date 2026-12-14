import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { IncomingMessage, ServerResponse } from "node:http";
import * as core from "./core.ts";
import { newBatchId, type Actor } from "./audit.ts";

const text = (v: unknown, isError = false) => ({ isError, content: [{ type: "text" as const, text: typeof v === "string" ? v : JSON.stringify(v) }] });
const tool = (fn: (a: any) => unknown | Promise<unknown>) => async (a: any) => {
  try { return text(await fn(a)); }
  catch (e) { return text(e instanceof z.ZodError ? "Invalid input: " + e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : (e as Error).message, true); }
};
const kind = z.enum(["meal", "activity", "weight", "water"]);
// Ohne Defaults, damit ein Update nur die genannten Felder ändert
const num = z.number().min(0).max(10000).optional();
const changes = z.object({ day: core.D.optional(), time: z.string().regex(/^\d{2}:\d{2}$/).optional(), name: z.string().min(1).max(200).optional(), kcal: num, protein: num, carbs: num, fat: num, fiber: num, sugar: num, minutes: num, kg: z.number().min(20).max(400).optional(), ml: z.number().min(1).max(5000).optional(), source: z.enum(["user_exact", "llm_estimate"]).optional(), note: z.string().max(500).optional() });
const when = "day = YYYY-MM-DD and time = HH:MM in the user's timezone; both default to now. Resolve relative dates ('yesterday') yourself using the `today` value returned by get_day_summary.";

export function buildServer(userId: number, batchId = newBatchId()) {
  const s = new McpServer({ name: "nutritrack", version: "0.1.0" });
  const U = async () => (await core.getUser(userId))!;
  const actor: Actor = { actorType:"claude", actorName:"Claude", source:"mcp", batchId };

  s.registerTool("log_meal", {
    title: "Log meals",
    description: `Log one or more foods or dishes the user ate. Create one item per food/dish and estimate kcal and macros (protein, carbs, fat in grams, plus fiber and sugar when you can) yourself unless the user gave exact values (then set source=user_exact). ${when} Returns updated daily totals; briefly confirm to the user what was logged, including that values are estimates.`,
    inputSchema: { items: z.array(core.Meal).min(1).max(20) },
  }, tool(async ({ items }) => { const u = await U(); const added = []; for (const i of items) added.push(await core.addEntry(u, "meal", i, "mcp", actor)); const days = await Promise.all([...new Set(added.map((a) => a.day))].map((d) => core.brief(u, d as string))); return { added, days }; }));

  s.registerTool("log_activity", {
    title: "Log activity",
    description: `Log a workout or activity with its estimated energy burn in kcal (active calories above normal daily life). ${when}`,
    inputSchema: core.Activity.shape,
  }, tool(async (a) => { const u = await U(); const added = await core.addEntry(u, "activity", a, "mcp", actor); return { added, day: await core.brief(u, added.day as string) }; }));

  s.registerTool("log_weight", {
    title: "Log weight",
    description: `Log a body weight measurement in kg. ${when}`,
    inputSchema: core.Weight.shape,
  }, tool(async (a) => { const u = await U(); const added = await core.addEntry(u, "weight", a, "mcp", actor); return { added, day: await core.brief(u, added.day as string) }; }));

  s.registerTool("log_water", {
    title: "Log water",
    description: `Log drunk water or other plain fluids in ml (a glass is about 250 ml). ${when}`,
    inputSchema: core.Water.shape,
  }, tool(async (a) => { const u = await U(); const added = await core.addEntry(u, "water", a, "mcp", actor); return { added, day: await core.brief(u, added.day as string) }; }));

  s.registerTool("get_day_summary", {
    title: "Day summary",
    description: "Totals (kcal, macros, fiber, sugar, water), calorie budget, deficit and all entries (with ids) for one day, plus today's date and time. Use it to find ids before update_entry/delete_entry.",
    inputSchema: { day: core.D.optional() },
  }, tool(async ({ day }) => core.daySummary(await U(), day)));

  s.registerTool("get_progress", {
    title: "Progress",
    description: "Weight trend, average deficit of the last 7 days, forecast of the goal date (status ok | reached | wrong_direction | too_little_data | no_goal), goal plan (required daily deficit, target kcal and macros) and which profile fields are still missing.",
    inputSchema: { days: z.number().int().min(7).max(365).default(30) },
  }, tool(async ({ days }) => core.progress(await U(), days)));

  s.registerTool("set_goal", {
    title: "Set goal and profile",
    description: "Set or change the goal weight/date and profile data (sex m|f, height_cm, birth_year, activity_factor for daily life without workouts, e.g. 1.3, protein_per_kg, fat_pct, water_goal_ml, fiber_goal_g, tz). Only send fields that should change; goal_kg/goal_date accept null to clear. Needed for BMR, deficit and targets.",
    inputSchema: core.Profile.shape,
  }, tool(async (a) => { const u = await core.updateProfile(await U(), a, actor); const p = await core.progress(u, 7); return { profile: p.profile, goal: p.goal }; }));

  s.registerTool("update_entry", {
    title: "Update entry",
    description: "Correct fields of an existing entry (get its id from get_day_summary). Send only the fields to change, e.g. {kcal: 450}.",
    inputSchema: { kind, id: z.number().int(), changes: changes },
  }, tool(async ({ kind, id, changes }) => core.updateEntry(await U(), kind, id, changes, actor)));

  s.registerTool("delete_entry", {
    title: "Delete entry",
    description: "Delete an entry by kind and id (get the id from get_day_summary). Confirm with the user first if unclear which entry is meant.",
    inputSchema: { kind, id: z.number().int() },
  }, tool(async ({ kind, id }) => core.deleteEntry(await U(), kind, id, actor)));

  const FavIn = { name: z.string().min(1).max(200), kcal: z.number().min(0).max(10000), protein: z.number().min(0).max(1000).default(0), carbs: z.number().min(0).max(2000).default(0), fat: z.number().min(0).max(1000).default(0), fiber: z.number().min(0).max(500).optional(), sugar: z.number().min(0).max(1000).optional() };
  s.registerTool("save_favorite", {
    title: "Save favorite meal",
    description: "Save or update a favorite meal with exact values for ONE portion (e.g. the user's usual breakfast). Favorites are reused with log_favorite and make logging more precise than estimates.",
    inputSchema: FavIn,
  }, tool(async (a) => core.saveFavorite(await U(), a, actor)));
  s.registerTool("list_favorites", { title: "List favorites", description: "List the user's favorite meals (most used first).", inputSchema: {} }, tool(async () => core.listFavorites(await U())));
  s.registerTool("log_favorite", {
    title: "Log favorite",
    description: `Log a saved favorite by name (case-insensitive, unique partial match is enough). portions scales all values (default 1). ${when}`,
    inputSchema: { name: z.string().min(1).max(200), portions: z.number().min(0.1).max(20).default(1), day: core.D.optional(), time: z.string().regex(/^\d{2}:\d{2}$/).optional() },
  }, tool(async ({ name, portions, day, time }) => { const u = await U(); const added = await core.logFavorite(u, name, portions, day, time, "mcp", actor); return { added, day: await core.brief(u, added.day as string) }; }));
  s.registerTool("delete_favorite", { title: "Delete favorite", description: "Delete a favorite by id (see list_favorites).", inputSchema: { id: z.number().int() } }, tool(async ({ id }) => core.deleteFavorite(await U(), id, actor)));
  s.registerTool("frequent_meals", {
    title: "Frequent meals",
    description: "Meals the user ate at least twice in the last 90 days that are not favorites yet, with average values. Offer to save useful ones with save_favorite.",
    inputSchema: { limit: z.number().int().min(1).max(20).default(8) },
  }, tool(async ({ limit }) => core.frequentMeals(await U(), limit)));

  return s;
}

// Stateless: pro Request ein Server, der fest an den Nutzer des Tokens gebunden ist.
export async function handleMcp(req: IncomingMessage, res: ServerResponse, userId: number, body: unknown) {
  const server = buildServer(userId);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => { transport.close(); server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
