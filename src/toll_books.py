#!/usr/bin/env python3
"""Count toroSOL's transfer tolls from the chain: who paid them, who took them out, how much was burned.

    python3 toll_books.py                          the last seven days
    python3 toll_books.py 2026-12-20               one day (UTC)
    python3 toll_books.py 2026-12-19 2026-12-21    several days, both included
    python3 toll_books.py --list ...               also every transaction that collected or burned

Only the Python standard library. No key, no wallet, nothing is sent. It reads every successful transaction that
names the mint or its pool in that time, one call each, about two seconds per transaction on the public endpoint.
Another endpoint: RPC_URL=https://... python3 toll_books.py
"""
import datetime, json, os, sys, time, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor

MINT, POOL = "Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt", "3X1zrKG6mkWPrbKNuBckNEwUKeQkEB3FEcbSAUdzzAfp"
POOL_PROGRAM = "SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY"
OPERATOR = {"331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth", "12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2"}
URL = os.environ.get("RPC_URL", "https://api.mainnet-beta.solana.com")
# The toll by epoch until today, in hundredths of a percent. Later changes are read from the mint.
PAST = [(0, 200), (1104, 500), (1117, 100), (1120, 300)]
# Mint and pool were both made before this slot, on 24 November 2026.
LAUNCHED = 473_465_000
UTC = datetime.timezone.utc


def rpc(method, *params):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    error, unknown = None, 0
    for _ in range(40):
        try:
            req = urllib.request.Request(URL, body, {"Content-Type": "application/json", "User-Agent": "toll-books"})
            answer = json.load(urllib.request.urlopen(req, timeout=40))
            if answer.get("result") is not None:
                return answer["result"]
            # Behind one address there can be nodes that know the transaction and others that do not.
            error, wait, unknown = answer.get("error") or "not known to this endpoint", 0.3, unknown + 1
            if unknown == 15:
                break
        except urllib.error.HTTPError as e:
            error, wait = e, float(e.headers.get("Retry-After") or 4)
        except (urllib.error.URLError, OSError, ValueError) as e:
            error, wait = e, 2
        time.sleep(wait)
    sys.exit(f"{method} {params[0]}: {error}")


def rates():
    ext = rpc("getAccountInfo", MINT, {"encoding": "jsonParsed"})["value"]["data"]["parsed"]["info"]["extensions"]
    state = next(e["state"] for e in ext if e["extension"] == "transferFeeConfig")
    now = [(state[k]["epoch"], state[k]["transferFeeBasisPoints"]) for k in ("olderTransferFee", "newerTransferFee")]
    return sorted(PAST + [r for r in now if r[0] > PAST[-1][0]])


def older(address, before):
    """The next 1000. A shorter answer is the end only if it reaches the launch; some endpoints do not go back that far."""
    for _ in range(6):
        page = rpc("getSignaturesForAddress", address, {"limit": 1000, **({"before": before} if before else {})})
        if len(page) == 1000 or (page and page[-1]["slot"] < LAUNCHED):
            return page
        time.sleep(2)
    sys.exit(f"This endpoint's list for {address} breaks off before the launch, so a count would be too low. Try another one: RPC_URL=https://...")


def signatures(since, until):
    found = {}
    for address in (MINT, POOL):
        before = None
        while True:
            page = older(address, before)
            for s in page:
                if s["err"] is None and since <= s["blockTime"] < until:
                    found[s["signature"]] = (s["slot"], s.get("transactionIndex") or 0)
            if len(page) < 1000 or page[-1]["blockTime"] < since:
                break
            before = page[-1]["signature"]
    return sorted(found, key=found.get)


def steps(tx):
    """Every instruction in the order it ran, each with the program that called it."""
    inner = {i["index"]: i["instructions"] for i in tx["meta"].get("innerInstructions") or []}
    for n, top in enumerate(tx["transaction"]["message"]["instructions"]):
        callers = [top["programId"]]
        yield top, None
        for ix in inner.get(n, []):
            depth = (ix.get("stackHeight") or 2) - 1
            callers = callers[:depth] + [ix["programId"]]
            yield ix, callers[depth - 1]


