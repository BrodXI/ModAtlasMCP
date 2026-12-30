# Installing

## Windows installer

Download `ModAtlas-Setup-<version>.exe` from [Releases](https://github.com/BrodXI/ModAtlasMCP/releases) and run it. No Node, ZIP unpacking or administrator rights are needed. It installs to `%LOCALAPPDATA%\Programs\ModAtlas`, connects your AI apps, adds Mod Atlas to the Start menu and desktop, and replaces a copy installed by the script below. The installer is not code signed, so Windows SmartScreen may ask: choose More info > Run anyway.

To update, run a newer installer: it finds the installed copy, shows both versions and offers **Update** (or uninstall). Keys, settings and packs are kept. Uninstall from Settings > Apps. Releases also carry a portable ZIP: unpack it and run `Mod Atlas.exe`. Releases up to 0.1.0 have neither file.

`Mod Atlas.exe` opens the setup window. `mod-atlas.exe` is the command line and the MCP server that AI apps start.

Maintainers: the `package` workflow builds both files on every pull request and attaches them to a release when it is published. Locally, `npm run package` (Node 25.5 or newer) builds the programs into `build/app`.

## Windows script installer

1. Download this repository (Code > Download ZIP) and unpack it.
2. Double-click `installer\install.cmd`.
3. A setup page opens in your browser: connect your AI app, choose mod sites, add any keys, then press Finish.
4. Restart your AI client.

No administrator rights are needed. If Node 22.13 or newer is missing, a private copy is downloaded from nodejs.org and checked against its published checksum. The installer adds Mod Atlas to Claude Desktop, Claude Code, Cursor, VS Code and Windsurf where it finds them, keeps a `.before-mod-atlas` backup of each config file, and copies the skill to `%USERPROFILE%\.claude\skills`.

| | |
|---|---|
| Update | `installer\update.cmd` in `%LOCALAPPDATA%\Programs\ModAtlas` |
| Uninstall | `installer\uninstall.cmd` there. Add `-Data` to delete keys, packs and the index too |
| Settings and keys | **Mod Atlas** on the desktop, Start menu > Mod Atlas settings, or `mod-atlas ui` (opens the same setup page) |

The updater downloads the `main` branch, so it works once this code is on `main`.

## macOS and Linux

Needs Node 22.13 or newer.

    git clone https://github.com/BrodXI/ModAtlasMCP && cd ModAtlasMCP
    node dist/mod-atlas.mjs configure

Update with `git pull`. Apps you disconnected on the setup page stay disconnected across installs and updates; `node dist/mod-atlas.mjs configure --all` reconnects them. Remove with `node dist/mod-atlas.mjs unconfigure`. These systems are covered by unit tests on Linux only.

## By hand

    { "mcpServers": { "mod-atlas": { "command": "node", "args": ["/full/path/to/dist/mod-atlas.mjs"] } } }

## Provider keys (optional)

Enter them in the setup page or with `mod-atlas setup`. The setup page checks each key with its site, shows whether it works, and has step-by-step help for getting one. Never paste them into a chat. They are stored with Windows DPAPI, the macOS Keychain or the Linux secret service; if none is available, in a file only you can read.

| Provider | Without a key | With a key |
|---|---|---|
| CurseForge | nothing but lookup by numeric id | search, versions, dependencies |
| mod.io | nothing | everything (BONELAB maps, avatars and spawnables live here) |
| Steam | search and details through public pages, limited rate | official search, dependencies without page reads |
| Nexus | search, details, files, requirements | changelogs |
| GitHub, GitLab | low rate limits | higher rate limits |

## HTTP

`mod-atlas http` listens on 127.0.0.1:3920 and requires the bearer token in `MODATLAS_HTTP_TOKEN`, or prints a new one. For access from other machines put it behind HTTPS and set `--host` and `MODATLAS_ALLOWED_HOSTS`.

## Check it

`mod-atlas doctor` asks every provider one real question.
