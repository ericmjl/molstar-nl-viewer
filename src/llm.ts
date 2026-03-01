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
- select: preset can be helices, helix, alpha helices, beta, beta sheets, sheet, cysteines, cysteine, protein, ligand, water, polymer, all. Or use queryType "idList" with query like "A 12-200" for chain and residue range. You MUST set either "preset" or "query" (non-empty) for every select. Use exact preset strings: "alpha helices", "helices", "beta", "beta sheets".
- color_selection: color the current selection. Params: color (red, blue, green, yellow, orange, purple, cyan, magenta, white, black, or hex #ff0000).
- set_representation: show a subset as a representation. Params: type (cartoon, ball-and-stick, sticks, surface, ribbon, point, gaussian-surface), preset (same as select).
- focus or zoom: focus/zoom to current selection. No params.
- set_background: params color (same as color_selection).
- reset_view: no params.

Rules:
- One user message can produce multiple commands (e.g. "load 3PTB and color helices red" → load, select helices, color_selection red).
- For "color X Y", first select X (preset or id list), then color_selection with color Y. When the user asks to color DIFFERENT things different colors (e.g. "color helices red, beta sheets yellow"), you MUST emit a select before EACH color: first select with preset for the first target (e.g. "alpha helices"), then color_selection, then select with preset for the second target (e.g. "beta sheets"), then color_selection. Never emit a select without preset or query. Example for "color helices red, beta sheets yellow": [{"action":"select","params":{"queryType":"preset","preset":"alpha helices"}},{"action":"color_selection","params":{"color":"red"}},{"action":"select","params":{"queryType":"preset","preset":"beta sheets"}},{"action":"color_selection","params":{"color":"yellow"}}].
- For "show X as sticks", use set_representation with type sticks or ball-and-stick and preset X.
- PDB IDs are 4 alphanumeric characters; use uppercase.
- Output ONLY a single JSON object: {"commands": [ ... ]}. No markdown, no code fence, no explanation. Each command must have "action" and, when needed, "params". For select with presets use "queryType": "preset" and "preset": "helices" (or "alpha helices", "beta", "beta sheets", cysteines, etc.).`;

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
