import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

import withRnCacheVideo from '../src';

/**
 * These tests exercise the config-plugin mods directly: applying the plugin registers async
 * mods under `config.mods`, and we invoke each with a synthetic `modResults` (an Android
 * manifest object / an iOS Info.plist dict / a dangerous-mod temp dir) and assert the output.
 * No prebuild, no native project — just the transform contract.
 */

// Minimal synthetic Expo config — the plugin only touches mods, so name/slug is enough.
const baseConfig = (): any => ({ name: 'test-app', slug: 'test-app' });

const androidManifest = (extra: Record<string, string> = {}) => ({
  manifest: {
    $: { 'xmlns:android': 'http://schemas.android.com/apk/res/android' },
    application: [
      {
        $: { 'android:name': '.MainApplication', ...extra },
      },
    ],
  },
});

const runManifestMod = async (
  config: any,
  manifestResults: any
): Promise<any> => {
  const result = await config.mods.android.manifest({
    ...config,
    modResults: manifestResults,
    modRequest: {},
  });
  return result.modResults;
};

const runInfoPlistMod = async (config: any, plist: any): Promise<any> => {
  const result = await config.mods.ios.infoPlist({
    ...config,
    modResults: plist,
    modRequest: {},
  });
  return result.modResults;
};

const runDangerousMod = async (
  config: any,
  platformProjectRoot: string
): Promise<void> => {
  await config.mods.android.dangerous({
    ...config,
    modResults: {},
    modRequest: { platformProjectRoot },
  });
};

describe('withRnCacheVideo — Android network security config', () => {
  it('points <application> at our scoped network-security-config resource', async () => {
    const applied = withRnCacheVideo(baseConfig());
    const manifest = await runManifestMod(applied, androidManifest());
    expect(
      manifest.manifest.application[0].$['android:networkSecurityConfig']
    ).toBe('@xml/rncachevideo_network_security_config');
  });

  it('does NOT set a blanket usesCleartextTraffic on the application', async () => {
    const applied = withRnCacheVideo(baseConfig());
    const manifest = await runManifestMod(applied, androidManifest());
    expect(
      manifest.manifest.application[0].$['android:usesCleartextTraffic']
    ).toBeUndefined();
  });

  it('does not clobber a networkSecurityConfig the host app already declares', async () => {
    const applied = withRnCacheVideo(baseConfig());
    const manifest = await runManifestMod(
      applied,
      androidManifest({
        'android:networkSecurityConfig': '@xml/host_app_config',
      })
    );
    expect(
      manifest.manifest.application[0].$['android:networkSecurityConfig']
    ).toBe('@xml/host_app_config');
  });

  it('writes a main xml scoping cleartext to loopback domains only (production)', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rncv-nsc-'));
    const applied = withRnCacheVideo(baseConfig());
    await runDangerousMod(applied, tmp);
    const xml = await fs.readFile(
      path.join(
        tmp,
        'app',
        'src',
        'main',
        'res',
        'xml',
        'rncachevideo_network_security_config.xml'
      ),
      'utf8'
    );
    expect(xml).toContain('cleartextTrafficPermitted="true"');
    expect(xml).toContain(
      '<domain includeSubdomains="false">127.0.0.1</domain>'
    );
    expect(xml).toContain(
      '<domain includeSubdomains="false">localhost</domain>'
    );
    // production must NOT permit cleartext to the emulator dev-server host
    expect(xml).not.toContain('10.0.2.2');
    // scoped, not a base-config wildcard
    expect(xml).not.toContain('<base-config');
  });

  it('writes a debug overlay xml adding the Metro dev-server hosts (debug only)', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rncv-nsc-dbg-'));
    const applied = withRnCacheVideo(baseConfig());
    await runDangerousMod(applied, tmp);
    const xml = await fs.readFile(
      path.join(
        tmp,
        'app',
        'src',
        'debug',
        'res',
        'xml',
        'rncachevideo_network_security_config.xml'
      ),
      'utf8'
    );
    // loopback proxy still allowed...
    expect(xml).toContain(
      '<domain includeSubdomains="false">127.0.0.1</domain>'
    );
    // ...plus the emulator/Genymotion dev-server aliases so `expo run:android`
    // can load the JS bundle from Metro (http://10.0.2.2:8081).
    expect(xml).toContain(
      '<domain includeSubdomains="false">10.0.2.2</domain>'
    );
    expect(xml).toContain(
      '<domain includeSubdomains="false">10.0.3.2</domain>'
    );
  });

  it('is idempotent — applying the manifest mod twice yields the same attribute', async () => {
    const applied = withRnCacheVideo(baseConfig());
    const once = await runManifestMod(applied, androidManifest());
    const twice = await runManifestMod(withRnCacheVideo(baseConfig()), once);
    expect(
      twice.manifest.application[0].$['android:networkSecurityConfig']
    ).toBe('@xml/rncachevideo_network_security_config');
  });
});

