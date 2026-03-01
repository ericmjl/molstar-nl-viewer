/**
 * Execute NL-derived commands against the Mol* plugin.
 */
import type { PluginContext } from 'molstar/lib/mol-plugin/context';
import { compileIdListSelection } from 'molstar/lib/mol-script/util/id-list';
import {
  StructureSelectionQueries,
  ResidueQuery,
  type StructureSelectionQuery,
} from 'molstar/lib/mol-plugin-state/helpers/structure-selection-query';
import { StructureSelection } from 'molstar/lib/mol-model/structure/query/selection';
import { Task } from 'molstar/lib/mol-task';
import { setStructureOverpaint } from 'molstar/lib/mol-plugin-state/helpers/structure-overpaint';
import { PluginCommands } from 'molstar/lib/mol-plugin/commands';
import { Color } from 'molstar/lib/mol-util/color';
import type { Command, RepresentationType } from './commands';
import { parseColor } from './commands';

export type PluginRef = PluginContext;

const PRESET_SELECTION: Record<string, StructureSelectionQuery> = {
  helix: StructureSelectionQueries.helix,
  helices: StructureSelectionQueries.helix,
  'alpha helix': StructureSelectionQueries.helix,
  'alpha helices': StructureSelectionQueries.helix,
  beta: StructureSelectionQueries.beta,
  'beta sheets': StructureSelectionQueries.beta,
  sheet: StructureSelectionQueries.beta,
  cysteines: ResidueQuery([['CYS'], 'Cysteine'], 'Residue', 100),
  cysteine: ResidueQuery([['CYS'], 'Cysteine'], 'Residue', 100),
  protein: StructureSelectionQueries.protein,
  ligand: StructureSelectionQueries.ligand,
  water: StructureSelectionQueries.water,
  polymer: StructureSelectionQueries.polymer,
  all: StructureSelectionQueries.all,
};

function getCurrentStructureRef(plugin: PluginContext) {
  const structures = plugin.managers.structure.hierarchy.current.structures;
  return structures[0];
}

function getCurrentStructureData(plugin: PluginContext) {
  const ref = getCurrentStructureRef(plugin);
  return ref?.cell?.obj?.data;
}

/**
 * Mol*'s built-in `fromSelectionQuery` fires a Task but doesn't return the
 * Promise, so callers can't await it. This helper replicates the same logic
 * but properly awaits the query so the selection is set before we return.
 */
async function awaitableSelectionQuery(
  plugin: PluginContext,
  modifier: 'set' | 'add' | 'remove' | 'intersect',
  query: StructureSelectionQuery
): Promise<void> {
  await plugin.runTask(
    Task.create('Structure Selection', async (runtime) => {
      const structures = plugin.managers.structure.hierarchy.current.structures;
      for (const s of structures) {
        const data = s.cell?.obj?.data;
        if (!data) continue;
        const selection = await query.getSelection(plugin, runtime, data);
        const loci = StructureSelection.toLociWithSourceUnits(selection);
        plugin.managers.structure.selection.fromLoci(modifier, loci);
      }
    })
  );
}

