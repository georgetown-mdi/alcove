#!/usr/bin/env python3
"""The relays' daily traffic budget (README.md, The traffic budget).

  relay_budget.py run      alcove-relay-budget.service: count and act
  relay_budget.py status   print the last count

`run` counts the bytes this host has sent over the last 24 hours. At
ALCOVE_RELAY_DAILY_BUDGET_GB it pauses the relays, and once the count falls to
half of that it starts them again. A pause is the file `paused` in the state
directory. While it is there coturn starts answering STUN alone
(render-config.sh) and the WebSocket relay does not start (its unit), whatever
starts them.

`status` exits 0 when the relays may run, 3 when they are paused, and 1 when
the count is not being kept or the relays have not taken the last change.

ALCOVE_RELAY_BUDGET_ROOT prefixes every path for
scripts/relay-budget.test.mjs.
"""

import json
import os
import subprocess
import sys
import time

WINDOW_SECONDS = 24 * 3600
BUCKET_SECONDS = 300
CHECK_SECONDS = 2
# A reboot forgets at most what was sent since the last save.
CHECKS_PER_SAVE = 5
# Longer than one check can take, with every systemctl call in it timing out.
STALE_SECONDS = 180
SYSTEMCTL_SECONDS = 30

COTURN = "alcove-relay.service"
WEBSOCKET = "alcove-relay-websocket.service"
PUBLISHER = "alcove-relay-metrics.service"

ROOT = os.environ.get("ALCOVE_RELAY_BUDGET_ROOT", "")
COUNT_FILE = ROOT + "/var/lib/alcove-relay-budget/count"
PAUSED_FILE = ROOT + "/var/lib/alcove-relay-budget/paused"


def log(message):
    print("relay-budget: " + message, file=sys.stderr, flush=True)


def gigabytes(count):
    return "%.2f GB" % (count / 1e9)


def read_text(path):
    with open(ROOT + path, encoding="ascii") as file:
        return file.read()


def read_counters():
    """The boot's id, and the bytes each interface with the default route has
    sent since that boot."""
    sent = {}
    for line in read_text("/proc/net/route").splitlines()[1:]:
        fields = line.split()
        if fields[1] == fields[7] == "00000000":
            name = fields[0]
            sent[name] = int(
                read_text("/sys/class/net/%s/statistics/tx_bytes" % name)
            )
    return read_text("/proc/sys/kernel/random/boot_id").strip(), sent


