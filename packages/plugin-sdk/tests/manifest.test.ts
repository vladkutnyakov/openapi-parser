import { describe, expect, it } from 'vitest';
import {
  SDK_VERSION,
  compareVersions,
  parsePluginManifest,
  satisfiesVersion,
} from '../src/manifest';

const baseManifest = {
  id: 'my-plugin',
  name: 'My Plugin',
  version: '1.0.0',
  engines: { qapi: '^1.0.0' },
};

function header(value: unknown): string {
  return `// @qapi ${JSON.stringify(value)}\n({ apply() {} })`;
}

describe('manifest SDK version', () => {
  it('exports the current SDK version', () => {
    expect(SDK_VERSION).toBe('1.0.0');
  });
});

describe('compareVersions', () => {
  it('orders release versions by major, minor and patch', () => {
    expect(compareVersions('1.2.3', '1.2.4')).toBe(-1);
    expect(compareVersions('1.10.0', '1.2.0')).toBe(1);
    expect(compareVersions('2.0.0', '1.99.99')).toBe(1);
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
  });

  it('orders prereleases before releases and identifiers by semver rules', () => {
    expect(compareVersions('1.2.3-beta', '1.2.3')).toBe(-1);
    expect(compareVersions('1.2.3', '1.2.3-beta')).toBe(1);
    expect(compareVersions('1.2.3-alpha.2', '1.2.3-alpha.10')).toBe(-1);
    expect(compareVersions('1.2.3-1', '1.2.3-alpha')).toBe(-1);
    expect(compareVersions('1.2.3-alpha', '1.2.3-alpha.1')).toBe(-1);
  });

  it('ignores build metadata', () => {
    expect(compareVersions('1.2.3+build.1', '1.2.3+build.2')).toBe(0);
    expect(compareVersions('1.2.3-beta+sha', '1.2.3-beta+other')).toBe(0);
  });

  it('rejects invalid versions', () => {
    expect(() => compareVersions('1.2', '1.2.3')).toThrow(RangeError);
    expect(() => compareVersions('1.2.3', '01.2.3')).toThrow(RangeError);
    expect(() => compareVersions('1.2.3-01', '1.2.3')).toThrow(RangeError);
  });
});

describe('satisfiesVersion', () => {
  it('supports exact versions and wildcard', () => {
    expect(satisfiesVersion('1.2.3', '1.2.3')).toBe(true);
    expect(satisfiesVersion('1.2.3', '=1.2.3')).toBe(true);
    expect(satisfiesVersion('1.2.3+build.5', '1.2.3')).toBe(true);
    expect(satisfiesVersion('1.2.4', '1.2.3')).toBe(false);
    expect(satisfiesVersion('1.2.3', '*')).toBe(true);
    expect(satisfiesVersion('1.2.3-beta', '*')).toBe(false);
  });

  it('applies caret semantics including major zero', () => {
    expect(satisfiesVersion('1.2.3', '^1.2.3')).toBe(true);
    expect(satisfiesVersion('1.9.9', '^1.2.3')).toBe(true);
    expect(satisfiesVersion('2.0.0', '^1.2.3')).toBe(false);
    expect(satisfiesVersion('1.2.2', '^1.2.3')).toBe(false);

    expect(satisfiesVersion('0.2.3', '^0.2.3')).toBe(true);
    expect(satisfiesVersion('0.2.9', '^0.2.3')).toBe(true);
    expect(satisfiesVersion('0.3.0', '^0.2.3')).toBe(false);

    expect(satisfiesVersion('0.0.3', '^0.0.3')).toBe(true);
    expect(satisfiesVersion('0.0.4', '^0.0.3')).toBe(false);
    expect(satisfiesVersion('0.0.2', '^0.0.3')).toBe(false);

    expect(satisfiesVersion('0.0.0', '^0.0.0')).toBe(true);
    expect(satisfiesVersion('0.0.1', '^0.0.0')).toBe(false);
  });

  it('applies tilde semantics', () => {
    expect(satisfiesVersion('1.2.3', '~1.2.3')).toBe(true);
    expect(satisfiesVersion('1.2.9', '~1.2.3')).toBe(true);
    expect(satisfiesVersion('1.3.0', '~1.2.3')).toBe(false);
    expect(satisfiesVersion('1.2.2', '~1.2.3')).toBe(false);

    expect(satisfiesVersion('0.2.9', '~0.2.3')).toBe(true);
    expect(satisfiesVersion('0.3.0', '~0.2.3')).toBe(false);
  });

  it('supports lower bounds and comparator conjunctions', () => {
    expect(satisfiesVersion('1.2.3', '>=1.2.3')).toBe(true);
    expect(satisfiesVersion('5.0.0', '>=1.2.3')).toBe(true);
    expect(satisfiesVersion('1.2.2', '>=1.2.3')).toBe(false);
    expect(satisfiesVersion('1.2.3', '>=1.2.3 <2.0.0')).toBe(true);
    expect(satisfiesVersion('1.9.9', '>=1.2.3 <2.0.0')).toBe(true);
    expect(satisfiesVersion('2.0.0', '>=1.2.3 <2.0.0')).toBe(false);
    expect(satisfiesVersion('1.2.2', '>=1.2.3 <2.0.0')).toBe(false);
    expect(satisfiesVersion('2.0.0', '>1.0.0 <=2.0.0')).toBe(true);
  });

  it('handles prereleases conservatively', () => {
    expect(satisfiesVersion('1.2.3-beta.2', '^1.2.3-beta.1')).toBe(true);
    expect(satisfiesVersion('1.2.3-rc.1', '>=1.2.3-beta.1 <2.0.0')).toBe(true);
    expect(satisfiesVersion('1.2.4', '^1.2.3-beta.1')).toBe(true);
    expect(satisfiesVersion('1.2.4-beta.1', '^1.2.3-beta.1')).toBe(false);
    expect(satisfiesVersion('2.0.0-beta.1', '>=1.0.0')).toBe(false);
    expect(satisfiesVersion('1.2.3-beta.1', '1.2.3-beta.1')).toBe(true);
  });

  it('fails closed for invalid versions and ranges', () => {
    expect(satisfiesVersion('not-a-version', '^1.0.0')).toBe(false);
    for (const range of [
      '',
      '   ',
      '1.2',
      'v1.2.3',
      '^1.2',
      '>=',
      'abc',
      '1.2.3 || 2.0.0',
      '1.2.3.4',
      '^1.2.3-',
    ]) {
      expect(satisfiesVersion('1.2.3', range)).toBe(false);
    }
  });
});

