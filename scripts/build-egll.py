#!/usr/bin/env python3
"""One-off generator for data/airports/EGLL.json (Heathrow, radar only).

Usage: python3 scripts/build-egll.py <openscope egll.json> <ourairports runways.csv>
Sources are recorded in DECISIONS.md. Hand-set values are marked below.
"""
import csv, json, math, re, sys

osc = json.load(open(sys.argv[1]))
rows = [r for r in csv.DictReader(open(sys.argv[2])) if r["airport_ident"] == "EGLL"]


def dms(s):
    m = re.match(r"([NSEW])(\d+)(?:d([\d.]+)(?:m([\d.]+))?|(\.\d+))$", s)
    v = float(m[2] + m[5]) if m[5] else int(m[2]) + float(m[3]) / 60 + (float(m[4]) / 3600 if m[4] else 0)
    return round(-v if m[1] in "SW" else v, 5)


def pt(p):
    return [dms(p[0]), dms(p[1])]


def bearing(a, b):
    la1, lo1, la2, lo2 = map(math.radians, [a[0], a[1], b[0], b[1]])
    y = math.sin(lo2 - lo1) * math.cos(la2)
    x = math.cos(la1) * math.sin(la2) - math.sin(la1) * math.cos(la2) * math.cos(lo2 - lo1)
    return round(math.degrees(math.atan2(y, x)) % 360, 1)


lat, lon = pt(osc["position"][:2])
K = 60 * math.cos(math.radians(lat))

# The real London TMA runs far to the east. The player's airspace is the openScope boundary cut to MAX_NM from
# the airport, taken every 20 degrees.
MAX_NM = 35
tma = [((dms(p[1]) - lon) * K, (dms(p[0]) - lat) * 60) for p in osc["airspace"][0]["poly"]]


def reach(deg):
    """Distance from the airport to the boundary along a bearing, NM."""
    dx, dy = math.sin(math.radians(deg)), math.cos(math.radians(deg))
    hits = []
    for (ax, ay), (bx, by) in zip(tma, tma[1:] + tma[:1]):
        ex, ey = bx - ax, by - ay
        den = dx * ey - dy * ex
        if abs(den) < 1e-9: continue
        t, u = (ax * ey - ay * ex) / den, (ax * dy - ay * dx) / den
        if t > 0 and 0 <= u <= 1: hits.append(t)
    return min(hits)


poly = []
for d in range(0, 360, 20):
    r = min(reach(d), MAX_NM)
    poly.append([round(lat + r * math.cos(math.radians(d)) / 60, 5), round(lon + r * math.sin(math.radians(d)) / K, 5)])

runways = []
for r in osc["runways"]:
    ends = [pt(e) for e in r["end"]]  # openScope: landing thresholds (displaced where applicable)
    row = next(x for x in rows if x["le_ident"] in r["name"])  # OurAirports: length / width
    for i in (0, 1):
        rw = {
            "id": r["name"][i],
            "lat": ends[i][0],
            "lon": ends[i][1],
            "heading": bearing(ends[i], ends[1 - i]),
            "lengthFt": int(row["length_ft"]),
            "widthFt": int(row["width_ft"]),
            "elevationFt": round(float(r["end"][i][2].replace("ft", ""))),
        }
        if rw["id"] == "27L":
            rw["ils"] = {"glideslopeDeg": 3, "rangeNm": 25, "tchFt": 50}  # hand-set: standard ILS values
        runways.append(rw)

FIXES = "BNN LAM OCK BIG SOPIT WCO BRASO SABER HAZEL NIGIT TIGER DET BPK CPT GOGSI WOBUN EPM CHT LON".split()

# VATSIM UK Heathrow crib sheet 2025/07 (10 July 2025): transition levels, hold courses, frequencies, missed approach
out = {
    "icao": "EGLL",
    "name": "London Heathrow",
    "lat": lat,
    "lon": lon,
    "elevationFt": 83,
    "transitionAltitudeFt": 6000,
    "transitionLevels": [{"minQnh": q, "fl": fl} for q, fl in
        ((0, 90), (959, 85), (977, 80), (995, 75), (1013, 70), (1032, 65))],
    "qnh": 1013,
    "wind": {"dir": 250, "speed": 10},  # hand-set: a westerly, for landings on 27L
    "atis": "B",
    "frequencies": {
        "approach": {"name": "Heathrow Director", "mhz": "119.730"},
        "tower": {"name": "Heathrow Tower", "mhz": "118.505"},
        # one London frequency for every exit (really split by direction)
        "radar": {"name": "London Control", "mhz": "135.800"},
        "ground": {"name": "Heathrow Ground", "mhz": "121.905"},
        "departure": {"name": "London Control", "mhz": "135.800"},
    },
    "airspace": {"floorFt": 0, "ceilingFt": 10000, "poly": poly},  # hand-set ceiling, as at EHAM
    "config": {"landing": "27L", "departure": "27R"},
    "missedApproachAltFt": 2000,  # 27L: 2000 ft, then 3000 ft once clear of the 27R departures
    "runways": runways,
    "fixes": {f: pt(osc["fixes"][f]) for f in FIXES},
    # via: a real STAR fix before the holding fix, for the direction arrivals come from
    "stars": [
        {"id": "BNN", "iaf": "BNN", "via": ["SOPIT", "WCO"]},
        {"id": "LAM", "iaf": "LAM", "via": ["BRASO", "SABER"]},
        {"id": "OCK", "iaf": "OCK", "via": ["HAZEL", "NIGIT"]},
        {"id": "BIG", "iaf": "BIG", "via": ["TIGER", "DET"]},
    ],
    # LAM is really a left-hand hold; the game flies every hold right-hand
    "holds": {"BNN": {"inbound": 116}, "LAM": {"inbound": 263}, "OCK": {"inbound": 328}, "BIG": {"inbound": 302}},
    # north and west exits only, so no departure from 27R crosses the 27L final (left out: DET, MAXIT)
    "departures": {"initialClimbFt": 6000, "exits": ["BPK", "CPT", "GOGSI", "WOBUN"]},
    "majorFixes": [],
    "towers": [],  # radar only
    # hand-set: a rough share of Heathrow's traffic, with the types the game has
    "airlines": [
        {"icao": i, "telephony": t, "weight": w, "types": ty.split()} for i, t, w, ty in (
            ("BAW", "Speedbird", 48, "A320 A320 A20N A321 A321 B772 B77W B789 A388"),
            ("VIR", "Virgin", 5, "A333 B789"),
            ("DLH", "Lufthansa", 5, "A320 A20N A321"),
            ("AAL", "American", 4, "B772 B77W B789"),
            ("UAL", "United", 4, "B772 B789"),
            ("EIN", "Shamrock", 4, "A320 A20N"),
            ("KLM", "KLM", 4, "B738 E190"),
            ("SAS", "Scandinavian", 3, "A20N"),
            ("SWR", "Swiss", 3, "A320 A20N A321"),
            ("AFR", "Air France", 2, "A320"),
            ("IBE", "Iberia", 2, "A320 A20N"),
            ("DAL", "Delta", 2, "A333"),
            ("ACA", "Air Canada", 2, "B77W B789"),
            ("UAE", "Emirates", 2, "A388"),
            ("QTR", "Qatari", 2, "A388 B77W"),
            ("SIA", "Singapore", 1, "A388 B77W"),
        )
    ],
}
json.dump(out, open("data/airports/EGLL.json", "w"), indent=1)
print(len(out["fixes"]), "fixes;", [(r["id"], r["heading"]) for r in runways])
print([round(min(reach(d), MAX_NM)) for d in range(0, 360, 20)])
