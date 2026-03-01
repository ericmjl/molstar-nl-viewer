/**
 * Map natural language to viewer commands using the Vercel AI SDK.
 * Uses OpenRouter when VITE_OPENROUTER_API_KEY is set (with model dropdown), otherwise OpenAI.
 */
import { generateText, Output, NoObjectGeneratedError } from 'ai';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { createOpenAI } from '@ai-sdk/openai';
import { z } from 'zod';
import { commandSchema } from './commands';
import type { Command } from './commands';

const responseSchema = z.object({
  commands: z.array(commandSchema).describe('List of viewer commands to run in order'),
});

export type LLMProvider = 'openrouter' | 'openai';

/** OpenRouter models in dropdown — frontier & most popular (https://openrouter.ai/models?order=most-popular) */
export const OPENROUTER_MODELS = [
  { id: 'google/gemini-2.5-pro-preview', label: 'Gemini 2.5 Pro' },
  { id: 'google/gemini-2.5-flash-preview', label: 'Gemini 2.5 Flash' },
  { id: 'anthropic/claude-opus-4.6', label: 'Claude Opus 4.6' },
  { id: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4' },
  { id: 'anthropic/claude-3.5-sonnet', label: 'Claude 3.5 Sonnet' },
  { id: 'anthropic/claude-3-opus', label: 'Claude 3 Opus' },
  { id: 'openai/gpt-4o', label: 'GPT-4o' },
  { id: 'openai/gpt-4o-mini', label: 'GPT-4o mini' },
  { id: 'google/gemini-2.0-flash-001', label: 'Gemini 2.0 Flash' },
  { id: 'meta-llama/llama-3.3-70b-instruct', label: 'Llama 3.3 70B' },
  { id: 'minimax/minimax-m2.5', label: 'MiniMax M2.5' },
  { id: 'anthropic/claude-3-haiku', label: 'Claude 3 Haiku' },
] as const;

const SYSTEM = `You are a helper that turns natural language instructions for a molecular structure viewer into a list of commands.

CRITICAL: Every "select" command MUST have params with either "preset" (e.g. "alpha helices", "beta sheets") or "query" set to a non-empty string. Empty or missing preset/query is invalid and will break multi-step coloring.

Commands (one or more in order):
- load: load a PDB by ID (e.g. "load 3PTB", "open 1abc"). Params: source "pdb", id uppercase 4-char (e.g. 3PTB).
- select: preset can be (1) structure: helices, alpha helices, beta sheets, protein, ligand, water, polymer, all; (2) canonical amino acids by name: alanines, arginines, cysteines, glycines, histidines, serines, tryptophans, tyrosines, valines, etc. (all 20: ALA, ARG, ASN, ASP, CYS, GLN, GLU, GLY, HIS, ILE, LEU, LYS, MET, PHE, PRO, SER, THR, TRP, TYR, VAL); (3) unnatural/non-canonical residues: use the 3-letter (or 4-letter) residue code as preset, e.g. "MSE" (selenomethionine), "PTR" (phosphotyrosine), "SEC" (selenocysteine). "Trypsins" means tryptophans (preset "tryptophans"). Or use queryType "idList" with query like "A 12-200" for chain and residue range. You MUST set either "preset" or "query" (non-empty) for every select.
- color_selection: color the current selection. Params: color (red, blue, green, yellow, orange, purple, cyan, magenta, white, black, or hex #ff0000).
- set_representation: show a subset as a representation. Params: type (cartoon, ball-and-stick, sticks, surface, ribbon, point, gaussian-surface), preset (same as select).
- focus or zoom: focus/zoom to current selection. No params.
- set_background: params color (same as color_selection).
- measure_distance: distance between two residues. Params: residueA and residueB, each "CHAIN NUMBER" (e.g. "A 45", "A 120"). Use when the user names two specific residues.
- measure_distances: pairwise distances between all residues in the current selection. No params. Use when the user asks for "distances between all [X]" (e.g. "distances between all tryptophans", "pairwise distances between the three tryptophans"): first select X (e.g. preset "tryptophans"), then measure_distances.
- reset_view: no params.

Rules:
- One user message can produce multiple commands (e.g. "load 3PTB and color helices red" → load, select helices, color_selection red).
- For "color X Y", ALWAYS break into two steps: (1) select X (preset or id list), (2) color_selection with color Y. When the user says "color A then color B" (e.g. "color the whole protein surface green, then color trypsins green"), emit a select before EACH color: select first target (e.g. "protein" for whole protein), color_selection, then select second target (e.g. "tryptophans" for trypsins/TRP residues), color_selection. Never use "all" when the user names a specific subset (e.g. trypsins = tryptophans → preset "tryptophans"). Never emit a select without preset or query. Example "color protein surface green, then color tryptophans green": [{"action":"select","params":{"queryType":"preset","preset":"protein"}},{"action":"color_selection","params":{"color":"green"}},{"action":"select","params":{"queryType":"preset","preset":"tryptophans"}},{"action":"color_selection","params":{"color":"green"}}].
- For "show X as sticks", use set_representation with type sticks or ball-and-stick and preset X.
- For "distance between residue X and Y" (two specific residues), output measure_distance with residueA and residueB (e.g. "A 45", "A 120"). For "distances between all [X]" or "pairwise distances between the [X]" (e.g. all tryptophans, all cysteines), output select with preset for X (e.g. "tryptophans") then measure_distances (no params).
- PDB IDs are 4 alphanumeric characters; use uppercase.
- Output ONLY a single JSON object: {"commands": [ ... ]}. No markdown, no code fence, no explanation. Each command must have "action" and, when needed, "params". For select use "queryType": "preset" and "preset": structural name (helices, beta sheets, protein), amino acid name (cysteines, tryptophans), or 3-letter code for unnatural (MSE, PTR).`;

/** Try to parse raw model text as JSON and validate commands (fallback when schema validation fails). */
function parseFallback(raw: string): Command[] | null {
  try {
    const stripped = raw.replace(/^[\s\S]*?```(?:json)?\s*/i, '').replace(/\s*```[\s\S]*$/i, '').trim();
    const parsed = JSON.parse(stripped) as unknown;
    const arr = Array.isArray(parsed) ? parsed : (parsed as { commands?: unknown[] })?.commands;
    if (!Array.isArray(arr)) return null;
    const result: Command[] = [];
    for (const item of arr) {
      const parsedCmd = commandSchema.safeParse(item);
      if (parsedCmd.success) result.push(parsedCmd.data);
    }
    return result.length > 0 ? result : null;
  } catch {
    return null;
  }
}

export async function nlToCommands(
  userMessage: string,
  apiKey: string,
  options: { provider: LLMProvider; modelId?: string }
): Promise<Command[]> {
  const { provider, modelId } = options;
  const model =
    provider === 'openrouter'
      ? createOpenRouter({ apiKey })(modelId ?? 'openai/gpt-4o-mini')
      : createOpenAI({ apiKey })('gpt-4o-mini');

  try {
    const { output } = await generateText({
      model: model as any,
      system: SYSTEM,
      prompt: userMessage,
      temperature: 0.1,
      output: Output.object({ schema: responseSchema }),
    });
    const out = output as { commands: Command[] } | undefined;
    if (!out?.commands || !Array.isArray(out.commands)) {
      throw new Error('Model did not return a valid commands array');
    }
    return out.commands;
  } catch (err) {
    if (NoObjectGeneratedError.isInstance(err) && err.text) {
      const fallback = parseFallback(err.text);
      if (fallback) return fallback;
      throw new Error(
        `Response did not match schema. Raw response:\n${err.text.slice(0, 800)}${err.text.length > 800 ? '…' : ''}`
      );
    }
    throw err;
  }
}
