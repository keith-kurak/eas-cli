import { Platform } from '@expo/eas-build-job';
import { BuildProfile, EasJsonAccessor, EasJsonUtils } from '@expo/eas-json';

import { SelectExistingAndroidBuildCredentials } from './SelectAndroidBuildCredentials';
import { SelectIosDistributionTypeGraphqlFromBuildProfile } from './SelectIosDistributionTypeGraphqlFromBuildProfile';
import { Analytics } from '../../analytics/AnalyticsManager';
import { DynamicConfigContextFn } from '../../commandUtils/context/DynamicProjectConfigContextField';
import { ExpoGraphqlClient } from '../../commandUtils/context/contextUtils/createGraphqlClient';
import {
  AndroidAppBuildCredentialsFragment,
  AndroidKeystoreType,
  IosDistributionType,
} from '../../graphql/generated';
import Log from '../../log';
import { resolveGradleBuildContextAsync } from '../../project/android/gradle';
import { getOwnerAccountForProjectIdAsync } from '../../project/projectUtils';
import { resolveXcodeBuildContextAsync } from '../../project/ios/scheme';
import { resolveTargetsAsync } from '../../project/ios/target';
import { promptAsync } from '../../prompts';
import { Actor } from '../../user/User';
import { Client } from '../../vcs/vcs';
import { CredentialsContext } from '../context';
import { SetUpBuildCredentialsFromCredentialsJson as SetUpAndroidBuildCredentialsFromCredentialsJson } from '../android/actions/SetUpBuildCredentialsFromCredentialsJson';
import {
  createOrUpdateDefaultAndroidAppBuildCredentialsAsync,
  getAppLookupParamsFromContextAsync as getAndroidAppLookupParamsFromContextAsync,
} from '../android/actions/BuildCredentialsUtils';
import { AppLookupParams as AndroidAppLookupParams } from '../android/api/GraphqlClient';
import { getKeystoreWithType } from '../android/utils/keystoreNew';
import { readAndroidCredentialsAsync } from '../credentialsJson/read';
import { App, Target } from '../ios/types';

export interface CredentialsCommandContextParams {
  actor: Actor;
  graphqlClient: ExpoGraphqlClient;
  vcsClient: Client;
  analytics: Analytics;
  projectDir: string;
  getDynamicPrivateProjectConfigAsync: DynamicConfigContextFn;
  profileName: string | undefined;
  nonInteractive: boolean;
}

/**
 * Resolves the build profile to use for a credentials command. The profile name may be provided
 * explicitly via a flag; otherwise it is inferred from eas.json (defaulting to the only profile,
 * or prompting when running interactively).
 */
async function resolveBuildProfileAsync<T extends Platform>({
  projectDir,
  platform,
  profileName,
  nonInteractive,
}: {
  projectDir: string;
  platform: T;
  profileName: string | undefined;
  nonInteractive: boolean;
}): Promise<BuildProfile<T>> {
  const easJsonAccessor = EasJsonAccessor.fromProjectPath(projectDir);
  let resolvedProfileName = profileName;
  if (!resolvedProfileName) {
    const buildProfileNames = await EasJsonUtils.getBuildProfileNamesAsync(easJsonAccessor);
    if (buildProfileNames.length === 0) {
      throw new Error(
        'You need at least one build profile declared in eas.json. Go to https://docs.expo.dev/build/eas-json/ for more details.'
      );
    } else if (buildProfileNames.length === 1) {
      resolvedProfileName = buildProfileNames[0];
    } else if (nonInteractive) {
      throw new Error(
        'Multiple build profiles are declared in eas.json. Specify which one to use with the --profile flag.'
      );
    } else {
      const { selectedProfileName } = await promptAsync({
        type: 'select',
        name: 'selectedProfileName',
        message: 'Which build profile do you want to use?',
        choices: buildProfileNames.map(name => ({ value: name, title: name })),
      });
      resolvedProfileName = selectedProfileName;
    }
  }
  const buildProfile = await EasJsonUtils.getBuildProfileAsync<T>(
    easJsonAccessor,
    platform,
    resolvedProfileName
  );
  Log.succeed(`Using build profile: ${resolvedProfileName}`);
  return buildProfile;
}

async function createCredentialsContextForProfileAsync(
  params: CredentialsCommandContextParams,
  buildProfile: BuildProfile<Platform>
): Promise<CredentialsContext> {
  const { exp, projectId } = await params.getDynamicPrivateProjectConfigAsync({
    env: buildProfile.env,
  });
  return new CredentialsContext({
    projectDir: params.projectDir,
    projectInfo: { exp, projectId },
    user: params.actor,
    graphqlClient: params.graphqlClient,
    analytics: params.analytics,
    env: buildProfile.env,
    nonInteractive: params.nonInteractive,
    vcsClient: params.vcsClient,
  });
}

/**
 * Builds a CredentialsContext and resolves the Android app lookup params for the given build
 * profile, mirroring the setup done by the interactive `eas credentials` command.
 */
