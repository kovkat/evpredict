"""Figures of the startup chapter (5.1-5.5) from results/economics.json.
python research/startup/figures.py
"""
import json, os
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Circle, FancyBboxPatch, Rectangle

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "results")
E = json.load(open(os.path.join(OUT, "economics.json")))
plt.rcParams.update({"font.family": "Liberation Serif", "font.size": 11})
INK, GREY, LIGHT = "#000000", "#555555", "#e6e6e6"


def save(fig, name):
    fig.savefig(os.path.join(OUT, name), dpi=200, bbox_inches="tight", facecolor="white")
    plt.close(fig)


def box(ax, x, y, w, h, title, lines, fs=10):
    ax.add_patch(Rectangle((x, y), w, h, fill=False, lw=1.2, ec=INK))
    ax.text(x + 0.015, y + h - 0.02, title, va="top", ha="left", fontsize=fs + 1, weight="bold")
    ax.text(x + 0.015, y + h - 0.075, "\n".join(f"– {l}" for l in lines), va="top", ha="left", fontsize=fs, linespacing=1.35)


# 5.1 value proposition canvas
fig, ax = plt.subplots(figsize=(11, 6.2)); ax.set_xlim(0, 1); ax.set_ylim(0, 1); ax.axis("off")
ax.text(0.24, 0.985, "КАРТА ЦІННОСТІ (EVPredict)", ha="center", va="top", weight="bold", fontsize=12)
ax.text(0.76, 0.985, "ПРОФІЛЬ СПОЖИВАЧА (власник вживаного електромобіля)", ha="center", va="top", weight="bold", fontsize=12)
box(ax, 0.01, 0.50, 0.23, 0.42, "Продукти і послуги", ["застосунок для смартфона,\n  працює без мережі", "персональний прогноз енергії", "план поїздки із зарядними\n  зупинками", "режим «У дорозі»"])
box(ax, 0.25, 0.50, 0.23, 0.42, "Вигодогенератори", ["пояснення прогнозу за\n  чинниками", "оцінка ефекту змін поїздки\n  у хвилинах і відсотках заряду", "персоналізація без\n  підключення автомобіля"])
box(ax, 0.01, 0.04, 0.47, 0.42, "Знеболювальні", ["запас енергії за похибками конкретного водія", "ймовірність роботи станції на час прибуття\n  за поточним статусом", "очікування в черзі і сценарії відключень", "поради в дорозі і перебудова плану без\n  непрацюючої станції"])
box(ax, 0.52, 0.50, 0.23, 0.42, "Вигоди", ["доїхати без розряду", "передбачуваний час поїздки", "розуміння, від чого залежить\n  витрата", "менше зайвих зупинок"])
box(ax, 0.76, 0.50, 0.23, 0.42, "Завдання", ["доїхати між містами", "вибрати, де і скільки\n  заряджатися", "оцінити реальний запас ходу\n  вживаного автомобіля"])
box(ax, 0.52, 0.04, 0.47, 0.42, "Болі", ["паспортний запас ходу не збігається з реальним,\n  особливо взимку і на трасі", "станція на шляху не працює або зайнята,\n  статус у реєстрі застарів", "вживаний автомобіль не передає даних у\n  сервіси виробника", "відключення електроенергії"])
for y, t in ((0.71, "відповідають\nвигодам"), (0.25, "усувають\nболі")):
    ax.annotate("", xy=(0.517, y), xytext=(0.483, y), arrowprops=dict(arrowstyle="<->", lw=1.2))
save(fig, "f5_1.png")

# 5.2 business model canvas
fig, ax = plt.subplots(figsize=(12, 7.2)); ax.set_xlim(0, 1); ax.set_ylim(0, 1); ax.axis("off")
W5 = 0.2
cells = [
    (0, 0.3, W5, 0.7, "Ключові партнери", ["оператори мереж станцій\n  (статус за OCPI)", "Open Charge Map", "Open-Meteo, OSRM,\n  Copernicus DEM", "спільноти власників\n  електромобілів", "СТО вживаних\n  електромобілів"]),
    (W5, 0.65, W5, 0.35, "Ключові види діяльності", ["розвиток моделей і\n  алгоритму плану", "підтримка даних про\n  станції", "робота зі спільнотами"]),
    (W5, 0.3, W5, 0.35, "Ключові ресурси", ["обчислювальне ядро і\n  реєстр параметрів", "історії поїздок\n  користувачів", "адаптер OCPI, сервери"]),
    (2 * W5, 0.3, W5, 0.7, "Ціннісна пропозиція", ["прогноз енергії для свого\n  автомобіля без\n  підключення", "план, що враховує похибку\n  прогнозу, стан станцій\n  і черги", "пояснення прогнозу і\n  поради з оцінкою\n  ефекту", "супровід у дорозі"]),
    (3 * W5, 0.65, W5, 0.35, "Відносини з клієнтами", ["самообслуговування", "навчальний режим", "зворотний зв'язок\n  у спільнотах"]),
    (3 * W5, 0.3, W5, 0.35, "Канали", ["вебзастосунок і\n  Google Play", "спільноти і тематичні\n  медіа", "виставка Plug-In Ukraine"]),
    (4 * W5, 0.3, W5, 0.7, "Сегменти споживачів", ["власники вживаних\n  електромобілів, що\n  їздять між містами", "покупці вживаних\n  електромобілів", "надалі: малі автопарки,\n  оператори станцій (B2B)"]),
    (0, 0, 0.5, 0.3, "Структура витрат", ["доопрацювання продукту (стартові витрати)", "сервери і API погоди", "маркетинг", "податки ФОП 3 групи і комісія платіжного сервісу"]),
    (0.5, 0, 0.5, 0.3, "Джерела доходів", ["підписка на розширену версію, 149 грн на місяць", "надалі: брендована версія і інтеграція\n  для операторів станцій (B2B)", "надалі: ліцензування ядра прогнозу через API"]),
]
for x, y, w, h, t, ls in cells:
    box(ax, x + 0.003, y + 0.003, w - 0.006, h - 0.006, t, ls, fs=9.5)
