"""One currency's everyday spending, from its past months to a month's estimate and how
far off it may be (STU-979). Arithmetic only: nothing here reads the database, a clock,
an account or a card (services/spending_forecast.py does).

The reference is the spike's backtest (``proj.D`` and line 93 of ``bt.py``); saved results
of it are in ``tests/data/spending_estimate_reference.json``, with one change since:
one-offs are spread from ``SPREAD_MONTHS``. Which entries count, and how refunds lower them,
is STU-978's (services/everyday_spending.py).

Figures stay exact ``Decimal`` until one is shown; ``split_cents`` then rounds parts so
that they add up to their rounded total.
"""
from collections import defaultdict
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal
from statistics import median
from typing import Dict, Hashable, Iterable, List, Mapping, NamedTuple, Sequence, Tuple

ZERO = Decimal(0)
CENT = Decimal("0.01")

MAX_MONTHS = 12
LEVEL_MONTHS = 3  # also the fewest that tell a one-off, and a range
# From here one-offs are spread into every month. Later, the estimate leaned low (STU-981).
SPREAD_MONTHS = 3
SEASON_MONTHS = 12
ONE_OFF_SHARE = Decimal("0.10")  # of the usual month
SEASON_WEIGHT = Decimal("0.5")
ROUGH_WIDTH = Decimal("0.5")
# How many standard deviations hold 8 in 10, by degrees of freedom (Student's t).
T80 = {1: Decimal("3.078"), 2: Decimal("1.886"), 3: Decimal("1.638"), 4: Decimal("1.533"),
       5: Decimal("1.476"), 6: Decimal("1.440"), 7: Decimal("1.415"), 8: Decimal("1.397"),
       9: Decimal("1.383"), 10: Decimal("1.372"), 11: Decimal("1.363"), 12: Decimal("1.356")}


class Purchase(NamedTuple):
    """One entry that adds spending. ``month`` counts from the oldest month used, 0."""
    id: int
    month: int
    category: Hashable
    account: Hashable
    amount: Decimal

    @property
    def pair(self) -> tuple:
        return self.account, self.category


def cents(amount: Decimal) -> Decimal:
    return amount.quantize(CENT, rounding=ROUND_HALF_UP)


