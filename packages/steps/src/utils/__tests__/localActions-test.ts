import { ActionConfigZ } from '@expo/eas-build-job';
import path from 'path';

import {
  buildActionCatalogFromStepsAsync,
  isActionReference,
  isLocalActionPathWithinProject,
  parseActionReference,
  resolveLocalActionPath,
} from '../localActions';

describe(parseActionReference, () => {
  it('parses local action references', () => {
    expect(parseActionReference('./.eas/actions/setup')).toBe('./.eas/actions/setup');
  });

  it('normalizes local action references', () => {
    expect(parseActionReference('  ./.eas/actions/setup/  ')).toBe('./.eas/actions/setup');
  });

  it('returns null for built-in function ids', () => {
    expect(parseActionReference('eas/build')).toBeNull();
  });

  it('returns null for degenerate refs with no path segment', () => {
    expect(parseActionReference('./')).toBeNull();
    expect(parseActionReference('  ./  ')).toBeNull();
  });
});

describe(isActionReference, () => {
  it('returns true for local action references', () => {
    expect(isActionReference('./.eas/actions/setup')).toBe(true);
  });

  it('returns false for built-in function ids', () => {
    expect(isActionReference('eas/build')).toBe(false);
  });

  it('returns false for degenerate refs with no path segment', () => {
    expect(isActionReference('./')).toBe(false);
  });
});

describe(buildActionCatalogFromStepsAsync, () => {
  const onCycleDetected = (): Error => new Error('cycle');

  it('loads referenced actions transitively', async () => {
    const catalog = await buildActionCatalogFromStepsAsync({
      rootSteps: [{ uses: './.eas/actions/outer', id: 'outer' }],
      onCycleDetected,
      loadAction: async ref => {
        if (ref === './.eas/actions/outer') {
          return ActionConfigZ.parse({
            runs: { steps: [{ uses: './.eas/actions/inner' }] },
          });
        }
        if (ref === './.eas/actions/inner') {
          return ActionConfigZ.parse({
            runs: { steps: [{ run: 'echo inner' }] },
          });
        }
        throw new Error(`missing ${ref}`);
      },
    });

    expect(Object.keys(catalog).sort()).toEqual(['./.eas/actions/inner', './.eas/actions/outer']);
  });

  it('detects cycles while loading', async () => {
    await expect(
      buildActionCatalogFromStepsAsync({
        rootSteps: [{ uses: './.eas/actions/a', id: 'a' }],
        onCycleDetected,
        loadAction: async ref => {
          if (ref === './.eas/actions/a') {
            return ActionConfigZ.parse({
              runs: { steps: [{ uses: './.eas/actions/b' }] },
            });
          }
          if (ref === './.eas/actions/b') {
            return ActionConfigZ.parse({
              runs: { steps: [{ uses: './.eas/actions/a' }] },
            });
          }
          throw new Error(`missing ${ref}`);
        },
      })
    ).rejects.toThrow(/cycle/i);
  });

  it('collects normalized action references from steps', async () => {
    const loadedRefs: string[] = [];
    await buildActionCatalogFromStepsAsync({
      rootSteps: [{ uses: './.eas/actions/setup/' }, { uses: 'eas/build' }, { run: 'echo hi' }],
      onCycleDetected,
      loadAction: async ref => {
        loadedRefs.push(ref);
        return ActionConfigZ.parse({ runs: { steps: [{ run: 'echo setup' }] } });
      },
    });
    expect(loadedRefs).toEqual(['./.eas/actions/setup']);
  });
});

describe(resolveLocalActionPath, () => {
  const projectRoot = path.resolve('/tmp/project');

  it('resolves a reference under the conventional .eas/actions directory', () => {
    expect(resolveLocalActionPath(projectRoot, './.eas/actions/setup')).toBe(
      path.join(projectRoot, '.eas', 'actions', 'setup')
    );
  });

  it('resolves an arbitrary GitHub Actions style path within the project', () => {
    expect(resolveLocalActionPath(projectRoot, './internal-actions/deploy')).toBe(
      path.join(projectRoot, 'internal-actions', 'deploy')
    );
  });
});

describe(isLocalActionPathWithinProject, () => {
  const projectRoot = path.resolve('/tmp/project');

  it('returns true for paths within the project', () => {
    expect(
      isLocalActionPathWithinProject(
        projectRoot,
        resolveLocalActionPath(projectRoot, './.eas/actions/setup')
      )
    ).toBe(true);
  });

  it('returns false when the reference escapes the project root via ..', () => {
    expect(
      isLocalActionPathWithinProject(
        projectRoot,
        resolveLocalActionPath(projectRoot, './../secrets')
      )
    ).toBe(false);
  });

  it('returns false when the reference resolves to the project root itself', () => {
    expect(
      isLocalActionPathWithinProject(projectRoot, resolveLocalActionPath(projectRoot, './'))
    ).toBe(false);
  });
});
