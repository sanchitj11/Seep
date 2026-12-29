# Sweep

Sweep (Seep) card game played from each player's phone. No bots.

- **4-Player Sweep**: two partnerships (seats 0 and 2 vs 1 and 3).
- **2-Player Open Sweep**: head to head. Each player has 4 secret cards plus 5 piles of 4 cards whose top card is face-up.

Every game is a single deal. It ends when all players run out of cards, and the higher total (card points plus sweep bonuses) wins. The loser deals the next round.

## Run locally

With Node 16+:

```
node server.js
```

Or on Windows without Node:

```
powershell -ExecutionPolicy Bypass -File .\start-server.ps1
```

Open `http://localhost:8000`, create a game, and have the other players open the link shown in the lobby (same Wi-Fi).

## Architecture

- `server.js` (or `server.cs` for the Windows script): a small relay that serves the files and passes messages between browsers. It does not know the rules.
- `host.js`: the authoritative game controller. It runs in the **host player's browser**, so the host must keep their page open.
- `engine.js`: rules, validation and scoring.
- `ui.js`, `style.css`, `index.html`: the interface.
- `tests.html`: open in a browser to run the rule tests.

## Deploy on Render

1. Push this repo to GitHub.
2. In Render: **New > Web Service**, pick the repo. Render reads `render.yaml` (Node, `node server.js`).
3. Share the Render URL. The lobby shows a link with the game code.

Notes: games live in memory on a single instance, and a free instance sleeps when idle and loses rooms on restart.
