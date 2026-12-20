# Installation Instructions for AI (Claude)

Follow this file when a user provides a repo link and requests skill installation
(e.g., "install skill from https://github.com/soteenstudio/stickman-skills").

## Rules

- **Ask user consent before installing anything.** List what will be installed and from where.
- Install **only from official sources**: official npm registry (registry.npmjs.org) via pnpm,
  official Playwright installer, ffmpeg.org / winget `Gyan.FFmpeg` (ffmpeg.org-linked build) / Homebrew / apt,
  nodejs.org / winget `OpenJS.NodeJS.LTS`, blender.org / winget `BlenderFoundation.Blender` / Homebrew cask `blender` / snap `blender`.
- Do **not** use unofficial mirrors, third-party scripts, or random download files.
- Install **within the skill folder** (`skill's node_modules`) so system configuration is not disturbed.
- Do **not** declare a mode (3D Blender / 3D Babylon.js / 3D Lite / 2D) as functional before its self-test passes.
- **3D Engine in Claude Code: Blender Eevee first.** Always discuss Blender in the plan: available / needs installation /
  not recommended with reason. Only after that (if Blender cannot / is rejected) suggest Babylon.js, then Lite3D.

## A. Claude Code (user's computer)

1. Clone the repository:

   ```bash
   git clone <repo-link> stickman-skills && cd stickman-skills
   ```

2. Check prerequisites & status (no changes made):

   ```bash
   node install.ts --plan
   ```

   Output loads Node.js, pnpm, FFmpeg, and a line **`Blender (Eevee)`** containing one condition:

   | Output Condition | Message to User |
   |---|---|
   | `Blender X detected → tested …` | Blender will be tested with Eevee render after installation; if it passes, it becomes the default 3D engine (semi-realistic). |
   | `Blender not installed; capable computer …` | **Offer Blender installation** (±40 MB, official source) with `--blender` flag. If user declines → Babylon.js. |
   | `Blender … too slow …` | Offer updating Blender with `--blender` (requires ≥ 4.2). |
   | `Blender not recommended: underpowered computer (reason)` | State the reason (e.g., no dedicated GPU, RAM < 8 GB), then suggest Babylon.js. |

3. Communicate the plan to user then wait for consent — **start from Blender status**:

   - **Prerequisites:** **Node.js ≥ 22.18** + pnpm (`npm install -g pnpm` or `corepack enable`) — skill scripts run natively in Node,
     no venv/pip/Python requirements.
   - 3D Engine: Blender Eevee (status & reason above) → Babylon.js → Lite3D.
   - Skill copied to `~/.claude/skills/stickman-skill/` (or `.claude/skills/` project with `--scope project`);
     if an older version exists, move it to `~/.claude/skill-backups/`.
   - `pnpm install` (official npm registry) in skill folder · Chromium via `pnpm exec playwright install chromium`.
   - Babylon.js bundled from official `@babylonjs/core` package → `engine/vendor/` (automatically at `pnpm install`).
   - If FFmpeg/Node.js not installed: install via official OS package manager (may require `--system-deps`, sometimes admin).

4. After consent:

   ```bash
   node install.ts --yes                 # + --blender if user agrees Blender install/update
                                           # + --system-deps if user agrees automatic FFmpeg/Node.js install
   ```

   Installer tests real Eevee render after installation (`[5b]`) and saves results, so `node scripts/sa.ts new`
   automatically selects `blender` if it passes.

5. Report results: skill location, per-mode self-test status, **`Engine 3D`** line from summary (engine used + reason if Blender not used), Babylon.js status, and package location `dist/stickman-skill.skill` (+ `.zip` backup).

6. Inform user: open a new Claude Code session then type **Start**. For Claude.ai chat, see part B (send / open `.skill` file → **Save plugin**; backup: upload `.zip`).

## B. Claude.ai chat (sandbox cloud)

Claude.ai sandbox cannot install additional software. Best approach: **create the `.skill` file then send to the user in chat**.

The `.skill` file card in chat has **Save plugin** button (install with one click) and download button.

### Primary Recommendation — `.skill` file:

1. Prepare the package (choose from available, ordered by quality):

   - Download `stickman-skill.skill` from the latest **Releases** page (created & automatically tested by GitHub Actions,
     already includes Babylon.js), **or**
   - if sandbox can access GitHub: clone repo then `node build_skill_zip.ts` →
     `dist/stickman-skill.skill` (without Babylon.js → 3D engine uses Lite3D, the mode actually
     recommended for Claude.ai).

2. **Send that `.skill` file to the user** as chat attachment / output — do not just provide a link.
3. Tell user: click **Save plugin** on the file card. This button only appears if the user's organization setting allows it —
   Claude cannot see that setting, so always include the manual path: download the file then **Customize → Skills → + → Create skill → Upload a skill**.
4. After saved, user opens a new chat then types **Start**.

### Backup — `.zip` file (if `.skill` cannot be created/sent, or `.save plugin` & `.skill` upload not available):

- Use `stickman-skill.zip` (identical content to `.skill`) from Releases or `dist/`, send to user,
  then guide upload: **Customize → Skills → + → Create skill → Upload a skill**, and enable the skill toggle.

**Note:** **Code execution and file creation** must be active in Settings → Capabilities. If user previously installed an older version,
ask user to delete/disable the old version so the current version is used.