save(fig, "f5_2.png")

# 5.3 Gantt chart, months 1-24
stages = [
    ("Посівна: регістрація ФОП, ТМ, юридичні документи", 1, 2, "засновник, юрист"),
    ("Стартапування: доопрацювання MVP до промислової версії", 1, 3, "засновник, розробник"),
    ("MVP: закрите тестування з 30 водіями", 3, 4, "засновник"),
    ("Запуск безкоштовної версії і Google Play", 4, 4, "засновник"),
    ("Product-market fit: підписка, тестування ціни і каналів", 5, 9, "засновник, маркетолог"),
    ("Переговори з операторами про статус станцій (OCPI)", 6, 12, "засновник"),
    ("Виставка Plug-In Ukraine", 9, 9, "команда"),
    ("«Долина смерті»: залучення гранту або інвестора", 10, 15, "засновник"),
    ("Пілот B2B з оператором мережі станцій", 13, 18, "засновник, розробник"),
    ("Зростання: ринки сусідніх країн, автопарки", 16, 24, "команда"),
]
fig, ax = plt.subplots(figsize=(12, 5.2))
for i, (name, a, b, who) in enumerate(stages):
    y = len(stages) - i
    if a == b:
        ax.plot(a + 0.5, y, marker="D", ms=9, color=INK)
    else:
        ax.add_patch(Rectangle((a, y - 0.3), b - a + 1, 0.6, color=GREY))
    ax.text(0.8, y, name, ha="right", va="center", fontsize=10)
    ax.text(b + 1.2, y, who, ha="left", va="center", fontsize=8.5, color=GREY)
for m, t in ((4, "запуск"), (12, "кінець 1-го року"), (18, "пілот B2B")):
    ax.axvline(m + 1, color=INK, lw=0.8, ls="--"); ax.text(m + 1.1, len(stages) + 0.75, t, fontsize=8.5)
ax.set_xlim(1, 29); ax.set_ylim(0.3, len(stages) + 1.1)
ax.set_xticks([m + 0.5 for m in range(1, 25)]); ax.set_xticklabels([str(m) for m in range(1, 25)], fontsize=8.5)
ax.set_yticks([]); ax.set_xlabel("Місяць від початку реалізації")
for s in ("top", "right", "left"): ax.spines[s].set_visible(False)
from matplotlib.lines import Line2D
ax.legend(handles=[Rectangle((0, 0), 1, 1, color=GREY), Line2D([], [], marker="D", ls="", color=INK, ms=8)],
          labels=["виконання етапу", "контрольна точка"], loc="lower right", frameon=False, fontsize=9)
save(fig, "f5_3.png")

# 5.4 monthly revenue, costs and cumulative cash flow
mo = E["monthly"]
fig, ax = plt.subplots(figsize=(9.5, 4.8))
ms = [x["m"] for x in mo]
ax.plot(ms, [x["revenue"] / 1000 for x in mo], marker="o", color=INK, label="дохід")
ax.plot(ms, [x["costs"] / 1000 for x in mo], marker="s", color=GREY, ls="--", label="поточні витрати")
ax.set_xlabel("Місяць першого року"); ax.set_ylabel("Тис. грн на місяць")
ax2 = ax.twinx()
ax2.plot(ms, [x["cum"] / 1000 for x in mo], color=INK, lw=1, ls=":", marker="^", label="накопичений грошовий потік\nз урахуванням стартових витрат (права вісь)")
ax2.axhline(0, color=GREY, lw=0.6)
ax2.set_ylabel("Тис. грн, накопичено")
ax.axvline(2.5, color=INK, lw=0.8, ls=":"); ax.text(2.6, 4, "точка беззбитковості (≈ 100 підписників)", fontsize=8.5)
ax.set_xticks(ms)
h1, l1 = ax.get_legend_handles_labels(); h2, l2 = ax2.get_legend_handles_labels()
ax.legend(h1 + h2, l1 + l2, loc="upper left", fontsize=8.5, frameon=False)
for s in ("top",): ax.spines[s].set_visible(False); ax2.spines[s].set_visible(False)
save(fig, "f5_4.png")
print("ok")
