import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { IncomingMessage, ServerResponse } from "node:http";
import * as core from "./core.ts";

const text = (v: unknown, isError = false) => ({ isError, content: [{ type: "text" as const, text: typeof v === "string" ? v : JSON.stringify(v) }] });
const tool = (fn: (a: any) => unknown) => async (a: any) => {
  try { return text(fn(a)); }
  catch (e) { return text(e instanceof z.ZodError ? "Invalid input: " + e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : (e as Error).message, true); }
};
const kind = z.enum(["meal", "activity", "weight"]);
// Ohne Defaults, damit ein Update nur die genannten Felder ändert
const num = z.number().min(0).max(10000).optional();
const changes = z.object({ day: core.D.optional(), time: z.string().regex(/^\d{2}:\d{2}$/).optional(), name: z.string().min(1).max(200).optional(), kcal: num, protein: num, carbs: num, fat: num, fiber: num, sugar: num, minutes: num, kg: z.number().min(20).max(400).optional(), source: z.enum(["user_exact", "llm_estimate"]).optional(), note: z.string().max(500).optional() });
const when = "day = YYYY-MM-DD and time = HH:MM in the user's timezone; both default to now. Resolve relative dates ('yesterday') yourself using the `today` value returned by get_day_summary.";

export function buildServer(userId: number) {
  const s = new McpServer({ name: "bilanz", version: "0.1.0" });
  const U = () => core.getUser(userId)!;

  s.registerTool("log_meal", {
    title: "Log meals",
    description: `Log one or more foods or dishes the user ate. Create one item per food/dish and estimate kcal and macros (grams) yourself unless the user gave exact values (then set source=user_exact). ${when} Returns updated daily totals; briefly confirm to the user what was logged, including that values are estimates.`,
    inputSchema: { items: z.array(core.Meal).min(1).max(20) },
  }, tool(({ items }) => { const u = U(); const added = items.map((i: unknown) => core.addEntry(u, "meal", i, "mcp")); return { added, days: [...new Set(added.map((a) => a.day))].map((d) => core.brief(u, d as string)) }; }));

  s.registerTool("log_activity", {
    title: "Log activity",
    description: `Log a workout or activity with its estimated energy burn in kcal (active calories above normal daily life). ${when}`,
    inputSchema: core.Activity.shape,
  }, tool((a) => { const u = U(); const added = core.addEntry(u, "activity", a, "mcp"); return { added, day: core.brief(u, added.day as string) }; }));

  s.registerTool("log_weight", {
    title: "Log weight",
    description: `Log a body weight measurement in kg. ${when}`,
    inputSchema: core.Weight.shape,
  }, tool((a) => { const u = U(); const added = core.addEntry(u, "weight", a, "mcp"); return { added, day: core.brief(u, added.day as string) }; }));

  s.registerTool("get_day_summary", {
    title: "Day summary",
    description: "Totals, calorie budget, deficit, macros and all entries (with ids) for one day, plus today's date and time. Use it to find ids before update_entry/delete_entry.",
    inputSchema: { day: core.D.optional() },
  }, tool(({ day }) => core.daySummary(U(), day)));

  s.registerTool("get_progress", {
    title: "Progress",
    description: "Weight trend, average deficit of the last 7 days, goal plan (required daily deficit, target kcal and macros) and which profile fields are still missing.",
    inputSchema: { days: z.number().int().min(7).max(365).default(30) },
  }, tool(({ days }) => core.progress(U(), days)));

  s.registerTool("set_goal", {
    title: "Set goal and profile",
    description: "Set or change the goal weight/date and profile data (sex m|f, height_cm, birth_year, activity_factor for daily life without workouts, e.g. 1.3, protein_per_kg, fat_pct, tz). Only send fields that should change; goal_kg/goal_date accept null to clear. Needed for BMR, deficit and targets.",
    inputSchema: core.Profile.shape,
  }, tool((a) => { const u = core.updateProfile(U(), a); return { profile: core.progress(u, 7).profile, goal: core.progress(u, 7).goal }; }));

  s.registerTool("update_entry", {
    title: "Update entry",
    description: "Correct fields of an existing entry (get its id from get_day_summary). Send only the fields to change, e.g. {kcal: 450}.",
    inputSchema: { kind, id: z.number().int(), changes: changes },
  }, tool(({ kind, id, changes }) => core.updateEntry(U(), kind, id, changes)));

  s.registerTool("delete_entry", {
    title: "Delete entry",
    description: "Delete an entry by kind and id (get the id from get_day_summary). Confirm with the user first if unclear which entry is meant.",
    inputSchema: { kind, id: z.number().int() },
  }, tool(({ kind, id }) => core.deleteEntry(U(), kind, id)));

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
