import { vol } from 'memfs';

import { AndroidKeystoreType } from '../../../graphql/generated';
import { AppQuery } from '../../../graphql/queries/AppQuery';
import {
  getNewAndroidApiMock,
  testAndroidBuildCredentialsFragment,
  testJksAndroidKeystoreFragment,
} from '../../__tests__/fixtures-android';
import { testAppQueryByIdResponse } from '../../__tests__/fixtures-constants';
import { createCtxMock } from '../../__tests__/fixtures-context';
import { getAppLookupParamsFromContextAsync } from '../../android/actions/BuildCredentialsUtils';
import {
  selectAndroidBuildCredentialsForDownloadAsync,
  setUpAndroidBuildCredentialsFromCredentialsJsonAsync,
} from '../credentialsJsonCommandContext';

jest.mock('fs');
jest.mock('../../../graphql/queries/AppQuery');

beforeEach(() => {
  vol.reset();
});

describe(selectAndroidBuildCredentialsForDownloadAsync, () => {
  beforeEach(() => {
    jest.mocked(AppQuery.byIdAsync).mockResolvedValue(testAppQueryByIdResponse);
  });

  it('returns null when no build credentials exist (non-interactive)', async () => {
    const ctx = createCtxMock({
      nonInteractive: true,
      android: {
        ...getNewAndroidApiMock(),
        getAndroidAppBuildCredentialsListAsync: jest.fn(() => []),
      },
    });
    const appLookupParams = await getAppLookupParamsFromContextAsync(ctx);
    const result = await selectAndroidBuildCredentialsForDownloadAsync(ctx, appLookupParams);
    expect(result).toBeNull();
  });

  it('returns the only build credentials when there is exactly one (non-interactive)', async () => {
    const ctx = createCtxMock({
      nonInteractive: true,
      android: {
        ...getNewAndroidApiMock(),
        getAndroidAppBuildCredentialsListAsync: jest.fn(() => [
          testAndroidBuildCredentialsFragment,
        ]),
      },
    });
    const appLookupParams = await getAppLookupParamsFromContextAsync(ctx);
    const result = await selectAndroidBuildCredentialsForDownloadAsync(ctx, appLookupParams);
    expect(result).toBe(testAndroidBuildCredentialsFragment);
  });

  it('returns the default build credentials when there are several (non-interactive)', async () => {
    const nonDefault = { ...testAndroidBuildCredentialsFragment, id: 'other', isDefault: false };
    const ctx = createCtxMock({
      nonInteractive: true,
      android: {
        ...getNewAndroidApiMock(),
        getAndroidAppBuildCredentialsListAsync: jest.fn(() => [
          nonDefault,
          testAndroidBuildCredentialsFragment,
        ]),
      },
    });
    const appLookupParams = await getAppLookupParamsFromContextAsync(ctx);
    const result = await selectAndroidBuildCredentialsForDownloadAsync(ctx, appLookupParams);
    expect(result).toBe(testAndroidBuildCredentialsFragment);
  });

  it('errors when several build credentials exist and none is default (non-interactive)', async () => {
    const ctx = createCtxMock({
      nonInteractive: true,
      android: {
        ...getNewAndroidApiMock(),
        getAndroidAppBuildCredentialsListAsync: jest.fn(() => [
          { ...testAndroidBuildCredentialsFragment, id: 'a', isDefault: false },
          { ...testAndroidBuildCredentialsFragment, id: 'b', isDefault: false },
        ]),
      },
    });
    const appLookupParams = await getAppLookupParamsFromContextAsync(ctx);
    await expect(
      selectAndroidBuildCredentialsForDownloadAsync(ctx, appLookupParams)
    ).rejects.toThrowError(/none is set as default/);
  });
});

describe(setUpAndroidBuildCredentialsFromCredentialsJsonAsync, () => {
  beforeEach(() => {
    jest.mocked(AppQuery.byIdAsync).mockResolvedValue(testAppQueryByIdResponse);
  });

  it('uploads the keystore and assigns default build credentials (non-interactive)', async () => {
    const ctx = createCtxMock({
      nonInteractive: true,
      android: {
        ...getNewAndroidApiMock(),
        createKeystoreAsync: jest.fn(() => testJksAndroidKeystoreFragment),
        getDefaultAndroidAppBuildCredentialsAsync: jest.fn(() => null),
      },
    });
    vol.fromJSON({
      './credentials.json': JSON.stringify({
        android: {
          keystore: {
            keystorePath: 'keystore.jks',
            keystorePassword: testJksAndroidKeystoreFragment.keystorePassword,
            keyAlias: testJksAndroidKeystoreFragment.keyAlias,
            keyPassword: testJksAndroidKeystoreFragment.keyPassword,
          },
        },
      }),
      'keystore.jks': 'some-binary-content',
    });
    const appLookupParams = await getAppLookupParamsFromContextAsync(ctx);
    await setUpAndroidBuildCredentialsFromCredentialsJsonAsync(ctx, appLookupParams);

    expect(ctx.android.createKeystoreAsync).toHaveBeenCalledTimes(1);
    expect(ctx.android.createKeystoreAsync).toBeCalledWith(
      ctx.graphqlClient,
      appLookupParams.account,
      {
        keystorePassword: testJksAndroidKeystoreFragment.keystorePassword,
        keyAlias: testJksAndroidKeystoreFragment.keyAlias,
        keyPassword: testJksAndroidKeystoreFragment.keyPassword,
        keystore: Buffer.from('some-binary-content').toString('base64'),
        type: AndroidKeystoreType.Unknown,
      }
    );
    // no default build credentials exist yet, so new ones are created
    expect(ctx.android.createAndroidAppBuildCredentialsAsync).toHaveBeenCalledTimes(1);
  });

  it('errors when credentials.json is missing (non-interactive)', async () => {
    const ctx = createCtxMock({ nonInteractive: true });
    const appLookupParams = await getAppLookupParamsFromContextAsync(ctx);
    await expect(
      setUpAndroidBuildCredentialsFromCredentialsJsonAsync(ctx, appLookupParams)
    ).rejects.toThrowError();
  });
});
