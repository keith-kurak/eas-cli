import { ActionConfig, ActionConfigZ } from '@expo/eas-build-job';
import {
  buildActionCatalogFromStepsAsync,
  isLocalActionPathWithinProject,
  resolveLocalActionPath,
} from '@expo/steps';
import { promises as fs } from 'fs';
import path from 'path';
import * as YAML from 'yaml';
import { ZodError, z } from 'zod';

import Log from '../../log';

export async function validateWorkflowLocalActionsAsync(
  parsedYaml: any,
  projectDir: string
): Promise<void> {
  const steps = stepsFromWorkflow(parsedYaml);

  await buildActionCatalogFromStepsAsync({
    rootSteps: steps,
    loadAction: ref => loadLocalActionConfigAsync(projectDir, ref),
    onCycleDetected: cyclePath =>
      new Error(
        `The workflow references local actions that form a cycle: ${cyclePath.join(' -> ')}. An action cannot reference itself, directly or indirectly.`
      ),
  });
}

async function loadLocalActionConfigAsync(projectDir: string, ref: string): Promise<ActionConfig> {
  const actionPath = resolveLocalActionPath(projectDir, ref);
  if (!isLocalActionPathWithinProject(projectDir, actionPath)) {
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
    Log.debug(`Validated local action "${ref}"`);
    return config;
  }

  throw new Error(
    `The workflow references local actions that do not exist: "${ref}". A local action is resolved from an "action.yml" (or "action.yaml") file at the referenced path relative to the EAS project root (the directory containing eas.json, e.g. "apps/mobile" in a monorepo). The recommended convention is to keep actions under ".eas/actions/<name>" and reference them as "uses: ./.eas/actions/<name>".`
  );
}

function stepsFromWorkflow(parsedYaml: any): any[] {
  const jobs = parsedYaml?.jobs;
  if (!jobs || typeof jobs !== 'object') {
    return [];
  }
  return Object.values(jobs).flatMap((job: any) => (Array.isArray(job?.steps) ? job.steps : []));
}
