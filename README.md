# AnyDesk-Style Windows-First Remote Control

Hybrid WebRTC remote desktop system targeting **Windows 10/11** on the controlled host and **any modern web browser** (macOS, Windows, Linux) as the controller.

## Architecture

- **`shared/` (`@anydesk/shared`)**: Shared WebRTC DataChannel input schema, Socket.io signaling payload types, and runtime input validators.
- **`server/` (`@anydesk/server`)**: Express + Socket.io signaling server with `/api/ice-config` (STUN/TURN), room pairing via Meet ID & optional PIN, single-controller mutex, and `remote-control-request/grant/deny/revoke` orchestration.
- **`client/` (`@anydesk/client`)**: React + TypeScript browser controller with letterbox-aware video coordinate normalization, 60Hz throttled mouse move (`input-unreliable`) + ordered clicks/wheel/keys (`input-reliable`), Mac `⌘ → Ctrl` translation, and special Windows combo buttons.
- **`windows-agent/` (`@anydesk/windows-agent`)**: Electron + TypeScript Windows host agent with `desktopCapturer` WebRTC streaming, DPI-aware Win32 `SendInput` via `koffi`, `ControlGuard` consent gate (native OS prompt), always-on-top Kill Switch pill, tray menu, and `Ctrl+Alt+Shift+X` global panic shortcut.

## Quick Start (Local Development)

1. Install dependencies and build `@anydesk/shared`:
   ```bash
   npm run install:all
   npm run build:shared
   ```
2. Start the signaling server (`http://localhost:4000`):
   ```bash
   npm run dev:server
   ```
3. Start the web controller (`http://localhost:5173`):
   ```bash
   npm run dev:client
   ```
4. Start the Desktop Agent (Windows for full `SendInput`, macOS/Linux runs in dry-run input mode for UI/WebRTC testing):
   ```bash
   npm run start --prefix windows-agent
   ```

## Building Windows Installer (`.exe`)

Run on Windows (or GitHub Actions `windows-latest`):
```bash
npm run build:shared
npm run pack:win --prefix windows-agent
```
Outputs NSIS installer and portable `.exe` to `windows-agent/release/`.

## Deploy to Render (Docker)

This repo includes a multi-stage [Dockerfile](Dockerfile) and [render.yaml](render.yaml) that bundle `server/` and the compiled `client/` web app into a single web service:

1. Push this repo to GitHub/GitLab.
2. On Render, choose **New + -> Blueprint** (or **Web Service -> Docker**) pointing to this repository.
3. Add TURN environment variables (`TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL`) in the Render dashboard for reliable connections across hotspots and firewalls.
4. Build the Windows Agent pointing to your Render URL before running `pack:win`:
   ```bash
   VITE_SIGNALING_URL=https://your-app.onrender.com npm run pack:win --prefix windows-agent
   ```

Test the Docker image locally:
```bash
docker compose up --build
# Open http://localhost:4000
```

## Production TURN Configuration

Set these environment variables in `server/.env`:
```env
PORT=4000
CORS_ORIGIN=https://your-controller-domain.com
TURN_URL=turn:your-turn-domain:3478,turns:your-turn-domain:443?transport=tcp
TURN_USERNAME=your-turn-user
TURN_CREDENTIAL=your-turn-password
```
