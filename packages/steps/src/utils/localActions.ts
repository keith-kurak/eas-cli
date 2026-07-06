/**
 * Utilities for discovering local composite actions referenced via `uses:` in EAS
 * workflows (`.eas/workflows/*.yml`) or inline job step definitions.
 *
 * Local actions are referenced by their path relative to the EAS project root, e.g.
 * `uses: ./.eas/actions/<name>`, which resolves the action config at
 * `<project-root>/.eas/actions/<name>/action.{yml,yaml}`. Any `./`-prefixed path is
 * supported (GitHub Actions style), so actions can be organized freely, e.g.
 * `uses: ./internal-actions/deploy`. The recommended convention is to keep them under
 * `.eas/actions/<name>`. They are not supported in `.eas/build/*.yml` custom build
 * config files.
 */
import { ActionCatalog, ActionConfig } from '@expo/eas-build-job';
import path from 'path';

type ActionLoader = (ref: string) => Promise<ActionConfig>;

type BuildActionCatalogFromStepsOptions = {
  rootSteps: readonly unknown[];
  loadAction: ActionLoader;
  onCycleDetected: (cyclePath: string[]) => Error;
  onActionLoaded?: (ref: string, config: ActionConfig) => void;
};

/** Recognizes `./…` local action references in a `uses` value, distinct from built-in functions like `eas/build`. */
export function parseActionReference(uses: string): string | null {
  const trimmed = uses.trim();
  if (!trimmed.startsWith('./')) {
    return null;
  }
  let ref = trimmed;
  while (ref.length > 1 && ref.endsWith('/')) {
    ref = ref.slice(0, -1);
  }
  if (!ref.slice(2)) {
    return null;
  }
  return ref;
}

/** @see parseActionReference */
export function isActionReference(uses: string): boolean {
  return parseActionReference(uses) !== null;
}

/**
 * Resolves every local action a workflow depends on, including actions referenced by other actions.
 * `onCycleDetected` lets callers report dependency cycles in their own error format.
 */
export async function buildActionCatalogFromStepsAsync({
  rootSteps,
  loadAction,
  onActionLoaded,
  onCycleDetected,
}: BuildActionCatalogFromStepsOptions): Promise<ActionCatalog> {
  const catalog: ActionCatalog = {};
  const loaded = new Set<string>();

  const loadRecursiveAsync = async (ref: string, ancestry: string[]): Promise<void> => {
    if (ancestry.includes(ref)) {
      const cyclePath = [...ancestry, ref];
      throw onCycleDetected(cyclePath);
    }
    if (loaded.has(ref)) {
      return;
    }

    const config = await loadAction(ref);
    catalog[ref] = config;
    loaded.add(ref);
    onActionLoaded?.(ref, config);

    for (const nestedRef of collectActionReferencesFromSteps(config.runs.steps)) {
      await loadRecursiveAsync(nestedRef, [...ancestry, ref]);
    }
  };

  for (const ref of collectActionReferencesFromSteps(rootSteps)) {
    await loadRecursiveAsync(ref, []);
  }

  return catalog;
}

/** Locates an action's on-disk directory from its workflow reference. */
export function resolveLocalActionPath(projectRoot: string, ref: string): string {
  return path.resolve(projectRoot, ref);
}

/** Guards against local action paths that escape the project root via `..` traversal. */
export function isLocalActionPathWithinProject(projectRoot: string, actionPath: string): boolean {
  const relative = path.relative(projectRoot, actionPath);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function collectActionReferencesFromSteps(
  steps: readonly unknown[],
  into: Set<string> = new Set()
): Set<string> {
  for (const step of steps) {
    if (!step || typeof step !== 'object') {
      continue;
    }
    const uses = (step as { uses?: unknown }).uses;
    if (typeof uses === 'string') {
      const parsed = parseActionReference(uses);
      if (parsed) {
        into.add(parsed);
      }
    }
  }
  return into;
}
