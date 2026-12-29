# Notices

Mod Atlas contains no source code copied from the projects below. They were read during research, and these ideas came from them:

- ModWrench (MIT): that Nexus Mods' public GraphQL API can be searched without a key.
- r2modmanPlus (MIT): the `.r2z` / `export.r2x` profile format and the folder layout for BepInEx packages.
- Gale (GPL-3.0, read only): the `community` field of shared profiles.
- packwiz (MIT): lockfile-first pack handling.

vortex-mcp (GPL-3.0), Pakku (EUPL-1.2) and steam-mcp (CC BY-ND 4.0) have licences unsuited to reuse here and were only read.

Packages bundled into `dist/mod-atlas.mjs` and their licences: `dist/THIRD_PARTY_LICENSES.md`.

Mod Atlas is not affiliated with any game, mod author or mod site.

## Provider upgrade research and notices

The provider upgrade was independently implemented against published API documentation and inspected references. No upstream source text, binaries, credential or data catalogue was incorporated. See `docs/PROVIDER-UPGRADE-PARITY.md` and individual provider reports for exact source revisions, licensing and intentionally omitted features. Reference repositories include MIT- and Apache-licensed work (e.g. PrismLauncher MCP, MultiMC MCP, mod.io SDK/Unity, ModWrench, packwiz), AGPL-licensed ReviversMC/the-mod-index (reference only), repositories with only package-declared MIT or absent explicit licensing (reference only). No additional runtime package required. Default CurseForge third-party terms restrict API data persistence and mod.io terms restrict API benchmarking; confirm authorization for distribution/hosted usage before release. No bundled provider keys.
