#!/usr/bin/env python3
"""Paced matchmaker for the Stockfih Lichess bot (runs next to lichess-bot, which plays the games).

Why: Lichess lets an account create about 200 challenges a day ("challenge.create.user", 1 per bot
challenge). lichess-bot's own matchmaking challenges about once a minute whenever it is idle, and
most challenges go to bots that are busy, offline or decline, so the bot used up the day's
challenges in ~12 hours and then sat idle (429 "Too many requests") for the next 12.

This script:
  * keeps a ledger of every challenge it sends (saved to a state file, kept between runs) and never
    sends more than DAY_CAP in any 24 hours or HOUR_CAP in any hour, so the budget lasts all day;
  * only challenges when Stockfih is not playing, and only bots that are online and not playing;
  * remembers bots that decline (a few days) or ignore challenges (half a day) and skips them;
  * prefers bots that accepted before;
  * on a 429 stops challenging for 15, then 30 minutes instead of retrying every minute.
Incoming challenges are still accepted by lichess-bot, so the bot keeps playing while paused.

Uses only the Python standard library. Token comes from LICHESS_BOT_TOKEN.
  python3 lichess/matchmaker.py --state FILE [--minutes N] [--stop-before M]
"""
import argparse
import json
import os
import random
import signal
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

API = os.environ.get("LICHESS_URL", "https://lichess.org").rstrip("/")
DAY_CAP = 170            # Lichess allows ~200/day; leave room for challenges sent by hand or another copy
HOUR_CAP = 8             # 8/hour * 22 h of play a day ~= the daily cap, so it never runs dry
MIN_GAP = 90             # seconds between two challenges
AFTER_GAME = 60          # seconds to wait after a game before challenging again
ANSWER_WAIT = 25         # seconds to wait for an answer (Lichess drops bot challenges after ~20 s)
RATING_MIN, RATING_MAX = 2200, 2700
TIME_CONTROLS = [60, 180, 300]
INCREMENTS = [1, 2, 3]
BLOCK_LATER = 86400
BLOCK_DECLINE = 3 * 86400
BLOCK_DECLINE_HARD = 7 * 86400   # "generic"/"later"/"noBot" etc.
BLOCK_NO_ANSWER = 12 * 3600
BLOCK_ERROR = 86400
PAUSE_429 = [900, 1800]       # a refused (429) challenge does not use up budget, so probing every 30 min is cheap


def log(*a):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), "[matchmaker]", *a, flush=True)


class RateLimited(Exception):
    def __init__(self, seconds=None, body=None):
        super().__init__(f"rate limited ({seconds})")
        self.seconds = seconds
        self.body = body


class ChallengeLimited(RateLimited):
    """429 on creating a challenge: the daily challenge budget is used up."""


class Api:
    def __init__(self, token, base=API):
        self.token = token
        self.base = base

    def _req(self, method, path, data=None, params=None, accept="application/json", timeout=20):
        url = self.base + path
        if params:
            url += "?" + urllib.parse.urlencode(params)
        body = urllib.parse.urlencode(data).encode() if data is not None else None
        req = urllib.request.Request(url, data=body, method=method, headers={
            "Authorization": f"Bearer {self.token}",
            "Accept": accept,
            "User-Agent": "stockfih-matchmaker",
        })
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.status, r.read().decode()
        except urllib.error.HTTPError as e:
            text = e.read().decode(errors="replace")
            if e.code == 429:
                secs = None
                try:
                    secs = float(json.loads(text).get("ratelimit", {}).get("seconds"))
                except Exception:
                    ra = e.headers.get("Retry-After")
                    secs = float(ra) if ra and ra.isdigit() else None
                raise RateLimited(secs, text)
            return e.code, text

    def json(self, method, path, **kw):
        status, text = self._req(method, path, **kw)
        try:
            return status, json.loads(text) if text.strip() else {}
        except ValueError:
            return status, {"error": text[:200]}

    def me(self):
        return self.json("GET", "/api/account")[1]

    def playing(self):
        status, j = self.json("GET", "/api/account/playing")
        return status == 200 and bool(j.get("nowPlaying"))

    def online_bots(self, nb=300):
        status, text = self._req("GET", "/api/bot/online", params={"nb": nb}, accept="application/x-ndjson", timeout=30)
        bots = []
        if status == 200:
            for line in text.splitlines():
                line = line.strip()
                if line:
                    try:
                        bots.append(json.loads(line))
                    except ValueError:
                        pass
        return bots

    def busy(self, ids):
        """ids of users that are offline or playing right now."""
        out = set()
        for i in range(0, len(ids), 100):
            status, j = self.json("GET", "/api/users/status", params={"ids": ",".join(ids[i:i + 100])})
            if status != 200 or not isinstance(j, list):
                continue
            for u in j:
                if u.get("playing") or not u.get("online"):
                    out.add(u.get("id", "").lower())
        return out

    def challenge(self, username, limit, inc, rated):
        return self.json("POST", f"/api/challenge/{username}", data={
            "rated": "true" if rated else "false", "clock.limit": limit, "clock.increment": inc,
            "variant": "standard"})

    def show(self, cid):
        return self.json("GET", f"/api/challenge/{cid}/show")

    def cancel(self, cid):
        try:
            self._req("POST", f"/api/challenge/{cid}/cancel")
        except RateLimited:
            pass