export async function getAndroidCredentialsCommandContextAsync(
  params: CredentialsCommandContextParams
): Promise<{ ctx: CredentialsContext; appLookupParams: AndroidAppLookupParams }> {
  const buildProfile = await resolveBuildProfileAsync<Platform.ANDROID>({
    projectDir: params.projectDir,
    platform: Platform.ANDROID,
    profileName: params.profileName,
    nonInteractive: params.nonInteractive,
  });
  const ctx = await createCredentialsContextForProfileAsync(params, buildProfile);
  const gradleContext = await resolveGradleBuildContextAsync(
    ctx.projectDir,
    buildProfile,
    ctx.vcsClient
  );
  const appLookupParams = await getAndroidAppLookupParamsFromContextAsync(ctx, gradleContext);
  return { ctx, appLookupParams };
}

/**
 * Builds a CredentialsContext and resolves the iOS app, targets, and distribution type for the
 * given build profile, mirroring the setup done by the interactive `eas credentials` command.
 */
export async function getIosCredentialsCommandContextAsync(
  params: CredentialsCommandContextParams
): Promise<{
  ctx: CredentialsContext;
  app: App;
  targets: Target[];
  distributionType: IosDistributionType;
}> {
  const buildProfile = await resolveBuildProfileAsync<Platform.IOS>({
    projectDir: params.projectDir,
    platform: Platform.IOS,
    profileName: params.profileName,
    nonInteractive: params.nonInteractive,
  });
  const ctx = await createCredentialsContextForProfileAsync(params, buildProfile);
  await ctx.bestEffortAppStoreAuthenticateAsync();

  const account = await getOwnerAccountForProjectIdAsync(
    ctx.graphqlClient,
    await ctx.getProjectIdAsync()
  );
  const exp = await ctx.getExpoConfigAsync();
  const app: App = { account, projectName: exp.slug };

  const xcodeBuildContext = await resolveXcodeBuildContextAsync(
    {
      projectDir: ctx.projectDir,
      nonInteractive: ctx.nonInteractive,
      exp,
      vcsClient: ctx.vcsClient,
    },
    buildProfile
  );
  const targets = await resolveTargetsAsync({
    exp,
    projectDir: ctx.projectDir,
    xcodeBuildContext,
    env: buildProfile.env,
    vcsClient: ctx.vcsClient,
  });
  const distributionType = await new SelectIosDistributionTypeGraphqlFromBuildProfile(
    buildProfile
  ).runAsync(ctx);

  return { ctx, app, targets, distributionType };
}

/**
 * Uploads Android credentials from credentials.json to EAS servers. When running interactively this
 * delegates to the shared action (which prompts for the build configuration); when running
 * non-interactively it uploads the keystore and assigns it to the default build credentials,
 * creating them when none exist.
 */
export async function setUpAndroidBuildCredentialsFromCredentialsJsonAsync(
  ctx: CredentialsContext,
  appLookupParams: AndroidAppLookupParams
): Promise<void> {
  if (!ctx.nonInteractive) {
    await new SetUpAndroidBuildCredentialsFromCredentialsJson(appLookupParams).runAsync(ctx);
    return;
  }

  let localCredentials;
  try {
    localCredentials = await readAndroidCredentialsAsync(ctx.projectDir);
  } catch (error) {
    Log.error(
      'Reading credentials from credentials.json failed. Make sure this file is correct and all credentials are present there.'
    );
    throw error;
  }

  const providedKeystoreWithType = getKeystoreWithType(localCredentials.keystore);
  if (providedKeystoreWithType.type === AndroidKeystoreType.Unknown) {
    Log.warn(
      'The keystore provided in credentials.json could not be parsed and may be corrupt. Proceeding anyway.'
    );
  }
  const keystoreFragment = await ctx.android.createKeystoreAsync(
    ctx.graphqlClient,
    appLookupParams.account,
    providedKeystoreWithType
  );
  await createOrUpdateDefaultAndroidAppBuildCredentialsAsync(ctx, appLookupParams, {
    androidKeystoreId: keystoreFragment.id,
  });
  Log.succeed('Keystore updated on EAS servers.');
}

/**
 * Selects the Android build credentials to download to credentials.json. When running
 * non-interactively it uses the default (or only) build credentials, and errors when it cannot
 * disambiguate.
 */
export async function selectAndroidBuildCredentialsForDownloadAsync(
  ctx: CredentialsContext,
  appLookupParams: AndroidAppLookupParams
): Promise<AndroidAppBuildCredentialsFragment | null> {
  if (!ctx.nonInteractive) {
    return await new SelectExistingAndroidBuildCredentials(appLookupParams).runAsync(ctx);
  }

  const buildCredentialsList = await ctx.android.getAndroidAppBuildCredentialsListAsync(
    ctx.graphqlClient,
    appLookupParams
  );
  if (buildCredentialsList.length === 0) {
    return null;
  } else if (buildCredentialsList.length === 1) {
    return buildCredentialsList[0];
  }
  const defaultBuildCredentials = buildCredentialsList.find(
    buildCredentials => buildCredentials.isDefault
  );
  if (!defaultBuildCredentials) {
    throw new Error(
      'Multiple Android build credentials are configured and none is set as default. Run this command in interactive mode to choose one.'
    );
  }
  return defaultBuildCredentials;
}
