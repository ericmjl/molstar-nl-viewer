# Mol* NL Viewer

Control a macromolecular structure viewer with **natural language**: load a PDB, select helices or cysteines, color them, show as sticks or cartoon—no clicking through menus.

## Setup

```bash
npm install
```

**Groq (recommended):** Put your Groq API key in `.env.local` (this file is gitignored):

```bash
VITE_GROQ_API_KEY=gsk_your_key_here
```

The app will use Groq when this variable is set. Otherwise, add your **OpenAI API key** in the app UI (stored in `localStorage`).

## Run

```bash
npm run dev
```

Open http://localhost:5173. In the left panel, enter your OpenAI API key once, then type what you want in natural language.

## Examples

- **Load 3PTB** — loads PDB 3PTB from RCSB
- **Select all alpha helices and color them red**
- **Select cysteines and show them as sticks in blue**
- **Color the protein blue and set background to black**
- **Focus on the ligand** / **Zoom to chain A**
- **Reset view**

## How it works

1. Your text is sent to OpenAI (e.g. gpt-4o-mini) via the **Vercel AI SDK** (`generateText` + `Output.object`). The expected response shape is defined with **Zod** (a single object `{ commands: Command[] }`), so the SDK handles structured output and validation—no manual JSON parsing.
2. The model returns a typed list of commands (load, select, color_selection, set_representation, focus, zoom, set_background, reset_view).
3. The app runs them against the [Mol*](https://github.com/molstar/molstar) plugin API: load PDB from RCSB, apply preset selections (helices, cysteines, etc.), overpaint colors, add representations, focus/zoom.

Selections use Mol*’s built-in presets (e.g. `StructureSelectionQueries.helix`, `ResidueQuery` for CYS) and id-list compilation for chain/residue ranges.

## Build

```bash
npm run build
npm run preview   # serve dist/
```

## Debugging

**Always check the Browser console** (Cursor’s @Browser or DevTools → Console) when something fails or looks wrong. Errors from the Mol* plugin, the Vercel AI SDK, or the executor will show there.

## Movies

Making movies (e.g. rotating view, state snapshots) is planned for a later iteration.
