"""Net worth and current liquidity of made-up accounts, as Home gets them. The web test
``accounts-stat-cells.spec.ts`` "net worth, have and owe" adds up the same accounts on the
Accounts page and expects the same figures (STU-995)."""
from decimal import Decimal
from types import SimpleNamespace

from app.models.account import AccountType, CurrencyType
from app.services.balance_comparison import headline


def _account(kind: AccountType, balance: str, currency: CurrencyType = CurrencyType.PHP) -> SimpleNamespace:
    return SimpleNamespace(account_type=kind, balance=Decimal(balance), currency=currency)


def test_the_accounts_page_and_home_add_up_the_same_figures():
    accounts = [
        _account(AccountType.CHECKING, "84250.40"),
        _account(AccountType.E_WALLET, "3415.75"),
        _account(AccountType.CREDIT, "-6261.75"),
        _account(AccountType.CREDIT, "500.10"),
        _account(AccountType.LOAN, "-1180000.00"),
        _account(AccountType.CHECKING, "-150.25"),
        _account(AccountType.SAVINGS, "10000.05"),
        _account(AccountType.SAVINGS, "2000.20"),
        _account(AccountType.CHECKING, "1250.30", CurrencyType.USD),
        _account(AccountType.CREDIT, "-20.10", CurrencyType.USD),
    ]
    assert [(r["currency"], float(r["total"]), float(r["liquidity"])) for r in headline(accounts, "PHP")] == [
        ("PHP", -1086245.50, 99516.15),
        ("USD", 1230.20, 1250.30),
    ]
