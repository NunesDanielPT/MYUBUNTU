# MYUBUNTU

A good-looking, real-time dashboard for a self-hosted Ubuntu Docker server — built for **UBUNTUSV2026**.
Single container, zero npm dependencies (plain Node.js), reads metrics straight from the host's `/proc` and `/sys`.

## Features

- **Network traffic** — download / upload per day, peak speed (Gb/s) per day, live 1 s chart (last 5 min)
  and history: 24 h, 5 / 10 / 30 / 60 / 120 days, year (monthly). Stored on a volume, survives restarts.
- **CPU** — total and per-core usage, load, uptime, temperature.
- **RAM** — used / available / cache, swap.
- **Power** — instantaneous watts from Intel RAPL (`psys` platform power if present, otherwise CPU package + DRAM),
  5-min average/max, kWh/day estimate, battery & AC state, fan RPM (MacBook `applesmc`).
- **Disks** — usage per filesystem (incl. NAS mounts) and live read/write throughput per disk.
- **Stacks & containers (Portainer API)** — every stack with its containers; start / stop / restart / **recreate**
  (optionally pulling the image), logs, per-container CPU/RAM; start/stop whole stacks;
  **edit the stack's compose file + env vars and redeploy** (Git stacks: redeploy from repo).
- **Speed tests**
  - Internet, automatic closest server (official Ookla Speedtest CLI, live gauge)
  - Pick a specific server in Portugal
  - **LAN**: from the device you're browsing on to the server (in-browser, multi-stream)
  - History of results

## Deploy

### Option A — Portainer (recommended)

1. Portainer → **Stacks → Add stack → Repository**
2. Repository URL: `https://github.com/NunesDanielPT/MYUBUNTU`, compose path: `docker-compose.yml`
3. Environment variables: at least `PORTAINER_TOKEN` (and ideally `DASH_USER` / `DASH_PASSWORD`).
4. Deploy, then open `http://192.168.0.221:8088`.

### Option A2 — Portainer Web editor

The image is built by GitHub Actions and published to `ghcr.io/nunesdanielpt/myubuntu:latest`.
Paste [`docker-compose.portainer.yml`](docker-compose.portainer.yml) into **Stacks → Add stack → Web editor**,
add `PORTAINER_TOKEN`, `DASH_USER`, `DASH_PASSWORD` under *Environment variables*, and deploy.
To update later: open the stack → **Update the stack** with *Re-pull image* enabled.

### Option B — CLI on the server

```bash
git clone https://github.com/NunesDanielPT/MYUBUNTU.git && cd MYUBUNTU
cp .env.example .env && nano .env      # put your Portainer token here
docker compose up -d --build
```

The stack joins the external network `networksv2026` (create it once with `docker network create networksv2026` if it doesn't exist).

## Configuration

| Variable | Default | Notes |
|---|---|---|
| `PORTAINER_TOKEN` | — | Portainer → My account → Access tokens |
| `PORTAINER_URL` | auto | Tries `https://portainer:9443`, `http://portainer:9000`, then `HOST_IP`. Self-signed certs are accepted. |
| `PORTAINER_ENDPOINT_ID` | auto | First local Docker environment |
| `HOST_NAME` / `HOST_IP` | `UBUNTUSV2026` / `192.168.0.221` | Shown in the header, used for port links |
| `DASH_PORT` | `8088` | Host port |
| `DASH_USER` / `DASH_PASSWORD` | empty | Enables HTTP basic auth. **Set these** — the dashboard can stop/recreate containers. |
| `NET_IFACES` | auto | e.g. `enp0s25,wlp3s0`. Default counts all physical interfaces (ignores lo, docker, veth, br-, wg, tailscale…) |

## How it works

- Host metrics: `/proc` → `/host/proc`, `/sys` → `/host/sys`, `/` → `/hostfs` (all read-only).
  Network counters come from `/host/proc/1/net/dev` (the host's network namespace), so `network_mode: host` is not needed.
- Traffic is sampled every second; per-day totals and peaks are saved to `/data/netstats.json` every 30 s.
- Power uses Intel RAPL energy counters (`/sys/class/powercap`). RAPL measures the CPU/SoC, not the wall socket —
  the `psys` domain (Skylake+) is the closest to whole-platform power.
- Internet speed tests use the [Ookla Speedtest CLI](https://www.speedtest.net/apps/cli); running them implies accepting Ookla's license and GDPR terms.

## Security

The Portainer token gives full control over Docker. Keep it in `.env` / Portainer env vars (never commit it),
enable `DASH_USER`/`DASH_PASSWORD`, and only expose the dashboard on your LAN / VPN.
