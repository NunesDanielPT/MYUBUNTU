<div align="center">

<img src="docs/logo.svg" width="84" alt="MYUBUNTU logo">

# MYUBUNTU

**A beautiful, real-time control panel for a self-hosted Ubuntu Docker server.**
Network traffic · CPU · RAM · disks · power draw · Portainer stacks · speed tests — in one container.

![Docker](https://img.shields.io/badge/docker-ready-2496ED?logo=docker&logoColor=white)
![Node](https://img.shields.io/badge/node-22-339933?logo=node.js&logoColor=white)
![Dependencies](https://img.shields.io/badge/npm%20deps-1-success)
![Portainer](https://img.shields.io/badge/Portainer-API-13BEF9?logo=portainer&logoColor=white)
![Arch](https://img.shields.io/badge/arch-amd64%20%7C%20arm64-lightgrey)
![License](https://img.shields.io/badge/license-MIT-blue)

<img src="docs/dashboard.png" alt="MYUBUNTU dashboard" width="100%">

</div>

---

## ✨ Features

| | |
|---|---|
| 🌐 **Network traffic** | Download / upload per day, **daily peak speed**, live 1-second chart, history for **24 h · 5 · 10 · 30 · 60 · 120 days · year** with totals and averages. |
| 🧠 **CPU** | Total and per-core load, load average, uptime, package temperature. |
| 🧮 **RAM** | Used / available / cache, swap. |
| 🎮 **GPU** | Intel iGPU (busy % from RC6 residency, frequency, power from RAPL *uncore*), AMD (`gpu_busy_percent`, VRAM, power, temperature), NVIDIA (`nvidia-smi`, when the NVIDIA runtime is enabled). With history. |
| ⚡ **Power** | Live watts from Intel RAPL (`psys` platform power when available), 5-min avg/max, kWh per day, battery / AC state and fan RPM (MacBook `applesmc`). |
| 📈 **History view** | Every system card has a **⤢ Histórico** button that expands it full-screen — average + peak lines, min/max with timestamps, busiest period, kWh bars per day/month — then **⤡ Minimizar** back. |
| 🗄️ **NAS** | A compact NAS card (drawn 4-bay enclosure with per-disk LEDs and temperatures) with CPU, RAM, system temperature, fan, network, volumes and power — plus the same expandable history. Read over **SNMP**, configured from the dashboard (⚙). Tested target: D-Link ShareCenter **DNS-340L**. |
| 🔌 **Smart plugs** | Shelly Gen1 / Gen2 / Plus / Pro and Tasmota are auto-detected from their IP (any JSON endpoint works too). Live watts, on/off switch, today / 24 h kWh and full history per plug. A plug can also be the NAS's power source. |
| 🖥️ **Multiple machines** | Run MYUBUNTU on every machine, then add them in ⚙ → *Máquinas*. Click the server name at the top to switch — every machine gets its own page, all served from one dashboard (proxied, so only this one needs to be open). |
| ⚙️ **Modules** | ⚙ → *Módulos*: turn every section on/off (network, CPU, RAM, power, GPU, NAS, plugs, disks, stacks, speed test), separately for each machine. |
| 💽 **Disks** | Usage per filesystem (including NAS/CIFS/NFS mounts) and live read/write throughput per disk. |
| 🐳 **Stacks & containers** | All Portainer stacks (and plain compose projects) as cards. Start / stop / restart / **recreate** (optional image pull), logs, per-container CPU / RAM, start/stop whole stacks. |
| 📝 **Stack editor** | Edit the compose file and env vars and **redeploy** right from the dashboard. Git-based stacks redeploy from their repository. |
| 🚀 **Speed tests** | Internet (auto server), **a chosen server in Portugal**, and **LAN** (your device ⇄ server, in-browser) — with a live gauge and result history. |

<table>
<tr>
<td width="50%"><img src="docs/history-cpu.png" alt="CPU history"><p align="center"><sub>CPU history — 24 h, average and peaks</sub></p></td>
<td width="50%"><img src="docs/history-energy.png" alt="Energy history"><p align="center"><sub>Energy consumption per day</sub></p></td>
</tr>
<tr>
<td colspan="2"><img src="docs/nas.png" alt="NAS card"><p align="center"><sub>NAS card — D-Link DNS-340L over SNMP</sub></p></td>
</tr>
<tr>
<td colspan="2"><img src="docs/stacks.png" alt="Stack drawer"><p align="center"><sub>Stack drawer — containers, actions, logs and compose editor</sub></p></td>
</tr>
</table>

---

## 🚀 Quick start

### Option A — Portainer **Web editor** (easiest)

The image is built automatically by GitHub Actions and published to
`ghcr.io/nunesdanielpt/myubuntu:latest` (amd64 + arm64).

1. **Portainer → Stacks → Add stack → Web editor**
2. Paste [`docker-compose.portainer.yml`](docker-compose.portainer.yml)
3. Under **Environment variables** add `PORTAINER_TOKEN`, `DASH_USER`, `DASH_PASSWORD`
4. **Deploy the stack** → open **http://192.168.0.221:8088**

> **Updating:** open the stack → *Update the stack* → enable **Re-pull image**.

### Option B — Portainer **Repository**

**Stacks → Add stack → Repository**, URL `https://github.com/NunesDanielPT/MYUBUNTU`, compose path `docker-compose.yml`
(this one builds the image locally on the server).

### Option C — CLI on the server

```bash
git clone https://github.com/NunesDanielPT/MYUBUNTU.git && cd MYUBUNTU
cp .env.example .env && nano .env        # put your Portainer token here
docker compose up -d --build
```

> The stack joins the external Docker network **`networksv2026`**.
> Create it once with `docker network create networksv2026` if it doesn't exist yet.

---

## ⚙️ Configuration

| Variable | Default | Description |
|---|---|---|
| `PORTAINER_TOKEN` | — | **Required** for stacks. Portainer → *My account* → *Access tokens*. |
| `PORTAINER_URL` | auto | Tries `https://portainer:9443`, `http://portainer:9000`, then `HOST_IP`. Self-signed certificates are accepted. |
| `PORTAINER_ENDPOINT_ID` | auto | First local Docker environment. |
| `HOST_NAME` | `UBUNTUSV2026` | Shown in the header. |
| `HOST_IP` | `192.168.0.221` | Shown in the header, used for container port links. |
| `DASH_USER` / `DASH_PASSWORD` | empty | Enables HTTP basic auth. **Strongly recommended.** |
| `NET_IFACES` | auto | Comma-separated interfaces to count, e.g. `enp0s25,wlp3s0`. By default all physical NICs are counted (lo, docker, veth, br-, wg, tailscale… are ignored). |
| `DATA_PATH` | `/opt/myubuntu/data` | Folder on the server where history and settings are stored (bind-mounted to `/data`). Survives updates, re-pulls and stack re-creation. |
| `TZ` | `Europe/Lisbon` | Used for day boundaries in the history. |
| `SPEEDTEST_ENGINE` | `auto` | `auto` = Ookla (2 tries) then Cloudflare fallback · `ookla` · `cloudflare` (no Ookla at all). |

---

## 🖥️ Multiple machines

1. Deploy MYUBUNTU on the other machine (same compose; set `HOST_NAME` / `HOST_IP`, and `DASH_USER` / `DASH_PASSWORD` if you want).
2. On your main dashboard: **⚙ → Máquinas** → name + address (e.g. `192.168.1.110:8088`) + user/password → **Testar** → **Adicionar**.
3. Click the server name at the top (▾) and pick the machine. The URL becomes `?node=<id>` — bookmark it if you like.

The main instance proxies everything (`/node/<id>/…`) to the other machine's MYUBUNTU, including the live stream, Portainer actions and the LAN speed test,
so other machines don't need to be reachable from your browser — only from the main server.

## 🔌 Smart plugs

**⚙ → Tomadas** → IP of the plug → **Detetar & adicionar**. Supported: Shelly Gen1 (`/status`, `/relay/0`), Shelly Gen2/Plus/Pro (`/rpc/Switch.*`),
Tasmota (`/cm?cmnd=…`), or "Outro" (any JSON URL + field path, read-only). Turning a plug off always asks for confirmation.
Shelly Gen2 with authentication enabled uses digest auth, which isn't supported yet — leave auth off on the plug or use the LAN only.

## 🎮 GPU

Intel and AMD GPUs are read from `/sys` (already mounted). For an **NVIDIA** card, install the NVIDIA Container Toolkit and add to the service:

```yaml
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: all
              capabilities: [gpu, utility]
```

---

## 🗄️ NAS monitoring

1. **On the NAS** (D-Link ShareCenter web UI): *Management → System Management → SNMP* → **Enable**, community `public`
   (or your own), *Apply*. Other NAS brands: enable SNMP v2c the same way.
2. **In MYUBUNTU**: click **⚙** on the NAS card → enter the NAS IP and community → **🔌 Testar ligação** shows exactly
   what the NAS exposes (CPU, RAM, D-Link MIB, temperature, volumes, disks) → **Guardar**.
3. Settings are stored in `/data/nas.json`; history in `/data/nas-sysstats.json` (same ranges as the host).

| Data | Source |
|---|---|
| CPU %, RAM, load | `UCD-SNMP-MIB` (fallback `HOST-RESOURCES-MIB`) |
| System temperature, fan, volumes, disks + disk temperatures, UPS | `DNS-340L-MIB` (`1.3.6.1.4.1.171.50.1.10.1.1`) |
| Network throughput | `IF-MIB` (64-bit counters when available) |
| Power | **Smart plug** (Shelly `…/rpc/Switch.GetStatus?id=0` → `apower`, Tasmota `…/cm?cmnd=Status%208` → `Power`, or any JSON + field path) — otherwise an **estimate**: base W + W per disk + CPU load. A NAS has no internal power meter. |

---

## 🧩 How it works

```mermaid
flowchart LR
  subgraph Host ["Ubuntu host · UBUNTUSV2026"]
    P["/proc"] --> M
    S["/sys · RAPL · hwmon"] --> M
    R["/ rootfs"] --> M
    PT["Portainer API"]
    O["Ookla CLI"]
  end
  M["MYUBUNTU<br/>Node.js · 1 s sampler"] -->|SSE live stream| B["Browser dashboard"]
  M <--> PT
  M --> O
  M --> D[("/data volume<br/>netstats · sysstats · speedtests")]
  B <-->|LAN speed test| M
```

- **Metrics** come from the host's `/proc`, `/sys` and `/` mounted read-only. Network counters are read from
  `/host/proc/1/net/dev` (the host network namespace), so `network_mode: host` is **not** needed.
- **Sampling** runs every second. Network totals/peaks are kept per hour (72 h) and per day (800 days);
  CPU / RAM / watts / temperature are kept per minute (24 h), per hour (120 days) and per day (800 days).
  Everything (including the live 5-min rings) is flushed to `/data` every 30 s and on shutdown, and restored on start —
  so updating the image keeps all history. The header shows **⚠ histórico não persistente** if `/data` is not mounted.
- **Power** uses Intel RAPL energy counters. RAPL measures the CPU/SoC, not the wall socket — the `psys`
  domain (Skylake and newer) is the closest to whole-platform power.
- **Live updates** are pushed with Server-Sent Events — no polling, no websockets library.
- **One npm dependency** (`net-snmp`, for the NAS): plain Node.js HTTP server + hand-made canvas/SVG charts.

### API

| Method | Path | |
|---|---|---|
| `GET` | `/api/stream` | SSE: `hello`, `metrics` (1 s), `speedtest` |
| `GET` | `/api/net/history?range=today\|5\|10\|30\|60\|120\|year` | Network history |
| `GET` | `/api/sys/history?range=…` | CPU / RAM / watts / temp / GPU history |
| `GET` `POST` `PUT` `DELETE` | `/api/plugs[/:id]` · `POST /api/plugs/:id/toggle` · `GET /api/plugs/:id/history` | Smart plugs |
| `GET` `POST` `PUT` `DELETE` | `/api/machines[/:id]` · `/node/:id/*` | Other machines + proxy |
| `GET` `PUT` | `/api/ui` | Visible modules per machine |
| `GET` | `/api/docker/overview` | Stacks with containers |
| `POST` | `/api/docker/containers/:id/{start,stop,restart,recreate}` | Container actions |
| `GET` | `/api/docker/containers/:id/{logs,stats}` | Logs / stats |
| `GET` `PUT` | `/api/docker/stacks/:id/file` · `/api/docker/stacks/:id` | Read / redeploy a stack |
| `POST` | `/api/docker/stacks/:id/{start,stop}` | Stack power |
| `POST` | `/api/speedtest/run` | Internet speed test (`{ serverId? }`) |

---

## 🛠 Troubleshooting

| Symptom | Fix |
|---|---|
| Header shows *"rede: só container"* | The container can't read the host's network namespace — add `network_mode: host` (and remove `ports`/`networks`). |
| Energy card says *"sensor indisponível"* | No readable RAPL counters. Check `ls /sys/class/powercap` on the host; some kernels need the `intel_rapl_common` module. |
| Stacks: *"Portainer inacessível"* | Set `PORTAINER_URL` explicitly (e.g. `https://192.168.0.221:9443`). |
| *Recreate* fails | Needs a recent Portainer 2.x. Use *Editor → Redeploy* with *pull* instead. |
| `Configuration - Could not retrieve or read configuration` | The Ookla CLI can't reach speedtest.net from the container (DNS, IPv6, firewall or an ad-blocking DNS like AdGuard/Pi-hole). MYUBUNTU now retries and **falls back to Cloudflare automatically**. To debug: `docker exec myubuntu speedtest --accept-license --accept-gdpr` and `docker exec myubuntu nslookup www.speedtest.net`. Or set `SPEEDTEST_ENGINE=cloudflare`. |
| Portugal server list says *Ookla indisponível* | Same cause as above — the server list comes from Ookla. The **Internet** button still works via Cloudflare. |

---

## 🔒 Security

The Portainer token gives **full control over Docker**. Keep it in `.env` or the Portainer stack env vars — never commit it.
Enable `DASH_USER` / `DASH_PASSWORD` and expose the dashboard only on your LAN or VPN.

Internet speed tests use the [Ookla Speedtest CLI](https://www.speedtest.net/apps/cli); running them implies accepting Ookla's license and privacy terms.

<div align="center"><sub>Made for UBUNTUSV2026 · MIT License</sub></div>
