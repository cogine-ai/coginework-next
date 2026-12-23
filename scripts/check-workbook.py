"""Check exported originals and in-app revisions with independent XLSX readers and calculation."""
from pathlib import Path
import sys
import openpyxl
import formulas


def check_report(source):
    sheet = openpyxl.load_workbook(source, data_only=False).active
    cached = openpyxl.load_workbook(source, data_only=True).active
    assert sheet["A6"].value == "A102" and sheet["E6"].value in (0, 50)
    refund = sheet["E6"].value
    assert sheet["F6"].value == "=D6-E6"
    assert sheet["F9"].value == "=SUM(F5:F8)"
    engine = formulas.ExcelModel().loads(str(source)).finish()
    computed = engine.calculate()
    keys = {name.split("!")[-1]: name for name in computed}
    changed = engine.calculate(inputs={keys["E6"]: 50 - refund})
    print(source.name, "E6", refund, "->", 50 - refund)
    # The service subtotal includes one fully refunded order.
    amounts = [
        ("F6", 850, -1), ("D9", 2950, 0), ("E9", 600, 1), ("F9", 2350, -1),
        ("B12", 1500, 0), ("B13", 850, -1)
    ]
    extended = sheet["C11"].value is not None
    if extended:
        assert [sheet[addr].value for addr in ("C11", "D11", "E11")] == ["原金额", "退款", "笔数"]
        amounts.extend([
            ("C12", 1800, 0), ("C13", 1150, 0), ("D12", 300, 0),
            ("D13", 300, 1), ("E12", 2, 0), ("E13", 2, 0)
        ])
    for cell, base, slope in amounts:
        first = float(computed[keys[cell]].value[0, 0])
        last = float(changed[keys[cell]].value[0, 0])
        print(cell, first, "->", last)
        assert first == cached[cell].value == base + slope * refund
        assert last == base + slope * (50 - refund)
    if extended:
        # A condition based on SUMIF would merge "A" and "a", or reinterpret
        # numeric-looking category codes. Recalculate instead of trusting caches.
        for left, right in [("Lark", "lark"), ("01", "1"), ("A*", "A?")]:
            inputs = {keys[cell]: left for cell in ("C5", "C7", "A12")}
            inputs.update({keys[cell]: right for cell in ("C6", "C8", "A13")})
            classified = engine.calculate(inputs=inputs)
            for cell, base, slope in amounts:
                assert float(classified[keys[cell]].value[0, 0]) == base + slope * refund, (
                    cell, left, right
                )
            print("Separate categories", left, right)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit("Pass one or more East China order workbooks")
    for path in sys.argv[1:]:
        check_report(Path(path).resolve())
