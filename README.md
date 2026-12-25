<h1 align="center">
  <a href="https://github.com/codechisa03/manta"><img src="resources/build/icon.png" alt="Manta" width="72" valign="middle" /></a>
  <br />
  Manta
</h1>

<p align="center">
  <strong>Next-gen IDE for parallel agentic development</strong>
</p>

<p align="center">
  <a href="https://github.com/codechisa03/manta/stargazers"><img src="https://img.shields.io/github/stars/codechisa03/manta?style=flat&amp;label=%E2%98%85&amp;color=0EA5E9" alt="GitHub stars" /></a>
  <img src="https://img.shields.io/badge/license-MIT-0EA5E9?style=flat" alt="License: MIT" />
  <img src="https://img.shields.io/badge/macOS%20%7C%20Windows%20%7C%20Linux-1E293B?style=flat" alt="Supported platforms: macOS, Windows, and Linux" />
</p>

<p align="center">
  Open source. Bring your own coding agents, local or remote machines, and workflows. Run isolated worktrees in parallel, switch seamlessly between Chat UI and raw CLI, and review every diff in one place.
</p>

<p align="center">
  <img src="docs/assets/readme-hero.jpg" alt="Manta desktop app running with the new Manta logo, sidebar, active terminal, and workspace panel" width="960" />
</p>

---

## Core Capabilities

<table>
<tr>
<td width="50%" valign="middle">

### Manta Bots

Trigger autonomous bots from Slack, Linear, or GitHub to investigate issues, write fixes in isolated worktrees, and return tested pull requests ready for review.

</td>
<td width="50%">
  <picture>
    <source srcset="docs/assets/readme-features/bots.webp" type="image/webp" />
    <img src="docs/assets/readme-features/bots.poster.jpg" alt="Manta Bots animated workflow from issue trigger to tested PR" width="100%" />
  </picture>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Chat or Terminal

Run any CLI agent in Manta's Chat UI or as a raw terminal session, and switch between both views without losing context.

</td>
<td width="50%">
  <picture>
    <source srcset="docs/assets/readme-features/chat-or-terminal.webp" type="image/webp" />
    <img src="docs/assets/readme-features/chat-or-terminal.poster.jpg" alt="Switching seamlessly between Chat UI and raw CLI terminal in Manta" width="100%" />
  </picture>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Orchestrate Agents

Assign complex tasks to a coordinator agent that splits work across parallel worker agents in separate workspaces and merges their verified results.

</td>
<td width="50%">
  <picture>
    <source srcset="docs/assets/readme-features/orchestration.webp" type="image/webp" />
    <img src="docs/assets/readme-features/orchestration.poster.jpg" alt="Multi-agent coordinator splitting work across isolated worker workspaces" width="100%" />
  </picture>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Parallel Worktrees

Spin up isolated Git worktrees for each task so multiple agents can edit, build, and run tests side by side with zero branch collisions.

</td>
<td width="50%">
  <picture>
    <source srcset="docs/assets/readme-features/parallel-worktrees.webp" type="image/webp" />
    <img src="docs/assets/readme-features/parallel-worktrees.poster.jpg" alt="Multiple isolated Git worktrees running builds and tests in parallel" width="100%" />
  </picture>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Review AI Output

Inspect diffs line by line, attach inline review annotations, and send targeted feedback directly back to the agent to fix.

</td>
<td width="50%">
  <picture>
    <source srcset="docs/assets/readme-features/annotate-ai-diffs.webp" type="image/webp" />
    <img src="docs/assets/readme-features/annotate-ai-diffs.poster.jpg" alt="Annotating AI diff lines and sending feedback to the agent" width="100%" />
  </picture>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Manta CLI

Drive workspaces, worktrees, schedules, and background automations programmatically from the command line using `manta`.

</td>
<td width="50%">
  <picture>
    <source srcset="docs/assets/readme-features/manta-cli.webp" type="image/webp" />
    <img src="docs/assets/readme-features/manta-cli.poster.jpg" alt="Manta CLI creating worktrees and scheduling automations" width="100%" />
  </picture>
</td>
</tr>
</table>

---

## Supported Agents

Works with **any CLI agent** — if it runs in a terminal, it runs in **Manta**:

- **Claude Code**, **OpenAI Codex**, **Cursor CLI**, **GitHub Copilot CLI**, **OpenCode**, **Gemini / Antigravity**, **Cline**, **Aider**, **Goose**, **Mistral Vibe**, **Qwen Code**, and any custom terminal agent.

---

## Quick Start (Development)

```bash
# 1. Clone the repository
git clone https://github.com/codechisa03/manta.git
cd manta

# 2. Install dependencies
pnpm install

# 3. Build workspace packages and launch Manta
node config/scripts/workspace-package-build/build-workspace-packages.mjs
node config/scripts/development/launch/run-electron-vite-dev.mjs
```

For production bundling:

```bash
node config/scripts/workspace-package-build/build-workspace-packages.mjs
node config/scripts/desktop-build/execution/run-electron-vite-build.mjs
```

---

## Project Structure

See [CONTRIBUTING.md](.github/CONTRIBUTING.md) for development guidelines and [ARCHITECTURE.md](docs/ARCHITECTURE.md) for a detailed map of processes, packages, and modules.

## License

Manta is open source under the [MIT License](LICENSE).