describe('parsePluginManifest', () => {
  it('returns legacy result when there is no first-line header', () => {
    expect(parsePluginManifest('({ apply(ctx) {} })')).toEqual({
      manifest: null,
      error: null,
    });
    expect(parsePluginManifest('const value = 1;\n// @qapi {"id":"x"}')).toEqual({
      manifest: null,
      error: null,
    });
    expect(parsePluginManifest('// @qapi-plugin {"id":"x"}')).toEqual({
      manifest: null,
      error: null,
    });
    expect(parsePluginManifest('// @api {"id":"x"}')).toEqual({
      manifest: null,
      error: null,
    });
    expect(parsePluginManifest('// @qapi_extra {"id":"x"}')).toEqual({
      manifest: null,
      error: null,
    });
  });

  it('parses a minimal manifest and fills defaults', () => {
    const result = parsePluginManifest(header(baseManifest));
    expect(result).toEqual({
      manifest: {
        ...baseManifest,
        main: 'index.js',
        permissions: [],
        dependencies: {},
      },
      error: null,
    });
  });

  it('parses all optional fields and preserves valid dependencies', () => {
    const result = parsePluginManifest(
      header({
        id: 'acme.plugin_2',
        name: 'Acme Plugin',
        version: '2.1.0-beta.1+build.5',
        author: 'Acme Team',
        description: 'Does useful things',
        engines: { qapi: '>=1.0.0 <2.0.0' },
        main: 'dist/index.js',
        permissions: ['ui', 'commands'],
        dependencies: {
          'builtin:tab-overview': '^1.0.0',
          'other.plugin': '~0.2.3',
        },
        ignored: true,
      }),
    );
    expect(result).toEqual({
      manifest: {
        id: 'acme.plugin_2',
        name: 'Acme Plugin',
        version: '2.1.0-beta.1+build.5',
        author: 'Acme Team',
        description: 'Does useful things',
        engines: { qapi: '>=1.0.0 <2.0.0' },
        main: 'dist/index.js',
        permissions: ['ui', 'commands'],
        dependencies: {
          'builtin:tab-overview': '^1.0.0',
          'other.plugin': '~0.2.3',
        },
      },
      error: null,
    });
  });

  it('accepts BOM, leading spaces, CRLF and header-only code', () => {
    const json = JSON.stringify(baseManifest);
    expect(parsePluginManifest(`\uFEFF// @qapi ${json}\r\n({})`).manifest?.id).toBe(
      'my-plugin',
    );
    expect(parsePluginManifest(`   //   @qapi ${json}`).manifest?.id).toBe('my-plugin');
    expect(parsePluginManifest(`//@qapi ${json}`).manifest?.id).toBe('my-plugin');
  });

  it('reports malformed header JSON without falling back to legacy', () => {
    for (const code of [
      '// @qapi {broken\n({})',
      '// @qapi\n({"id":"x"})',
      '// @qapi',
      '// @qapi []',
      '// @qapi null',
      '// @qapi "text"',
      `// @qapi ${JSON.stringify(baseManifest)} trailing`,
      `// @qapi {\n"id":"x"\n}`,
    ]) {
      expect(parsePluginManifest(code)).toEqual({ manifest: null, error: 'json' });
    }
    expect(parsePluginManifest('// @qapi{"id":"x"}')).toEqual({
      manifest: null,
      error: 'name',
    });
    expect(parsePluginManifest('// @qapi: {}')).toEqual({
      manifest: null,
      error: 'json',
    });
  });

  it('reports missing or invalid required fields by field name', () => {
    expect(parsePluginManifest(header({})).error).toBe('id');
    expect(parsePluginManifest(header({ id: 'x' })).error).toBe('name');
    expect(parsePluginManifest(header({ id: 'x', name: 'X' })).error).toBe('version');
    expect(
      parsePluginManifest(header({ id: 'x', name: 'X', version: '1.0.0' })).error,
    ).toBe('engines');
    expect(
      parsePluginManifest(
        header({ id: 'x', name: 'X', version: '1.0.0', engines: {} }),
      ).error,
    ).toBe('engines.qapi');
    expect(
      parsePluginManifest(
        header({ id: 'x', name: 'X', version: '1.0.0', engines: { qapi: 'nope' } }),
      ).error,
    ).toBe('engines.qapi');
    expect(
      parsePluginManifest(
        header({ ...baseManifest, version: '1.0' }),
      ).error,
    ).toBe('version');
    expect(
      parsePluginManifest(
        header({ ...baseManifest, name: '   ' }),
      ).error,
    ).toBe('name');
    expect(
      parsePluginManifest(
        header({ ...baseManifest, engines: [] }),
      ).error,
    ).toBe('engines');
  });

  it('rejects invalid plugin ids and prototype keys', () => {
    for (const id of [
      'UpperCase',
      'builtin:thing',
      'foo:bar',
      'a..b',
      '.foo',
      'foo.',
      '__proto__',
      'constructor',
      'foo.__proto__',
      'foo.prototype',
    ]) {
      expect(parsePluginManifest(header({ ...baseManifest, id }))).toEqual({
        manifest: null,
        error: 'id',
      });
    }
  });

  it('validates main, permissions, author and description', () => {
    for (const main of [1, '', '/abs.js', '../index.js', 'a/../b.js', 'a\\b.js', null]) {
      expect(parsePluginManifest(header({ ...baseManifest, main }))).toEqual({
        manifest: null,
        error: 'main',
      });
    }
    for (const permissions of ['ui', [1], ['']]) {
      expect(parsePluginManifest(header({ ...baseManifest, permissions }))).toEqual({
        manifest: null,
        error: 'permissions',
      });
    }
    expect(parsePluginManifest(header({ ...baseManifest, author: 1 }))).toEqual({
      manifest: null,
      error: 'author',
    });
    expect(parsePluginManifest(header({ ...baseManifest, description: false }))).toEqual({
      manifest: null,
      error: 'description',
    });
  });

  it('rejects self dependencies, invalid dependency keys and invalid ranges', () => {
    const cases: Record<string, unknown>[] = [
      { 'my-plugin': '^1.0.0' },
      { 'Bad-Key': '^1.0.0' },
      { 'builtin:__proto__': '^1.0.0' },
      { 'plugin:other': '^1.0.0' },
      { other: 'not-a-range' },
      { other: 1 },
    ];
    for (const dependencies of cases) {
      expect(parsePluginManifest(header({ ...baseManifest, dependencies }))).toEqual({
        manifest: null,
        error: 'dependencies',
      });
    }
    expect(
      parsePluginManifest(
        header({
          ...baseManifest,
          dependencies: ['other'],
        }),
      ),
    ).toEqual({ manifest: null, error: 'dependencies' });

    const prototypeJson =
      '// @qapi {"id":"my-plugin","name":"My Plugin","version":"1.0.0","engines":{"qapi":"^1.0.0"},"dependencies":{"__proto__":{"polluted":true}}}';
    expect(parsePluginManifest(prototypeJson)).toEqual({
      manifest: null,
      error: 'dependencies',
    });
    const probe: { polluted?: unknown } = {};
    expect(probe.polluted).toBeUndefined();
  });

  it('returns fresh mutable collections per parse', () => {
    const first = parsePluginManifest(header(baseManifest)).manifest;
    if (!first) throw new Error('manifest was not parsed');
    first.permissions.push('mutated');
    first.dependencies.other = '*';

    const second = parsePluginManifest(header(baseManifest)).manifest;
    if (!second) throw new Error('manifest was not parsed');
    expect(second.permissions).toEqual([]);
    expect(second.dependencies).toEqual({});
  });
});
