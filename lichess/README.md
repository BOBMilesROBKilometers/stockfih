# Stockfih on Lichess

Runs Stockfih as a Lichess bot through [lichess-bot](https://github.com/lichess-bot-devs/lichess-bot).
When idle it challenges other bots to rated games (1+1 to 5+3) and accepts challenges, so it builds a real rating.

Challenges are sent by `matchmaker.py` (started by `start.sh`), not by lichess-bot's own matchmaking. Lichess allows an
account only about 200 challenges a day, so the matchmaker sends at most 8 an hour and 170 a day, only to bots that are
online and not already playing, skips bots that declined or ignored it, and pauses for an hour or more if Lichess still
answers "too many requests". Incoming challenges are always accepted. Its memory is in `matchmaker-state.json` in the bot
folder (on GitHub Actions it is kept in the cache between runs) and its log in `logs/matchmaker.log`.

## One-time setup

1. Make a **new** Lichess account for the bot (a bot account can't be your normal one, and it must not have played any game).
2. Logged in as the bot, open <https://lichess.org/account/oauth/token/create?scopes[]=bot:play&description=Stockfih>, click **Create**, and copy the token.
3. In Terminal, from this repo:
   ```sh
   lichess/setup.sh          # needs Node.js and Python 3.11+
   lichess/save-token.sh     # paste the token; it is saved to ~/.stockfih-lichess-token (only you can read it)
   lichess/start.sh --upgrade   # turns the account into a BOT account (one time only), then starts playing
   ```

Optional: put a Polyglot book at `~/Documents/stockfih-bot/books/masters.bin` before `setup.sh` to vary the first moves.

## Running

- `lichess/start.sh` plays in the foreground (Ctrl-C stops after the current game). It keeps the Mac awake while it runs.
- `lichess/autostart.sh on` runs it in the background, starts it at login and restarts it if it crashes. `off` stops it.
- Log: `~/Documents/stockfih-bot/logs/bot.log`. Games: `https://lichess.org/@/<bot name>`.

Settings (time controls, matchmaking, resign/draw rules) are in `config.template.yml`; run `setup.sh` again after changing it.

## Swapping in a newer engine

lichess-bot starts `lichess/engine`, a tiny script whose last line picks the engine. It defaults to
`STOCKFIH_ENGINE=wasm node uci.js`: the WebAssembly core in `wasm/`, searching on every CPU core (UCI option
`Threads`). Plain `node uci.js` uses the JavaScript engine in `web/engine.js` instead. To change it, edit that
last line (examples are in the script), then restart the bot. Anything that speaks UCI works.

## Running on GitHub instead of a Mac

The `Lichess bot` workflow (`.github/workflows/lichess-bot.yml`) plays for up to 5.5 hours per run on GitHub's servers.

1. Repo **Settings > Secrets and variables > Actions > New repository secret**: name `LICHESS_BOT_TOKEN`, value = the token.
2. **Actions > Lichess bot > Run workflow**, choose the hours. The first run turns the account into a BOT account.

The workflow only works once it is on the default branch (main). The bot log is saved as a run artifact.
GitHub Actions is meant for build and test jobs, not always-on servers, so use it for sessions now and then; a Mac or a small server is the long-term home.

## Endgames
- With 7 or fewer pieces the bot asks the Lichess tablebase for the perfect move (`online_egtb` in the config) while it has at least 5 seconds on its clock.
- Stockfih's own tables (4 or fewer pieces, `web/tb/`, built by `node web/build_tables.js`) also sit inside the engine's search, so it steers 5- and 6-piece endings into won 4-piece ones even without the internet. The GitHub Actions workflow builds them once and caches them. To use them on the Mac, run `node web/build_tables.js` once in the repo folder (about 7 minutes, 43 MB).
