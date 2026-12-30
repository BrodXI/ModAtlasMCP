# Mod Atlas

**Ask your AI app for game mods, and get an answer that says which one to download and from where.**

Mod Atlas is a free add-on for AI apps such as Claude Desktop. Once it is installed, you ask in plain English and your AI searches mod sites for you. You do not need to know how to code.

> **You:** What's the best way to get Farmer's Delight on Fabric 1.21.1?
>
> **Your AI:** The original has no Fabric version for 1.21.1. Get **Farmer's Delight Refabricated** from Modrinth, 1.21.1-3.3.6. Five listings compared.

## What it can do

- **Find a mod** by name (typos are fine) or by what you want it to do.
- **Pick the right download** when the same mod is on several sites.
- **Suggest a replacement** when a mod is abandoned or does not work with your game version.
- **Check compatibility** between mods.
- **Build a modpack**, or check the mods you already have installed.
- **Read a crash log** to help find the mod that broke your game.

It does not install mods into your games. It tells you what to get and where to get it.

## Before you start

You need one of these AI apps on your computer: **Claude Desktop**, **Claude Code**, **Cursor**, **VS Code** or **Windsurf**.

## Install on Windows

If the [latest release](https://github.com/BrodXI/ModAtlasMCP/releases) has a `ModAtlas-Setup` file, download it and run it, then follow the setup window. You can skip the steps below. Windows may warn that the publisher is unknown: choose **More info**, then **Run anyway**.

Otherwise:

1. [Download Mod Atlas as a ZIP file](https://github.com/BrodXI/ModAtlasMCP/archive/refs/heads/main.zip).
2. Right-click the downloaded file and choose **Extract All**. Do not run it from inside the ZIP.
3. Open the extracted folder, then the `installer` folder, and double-click **`install.cmd`** (it may show as just `install`).
4. A setup page opens in your browser. Follow its four steps:
   - **AI apps:** connect the app you use.
   - **Mod sites:** choose sites. You can skip keys for now.
   - **Preferences:** choose what kind of mods you like.
   - **Finish**
5. Close your AI app completely and open it again.

You do not need administrator rights. If your computer is missing Node.js (the program that runs Mod Atlas), the installer downloads a private copy for you.

## Install on macOS or Linux

First install [Node.js](https://nodejs.org) 22.13 or newer and [Git](https://git-scm.com). Then run these in a terminal:

```sh
git clone https://github.com/BrodXI/ModAtlasMCP
cd ModAtlasMCP
node dist/mod-atlas.mjs configure
node dist/mod-atlas.mjs ui
```

The last command opens the setup page. Restart your AI app when you finish. Keep the `ModAtlasMCP` folder, because your AI app runs Mod Atlas from it. macOS and Linux have had less testing than Windows.

## Try it

Ask your AI app something like:

- "Find me a snowy survival mod for Minecraft 1.21.1 Fabric."
- "Is there something better than this mod for Valheim?"
- "Build me a small horror modpack for Lethal Company."
- "My game crashed. Here is the log. Which mod caused it?"

Tip: name your game, and for Minecraft also give the version and loader (Fabric, Forge or NeoForge).

## Games it knows

Minecraft, Lethal Company, R.E.P.O., Valheim, BONELAB, Project Zomboid, Garry's Mod, Skyrim, Fallout 4, GTA V, Blade & Sorcery, PAYDAY 2 and more. You can name other games too, and Mod Atlas will look for them on the sites.

## Keys (optional)

A key is a free code from a mod site that lets Mod Atlas see more of that site. Most sites work without one. You may want these:

| If you want | Get a key from |
|---|---|
| CurseForge search (many Minecraft mods) | [CurseForge](https://console.curseforge.com/#/api-keys) |
| BONELAB maps and avatars | [mod.io](https://mod.io/me/access) |
| Better Steam Workshop results | [Steam](https://steamcommunity.com/dev/apikey) |

Add a key on the setup page. **Never paste a key into the chat with your AI.** Keys stay on your computer.

## Update, change settings or uninstall (Windows)

- **Settings:** double-click **Mod Atlas** on your desktop, or choose **Mod Atlas settings** in the Start menu.
- **If you used `ModAtlas-Setup`:** update by running the newer one, and uninstall from Windows Settings > Apps. The two points below are for the script install.
- **Update:** press `Win + R`, paste `%LOCALAPPDATA%\Programs\ModAtlas\installer` and press Enter. Double-click `update.cmd`.
- **Uninstall:** in that same folder, double-click `uninstall.cmd`. Your saved packs and keys are kept.

## If something does not work

- **Your AI does not seem to use Mod Atlas:** fully quit the app and reopen it, then ask it to "use Mod Atlas".
- **The first search is slow:** some games download a mod list the first time.
- **Check your setup:** open a new terminal and run `mod-atlas doctor`. On macOS or Linux, run `node dist/mod-atlas.mjs doctor` in the `ModAtlasMCP` folder.

## Good to know

Mod Atlas is at version 0.1, an early release. Features that need a CurseForge, mod.io, Steam or Nexus key have not been tested against the real sites yet, and results can be incomplete or wrong. A modpack it builds may not start, so test it, and back up your saves before adding mods.

## More information

- [Installation details](docs/INSTALL.md), including manual setup
- [Advanced use and test status](docs/ADVANCED.md)
- [Known limitations](docs/LIMITATIONS.md)
- For developers: [roadmap](docs/ROADMAP.md), [capabilities](docs/CAPABILITIES.md), [benchmarks](docs/BENCHMARKS.md), [research](docs/RESEARCH.md)

Mod Atlas is free and open source under the [MIT license](LICENSE). Credits: [NOTICE.md](NOTICE.md).