def split_cents(total: Decimal, parts: Sequence[Decimal]) -> List[Decimal]:
    """``total`` (whole cents, not negative) split in proportion to ``parts``: each is
    rounded down, then the cents left go to those that lost most, the first on a tie."""
    whole = sum(parts, ZERO)
    if not whole:
        return [ZERO for _ in parts]
    # Ten places: far below a cent, and past the noise of a division.
    exact = [(total * part / whole / CENT).quantize(Decimal("1e-10")) for part in parts]
    given = [share // 1 for share in exact]
    left = int(total / CENT - sum(given))
    for i in sorted(range(len(parts)), key=lambda i: given[i] - exact[i])[:left]:
        given[i] += 1
    return [share * CENT for share in given]


def surviving(purchases: Iterable[Purchase],
              net: Mapping[Tuple[Hashable, int], Decimal]) -> List[Purchase]:
    """``purchases`` less their refunds. ``net`` is what is left of each (category, month);
    the rest comes off its largest purchase first, then the lowest id, whichever
    account it is on. One with nothing left is dropped."""
    by_month: Dict[tuple, List[Purchase]] = defaultdict(list)
    for p in purchases:
        by_month[(p.category, p.month)].append(p)
    kept = []
    for key, found in by_month.items():
        off = sum((p.amount for p in found), ZERO) - net.get(key, ZERO)
        for p in sorted(found, key=lambda p: (-p.amount, p.id)):
            used = min(off, p.amount)
            off -= used
            if p.amount > used:
                kept.append(p._replace(amount=p.amount - used))
    return kept


def _by_month(purchases: Iterable[Purchase], n: int) -> List[Decimal]:
    out = [ZERO] * n
    for p in purchases:
        out[p.month] += p.amount
    return out


def _one_offs(purchases: List[Purchase], totals: List[Decimal]) -> List[Purchase]:
    n = len(totals)
    usual = median(totals)
    by_category: Dict[Hashable, List[Decimal]] = defaultdict(lambda: [ZERO] * n)
    for p in purchases:
        by_category[p.category][p.month] += p.amount
    found = []
    for p in purchases:
        others = list(by_category[p.category])
        others[p.month] -= p.amount
        if p.amount >= ONE_OFF_SHARE * usual and p.amount > median(others):
            found.append(p)
    return found


def _seasons(totals: List[Decimal], calendar: Sequence[int]) -> Dict[int, Decimal]:
    if len(totals) < SEASON_MONTHS:
        return {m: Decimal(1) for m in range(1, 13)}
    average = sum(totals, ZERO) / len(totals) or Decimal(1)
    return {m: 1 + SEASON_WEIGHT * (total / average - 1) for m, total in zip(calendar, totals)}


def _deviation(values: List[Decimal]) -> Decimal:
    mean = sum(values, ZERO) / len(values)
    return (sum(((v - mean) ** 2 for v in values), ZERO) / (len(values) - 1)).sqrt()


def _weights(purchases: Iterable[Purchase]) -> Dict[tuple, Decimal]:
    out: Dict[tuple, Decimal] = defaultdict(Decimal)
    for p in purchases:
        out[p.pair] += p.amount
    return dict(out)


@dataclass(frozen=True)
class Estimate:
    """What ``months`` months of history say of a coming one."""
    months: int
    level: Decimal  # the everyday level of a month whose season factor is 1
    share: Decimal  # one-offs a month; 0 before ``SPREAD_MONTHS``
    seasons: Dict[int, Decimal]  # by calendar month
    one_offs: Tuple[Purchase, ...]  # oldest first
    # What each (account, category) spent: everyday in the level's months, and one-offs.
    everyday_by_pair: Dict[tuple, Decimal] = field(default_factory=dict)
    one_offs_by_pair: Dict[tuple, Decimal] = field(default_factory=dict)
    everyday_deviation: Decimal = ZERO
    whole_deviation: Decimal = ZERO

    def month(self, calendar_month: int) -> Decimal:
        return self.level * self.seasons[calendar_month] + self.share

    def by_pair(self, calendar_month: int) -> Dict[tuple, Decimal]:
        """``month`` split over the (account, category) pairs that spent it."""
        out: Dict[tuple, Decimal] = defaultdict(Decimal)
        for amount, weights in ((self.level * self.seasons[calendar_month], self.everyday_by_pair),
                                (self.share, self.one_offs_by_pair)):
            whole = sum(weights.values(), ZERO)
            if amount:
                for pair, weight in weights.items():
                    out[pair] += amount * weight / whole
        return dict(out)

    def width(self, h: Decimal, so_far: Decimal) -> Decimal:
        """How far off, either way, ``h`` months of spending may be 8 times in 10.
        ``so_far`` is their estimate: with under ``LEVEL_MONTHS`` months the width is
        half of it, a rule of thumb and no measured range."""
        if self.months < LEVEL_MONTHS:
            return ROUGH_WIDTH * so_far
        return T80[self.months - 1] * (
            self.everyday_deviation ** 2 * (h + h * h / LEVEL_MONTHS)
            + self.whole_deviation ** 2 * (h + h * h / self.months)).sqrt()


def estimate(purchases: Iterable[Purchase], calendar: Sequence[int]) -> Estimate:
    """The estimate from ``purchases`` (refunds already off, ``surviving``) of the months
    whose calendar months (1 to 12) are ``calendar``, oldest first, one to
    ``MAX_MONTHS`` of them. A month with no purchase counts as zero."""
    purchases = list(purchases)
    n = len(calendar)
    everything = _by_month(purchases, n)
    one_offs = _one_offs(purchases, everything) if n >= LEVEL_MONTHS else []
    chosen = {p.id for p in one_offs}
    everyday = [p for p in purchases if p.id not in chosen]
    totals = _by_month(everyday, n)
    seasons = _seasons(totals, calendar)
    first = n - min(LEVEL_MONTHS, n)
    level = sum(totals[first:], ZERO) / sum(seasons[m] for m in calendar[first:])
    share = sum((p.amount for p in one_offs), ZERO) / n if n >= SPREAD_MONTHS else ZERO
    everyday_deviation = whole_deviation = ZERO
    if n >= LEVEL_MONTHS:
        everyday_deviation = _deviation(
            [t - level * seasons[m] for t, m in zip(totals, calendar)])
        whole_deviation = max(everyday_deviation, _deviation(
            [t - level * seasons[m] - share for t, m in zip(everything, calendar)]))
    return Estimate(
        months=n, level=level, share=share, seasons=seasons,
        one_offs=tuple(sorted(one_offs, key=lambda p: (p.month, p.id))),
        everyday_by_pair=_weights(p for p in everyday if p.month >= first),
        one_offs_by_pair=_weights(one_offs),
        everyday_deviation=everyday_deviation, whole_deviation=whole_deviation)
