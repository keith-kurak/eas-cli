import { bunyan } from '@expo/logger';
import { ActionCatalog, ActionConfig, ActionConfigZ } from '@expo/eas-build-job';
import {
  buildActionCatalogFromStepsAsync,
  isLocalActionPathWithinProject,
  resolveLocalActionPath,
} from '@expo/steps';
import fs from 'fs/promises';
import path from 'path';
import YAML from 'yaml';
import { ZodError, z } from 'zod';

async function loadLocalActionConfigAsync(
  projectRoot: string,
  ref: string,
  { logger }: { logger?: bunyan } = {}
): Promise<ActionConfig> {
  const actionPath = resolveLocalActionPath(projectRoot, ref);
  if (!isLocalActionPathWithinProject(projectRoot, actionPath)) {
    throw new Error(
      `Local action "${ref}" resolves to a path outside of the EAS project directory. Local actions must be referenced by a path relative to the EAS project root (the directory containing eas.json) and cannot escape it.`
    );
  }

  for (const ext of ['yml', 'yaml'] as const) {
    const absolutePath = path.join(actionPath, `action.${ext}`);
    let rawContents: string;
    try {
      rawContents = await fs.readFile(absolutePath, 'utf-8');
    } catch {
      continue;
    }
    const parsed = YAML.parse(rawContents);
    let config: ActionConfig;
    try {
      config = ActionConfigZ.parse(parsed);
    } catch (err) {
      if (err instanceof ZodError) {
        throw new Error(`Invalid action "${ref}": ${z.prettifyError(err)}`);
      }
      throw err;
    }
    logger?.debug(`Loaded local action "${ref}" from ${path.relative(projectRoot, absolutePath)}`);
    return config;
  }

  throw new Error(
    `Local action "${ref}" was referenced by a step but no such action exists. A local action is resolved from an "action.yml" (or "action.yaml") file at the referenced path relative to the EAS project root (e.g. "uses: ${ref}" resolves "${ref}/action.yml"). The recommended convention is to keep actions under ".eas/actions/<name>".`
  );
}

export async function buildActionCatalogAsync(
  projectRoot: string,
  { steps, logger }: { steps: readonly unknown[]; logger?: bunyan }
): Promise<ActionCatalog> {
  return buildActionCatalogFromStepsAsync({
    rootSteps: steps,
    loadAction: ref => loadLocalActionConfigAsync(projectRoot, ref, { logger }),
    onCycleDetected: cyclePath =>
      new Error(
        `Detected a cycle while expanding actions: ${cyclePath.join(' -> ')}. An action cannot reference itself, directly or indirectly.`
      ),
  });
}
