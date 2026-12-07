"""Inputs for the planner benchmark on charging networks outside Ukraine (Poland, Germany).

Stations: Open Charge Map export (github.com/openchargemap/ocm-export), the same export as the Ukrainian snapshot,
converted by research/stations/prepare_ocm.py; only DC stations are kept, as the planner uses only them.
Cities: the regional capitals, the counterpart of the Ukrainian oblast centres (16 voivodeships of Poland with
18 seats, 16 federal states of Germany); coordinates from the countries-states-cities database
(github.com/dr5hn/countries-states-cities-database, ODbL), the entry with the largest population for each name.
Monthly mean air temperature: WMO station normals 1991-2020 published by the Japan Meteorological Agency
(ClimatView): Warszawa-Okecie 12375, Berlin-Tempelhof 10384; Kyiv 33345 for the Ukrainian check.

python3 research/abroad/prepare.py <ocm-export/data> <countries-states-cities/contributions/cities>
"""
import json, os, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ocm, csc = sys.argv[1], sys.argv[2]

CAPITALS = {
    "pl": ["Warszawa", "Kraków", "Łódź", "Wrocław", "Poznań", "Gdańsk", "Szczecin", "Bydgoszcz", "Toruń", "Lublin",
           "Białystok", "Katowice", "Kielce", "Olsztyn", "Opole", "Rzeszów", "Zielona Góra", "Gorzów Wielkopolski"],
    "de": ["Berlin", "Hamburg", "München", "Stuttgart", "Düsseldorf", "Wiesbaden", "Mainz", "Saarbrücken", "Hannover",
           "Bremen", "Kiel", "Schwerin", "Magdeburg", "Potsdam", "Dresden", "Erfurt"],
}
NORMALS = {  # °C, January ... December
    "pl": {"station": "Warszawa-Okęcie (WMO 12375)", "t": [-1.5, -0.4, 3.2, 9.2, 14.3, 17.7, 19.7, 19.1, 14.0, 8.6, 3.9, -0.1]},
    "de": {"station": "Berlin-Tempelhof (WMO 10384)", "t": [1.2, 2.1, 5.2, 10.2, 14.6, 18.0, 20.1, 19.7, 15.3, 10.2, 5.4, 2.3]},
    "ua": {"station": "Kyiv (WMO 33345)", "t": [-3.2, -2.3, 2.4, 10.0, 15.8, 19.5, 21.3, 20.5, 14.9, 8.6, 2.6, -1.7]},
}

for cc in ["pl", "de"]:
    tmp = os.path.join(HERE, "data", f"{cc}_all.json")
    subprocess.run([sys.executable, "-I", os.path.join(HERE, "..", "stations", "prepare_ocm.py"), os.path.join(ocm, cc.upper()), tmp], check=True)
    st = [s for s in json.load(open(tmp)) if s["dc"]]
    os.remove(tmp)
    json.dump(st, open(os.path.join(HERE, "data", f"{cc}_stations.json"), "w"), ensure_ascii=False, indent=0)
    rows = json.load(open(os.path.join(csc, f"{cc.upper()}.json")))
    cities = []
    for name in CAPITALS[cc]:
        c = max((r for r in rows if name in (r["name"], r.get("native"))), key=lambda r: r.get("population") or 0)
        cities.append([name, round(float(c["latitude"]), 4), round(float(c["longitude"]), 4)])
    json.dump({"cities": cities, "monthTemp": NORMALS[cc]["t"], "climateStation": NORMALS[cc]["station"], "dcStations": len(st)},
              open(os.path.join(HERE, "data", f"{cc}.json"), "w"), ensure_ascii=False, indent=1)
    print(cc, len(st), "DC stations,", len(cities), "cities")
json.dump(NORMALS["ua"], open(os.path.join(HERE, "data", "ua_normals.json"), "w"), ensure_ascii=False, indent=1)
