"""The one verdict limit the clients still hold (the chart's route band) must match the API's."""

import re
from decimal import Decimal
from pathlib import Path

import pytest
from app.services import insights

ROOT = Path(__file__).resolve().parents[4]
TS_FILES = [
    ROOT / "apps" / "web" / "src" / "lib" / "pair-verdict.ts",
    ROOT / "apps" / "mobile" / "lib" / "pair-verdict.ts",
]


def _ts_constant(source: str, name: str) -> Decimal:
    match = re.search(rf"^(?:export )?const {name} = ([^;]+);", source, re.MULTILINE)
    assert match, f"{name} not found"
    product = Decimal(1)
    for factor in match.group(1).replace("_", "").split("*"):
        product *= Decimal(factor.strip())
    return product


@pytest.mark.parametrize("path", TS_FILES, ids=["web", "mobile"])
def test_route_insights_age_matches_typescript(path: Path):
    source = path.read_text()
    assert _ts_constant(source, "INSIGHTS_MAX_AGE_MS") == Decimal(insights.INSIGHTS_MAX_AGE.total_seconds() * 1000)


def test_constant_parser_evaluates_underscored_products():
    assert _ts_constant("export const X = 36 * 3600_000;", "X") == 129_600_000
    assert _ts_constant("const Y = 0.03;", "Y") == Decimal("0.03")
