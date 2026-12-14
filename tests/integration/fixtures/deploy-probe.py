"""Request URL every 0.1 s until STOP_FILE exists, then print a JSON summary. Usage: URL STOP_FILE [HOST].

Counts failed requests, the longest run of failures, and which app versions answered,
so a redeploy shows whether users would have seen an error. A request that fails counts
for up to its 2 s timeout, so longest_failure_s is a ceiling, not a measured outage.
"""
import json
import os
import sys
import time
import urllib.request

url, stop_file = sys.argv[1], sys.argv[2]
headers = {"Host": sys.argv[3]} if len(sys.argv) > 3 else {}
requests = failures = 0
versions = {}
longest = 0.0
failing_since = None
while not os.path.exists(stop_file):
    started = time.monotonic()
    requests += 1
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=2) as response:
            version = json.load(response)["version"]
        versions[version] = versions.get(version, 0) + 1
        if failing_since is not None:
            longest = max(longest, started - failing_since)
            failing_since = None
    except Exception:
        failures += 1
        if failing_since is None:
            failing_since = started
    time.sleep(max(0.0, 0.1 - (time.monotonic() - started)))
if failing_since is not None:
    longest = max(longest, time.monotonic() - failing_since)
print(json.dumps({"requests": requests, "failures": failures, "longest_failure_s": round(longest, 1), "versions": versions}))
