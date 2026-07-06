import { ActionCatalog, ActionConfigZ, Step } from '@expo/eas-build-job';
import { createGlobalContextMock } from './utils/context';
import { getErrorAsync } from './utils/error';
import { BuildFunction } from '../BuildFunction';
import { BuildFunctionGroup } from '../BuildFunctionGroup';
import { BuildStepStatus } from '../BuildStep';
import { BuildStepInput, BuildStepInputValueTypeName } from '../BuildStepInput';
import { BuildStepOutput } from '../BuildStepOutput';
import { StepsConfigParser } from '../StepsConfigParser';
import { BuildWorkflow } from '../BuildWorkflow';
import { BuildConfigError } from '../errors';

const SETUP = './.eas/actions/setup';

function makeCatalog(entries: Record<string, unknown>): ActionCatalog {
  const catalog: ActionCatalog = {};
  for (const [ref, raw] of Object.entries(entries)) {
    catalog[ref] = ActionConfigZ.parse(raw);
  }
  return catalog;
}

async function parseActions(options: {
  catalog?: Record<string, unknown>;
  steps: Step[];
  externalFunctions?: BuildFunction[];
  externalFunctionGroups?: BuildFunctionGroup[];
}): Promise<BuildWorkflow> {
  const ctx = createGlobalContextMock();
  const parser = new StepsConfigParser(ctx, {
    steps: options.steps,
    actionCatalog: makeCatalog(options.catalog ?? {}),
    externalFunctions: options.externalFunctions,
    externalFunctionGroups: options.externalFunctionGroups,
  });
  return parser.parseAsync();
}

function echoFunction(): BuildFunction {
  return new BuildFunction({
    namespace: 'eas',
    id: 'echo',
    fn: () => {},
    inputProviders: [
      BuildStepInput.createProvider({
        id: 'value',
        allowedValueTypeName: BuildStepInputValueTypeName.STRING,
        required: false,
      }),
    ],
  });
}

function setVersionFunction(): BuildFunction {
  return new BuildFunction({
    namespace: 'test',
    id: 'set-version',
    fn: (_ctx, { outputs }) => {
      outputs.version.set('$(echo injected)');
    },
    outputProviders: [
      BuildStepOutput.createProvider({
        id: 'version',
        required: true,
      }),
    ],
  });
}

function failingFunction(): BuildFunction {
  return new BuildFunction({
    namespace: 'test',
    id: 'fail',
    fn: () => {
      throw new Error('inner failed');
    },
  });
}

function echoInputAction(inputName: string, input: Record<string, unknown>) {
  return {
    inputs: [input],
    runs: { steps: [{ run: `echo "\${ inputs.${inputName} }"` }] },
  };
}

