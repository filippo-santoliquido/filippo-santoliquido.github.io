#!/usr/bin/env python3
"""Download visitor statistics from GoatCounter and write the JSON read by the
homepage figure (assets/js/visitor-stats.js). Run daily by
.github/workflows/visitor-stats.yml; standard library only.

Environment:
  GOATCOUNTER_CODE   site code, e.g. "filippo-santoliquido"
  GOATCOUNTER_TOKEN  API token with permission to read statistics
  GOATCOUNTER_START  first day to include (YYYY-MM-DD), the day counting began

Output schema:
  updated    ISO timestamp of this run
  mock       false
  first_day  YYYY-MM-DD of daily[0]
  daily      visits per day, one entry per consecutive day, up to yesterday (UTC)
  countries  {"YYYY-MM": {"IT": n, ...}} visits per country per calendar month
"""
import datetime as dt
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

CODE = os.environ["GOATCOUNTER_CODE"]
TOKEN = os.environ["GOATCOUNTER_TOKEN"]
START = dt.date.fromisoformat(os.environ["GOATCOUNTER_START"])
API = os.environ.get("GOATCOUNTER_API") or f"https://{CODE}.goatcounter.com/api/v0"
UTC = dt.timezone.utc


def get(path, **params):
    """GET an API endpoint, respecting the 4 requests/second rate limit.

    Temporary failures are retried a few times: GoatCounter occasionally answers
    a valid request with 404 or 5xx (seen on 2026-12-09), and the network can
    hiccup. Anything else (e.g. 401/403, a bad token) stops at once."""
    url = f"{API}/{path}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(url, headers={
        "Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"})
    attempts = 5
    for attempt in range(attempts):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                time.sleep(0.3)
                return json.load(r)
        except urllib.error.HTTPError as e:
            msg = f"GoatCounter API error {e.code} for {path}: {e.read().decode(errors='replace')[:300]}"
            if e.code == 429:
                wait = int(e.headers.get("X-Rate-Limit-Reset", "2")) + 1
            elif e.code == 404 or e.code >= 500:
                wait = 20 * (attempt + 1)
            else:
                sys.exit(msg)
        except (urllib.error.URLError, TimeoutError) as e:
            msg, wait = f"Could not reach GoatCounter for {path}: {getattr(e, 'reason', e)}", 20 * (attempt + 1)
        if attempt < attempts - 1:
            print(f"{msg} -- retrying in {wait}s", flush=True)
            time.sleep(wait)
    sys.exit(msg)


def iso(day):
    return dt.datetime.combine(day, dt.time(), UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def main(out_path):
    today = dt.datetime.now(UTC).date()
    last = today - dt.timedelta(days=1)          # only complete days
    if last < START:
        data = {"updated": dt.datetime.now(UTC).isoformat(timespec="seconds"), "mock": False,
                "first_day": START.isoformat(), "daily": [], "countries": {}}
        json.dump(data, open(out_path, "w"), separators=(",", ":"))
        return

    # Daily totals, in ~90-day chunks. Each request is padded by 2 days on both
    # sides and only the inner days are kept, so day boundaries in the site's
    # time zone never cut a day short.
    per_day = {}
    chunk = START
    while chunk <= last:
        chunk_end = min(chunk + dt.timedelta(days=89), last)
        r = get("stats/total", start=iso(chunk - dt.timedelta(days=2)),
                end=iso(chunk_end + dt.timedelta(days=3)))
        for s in r.get("stats") or []:
            day = dt.date.fromisoformat(s["day"][:10])
            if chunk <= day <= chunk_end:
                per_day[day] = s.get("daily", 0)
        chunk = chunk_end + dt.timedelta(days=1)
    n = (last - START).days + 1
    daily = [per_day.get(START + dt.timedelta(days=i), 0) for i in range(n)]

    # Visits per country, per calendar month. GoatCounter includes the end day
    # (it filters on day <= end), so end on the month's last day, or on
    # yesterday for the current month, to skip today's partial counts and the
    # next month's first day.
    countries = {}
    month = START.replace(day=1)
    while month <= last:
        nxt = (month + dt.timedelta(days=32)).replace(day=1)
        a, b = max(month, START), min(nxt - dt.timedelta(days=1), last)
        counts, offset = {}, 0
        while True:
            r = get("stats/locations", start=iso(a), end=iso(b), limit=100, offset=offset)
            for s in r.get("stats") or []:
                code = (s.get("id") or "").upper()
                code = code if len(code) == 2 and code.isalpha() else ""   # "" = unknown
                counts[code] = counts.get(code, 0) + s.get("count", 0)
            if not r.get("more"):
                break
            offset += 100
        countries[month.strftime("%Y-%m")] = dict(sorted(counts.items(), key=lambda kv: -kv[1]))
        month = nxt

    data = {"updated": dt.datetime.now(UTC).isoformat(timespec="seconds"), "mock": False,
            "first_day": START.isoformat(), "daily": daily, "countries": countries}
    json.dump(data, open(out_path, "w"), separators=(",", ":"))
    print(f"{sum(daily)} visits over {n} days; {len(countries)} months of country data")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "visitor-stats.json")
