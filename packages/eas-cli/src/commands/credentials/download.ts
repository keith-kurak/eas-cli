import { Platform } from '@expo/eas-build-job';
import { Flags } from '@oclif/core';

import EasCommand from '../../commandUtils/EasCommand';
import { EASNonInteractiveFlag } from '../../commandUtils/flags';
import { UpdateCredentialsJson as UpdateAndroidCredentialsJson } from '../../credentials/android/actions/UpdateCredentialsJson';
import { UpdateCredentialsJson as UpdateIosCredentialsJson } from '../../credentials/ios/actions/UpdateCredentialsJson';
import {
  getAndroidCredentialsCommandContextAsync,
  getIosCredentialsCommandContextAsync,
  selectAndroidBuildCredentialsForDownloadAsync,
} from '../../credentials/manager/credentialsJsonCommandContext';
import { selectPlatformAsync } from '../../platform';

export default class CredentialsDownload extends EasCommand {
  static override description =
    'download credentials from EAS servers to credentials.json (keystore for Android; distribution certificate and provisioning profile for iOS)';

  static override flags = {
    platform: Flags.option({
      char: 'p',
      description: 'The platform to download credentials for.',
      options: [Platform.ANDROID, Platform.IOS] as const,
    })(),
    profile: Flags.string({
      char: 'e',
      description:
        'The name of the build profile in eas.json used to resolve credentials. Defaults to the only profile, or prompts when interactive.',
      helpValue: 'PROFILE_NAME',
    }),
    ...EASNonInteractiveFlag,
  };

  static override contextDefinition = {
    ...this.ContextOptions.LoggedIn,
    ...this.ContextOptions.ProjectConfig,
    ...this.ContextOptions.DynamicProjectConfig,
    ...this.ContextOptions.Analytics,
    ...this.ContextOptions.Vcs,
  };

  async runAsync(): Promise<void> {
    const { flags } = await this.parse(CredentialsDownload);
    const nonInteractive = flags['non-interactive'];
    const {
      loggedIn: { actor, graphqlClient },
      privateProjectConfig: { projectDir },
      getDynamicPrivateProjectConfigAsync,
      analytics,
      vcsClient,
    } = await this.getContextAsync(CredentialsDownload, {
      nonInteractive,
      withServerSideEnvironment: null,
    });

    const platform = await selectPlatformAsync(flags.platform);

    const params = {
      actor,
      graphqlClient,
      vcsClient,
      analytics,
      projectDir,
      getDynamicPrivateProjectConfigAsync,
      profileName: flags.profile,
      nonInteractive,
    };

    if (platform === Platform.ANDROID) {
      const { ctx, appLookupParams } = await getAndroidCredentialsCommandContextAsync(params);
      const buildCredentials = await selectAndroidBuildCredentialsForDownloadAsync(
        ctx,
        appLookupParams
      );
      if (!buildCredentials) {
        throw new Error(
          'There are no Android credentials configured for this project on EAS servers.'
        );
      }
      await new UpdateAndroidCredentialsJson().runAsync(ctx, buildCredentials);
    } else {
      const { ctx, app, targets, distributionType } =
        await getIosCredentialsCommandContextAsync(params);
      await new UpdateIosCredentialsJson(app, targets, distributionType).runAsync(ctx);
    }
  }
}