describe('StepsConfigParser local actions', () => {
  describe('expansion', () => {
    it('expands a single-level composite action, binding inputs and exposing outputs', async () => {
      const workflow = await parseActions({
        catalog: {
          [SETUP]: {
            name: 'Setup',
            inputs: [{ name: 'greeting', type: 'string', default_value: 'hello' }],
            outputs: { version: { value: '${{ steps.read.outputs.version }}' } },
            runs: {
              steps: [
                { id: 'read', run: 'set-output version "1.0.0"' },
                { run: 'echo "${ inputs.greeting }"' },
              ],
            },
          },
        },
        steps: [{ uses: SETUP, id: 'setup', with: { greeting: 'hi' } }],
      });

      expect(workflow.buildSteps).toHaveLength(3);

      const [readStep, echoStep, outputsStep] = workflow.buildSteps;
      expect(readStep.id).toBe('setup__read');
      expect(readStep.displayName).toBe('read');
      expect(echoStep.id).toBe('setup__action_step_1');
      expect(echoStep.command).toBe('echo "hi"');

      expect(outputsStep.id).toBe('setup');
      expect(outputsStep.displayName).toBe('Setup');
      expect(outputsStep.command).toBeUndefined();
      expect(outputsStep.fn).toBeDefined();
      expect(Object.keys(outputsStep.outputById)).toEqual(['version']);
    });

    it('uses the caller step name for the synthetic outputs step display name', async () => {
      const workflow = await parseActions({
        catalog: {
          [SETUP]: {
            name: 'Setup',
            outputs: { version: { value: '${{ steps.read.outputs.version }}' } },
            runs: {
              steps: [{ id: 'read', run: 'set-output version "1.0.0"' }],
            },
          },
        },
        steps: [{ uses: SETUP, id: 'setup', name: 'Prepare release' }],
      });

      const outputsStep = workflow.buildSteps[1];
      expect(outputsStep.id).toBe('setup');
      expect(outputsStep.displayName).toBe('Prepare release');
    });

    it('derives the fallback display name of an unnamed inner shell step from the substituted run', async () => {
      const workflow = await parseActions({
        catalog: {
          [SETUP]: {
            inputs: [{ name: 'target', type: 'string', default_value: 'build' }],
            runs: {
              steps: [{ run: '${ inputs.target } do-thing' }],
            },
          },
        },
        steps: [{ uses: SETUP, id: 'setup', with: { target: 'release' } }],
      });

      const [innerStep] = workflow.buildSteps;
      expect(innerStep.command).toBe('release do-thing');
      expect(innerStep.displayName).toBe('release do-thing');
    });

    it('expands nested composites with accumulated prefixes', async () => {
      const workflow = await parseActions({
        catalog: {
          './.eas/actions/outer': {
            runs: { steps: [{ uses: './.eas/actions/inner', id: 'mid' }] },
          },
          './.eas/actions/inner': {
            runs: { steps: [{ id: 'leaf', run: 'echo leaf' }] },
          },
        },
        steps: [{ uses: './.eas/actions/outer', id: 'top' }],
      });
      expect(workflow.buildSteps.map(s => s.id)).toEqual(['top__mid__leaf']);
    });
  });

  describe('outputs', () => {
    it('sets composite action outputs via fn without shell interpolation', async () => {
      const workflow = await parseActions({
        catalog: {
          [SETUP]: {
            outputs: { version: { value: '${{ steps.read.outputs.version }}' } },
            runs: {
              steps: [{ id: 'read', uses: 'test/set-version' }],
            },
          },
        },
        steps: [{ uses: SETUP, id: 'setup' }],
        externalFunctions: [setVersionFunction()],
      });
      await workflow.executeAsync();

      const outputsStep = workflow.buildSteps[1];
      expect(outputsStep.getOutputValueByName('version')).toBe('$(echo injected)');
    });

    it('runs the outputs step after a failed inner step when caller uses always(), setting action outputs to empty strings', async () => {
      const workflow = await parseActions({
        catalog: {
          [SETUP]: {
            outputs: { version: { value: '${{ steps.read.outputs.version }}' } },
            runs: {
              steps: [{ id: 'read', uses: 'test/fail' }],
            },
          },
        },
        steps: [{ uses: SETUP, id: 'setup', if: '${{ always() }}' }],
        externalFunctions: [failingFunction()],
      });

      const innerStep = workflow.buildSteps[0];
      const outputsStep = workflow.buildSteps[1];
      expect(outputsStep.ifCondition).toBe('${{ always() }}');

      const error = await getErrorAsync<Error>(() => workflow.executeAsync());
      expect(error.message).toBe('inner failed');

      expect(innerStep.status).toBe(BuildStepStatus.FAIL);
      expect(outputsStep.status).toBe(BuildStepStatus.SUCCESS);
      expect(outputsStep.getOutputValueByName('version')).toBe('');
    });

    it('exposes outputs from both the outer and a nested inner action', async () => {
      const workflow = await parseActions({
        catalog: {
          './.eas/actions/outer': {
            outputs: { outer_version: { value: '${{ steps.mid.outputs.inner_version }}' } },
            runs: { steps: [{ uses: './.eas/actions/inner', id: 'mid' }] },
          },
          './.eas/actions/inner': {
            outputs: { inner_version: { value: '${{ steps.read.outputs.version }}' } },
            runs: { steps: [{ id: 'read', uses: 'test/set-version' }] },
          },
        },
        steps: [{ uses: './.eas/actions/outer', id: 'top' }],
        externalFunctions: [setVersionFunction()],
      });
      await workflow.executeAsync();

      const innerOutputsStep = workflow.buildSteps.find(s => s.id === 'top__mid');
      const outerOutputsStep = workflow.buildSteps.find(s => s.id === 'top');
      expect(innerOutputsStep?.getOutputValueByName('inner_version')).toBe('$(echo injected)');
      expect(outerOutputsStep?.getOutputValueByName('outer_version')).toBe('$(echo injected)');
    });
  });

  describe('step reference rewriting', () => {
    it('rewrites inner steps.* references and keeps two callers isolated', async () => {
      const workflow = await parseActions({
        catalog: {
          './.eas/actions/pair': {
            runs: {
              steps: [
                { id: 'a', run: 'set-output v "x"' },
                { id: 'b', run: 'echo "${{ steps.a.outputs.v }}"' },
              ],
            },
          },
        },
        steps: [
          { uses: './.eas/actions/pair', id: 'first' },
          { uses: './.eas/actions/pair', id: 'second' },
        ],
      });

      const ids = workflow.buildSteps.map(s => s.id);
      expect(ids).toEqual(['first__a', 'first__b', 'second__a', 'second__b']);

      const firstB = workflow.buildSteps[1];
      const secondB = workflow.buildSteps[3];
      expect(firstB.command).toBe('echo "${{ steps.first__a.outputs.v }}"');
      expect(secondB.command).toBe('echo "${{ steps.second__a.outputs.v }}"');
    });

    it('does not rewrite step references embedded in longer identifiers', async () => {
      const workflow = await parseActions({
        catalog: {
          './.eas/actions/pair': {
            runs: {
              steps: [
                { id: 'a', run: 'set-output v "x"' },
                { id: 'b', run: 'echo "mysteps.a.outputs.v ${{ steps.a.outputs.v }}"' },
              ],
            },
          },
        },
        steps: [{ uses: './.eas/actions/pair', id: 'caller' }],
      });

      const bStep = workflow.buildSteps.find(s => s.id === 'caller__b');
      expect(bStep?.command).toBe('echo "mysteps.a.outputs.v ${{ steps.caller__a.outputs.v }}"');
    });

    it('rewrites the longest matching inner step id when ids share a prefix', async () => {
      const workflow = await parseActions({
        catalog: {
          './.eas/actions/pair': {
            runs: {
              steps: [
                { id: 'a', run: 'set-output v "short"' },
                { id: 'ab', run: 'set-output v "long"' },
                { id: 'c', run: 'echo "${{ steps.a.outputs.v }} ${{ steps.ab.outputs.v }}"' },
              ],
            },
          },
        },
        steps: [{ uses: './.eas/actions/pair', id: 'caller' }],
      });

      const cStep = workflow.buildSteps.find(s => s.id === 'caller__c');
      expect(cStep?.command).toBe(
        'echo "${{ steps.caller__a.outputs.v }} ${{ steps.caller__ab.outputs.v }}"'
      );
    });

    it('does not rewrite caller step references passed through action inputs', async () => {
      const workflow = await parseActions({
        catalog: {
          './.eas/actions/notify': {
            inputs: [{ name: 'msg', type: 'string', required: true }],
            runs: {
              steps: [
                { id: 'build', run: 'echo "inner build"' },
                { run: 'echo "${{ inputs.msg }}"' },
              ],
            },
          },
        },
        steps: [
          { id: 'build', run: 'set-output version "2.0.0"' },
          {
            uses: './.eas/actions/notify',
            id: 'notify',
            with: { msg: '${{ steps.build.outputs.version }}' },
          },
        ],
      });

      const echoStep = workflow.buildSteps.find(
        s => s.id.startsWith('notify__') && s.id.includes('action_step')
      );
      expect(echoStep?.command).toBe('echo "${{ steps.build.outputs.version }}"');
    });

    it('rewrites inner step references in action input defaults', async () => {
      const workflow = await parseActions({
        catalog: {
          './.eas/actions/notify': {
            inputs: [
              {
                name: 'msg',
                type: 'string',
                default_value: '${{ steps.build.outputs.version }}',
              },
            ],
            runs: {
              steps: [
                { id: 'build', run: 'set-output version "1.0.0"' },
                { run: 'echo "${{ inputs.msg }}"' },
              ],
            },
          },
        },
        steps: [{ uses: './.eas/actions/notify', id: 'notify' }],
      });

      const echoStep = workflow.buildSteps.find(
        s => s.id.startsWith('notify__') && s.id.includes('action_step')
      );
      expect(echoStep?.command).toBe('echo "${{ steps.notify__build.outputs.version }}"');
    });
  });

  describe('caller context propagation', () => {
    it('binds action inputs into inner function step inputs', async () => {
      const workflow = await parseActions({
        catalog: {
          './.eas/actions/wrap': {
            inputs: [{ name: 'msg', type: 'string', required: true }],
            runs: { steps: [{ uses: 'eas/echo', with: { value: '${{ inputs.msg }}' } }] },
          },
        },
        steps: [{ uses: './.eas/actions/wrap', id: 'wrap', with: { msg: 'bound-value' } }],
        externalFunctions: [echoFunction()],
      });
      const echoStep = workflow.buildSteps[0];
      expect(echoStep.inputs?.[0].id).toBe('value');
      expect(echoStep.inputs?.[0].rawValue).toBe('bound-value');
    });

    it('propagates caller env and if to expanded inner steps', async () => {
      const workflow = await parseActions({
        catalog: {
          [SETUP]: {
            runs: { steps: [{ id: 'inner', run: 'echo hi', if: '${{ success() }}' }] },
          },
        },
        steps: [
          {
            uses: SETUP,
            id: 'setup',
            env: { CALLER: 'value' },
            if: '${{ always() }}',
          },
        ],
      });
      const inner = workflow.buildSteps[0];
      expect(inner.stepEnvOverrides).toMatchObject({ CALLER: 'value' });
      expect(inner.ifCondition).toBe('${{ (always()) && (success()) }}');
    });

    it.each([
      ['${{ always() }}', '${{ always() }}'],
      ['${{ failure() }}', '${{ failure() }}'],
      [undefined, undefined],
    ])(
      'sets inner step if to %s when inner step has no if and caller if is %s',
      async (callerIf, expectedIf) => {
        const workflow = await parseActions({
          catalog: {
            [SETUP]: {
              runs: { steps: [{ id: 'inner', run: 'echo hi' }] },
            },
          },
          steps: [{ uses: SETUP, id: 'setup', ...(callerIf ? { if: callerIf } : {}) }],
        });
        expect(workflow.buildSteps[0].ifCondition).toBe(expectedIf);
      }
    );

    it('propagates caller working_directory to inner steps that do not declare one', async () => {
      const workflow = await parseActions({
        catalog: {
          [SETUP]: {
            runs: { steps: [{ id: 'inner', run: 'echo hi' }] },
          },
        },
        steps: [{ uses: SETUP, id: 'setup', working_directory: 'packages/app' }],
      });
      expect(workflow.buildSteps[0].ctx.relativeWorkingDirectory).toBe('packages/app');
    });

    it('lets an inner step working_directory override the caller working_directory', async () => {
      const workflow = await parseActions({
        catalog: {
          [SETUP]: {
            inputs: [{ name: 'dir', type: 'string', default_value: 'inner/dir' }],
            runs: {
              steps: [{ id: 'inner', run: 'echo hi', working_directory: '${{ inputs.dir }}' }],
            },
          },
        },
        steps: [
          {
            uses: SETUP,
            id: 'setup',
            working_directory: 'caller/dir',
            with: { dir: 'overridden/dir' },
          },
        ],
      });
      expect(workflow.buildSteps[0].ctx.relativeWorkingDirectory).toBe('overridden/dir');
    });
  });

  describe('input validation', () => {
    it('uses the action input default when the caller omits the value', async () => {
      const workflow = await parseActions({
        catalog: {
          [SETUP]: echoInputAction('greeting', {
            name: 'greeting',
            type: 'string',
            default_value: 'hello',
          }),
        },
        steps: [{ uses: SETUP, id: 'setup' }],
      });
      expect(workflow.buildSteps[0].command).toBe('echo "hello"');
    });

    it.each([
      ['boolean', { name: 'enabled', type: 'boolean' }, { enabled: true }, 'echo "true"'],
      ['number', { name: 'count', type: 'number' }, { count: 3 }, 'echo "3"'],
    ])(
      'accepts an explicit %s value',
      async (_typeLabel, inputDef, withInputs, expectedCommand) => {
        const workflow = await parseActions({
          catalog: { [SETUP]: echoInputAction(inputDef.name, inputDef) },
          steps: [{ uses: SETUP, id: 'setup', with: withInputs }],
        });
        expect(workflow.buildSteps[0].command).toBe(expectedCommand);
      }
    );

    it.each([5, true, 'literal'])('accepts scalar %p for a json input', async config => {
      await expect(
        parseActions({
          catalog: {
            [SETUP]: echoInputAction('config', { name: 'config', type: 'json' }),
          },
          steps: [{ uses: SETUP, id: 'setup', with: { config } }],
        })
      ).resolves.toBeDefined();
    });

    it('accepts structurally equal json input when value matches allowed_values', async () => {
      await expect(
        parseActions({
          catalog: {
            [SETUP]: {
              inputs: [
                {
                  name: 'config',
                  type: 'json',
                  allowed_values: [{ mode: 'dev' }, { mode: 'prod' }],
                },
              ],
              runs: { steps: [{ run: 'echo done' }] },
            },
          },
          steps: [{ uses: SETUP, id: 'setup', with: { config: { mode: 'dev' } } }],
        })
      ).resolves.toBeDefined();
    });

    it.each([
      [
        'a required input is missing',
        echoInputAction('token', { name: 'token', type: 'string', required: true }),
        [{ uses: SETUP, id: 'setup' }],
        /requires input "token"/,
      ],
      [
        'called with an unknown input',
        echoInputAction('greeting', { name: 'greeting', type: 'string' }),
        [{ uses: SETUP, id: 'setup', with: { greetng: 'hi' } }],
        /unknown input "greetng"/,
      ],
      [
        'a provided input has the wrong type',
        echoInputAction('count', { name: 'count', type: 'number' }),
        [{ uses: SETUP, id: 'setup', with: { count: 'two' } }],
        /must be of type "number"/,
      ],
      [
        'explicit null is provided instead of falling back to default_value',
        echoInputAction('greeting', {
          name: 'greeting',
          type: 'string',
          default_value: 'hello',
        }),
        [{ uses: SETUP, id: 'setup', with: { greeting: null } }],
        /must be of type "string"/,
      ],
      [
        'a provided input is not in allowed_values',
        echoInputAction('greeting', {
          name: 'greeting',
          type: 'string',
          allowed_values: ['hi', 'hello'],
        }),
        [{ uses: SETUP, id: 'setup', with: { greeting: 'bye' } }],
        /must be one of/,
      ],
      [
        'json input is not structurally equal to any allowed_values entry',
        {
          inputs: [
            {
              name: 'config',
              type: 'json',
              allowed_values: [{ mode: 'dev' }, { mode: 'prod' }],
            },
          ],
          runs: { steps: [{ run: 'echo done' }] },
        },
        [{ uses: SETUP, id: 'setup', with: { config: { mode: 'staging' } } }],
        /must be one of/,
      ],
    ])('errors when %s', async (_, actionConfig, steps, message) => {
      await expect(parseActions({ catalog: { [SETUP]: actionConfig }, steps })).rejects.toThrow(
        message
      );
    });

    it('errors when an inner step references an undeclared input', async () => {
      const error = await getErrorAsync<BuildConfigError>(() =>
        parseActions({
          catalog: {
            [SETUP]: {
              inputs: [{ name: 'greeting', type: 'string', default_value: 'hello' }],
              runs: { steps: [{ run: 'echo "${ inputs.gretting }"' }] },
            },
          },
          steps: [{ uses: SETUP, id: 'setup' }],
        })
      );
      expect(error).toBeInstanceOf(BuildConfigError);
      expect(error.message).toMatch(/references undeclared input "gretting"/);
    });
  });

  describe('resolution errors', () => {
    it('throws a clear error for an unknown action', async () => {
      await expect(
        parseActions({
          steps: [{ uses: './.eas/actions/missing', id: 'x' }],
        })
      ).rejects.toThrow(/Local action ".\/.eas\/actions\/missing"/);
    });

    it.each([
      [
        'direct self-reference',
        {
          './.eas/actions/loop': {
            runs: { steps: [{ uses: './.eas/actions/loop', id: 'again' }] },
          },
        },
        [{ uses: './.eas/actions/loop', id: 'loop' }],
      ],
      [
        'indirect reference',
        {
          './.eas/actions/a': { runs: { steps: [{ uses: './.eas/actions/b', id: 'b' }] } },
          './.eas/actions/b': { runs: { steps: [{ uses: './.eas/actions/a', id: 'a' }] } },
        },
        [{ uses: './.eas/actions/a', id: 'a' }],
      ],
    ])('detects %s cycles', async (_, catalog, steps) => {
      await expect(parseActions({ catalog, steps })).rejects.toThrow(/cycle/i);
    });

    it('errors when an inner step references a non-existent function', async () => {
      const error = await getErrorAsync<BuildConfigError>(() =>
        parseActions({
          catalog: {
            './.eas/actions/wrap': {
              runs: { steps: [{ uses: 'eas/typo', id: 'echo' }] },
            },
          },
          steps: [{ uses: './.eas/actions/wrap', id: 'wrap' }],
          externalFunctions: [echoFunction()],
        })
      );
      expect(error).toBeInstanceOf(BuildConfigError);
      expect(error.message).toBe(
        'Action "./.eas/actions/wrap" calls non-existent function "eas/typo".'
      );
    });

    it('errors when an inner step uses a function group', async () => {
      await expect(
        parseActions({
          catalog: {
            './.eas/actions/wrap': {
              runs: { steps: [{ uses: 'eas/build', id: 'build' }] },
            },
          },
          steps: [{ uses: './.eas/actions/wrap', id: 'wrap' }],
          externalFunctionGroups: [
            new BuildFunctionGroup({
              namespace: 'eas',
              id: 'build',
              createBuildStepsFromFunctionGroupCall: () => [],
            }),
          ],
        })
      ).rejects.toThrow(/Function group "eas\/build" cannot be used inside an action/);
    });

    it('throws when action nesting exceeds the maximum depth without a cycle', async () => {
      const entries: Record<string, unknown> = {};
      for (let i = 0; i <= 11; i++) {
        entries[`./.eas/actions/a${i}`] =
          i < 11
            ? { runs: { steps: [{ uses: `./.eas/actions/a${i + 1}`, id: `s${i}` }] } }
            : { runs: { steps: [{ run: 'echo leaf' }] } };
      }
      const error = await getErrorAsync<BuildConfigError>(() =>
        parseActions({
          catalog: entries,
          steps: [{ uses: './.eas/actions/a0', id: 'top' }],
        })
      );
      expect(error).toBeInstanceOf(BuildConfigError);
      expect(error.message).toMatch(/Maximum action nesting depth \(10\) exceeded/);
    });
  });
});