class State:
    """Challenge ledger and opponent memory, saved as JSON between runs."""

    def __init__(self, path):
        self.path = path
        self.sent = []          # unix times of challenges sent
        self.blocked = {}       # bot id -> unix time until which we skip it
        self.accepted = {}      # bot id -> number of accepted challenges
        self.paused_until = 0
        self.strikes = 0        # 429s in a row
        if path and os.path.exists(path):
            try:
                with open(path) as f:
                    d = json.load(f)
                self.sent = [float(t) for t in d.get("sent", [])]
                self.blocked = {k: float(v) for k, v in d.get("blocked", {}).items()}
                self.accepted = {k: int(v) for k, v in d.get("accepted", {}).items()}
                self.paused_until = min(float(d.get("paused_until", 0)), time.time() + PAUSE_429[-1])
                self.strikes = int(d.get("strikes", 0))
            except Exception as e:
                log("could not read state, starting fresh:", e)

    def save(self, now=None):
        now = now or time.time()
        self.sent = [t for t in self.sent if t > now - 86400]
        self.blocked = {k: v for k, v in self.blocked.items() if v > now}
        if not self.path:
            return
        tmp = self.path + ".tmp"
        with open(tmp, "w") as f:
            json.dump({"sent": self.sent, "blocked": self.blocked, "accepted": self.accepted,
                       "paused_until": self.paused_until, "strikes": self.strikes}, f)
        os.replace(tmp, self.path)

    def wait_needed(self, now):
        """Seconds until the budget allows another challenge (0 = now)."""
        waits = [self.paused_until - now]
        day = sorted(t for t in self.sent if t > now - 86400)
        if len(day) >= DAY_CAP:
            waits.append(day[len(day) - DAY_CAP] + 86400 - now)
        hour = [t for t in day if t > now - 3600]
        if len(hour) >= HOUR_CAP:
            waits.append(hour[len(hour) - HOUR_CAP] + 3600 - now)
        if day:
            waits.append(day[-1] + MIN_GAP - now)
        return max(0.0, *waits)

    def block(self, bot, seconds, now):
        self.blocked[bot] = max(self.blocked.get(bot, 0), now + seconds)

    def rate_limited(self, now, seconds=None):
        pause = seconds if seconds else PAUSE_429[min(self.strikes, len(PAUSE_429) - 1)]
        self.strikes += 1
        self.paused_until = now + pause
        return pause


def blitz_rating(bot):
    p = bot.get("perfs", {}).get("blitz", {})
    if p.get("prov"):
        return None
    return p.get("rating")


def choose(bots, state, me_id, busy, now, rng=random):
    pool = []
    for b in bots:
        bid = b.get("id", "").lower()
        r = blitz_rating(b)
        if not bid or bid == me_id or bid in busy or state.blocked.get(bid, 0) > now:
            continue
        if b.get("tosViolation") or b.get("disabled") or r is None or not RATING_MIN <= r <= RATING_MAX:
            continue
        pool.append((b, 1 + 3 * min(state.accepted.get(bid, 0), 3)))
    if not pool:
        return None
    return rng.choices([b for b, _ in pool], weights=[w for _, w in pool])[0]