def systemctl(*arguments):
    """Whether the command succeeded."""
    try:
        done = subprocess.run(
            ("systemctl", "--no-ask-password") + arguments,
            stdin=subprocess.DEVNULL,
            timeout=SYSTEMCTL_SECONDS,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return False
    return done.returncode == 0


def apply_to_relays(paused):
    """Has the relays take a pause or its end, and returns whether they did.
    coturn is restarted only if it runs, and the WebSocket relay started only
    if it is enabled, so one an operator turned off stays off."""
    stopped = True
    if paused:
        stopped = systemctl("stop", WEBSOCKET)
    elif systemctl("is-enabled", "--quiet", WEBSOCKET):
        # Not retried: a retry would restart coturn, and end the exchanges it
        # relays, every ten seconds.
        if not systemctl("start", WEBSOCKET):
            log("systemctl could not start %s; start it by hand" % WEBSOCKET)
    return systemctl("try-restart", COTURN) and stopped


class Budget:
    """The count, and the relays' state that follows from it."""

    def __init__(self, limit=0):
        self.limit = limit
        self.boot_id = ""
        # What each interface's counter read at the last check.
        self.counters = {}
        # Bytes sent, by the clock time each five minutes began.
        self.buckets = {}
        # Whether the relays have taken the last pause or resume. False at the
        # first run, which so shows that this service can restart them.
        self.applied = False
        self.checks = 0

    def load(self):
        """Raises OSError or ValueError where the file cannot be used."""
        try:
            with open(COUNT_FILE, encoding="ascii") as file:
                record = json.load(file)
            counters = {name: int(sent) for name, sent in record["counters"].items()}
            # Through float, which refuses a number too large to report.
            buckets = {
                int(at): int(float(sent)) for at, sent in record["buckets"].items()
            }
            boot_id, applied = str(record["boot_id"]), bool(record["applied"])
            limit = float(record["limit"])
        except (
            AttributeError,
            KeyError,
            OverflowError,
            RecursionError,
            TypeError,
        ) as error:
            raise ValueError("a field is missing or malformed") from error
        self.boot_id, self.applied = boot_id, applied
        self.counters, self.buckets = counters, buckets
        # `status` takes the limit from the file, `run` from relay.env.
        self.limit = self.limit or limit

    def save(self):
        record = {
            "boot_id": self.boot_id,
            "counters": self.counters,
            "buckets": self.buckets,
            "applied": self.applied,
            "limit": self.limit,
        }
        # Replaced whole, so a power loss leaves the old file or the new one. A
        # full disk must not keep the relays from being paused.
        try:
            with open(COUNT_FILE + ".new", "w", encoding="ascii") as file:
                json.dump(record, file)
                file.flush()
                os.fsync(file.fileno())
            os.replace(COUNT_FILE + ".new", COUNT_FILE)
        except OSError as error:
            log("could not write the count (%s)" % error)

    def total(self):
        return sum(self.buckets.values())

    def age(self, now):
        """Drops what was sent over 24 hours ago. A bucket from after now, left
        by a clock since set back, counts as sent now."""
        current = now - now % BUCKET_SECONDS
        kept = {}
        for start, sent in self.buckets.items():
            if start + BUCKET_SECONDS + WINDOW_SECONDS > now:
                start = min(start, current)
                kept[start] = kept.get(start, 0) + sent
        self.buckets = kept

    def count(self, now):
        """Adds what was sent since the last check."""
        boot_id, counters = read_counters()
        if boot_id != self.boot_id:
            self.counters = dict.fromkeys(self.counters, 0)
            self.boot_id = boot_id
        current = now - now % BUCKET_SECONDS
        for name, value in counters.items():
            last = self.counters.get(name, value)
            # A lower value is a counter that started again from 0.
            sent = value - last if value >= last else value
            self.buckets[current] = self.buckets.get(current, 0) + sent
            self.counters[name] = value
        self.age(now)

    def check(self, now):
        self.count(now)
        total = self.total()
        paused = os.path.exists(PAUSED_FILE)
        change = total <= self.limit / 2 if paused else total >= self.limit
        if change:
            # Saved before the file changes, so a run that ends partway is
            # finished by the next.
            self.applied = False
            self.save()
            paused = not paused
            if paused:
                open(PAUSED_FILE, "w", encoding="ascii").close()
                result = "are paused until that falls to %s" % gigabytes(
                    self.limit / 2
                )
            else:
                os.unlink(PAUSED_FILE)
                result = "start again"
            log(
                "this server has sent %s in 24 hours, so the relays %s"
                % (gigabytes(total), result)
            )
        due = change or self.checks % CHECKS_PER_SAVE == 0
        if due and not self.applied:
            self.applied = apply_to_relays(paused)
            if not self.applied:
                log("systemctl could not restart or stop the relays; trying again")
        if due:
            self.save()
        if change and os.environ.get("ALCOVE_RELAY_METRICS_REGION"):
            systemctl("start", "--no-block", PUBLISHER)
        self.checks += 1


def last_budget(limit):
    """The budget as the last run left it, or a count that starts at 0."""
    budget = Budget(limit)
    try:
        budget.load()
    except FileNotFoundError:
        log("there is no count yet, so it starts at 0")
    except (OSError, ValueError) as error:
        log("%s cannot be used (%s), so the count starts at 0" % (COUNT_FILE, error))
    return budget


def run():
    budget = last_budget(float(os.environ["ALCOVE_RELAY_DAILY_BUDGET_GB"]) * 1e9)
    while True:
        budget.check(int(time.time()))
        time.sleep(CHECK_SECONDS)


def status():
    budget = Budget()
    now = int(time.time())
    try:
        budget.load()
        written = os.stat(COUNT_FILE).st_mtime
    except (OSError, ValueError) as error:
        print("the traffic count cannot be read (%s)" % error)
        return 1
    if now - written > STALE_SECONDS:
        print("the traffic count was last written %d seconds ago" % (now - written))
        return 1
    if not budget.applied:
        print("systemctl has not restarted the relays for the last pause or resume")
        return 1
    budget.age(now)
    sent = "%s sent in 24 hours, of a budget of %s" % (
        gigabytes(budget.total()),
        gigabytes(budget.limit),
    )
    if not os.path.exists(PAUSED_FILE):
        print(sent)
        return 0
    print(
        "%s; the relays are paused until that falls to %s"
        % (sent, gigabytes(budget.limit / 2))
    )
    return 3


if __name__ == "__main__":
    if sys.argv[1:] == ["run"]:
        run()
    elif sys.argv[1:] == ["status"]:
        sys.exit(status())
    else:
        print("usage: relay_budget.py run | status", file=sys.stderr)
        sys.exit(2)
