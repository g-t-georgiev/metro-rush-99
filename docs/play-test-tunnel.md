# Play-testing with friends over a Cloudflare Tunnel

`bun run tunnel` runs the game server on your own PC and gives you an
`https://` address that friends open in their browser. It uses a
[Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/):
`cloudflared` connects **out** from your PC to Cloudflare, and players reach
Cloudflare, never your PC directly.

- No ports to open on the router, no firewall rule.
- Your home IP address is not shown to players.
- The game, the WebSocket multiplayer (`/ws`) and the level packs all go
  through the one address (the client connects to the page's own host, with
  `wss://` on https).

## One-time setup (Windows)

1. Install cloudflared (open a **new** terminal afterwards so it is on PATH):

   ```powershell
   winget install --id Cloudflare.cloudflared
   cloudflared --version
   ```

   macOS: `brew install cloudflared`. Linux: see
   [Cloudflare's downloads page](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/).

2. Nothing else. A *quick tunnel* needs no Cloudflare account and no login.

## Each play-test

```powershell
cd C:\Users\georg\Desktop\Github\metro-rush-99
bun run tunnel
```

It builds the client, starts the server in production mode on
`127.0.0.1:3000`, opens the tunnel and prints:

```
  Send this to your friends:  https://some-random-words.trycloudflare.com
```

Send that link. **Ctrl+C** stops the tunnel and the server (players are told
to reconnect). Keep the PC awake while people are playing.

Options (`bun run tunnel --help`):

| Option | What it does |
| --- | --- |
| `--authority server` | The server runs every car (inputs up, states down). Use it when you want to rule out a friend's client cheating or desyncing. |
| `--no-build` | Skip the build when `dist/` is already current. |
| `--port 3001` | Another local port, if 3000 is taken. |
| `--verbose` | Print cloudflared's whole log (by default only its errors). |
| `--cloudflared C:\path\cloudflared.exe` | Use a cloudflared that is not on PATH. |
| `--name metro` | Run a named tunnel instead (below). |

### What the script sets for the server

| Setting | Value | Why |
| --- | --- | --- |
| `NODE_ENV` | `production` | Serves the built `dist/`; no Vite dev server, no editor "Save to repo" endpoint. |
| `HOST` | `127.0.0.1` | Only the tunnel (and you) can reach the server, not other machines on your network. |
| `TRUST_PROXY` | `1` | Every player arrives from cloudflared on 127.0.0.1, so per-player limits read the player's real address from Cloudflare's `cf-connecting-ip` header. Safe only because of `HOST` above. |
| `NET_AUTHORITY` | `client` or `server` | From `--authority`. |

Races, leaderboards and ghosts are saved in `data\metro_rush.sqlite` as
usual, so they carry over between play-tests.

### Direct browser-to-browser links (WebRTC)

Direct links between players are **off by default**. Each player can turn
them on in the Net/DB tab ("Direct connections"); a link only forms between
two players who both have it on, and it shows each one's IP address to the
other. Their signaling goes over the same WebSocket, so it works through the
tunnel unchanged, and the link itself never touches your PC. The server still
gets every car state and decides the race; the link only draws other cars
sooner. With no TURN relay configured (`ICE_SERVERS` or
`CLOUDFLARE_TURN_KEY_ID`/`_TOKEN`, see `apps/server/src/iceServers.ts`), two
players behind strict NATs simply stay on the WebSocket.

## Limits of a quick tunnel

- The address is **new every time** you start it.
- Anyone who has the link can join while it runs.
- Cloudflare allows 200 requests in flight at once and gives no uptime
  guarantee: fine for a group of friends, not for a public launch. That is
  what the cloud host is for.
- A quick tunnel will not start if `%USERPROFILE%\.cloudflared\config.yml`
  exists (that file is for named tunnels). Rename it, or use `--name`.

## Optional: a fixed address (named tunnel)

Only if you want the same address every time. It needs a free Cloudflare
account and a domain whose DNS is on Cloudflare.

```powershell
cloudflared tunnel login                          # opens the browser, pick the domain
cloudflared tunnel create metro                   # once; writes a credentials file
cloudflared tunnel route dns metro play.example.com
bun run tunnel --name metro                       # each play-test
```

Friends then open `https://play.example.com`.

## Troubleshooting

- **"cloudflared was not found"**: install it (above) and open a new terminal.
- **"did not answer on port 3000"**: something else uses the port; try
  `--port 3001`.
- **Friends see a Cloudflare error page (1033 / 502)**: the tunnel is up but
  the server stopped; check the terminal for the server's error.
- **Players are refused for "too many connections"**: the per-address limit
  (`MAX_CONNECTIONS_PER_IP`) counts players behind one home router as one
  address; set it higher before `bun run tunnel`, e.g.
  `$env:MAX_CONNECTIONS_PER_IP=16; bun run tunnel`.