def try_one(api, state, me_id, rng=random):
    """Send one challenge if a suitable bot is free. Returns 'game', 'none', or a short reason."""
    now = time.time()
    bots = api.online_bots()
    cands = [b.get("id", "").lower() for b in bots
             if b.get("id") and state.blocked.get(b.get("id", "").lower(), 0) <= now]
    busy = api.busy(cands) if cands else set()
    bot = choose(bots, state, me_id, busy, now, rng)
    if not bot:
        return "no free opponent"
    name, bid = bot.get("username", bot["id"]), bot["id"].lower()
    limit, inc, rated = rng.choice(TIME_CONTROLS), rng.choice(INCREMENTS), rng.random() < 0.5
    state.sent.append(now)
    state.save(now)
    try:
        status, j = api.challenge(name, limit, inc, rated)
    except RateLimited as e:
        raise ChallengeLimited(e.seconds, e.body)
    cid = j.get("id") or j.get("challenge", {}).get("id")
    if not cid:
        rl = j.get("ratelimit", {})
        if rl.get("key") == "bot.vsBot.day":          # the opponent played its 100 bot games today
            state.block(bid, float(rl.get("seconds", 86400)), now)
        else:
            state.block(bid, BLOCK_ERROR, now)
        log(f"challenge to {name} refused ({status}): {str(j.get('error', j))[:150]}")
        return "refused"
    state.strikes = 0
    log(f"challenged {name} ({blitz_rating(bot)}) {limit // 60}+{inc} {'rated' if rated else 'casual'}: {cid}")
    deadline = time.time() + ANSWER_WAIT
    st = "created"
    while time.time() < deadline:
        time.sleep(3)
        _, c = api.show(cid)
        st = c.get("status", st)
        if st != "created":
            break
    if st == "accepted":
        state.accepted[bid] = state.accepted.get(bid, 0) + 1
        state.save()
        log(f"{name} accepted")
        return "game"
    if st == "declined":
        key = c.get("declineReasonKey", "")
        if key == "later":                      # "not accepting challenges at the moment"
            secs = BLOCK_LATER
        elif key in ("timeControl", "tooFast", "tooSlow", "rated", "casual"):
            secs = BLOCK_DECLINE
        else:                                   # generic, noBot, ...
            secs = BLOCK_DECLINE_HARD
        state.block(bid, secs, time.time())
        log(f"{name} declined ({key or '?'}): {c.get('declineReason', '')}")
    else:
        api.cancel(cid)
        state.block(bid, BLOCK_NO_ANSWER, time.time())
        log(f"{name} did not answer ({st}), cancelled")
    state.save()
    return st


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--state", default=os.path.expanduser("~/Documents/stockfih-bot/matchmaker-state.json"))
    ap.add_argument("--minutes", type=float, default=0, help="stop after this many minutes (0 = run until killed)")
    ap.add_argument("--stop-before", type=float, default=15, help="stop challenging this many minutes before the end")
    a = ap.parse_args()
    token = os.environ.get("LICHESS_BOT_TOKEN", "").strip()
    if not token:
        log("LICHESS_BOT_TOKEN is not set; not challenging anyone.")
        return 0
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    signal.signal(signal.SIGINT, lambda *_: sys.exit(0))
    end = time.time() + a.minutes * 60 - a.stop_before * 60 if a.minutes else float("inf")
    api, state = Api(token), State(a.state)
    me_id = ""
    for _ in range(10):
        try:
            me_id = api.me().get("id", "")
            if me_id:
                break
        except Exception as e:
            log("account lookup failed:", e)
        time.sleep(30)
    used = len([t for t in state.sent if t > time.time() - 86400])
    log(f"start as {me_id or '?'}: {used}/{DAY_CAP} challenges used in the last 24 h, "
        f"{len(state.blocked)} bots skipped for now")
    last_playing = time.time()
    while time.time() < end:
        try:
            now = time.time()
            wait = state.wait_needed(now)
            if wait > 0:
                time.sleep(min(wait, 60, max(1, end - now)))
                continue
            if api.playing():
                last_playing = time.time()
                time.sleep(15)
                continue
            if time.time() - last_playing < AFTER_GAME:
                time.sleep(10)
                continue
            result = try_one(api, state, me_id)
            if result == "game":
                time.sleep(20)          # give the game time to show up in /api/account/playing
                last_playing = time.time()
            elif result == "no free opponent":
                time.sleep(120)
        except ChallengeLimited as e:
            pause = state.rate_limited(time.time(), e.seconds)
            state.save()
            log(f"Lichess says too many challenges (429); pausing challenges for {pause / 60:.0f} min. "
                "Incoming challenges are still accepted.")
        except RateLimited:         # some other endpoint is busy: just slow down
            log("Lichess asked us to slow down; waiting 2 min")
            time.sleep(120)
        except Exception as e:      # network trouble etc.: never crash the run
            log("error:", repr(e)[:200])
            time.sleep(60)
    state.save()
    log("done for this session")
    return 0


if __name__ == "__main__":
    sys.exit(main())
