/**
 * The example app's Android Release must let the local proxy be reached over
 * cleartext HTTP on loopback, and nothing else.
 */
const fs = require('fs');
const path = require('path');

const appSrc = path.resolve(__dirname, '../../example/android/app/src');

// Makes this file a module, so the names above stay local to it.
export {};

function read(relative: string): string {
  return fs
    .readFileSync(path.join(appSrc, relative), 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '');
}

function resourceName(): string {
  const match = read('main/AndroidManifest.xml').match(
    /android:networkSecurityConfig="@xml\/([a-z0-9_]+)"/
  );
  if (!match) {
    throw new Error('main manifest declares no networkSecurityConfig');
  }
  return match[1] as string;
}

function domains(xml: string): string[] {
  return (xml.match(/<domain\b[^>]*>[^<]*<\/domain>/g) ?? [])
    .map((tag) => tag.replace(/<[^>]+>/g, '').trim())
    .sort();
}

describe('example/ Android Release cleartext policy', () => {
  it('points the application at a network security configuration', () => {
    expect(resourceName()).toEqual(expect.any(String));
  });

  it('permits cleartext to 127.0.0.1 and localhost only', () => {
    const xml = read(`main/res/xml/${resourceName()}.xml`);

    expect(domains(xml)).toEqual(['127.0.0.1', 'localhost']);
    expect(xml.match(/cleartextTrafficPermitted="true"/g)).toHaveLength(1);
    expect(xml).toMatch(
      /<domain-config cleartextTrafficPermitted="true">[\s\S]*127\.0\.0\.1[\s\S]*<\/domain-config>/
    );
    expect(xml).not.toContain('<base-config');
    expect(xml).not.toContain('includeSubdomains="true"');
  });

  it('does not allow cleartext to all hosts through the manifest', () => {
    expect(read('main/AndroidManifest.xml')).not.toContain(
      'usesCleartextTraffic'
    );
  });

  it('keeps the dev server reachable in Debug', () => {
    // networkSecurityConfig overrides usesCleartextTraffic from API 24, so the
    // debug source set needs its own resource of the same name.
    const xml = read(`debug/res/xml/${resourceName()}.xml`);

    expect(xml).toContain('<base-config cleartextTrafficPermitted="true"');
  });
});
