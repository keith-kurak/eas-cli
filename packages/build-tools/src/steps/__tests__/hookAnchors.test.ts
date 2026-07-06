import { HOOK_ANCHOR_ID_BY_FUNCTION_ID } from '@expo/eas-build-job';
import { StepsConfigParser } from '@expo/steps';

import {
  createCustomBuildContextMock,
  createGlobalContextMock,
} from '../../__tests__/utils/context';
import { getEasFunctionGroups } from '../easFunctionGroups';
import { getEasFunctions } from '../easFunctions';

jest.mock('fs');

const ANCHOR_FUNCTION_IDS = Object.keys(HOOK_ANCHOR_ID_BY_FUNCTION_ID);

describe('hook anchor registry consistency', () => {
  it('every registry functionId names a registered eas function', () => {
    const functionIds = getEasFunctions(createCustomBuildContextMock()).map(buildFunction =>
      buildFunction.getFullId()
    );
    for (const functionId of ANCHOR_FUNCTION_IDS) {
      expect(functionIds).toContain(functionId);
    }
  });

  it('no function group id collides with an anchored functionId', () => {
    // Group lookup shadows function lookup in StepsConfigParser, so a
    // collision would silently unbind the anchor.
    const functionGroupIds = getEasFunctionGroups(createCustomBuildContextMock()).map(
      functionGroup => functionGroup.getFullId()
    );
    for (const functionId of ANCHOR_FUNCTION_IDS) {
      expect(functionGroupIds).not.toContain(functionId);
    }
  });

  it('inserts hooks inside a uses: eas/build expansion', async () => {
    // This is the guard against a semantically stale registry mapping — the
    // functionId existence test alone cannot catch a mapping that no longer
    // corresponds to what the group actually expands to.
    const customBuildCtx = createCustomBuildContextMock();
    const globalContext = createGlobalContextMock({});
    const parser = new StepsConfigParser(globalContext, {
      steps: [{ uses: 'eas/build' }],
      hooks: {
        before_install_node_modules: [{ run: 'echo before', id: 'before-hook' }],
        after_install_node_modules: [{ run: 'echo after', id: 'after-hook' }],
      },
      externalFunctions: getEasFunctions(customBuildCtx),
      externalFunctionGroups: getEasFunctionGroups(customBuildCtx),
    });
    const workflow = await parser.parseAsync();

    const stepKeys = workflow.buildSteps.map(step => step.sourceFunction?.getFullId() ?? step.id);
    const installIndex = stepKeys.indexOf('eas/install_node_modules');
    expect(installIndex).toBeGreaterThanOrEqual(1);
    expect(workflow.buildSteps[installIndex - 1].id).toBe('before-hook');
    expect(workflow.buildSteps[installIndex + 1].id).toBe('after-hook');
    expect(workflow.buildSteps[installIndex + 1].runAfterStep).toBe(
      workflow.buildSteps[installIndex]
    );
  });
});
