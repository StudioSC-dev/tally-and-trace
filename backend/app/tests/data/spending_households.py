"""Made-up households for the estimate's accuracy check (STU-981): the generator of the
accuracy spike, its shapes, numbers and order of draws unchanged. Six categories, a level
that drifts, a dearer December and one-offs now and then. Rows are (month, category,
amount); month 0 is a January."""
import random

# (category, share of the usual month, spread)
CATS = [("Groceries", .33, .12), ("Dining", .18, .25), ("Transport", .12, .18),
        ("Shopping", .2, .4), ("Health", .07, .7), ("Gifts", .1, .6)]


def _household(R, M=36):
    base = R.uniform(15000, 90000)
    dec = R.uniform(1.1, 1.9)
    lam = R.uniform(1, 5) / 12
    lvl = 1
    rows = []
    for m in range(M):
        lvl *= 1 + R.gauss(.003, .02)
        s = dec if m % 12 == 11 else 1
        for c, w, sd in CATS:
            tot = base * w * lvl * s * R.lognormvariate(-sd * sd / 2, sd)
            k = 8 if c in ("Groceries", "Dining") else 4
            for _ in range(k):
                rows.append((m, c, tot / k))
        if R.random() < lam:
            rows.append((m, R.choice(["Shopping", "Health", "Travel"]),
                         base * R.lognormvariate(-.5, .6)))
    return rows


def households(count, seed=11):
    """``count`` households, the same ones every time."""
    R = random.Random(seed)
    return [_household(R) for _ in range(count)]
