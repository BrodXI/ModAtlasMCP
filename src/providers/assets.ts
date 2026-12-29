/** Which file of a release a player would install: built archives first, never source dumps or checksums. */
export function pickAsset(names: readonly string[]): number {
  const score = (n: string): number => {
    const s = n.toLowerCase();
    if (/\.(?:asc|sig|sha\d+|md5|txt|md|json|pom|module)$/.test(s)) return 0;
    if (/(?:^|[-_.+])(?:sources?|src|javadoc|dev|deobf|api|slim)(?=[-_.]|$)|source code/.test(s)) return 1;
    return /\.(?:jar|zip|7z|rar|dll|pak|asi|oiv|mrpack|vpk)$/.test(s) ? 3 : 2;
  };
  let best = -1, at = -1;
  names.forEach((n, i) => { const v = score(n); if (v > best) { best = v; at = i; } });
  return at;
}
