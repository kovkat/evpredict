"""Per-driver model choice: the hybrid model is used for a trip only when, on at least J_sigma=10 earlier trips
of the same vehicle, the hybrid with k had a lower mean error than the physics model with k.
Run after hybrid_export.py and research/i3/experiment.ts: python3 research/ved/hybrid_auto.py"""
import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np, pandas as pd, sys
sys.argv=['x']
import os; os.environ['HYBRID_QUIET']='1'
_here = os.path.dirname(os.path.abspath(__file__)); __file__ = os.path.join(_here, 'hybrid_export.py'); exec(open(__file__).read().split('final = XGBRegressor')[0])
def auto(m1, m4, y, nmin=int(os.environ.get("NMIN",10))):
    out = m1.copy()
    e1 = np.abs(m1-y)/y; e4 = np.abs(m4-y)/y
    for j in range(len(y)):
        if j >= nmin and e4[:j].mean() < e1[:j].mean(): out[j] = m4[j]
    return out
m5 = np.zeros(len(t))
for veh, idx in t.groupby(t.veh.astype(str)).groups.items():
    pos = np.asarray(idx); m5[pos] = auto(m1[pos], m4a[pos], y[pos])
for d in DATASETS:
    sel = (t.dataset==d).to_numpy() & (y>=0.3)
    ape=lambda p: (np.abs(p-y)/y*100)[sel]
    print(d, round(ape(m1).mean(),2), round(ape(m4a).mean(),2), round(ape(m5).mean(),2), wilcoxon(ape(m5),ape(m1)).pvalue)
i3=pd.read_csv(os.path.join(HERE, '..', 'i3', 'results') + '/i3_hybrid_trips.csv')
a=i3.actual.to_numpy(); p1=i3.personal.to_numpy(); p4=i3.hybridPersonal.to_numpy(); p5=auto(p1,p4,a)
ape=lambda p: np.abs(p-a)/a*100
print('i3', ape(p1).mean().round(2), ape(p4).mean().round(2), ape(p5).mean().round(2), wilcoxon(ape(p5),ape(p1)).pvalue if (p5!=p1).any() else 'same')
