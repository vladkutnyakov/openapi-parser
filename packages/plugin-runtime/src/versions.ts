interface SemVer {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

function parseVersion(value: string): SemVer | null {
  if (typeof value !== 'string') return null;
  const match = SEMVER_RE.exec(value);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prerelease: string[] = [];
  if (match[4] !== undefined) {
    for (const identifier of match[4].split('.')) {
      if (!identifier) return null;
      if (/^\d+$/.test(identifier)) {
        if (identifier.length > 1 && identifier.charAt(0) === '0') return null;
        if (!Number.isSafeInteger(Number(identifier))) return null;
      }
      prerelease.push(identifier);
    }
  }
  return { major, minor, patch, prerelease };
}

function compareParsed(a: SemVer, b: SemVer): number {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  const aPre = a.prerelease;
  const bPre = b.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;
  const length = Math.max(aPre.length, bPre.length);
  for (let index = 0; index < length; index += 1) {
    const left = aPre[index];
    const right = bPre[index];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    if (left === right) continue;
    const leftNumeric = /^\d+$/.test(left);
    const rightNumeric = /^\d+$/.test(right);
    if (leftNumeric && rightNumeric) {
      const leftValue = Number(left);
      const rightValue = Number(right);
      if (leftValue !== rightValue) return leftValue < rightValue ? -1 : 1;
      continue;
    }
    if (leftNumeric) return -1;
    if (rightNumeric) return 1;
    return left < right ? -1 : 1;
  }
  return 0;
}

export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) throw new RangeError('invalid version');
  return compareParsed(left, right);
}

type ComparatorOperator = '=' | '<' | '<=' | '>' | '>=';

interface Comparator {
  operator: ComparatorOperator;
  version: SemVer;
}

function makeVersion(major: number, minor: number, patch: number): SemVer | null {
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }
  return { major, minor, patch, prerelease: [] };
}

function compileToken(token: string): Comparator[] | null {
  if (token === '*') return [];
  const match = /^(\^|~|>=|<=|>|<|=)?(.+)$/.exec(token);
  if (!match) return null;
  const operator = match[1] ?? '=';
  const version = parseVersion(match[2]);
  if (!version) return null;

  if (operator === '^') {
    let upper: SemVer | null;
    if (version.major > 0) {
      upper = makeVersion(version.major + 1, 0, 0);
    } else if (version.minor > 0) {
      upper = makeVersion(0, version.minor + 1, 0);
    } else {
      upper = makeVersion(0, 0, version.patch + 1);
    }
    if (!upper) return null;
    return [
      { operator: '>=', version },
      { operator: '<', version: upper },
    ];
  }

  if (operator === '~') {
    const upper = makeVersion(version.major, version.minor + 1, 0);
    if (!upper) return null;
    return [
      { operator: '>=', version },
      { operator: '<', version: upper },
    ];
  }

  return [{ operator: operator as ComparatorOperator, version }];
}

function compileRange(range: string): Comparator[] | null {
  if (typeof range !== 'string') return null;
  const trimmed = range.trim();
  if (!trimmed) return null;
  const tokens = trimmed.split(/\s+/);
  const comparators: Comparator[] = [];
  for (const token of tokens) {
    const compiled = compileToken(token);
    if (!compiled) return null;
    comparators.push(...compiled);
  }
  return comparators;
}

function testComparator(comparator: Comparator, candidate: SemVer): boolean {
  const order = compareParsed(candidate, comparator.version);
  switch (comparator.operator) {
    case '=':
      return order === 0;
    case '<':
      return order < 0;
    case '<=':
      return order <= 0;
    case '>':
      return order > 0;
    case '>=':
      return order >= 0;
    default:
      return false;
  }
}

function satisfiesParsed(candidate: SemVer, comparators: Comparator[]): boolean {
  if (candidate.prerelease.length > 0) {
    const sameTuplePrerelease = comparators.some(
      (comparator) =>
        comparator.version.prerelease.length > 0 &&
        comparator.version.major === candidate.major &&
        comparator.version.minor === candidate.minor &&
        comparator.version.patch === candidate.patch,
    );
    if (!sameTuplePrerelease) return false;
  }
  return comparators.every((comparator) => testComparator(comparator, candidate));
}

export function satisfiesVersion(version: string, range: string): boolean {
  const candidate = parseVersion(version);
  if (!candidate) return false;
  const comparators = compileRange(range);
  if (!comparators) return false;
  return satisfiesParsed(candidate, comparators);
}

export function isVersion(value: string): boolean { return parseVersion(value) !== null; }
export function isVersionRange(value: string): boolean { return compileRange(value) !== null; }