const runProjectBuildGradleMod = async (
  contents: string,
  language = 'groovy'
): Promise<string> => {
  const config = withRnCacheVideo(baseConfig()) as any;
  const result = await config.mods.android.projectBuildGradle({
    ...config,
    modResults: { language, contents },
    modRequest: {},
  });
  return result.modResults.contents;
};

describe('withRnCacheVideo — certificate verifier repository', () => {
  const ROOT_GRADLE = 'apply plugin: "com.facebook.react.rootproject"\n';

  it('declares the repository beside the library, for the rustls group only', async () => {
    const contents = await runProjectBuildGradleMod(ROOT_GRADLE);
    expect(contents.startsWith(ROOT_GRADLE)).toBe(true);
    expect(contents).toContain('allprojects {');
    expect(contents).toContain(
      "rootProject.findProject(':react-native-cache-video')"
    );
    expect(contents).toContain(
      "new File(rncv.projectDir, '../rust/dist/android/maven')"
    );
    expect(contents).toContain("content { includeGroup 'rustls' }");
  });

  it('points where the library build puts the repository', async () => {
    const gradle = await fs.readFile(
      path.join(__dirname, '..', '..', 'android', 'build.gradle'),
      'utf8'
    );
    expect(gradle).toContain('file("../rust/dist/android")');
    expect(gradle).toContain('new File(rustDist, "maven")');
  });

  it('is idempotent', async () => {
    const once = await runProjectBuildGradleMod(ROOT_GRADLE);
    expect(await runProjectBuildGradleMod(once)).toBe(once);
  });

  it('leaves a Kotlin build script alone and says what to add', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await runProjectBuildGradleMod('plugins {}\n', 'kt')).toBe(
      'plugins {}\n'
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('rust/dist/android/maven')
    );
    warn.mockRestore();
  });
});

describe('withRnCacheVideo — iOS ATS', () => {
  it('adds insecure-load exceptions for localhost and 127.0.0.1', async () => {
    const applied = withRnCacheVideo(baseConfig());
    const plist = await runInfoPlistMod(applied, {});
    const domains = plist.NSAppTransportSecurity.NSExceptionDomains;
    expect(domains['127.0.0.1'].NSExceptionAllowsInsecureHTTPLoads).toBe(true);
    expect(domains.localhost.NSExceptionAllowsInsecureHTTPLoads).toBe(true);
  });

  it('does NOT set NSAllowsArbitraryLoads', async () => {
    const applied = withRnCacheVideo(baseConfig());
    const plist = await runInfoPlistMod(applied, {});
    expect(plist.NSAppTransportSecurity.NSAllowsArbitraryLoads).toBeUndefined();
  });

  it('preserves existing ATS exception domains', async () => {
    const applied = withRnCacheVideo(baseConfig());
    const plist = await runInfoPlistMod(applied, {
      NSAppTransportSecurity: {
        NSExceptionDomains: {
          'example.com': { NSExceptionAllowsInsecureHTTPLoads: true },
        },
      },
    });
    const domains = plist.NSAppTransportSecurity.NSExceptionDomains;
    expect(domains['example.com'].NSExceptionAllowsInsecureHTTPLoads).toBe(
      true
    );
    expect(domains.localhost.NSExceptionAllowsInsecureHTTPLoads).toBe(true);
  });

  it('is idempotent — applying the plist mod twice yields the same exceptions', async () => {
    const applied = withRnCacheVideo(baseConfig());
    const once = await runInfoPlistMod(applied, {});
    const twice = await runInfoPlistMod(withRnCacheVideo(baseConfig()), once);
    const domains = twice.NSAppTransportSecurity.NSExceptionDomains;
    expect(Object.keys(domains).sort()).toEqual(['127.0.0.1', 'localhost']);
    expect(domains.localhost.NSExceptionAllowsInsecureHTTPLoads).toBe(true);
  });
});