def read(signature, rate):
    tx = rpc("getTransaction", signature, {"encoding": "jsonParsed", "maxSupportedTransactionVersion": 1})
    keys = [k["pubkey"] for k in tx["transaction"]["message"]["accountKeys"]]
    held = {"pre": 0, "post": 0}
    mints = {}
    for side in held:
        for b in tx["meta"][side + "TokenBalances"]:
            mints[keys[b["accountIndex"]]] = b["mint"]
            held[side] += int(b["uiTokenAmount"]["amount"]) if b["mint"] == MINT else 0
    bps = [r for epoch, r in rate if epoch <= tx["slot"] // 432_000][-1]
    toll = made = redeemed = burned = 0
    collects = False
    for ix, caller in steps(tx):
        p = ix.get("parsed")
        if ix.get("program") not in ("spl-token", "spl-token-2022") or not isinstance(p, dict):
            continue
        i, kind = p["info"], p["type"]
        amount = int(i.get("amount") or (i.get("tokenAmount") or {}).get("amount") or 0)
        if (i.get("mint") or mints.get(i.get("source")) or mints.get(i.get("destination"))) != MINT:
            continue
        if kind.startswith("transfer") and i["source"] != i["destination"]:
            toll += -(-amount * bps // 10_000)
        elif kind.startswith("mintTo"):
            made += amount
        elif kind.startswith("burn"):
            # A burn that the pool program calls is an exit: SOL goes out for it. Every other burn lifts the ratio.
            if caller == POOL_PROGRAM:
                redeemed += amount
            else:
                burned += amount
        elif kind.startswith("withdrawWithheldTokens"):
            collects = True
    # What the balances gained beyond that came out of the withheld tolls.
    taken = held["post"] - held["pre"] - made + redeemed + burned + toll if collects else 0
    return {"at": tx["blockTime"], "signature": signature, "operator": keys[0] in OPERATOR, "toll": toll, "taken": taken,
            "burned": burned, "as_collected": min(burned, taken), "redeemed": redeemed}


def main():
    args = [a for a in sys.argv[1:] if a != "--list"]
    if args:
        days = [int(datetime.datetime.fromisoformat(a).replace(tzinfo=UTC).timestamp()) for a in args]
        since, until = days[0], days[-1] + 86_400
    else:
        until = int(time.time())
        since = until - 7 * 86_400
    say = lambda t: datetime.datetime.fromtimestamp(t, UTC).strftime("%Y-%m-%d %H:%M:%S")
    rate, todo, books = rates(), signatures(since, until), []
    with ThreadPoolExecutor(4) as pool:
        for b in pool.map(lambda s: read(s, rate), todo):
            books.append(b)
            if sys.stderr.isatty():
                print(f"\r{len(books)} of {len(todo)}", end="", file=sys.stderr)
    total = lambda key, which=lambda b: True: sum(b[key] for b in books if which(b)) / 1e9
    if "--list" in sys.argv:
        for b in books:
            if b["taken"] or b["burned"]:
                print(f"{say(b['at'])}  collected {b['taken'] / 1e9:.9f}  burned {b['burned'] / 1e9:.9f}  redeemed {b['redeemed'] / 1e9:.9f}  {b['signature']}")
    taken, burned = total("taken"), total("as_collected")
    print(f"\n{say(since)} to {say(until)} UTC, {len(books)} transactions, all in toroSOL")
    print(f"tolls paid in the operator's own transactions  {total('toll', lambda b: b['operator']):.9f}")
    print(f"tolls paid in transactions of others           {total('toll', lambda b: not b['operator']):.9f}")
    print(f"collected with the operator's key              {taken:.9f}")
    print(f"burned as it was collected                     {burned:.9f}" + (f"  {burned / taken:.1%} of what was collected" if taken else ""))
    print(f"burned besides                                 {total('burned') - burned:.9f}")


if __name__ == "__main__":
    main()
