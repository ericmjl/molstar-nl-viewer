/**
 * Command schema for NL → Mol* actions.
 * Zod schema for Vercel AI SDK; TypeScript type exported for executor.
 */
import { z } from 'zod';

const representationType = z.enum([
  'cartoon',
  'ball-and-stick',
  'sticks',
  'surface',
  'ribbon',
  'point',
  'gaussian-surface',
]);

export const commandSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('load'),
    params: z.object({ source: z.literal('pdb'), id: z.string() }),
  }),
  z.object({
    action: z.literal('select'),
    params: z
      .object({
        query: z.string().optional(),
        queryType: z.enum(['idList', 'preset']).optional(),
        preset: z.string().optional(),
      })
      .refine(
        (p) =>
          (typeof p.preset === 'string' && p.preset.trim() !== '') ||
          (typeof p.query === 'string' && p.query.trim() !== ''),
        { message: 'select must have non-empty preset or query' }
      ),
  }),
  z.object({
    action: z.literal('focus'),
    params: z.object({ selectionRef: z.literal('last').optional() }).optional(),
  }),
  z.object({
    action: z.literal('zoom'),
    params: z.object({ selectionRef: z.literal('last').optional() }).optional(),
  }),
  z.object({
    action: z.literal('color_selection'),
    params: z.object({
      color: z.string(),
      selectionRef: z.literal('last').optional(),
      preset: z.string().optional(),
    }),
  }),
  z.object({
    action: z.literal('set_representation'),
    params: z.object({
      type: representationType,
      selectionRef: z.literal('last').optional(),
      preset: z.string().optional(),
    }),
  }),
  z.object({
    action: z.literal('set_background'),
    params: z.object({ color: z.string() }),
  }),
  z.object({
    action: z.literal('measure_distance'),
    params: z.object({
      residueA: z.string().describe('Residue spec: chain + number, e.g. "A 45"'),
      residueB: z.string().describe('Residue spec: chain + number, e.g. "A 120"'),
    }),
  }),
  z.object({
    action: z.literal('measure_distances'),
    params: z.object({}).optional(),
  }),
  z.object({
    action: z.literal('reset_view'),
    params: z.object({}).optional(),
  }),
]);

export type Command = z.infer<typeof commandSchema>;

export type RepresentationType = z.infer<typeof representationType>;

/** Named colors we support (CSS names + hex). */
export const COLOR_NAMES: Record<string, number> = {
  red: 0xff0000,
  blue: 0x0000ff,
  green: 0x00ff00,
  yellow: 0xffff00,
  orange: 0xffa500,
  purple: 0x800080,
  cyan: 0x00ffff,
  magenta: 0xff00ff,
  white: 0xffffff,
  black: 0x000000,
  gray: 0x808080,
  grey: 0x808080,
};

export function parseColor(nameOrHex: string): number | null {
  const lower = nameOrHex.toLowerCase().trim();
  if (COLOR_NAMES[lower] !== undefined) return COLOR_NAMES[lower];
  const hex = nameOrHex.replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(hex)) return parseInt(hex, 16);
  return null;
}