export async function runCommand(
  plugin: PluginContext,
  command: Command,
  log: (msg: string, isError?: boolean) => void
): Promise<void> {
  try {
    switch (command.action) {
      case 'load': {
        const { id } = command.params;
        const url = `https://files.rcsb.org/download/${id.toUpperCase()}.cif`;
        log(`Loading ${id} from RCSB...`);
        const data = await plugin.builders.data.download(
          { url },
          { state: { isGhost: true } }
        );
        const trajectory = await plugin.builders.structure.parseTrajectory(
          data,
          'mmcif'
        );
        await plugin.builders.structure.hierarchy.applyPreset(
          trajectory,
          'default'
        );
        log(`Loaded ${id}.`);
        return;
      }

      case 'select': {
        const { query, queryType, preset } = command.params;
        const structureRef = getCurrentStructureRef(plugin);
        if (!structureRef) {
          log('No structure loaded. Load a PDB first.', true);
          return;
        }
        const usePreset = queryType === 'preset' || preset != null;
        const key = (preset ?? query ?? '').toString().toLowerCase().trim();
        if (usePreset || key) {
          const selQuery = PRESET_SELECTION[key];
          if (selQuery) {
            await awaitableSelectionQuery(plugin, 'set', selQuery);
            log(`Selected: ${key}.`);
            return;
          }
        }
        if (queryType === 'idList' && query) {
          const compiled = compileIdListSelection(query, 'auth');
          plugin.managers.structure.selection.fromCompiledQuery('set', compiled);
          log(`Selected: ${query}.`);
          return;
        }
        log(`Unknown preset or missing query: ${key || '(none)'}. Try: helix, helices, alpha helices, beta, beta sheets, cysteines, protein, ligand, all.`, true);
        return;
      }

      case 'focus':
      case 'zoom': {
        const structureData = getCurrentStructureData(plugin);
        if (!structureData) {
          log('No structure loaded.', true);
          return;
        }
        const loci = plugin.managers.structure.selection.getLoci(structureData);
        if (loci.kind === 'empty-loci') {
          log('Nothing selected. Select something first (e.g. helices, cysteines).', true);
          return;
        }
        plugin.managers.structure.focus.setFromLoci(loci);
        plugin.managers.camera.focusLoci(loci);
        log(command.action === 'focus' ? 'Focused selection.' : 'Zoomed to selection.');
        return;
      }

      case 'color_selection': {
        const { color: colorParam } = command.params;
        const structureRef = getCurrentStructureRef(plugin);
        if (!structureRef) {
          log('No structure loaded.', true);
          return;
        }
        const structureData = getCurrentStructureData(plugin);
        if (!structureData) return;
        const loci = plugin.managers.structure.selection.getLoci(structureData);
        if (loci.kind === 'empty-loci') {
          log('Nothing selected. Select something first.', true);
          return;
        }
        const hex = parseColor(colorParam);
        if (hex === null) {
          log(`Unknown color: ${colorParam}. Use a name (red, blue, …) or hex (e.g. #ff0000).`, true);
          return;
        }
        // Use this structure's components so overpaint targets the right representations
        const components = structureRef.components ?? [];
        if (components.length === 0) {
          log('No structure components found.', true);
          return;
        }
        const lociGetter = async () => loci;
        // Apply to all representations (no type filter) so cartoon helices get colored
        await setStructureOverpaint(plugin, components, Color(hex), lociGetter);
        log(`Colored selection ${colorParam}.`);
        return;
      }

      case 'set_representation': {
        const structureRef = getCurrentStructureRef(plugin);
        if (!structureRef) {
          log('No structure loaded.', true);
          return;
        }
        const { type } = command.params;
        const preset = (command.params.preset ?? 'all').toLowerCase();
        const selQuery = PRESET_SELECTION[preset] ?? StructureSelectionQueries.all;
        const comp = await plugin.builders.structure.tryCreateComponentFromSelection(
          structureRef.cell,
          selQuery,
          `rep-${type}-${Date.now()}`,
          { label: `${type} (${preset})` }
        );
        if (!comp) {
          log('Could not create component for representation.', true);
          return;
        }
        const typeMap: Record<RepresentationType, 'cartoon' | 'ball-and-stick' | 'point' | 'gaussian-surface'> = {
          cartoon: 'cartoon',
          'ball-and-stick': 'ball-and-stick',
          sticks: 'ball-and-stick',
          surface: 'gaussian-surface',
          ribbon: 'cartoon',
          point: 'point',
          'gaussian-surface': 'gaussian-surface',
        };
        const repType = typeMap[type] ?? 'ball-and-stick';
        await plugin.builders.structure.representation.addRepresentation(comp, {
          type: repType,
          color: 'uniform',
          colorParams: { value: Color(0x0099ff) },
        });
        log(`Added ${type} representation for ${preset}.`);
        return;
      }

      case 'set_background': {
        const hex = parseColor(command.params.color);
        if (hex === null) {
          log(`Unknown color: ${command.params.color}.`, true);
          return;
        }
        const renderer = plugin.canvas3d?.props.renderer;
        if (renderer) {
          PluginCommands.Canvas3D.SetSettings(plugin, {
            settings: {
              renderer: { ...renderer, backgroundColor: Color(hex) },
            },
          });
          log(`Background set to ${command.params.color}.`);
        }
        return;
      }

      case 'reset_view': {
        plugin.managers.camera.reset();
        log('View reset.');
        return;
      }

      default: {
        const _: never = command;
        log(`Unknown action: ${(_ as Command).action}`, true);
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log(`Error: ${msg}`, true);
    throw err;
  }
}

export async function runCommands(
  plugin: PluginContext,
  commands: Command[],
  log: (msg: string, isError?: boolean) => void
): Promise<void> {
  for (const cmd of commands) {
    await runCommand(plugin, cmd, log);
  }
}
