"""Cross-check group membership and dependent formulas after changing one cell."""
import sys
from pathlib import Path
import formulas
import openpyxl


def verify(source):
    original = openpyxl.load_workbook(source)
    cached = openpyxl.load_workbook(source, data_only=True)
    assert original.sheetnames == ["汇总", "Data"]
    assert [cell.value for cell in original["Data"]["A"][1:]] == [2, 5, 7, 3]
    assert original["Data"]["E2"].value == "=ROUND(C2*D2,6)"
    assert original["汇总"]["C4"].value == "=ROUND(SUM(Data!E2:E5),6)"
    engine = formulas.ExcelModel().loads(str(source)).finish()
    computed = engine.calculate()

    def key(tab, cell):
        return next(k for k in computed if k.endswith(f"]{tab.upper()}'!{cell}"))

    changed = engine.calculate(inputs={key("Data", "C2"): 4.5})
    for cell, base, expected in [
        ("C2", 1180, 1300),
        ("C3", 320, 320),
        ("C4", 1500, 1620),
        ("D2", 3, 3.333333),
        ("D4", 2.75, 3),
    ]:
        before = computed[key("汇总", cell)].value[0, 0]
        after = changed[key("汇总", cell)].value[0, 0]
        print(cell, before, "->", after)
        assert before == cached["汇总"][cell].value == base
        assert after == expected


if __name__ == "__main__":
    verify(Path(sys.argv[1]).resolve())
