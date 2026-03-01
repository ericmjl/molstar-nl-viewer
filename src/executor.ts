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
import { StructureQuery } from 'molstar/lib/mol-model/structure/query/query';
import { StructureElement } from 'molstar/lib/mol-model/structure/structure/element';
import { StructureProperties } from 'molstar/lib/mol-model/structure/structure/properties';
import { Unit } from 'molstar/lib/mol-model/structure/structure/unit';
import { Task } from 'molstar/lib/mol-task';
import { setStructureOverpaint } from 'molstar/lib/mol-plugin-state/helpers/structure-overpaint';
import { PluginCommands } from 'molstar/lib/mol-plugin/commands';
import { Color } from 'molstar/lib/mol-util/color';
import type { Command, RepresentationType } from './commands';
import { parseColor } from './commands';

export type PluginRef = PluginContext;

/** Canonical amino acids: [code, name, plural form] */
const CANONICAL_AMINO_ACIDS: [string, string, string][] = [
  ['ALA', 'Alanine', 'alanines'],
  ['ARG', 'Arginine', 'arginines'],
  ['ASN', 'Asparagine', 'asparagines'],
  ['ASP', 'Aspartic acid', 'aspartic acids'],
  ['CYS', 'Cysteine', 'cysteines'],
  ['GLN', 'Glutamine', 'glutamines'],
  ['GLU', 'Glutamic acid', 'glutamic acids'],
  ['GLY', 'Glycine', 'glycines'],
  ['HIS', 'Histidine', 'histidines'],
  ['ILE', 'Isoleucine', 'isoleucines'],
  ['LEU', 'Leucine', 'leucines'],
  ['LYS', 'Lysine', 'lysines'],
  ['MET', 'Methionine', 'methionines'],
  ['PHE', 'Phenylalanine', 'phenylalanines'],
  ['PRO', 'Proline', 'prolines'],
  ['SER', 'Serine', 'serines'],
  ['THR', 'Threonine', 'threonines'],
  ['TRP', 'Tryptophan', 'tryptophans'],
  ['TYR', 'Tyrosine', 'tyrosines'],
  ['VAL', 'Valine', 'valines'],
];

function buildPresetSelection(): Record<string, StructureSelectionQuery> {
  const map: Record<string, StructureSelectionQuery> = {
    helix: StructureSelectionQueries.helix,
    helices: StructureSelectionQueries.helix,
    'alpha helix': StructureSelectionQueries.helix,
    'alpha helices': StructureSelectionQueries.helix,
    beta: StructureSelectionQueries.beta,
    'beta sheets': StructureSelectionQueries.beta,
    sheet: StructureSelectionQueries.beta,
    protein: StructureSelectionQueries.protein,
    ligand: StructureSelectionQueries.ligand,
    water: StructureSelectionQueries.water,
    polymer: StructureSelectionQueries.polymer,
    all: StructureSelectionQueries.all,
  };
  for (const [code, name, plural] of CANONICAL_AMINO_ACIDS) {
    const q = ResidueQuery([[code], name], 'Residue', 100);
    map[code] = q;
    map[code.toLowerCase()] = q;
    map[name.toLowerCase()] = q;
    map[plural] = q;
  }
  return map;
}

const PRESET_SELECTION = buildPresetSelection();

/** Match 3–4 letter residue codes (e.g. MSE, PTR) for unnatural residues */
const RESIDUE_CODE_REGEX = /^[A-Z0-9]{2,4}$/i;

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
        const rawKey = (preset ?? query ?? '').toString().trim();
        const key = rawKey.toLowerCase();
        if (usePreset || rawKey) {
          let selQuery = PRESET_SELECTION[key];
          if (!selQuery && RESIDUE_CODE_REGEX.test(rawKey)) {
            const code = rawKey.length <= 4 ? rawKey.toUpperCase() : rawKey;
            selQuery = ResidueQuery([[code], code], 'Residue', 100);
          }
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
        log(`Unknown preset or missing query: ${key || '(none)'}. Try: helix, beta sheets, protein, ligand, all; or any canonical amino acid (e.g. cysteines, tryptophans, serines); or a 3-letter residue code for non-canonical (e.g. MSE, PTR).`, true);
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

      case 'measure_distance': {
        const structureData = getCurrentStructureData(plugin);
        if (!structureData) {
          log('No structure loaded. Load a PDB first.', true);
          return;
        }
        const { residueA, residueB } = command.params;
        const queryA = compileIdListSelection(residueA.trim(), 'auth');
        const queryB = compileIdListSelection(residueB.trim(), 'auth');
        const selA = StructureQuery.run(queryA, structureData);
        const selB = StructureQuery.run(queryB, structureData);
        const lociA = StructureSelection.toLociWithSourceUnits(selA);
        const lociB = StructureSelection.toLociWithSourceUnits(selB);
        if (StructureElement.Loci.isEmpty(lociA)) {
          log(`Residue not found: ${residueA}. Use format "A 45" (chain + number).`, true);
          return;
        }
        if (StructureElement.Loci.isEmpty(lociB)) {
          log(`Residue not found: ${residueB}. Use format "A 120" (chain + number).`, true);
          return;
        }
        const locA = StructureElement.Loci.getFirstLocation(lociA);
        const locB = StructureElement.Loci.getFirstLocation(lociB);
        if (!locA || !locB) {
          log('Could not get positions for distance.', true);
          return;
        }
        const dist = StructureElement.Location.distance(locA, locB);
        const distStr = dist.toFixed(2);
        log(`Distance ${residueA} — ${residueB}: ${distStr} Å`);
        return;
      }

      case 'measure_distances': {
        const structureData = getCurrentStructureData(plugin);
        if (!structureData) {
          log('No structure loaded. Load a PDB first.', true);
          return;
        }
        const loci = plugin.managers.structure.selection.getLoci(structureData);
        if (loci.kind === 'empty-loci') {
          log('Nothing selected. Select residues first (e.g. tryptophans, cysteines).', true);
          return;
        }
        if (StructureElement.Loci.isEmpty(loci)) {
          log('Nothing selected. Select residues first (e.g. tryptophans, cysteines).', true);
          return;
        }
        const residueLocs: { loc: StructureElement.Location; label: string }[] = [];
        const seen = new Set<string>();
        StructureElement.Loci.forEachLocation(loci, (l) => {
          if (!Unit.isAtomic(l.unit)) return;
          const ri = l.unit.residueIndex[l.element];
          const key = `${l.unit.id}-${ri}`;
          if (seen.has(key)) return;
          seen.add(key);
          const chainId = StructureProperties.chain.auth_asym_id(l);
          const seqId = StructureProperties.residue.auth_seq_id(l);
          residueLocs.push({
            loc: StructureElement.Location.clone(l),
            label: `${chainId} ${seqId}`,
          });
        });
        if (residueLocs.length < 2) {
          log(`Only ${residueLocs.length} residue(s) in selection. Select at least 2 (e.g. tryptophans).`, true);
          return;
        }
        for (let i = 0; i < residueLocs.length; i++) {
          for (let j = i + 1; j < residueLocs.length; j++) {
            const d = StructureElement.Location.distance(residueLocs[i].loc, residueLocs[j].loc);
            log(`Distance ${residueLocs[i].label} — ${residueLocs[j].label}: ${d.toFixed(2)} Å`);
          }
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
