"""Startup economics for chapter 5: market size, price, first-year cash flow, break-even, ROI.
Inputs marked "assumption" are estimates of the author; the rest have sources (see the thesis, 5.3-5.4).
python research/startup/economics.py
"""
import json, os

USD, EUR = 45.0744, 49.1686          # NBU, 01.12.2026
# market
PARC = 245_000                        # EVs in Ukraine, operators' estimate
PUBLIC_SHARE = 0.15                   # regularly use public charging
USED_SHARE = 0.79                     # 2025 registrations: 21 % new
ABRP_YEAR = 50 * EUR                  # ABRP Premium, 50 EUR a year
# price (parametric method, weights and scores are the author's expert assessment)
params = [("персоналізація прогнозу без підключення", .3, 85, 60),
          ("покриття станцій і країн", .3, 40, 95),
          ("урахування стану станцій і черг у плані", .2, 80, 75),
          ("пояснення прогнозу і рекомендації", .2, 85, 40)]
Ps = sum(w * s for _, w, s, _ in params); Pa = sum(w * a for _, w, _, a in params)
ABRP_MONTH = 5 * EUR
price_param = ABRP_MONTH * Ps / Pa
PRICE = 149                           # chosen monthly price, UAH (below the parametric estimate: unknown brand, price-sensitive segment)
# first year (assumptions): paying subscribers 40 more each month
subs = [40 * m for m in range(1, 13)]
revenue = [s * PRICE for s in subs]
# start costs
I0 = {"доопрацювання MVP до промислової версії (2 міс. Middle-розробника, $2500)": 2 * 2500 * USD,
      "реєстрація торговельної марки (1 клас)": 4000,
      "реєстрація в Google Play ($25)": 25 * USD,
      "юридичні документи: оферта, політика конфіденційності (оцінка)": 8000,
      "запускова маркетингова кампанія (оцінка)": 30000}
# monthly fixed costs
F = {"два сервери Hetzner CX23 (2 × 5,49 €)": 2 * 5.49 * EUR,
     "Open-Meteo API Standard ($29)": 29 * USD,
     "ЄСВ ФОП 3 групи": 1902.34,
     "маркетинг: реклама в спільнотах і SMM (оцінка)": 10000}
VAR = 0.02 + 0.05 + 0.01             # WayForPay 2 %, single tax 5 %, military levy 1 % of revenue
fixed_m = sum(F.values())
costs = [fixed_m + VAR * r for r in revenue]
profit = [r - c for r, c in zip(revenue, costs)]
R, C, P = sum(revenue), sum(costs), sum(profit)
i0 = sum(I0.values())
E = P - i0
cum = []; acc = -i0
for p in profit: acc += p; cum.append(acc)
be_subs = fixed_m / (PRICE * (1 - VAR))
TB = R * (12 * fixed_m) / (R - VAR * R)
# month when cumulative cash turns positive, continuing at 480 subscribers after month 12
acc = cum[-1]; m = 12
while acc < 0 and m < 60:
    m += 1; r = 480 * PRICE; acc += r - fixed_m - VAR * r
out = {"rates": {"USD": USD, "EUR": EUR},
       "market": {"PAM": PARC * ABRP_YEAR, "TAM": PARC * PUBLIC_SHARE * ABRP_YEAR,
                  "SAM_n": PARC * PUBLIC_SHARE * USED_SHARE, "SAM": PARC * PUBLIC_SHARE * USED_SHARE * PRICE * 12,
                  "SOM_n": subs[-1], "SOM": subs[-1] * PRICE * 12, "ABRP_year": ABRP_YEAR},
       "price": {"Ps": Ps, "Pa": Pa, "ABRP_month": ABRP_MONTH, "parametric": price_param, "chosen": PRICE},
       "I0": I0, "I0_total": i0, "fixed_month": F, "fixed_month_total": fixed_m, "var_share": VAR,
       "monthly": [{"m": i + 1, "subs": s, "revenue": r, "costs": c, "profit": p, "cum": cc}
                   for i, (s, r, c, p, cc) in enumerate(zip(subs, revenue, costs, profit, cum))],
       "year": {"revenue": R, "costs": C, "fixed": 12 * fixed_m, "variable": VAR * R, "profit": P, "effect": E, "ROI_pct": 100 * E / i0,
                "break_even_subs": be_subs, "break_even_revenue": TB, "payback_month": m}}
here = os.path.dirname(os.path.abspath(__file__))
os.makedirs(os.path.join(here, "results"), exist_ok=True)
json.dump(out, open(os.path.join(here, "results", "economics.json"), "w"), ensure_ascii=False, indent=1)
print(json.dumps({k: v for k, v in out.items() if k != "monthly"}, ensure_ascii=False, indent=1))
for x in out["monthly"]: print(x)
