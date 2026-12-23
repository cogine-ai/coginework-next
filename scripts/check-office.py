"""Read the actual downloads from the office browser test using independent OOXML libraries."""
from pathlib import Path
import sys
from docx import Document
from pptx import Presentation
from openpyxl import load_workbook


def check_table(table):
    assert len(table.rows) == 3
    assert table.cell(1, 0).text == "上海"
    assert table.cell(2, 1).text == "850"


def verify(folder):
    doc = Document(folder / "edited.docx")
    assert doc.paragraphs[0].text == "华东订单复核（二审）"
    assert any("净收入 2,350" in p.text for p in doc.paragraphs)
    check_table(doc.tables[0])
    print("DOCX", doc.paragraphs[0].text, "3 rows, Hangzhou 850")

    deck = Presentation(folder / "edited.pptx")
    assert len(deck.slides) == 3
    tables = [s.table for s in deck.slides[1].shapes if s.has_table]
    check_table(tables[0])
    notes = deck.slides[1].notes_slide.notes_text_frame.text
    assert notes == "逐笔核对 2350"
    print("PPTX", len(deck.slides), "slides, editable table, notes", notes)

    path = folder / "edited.xlsx"
    sheet = load_workbook(path).active
    cached = load_workbook(path, data_only=True).active
    assert sheet["E6"].value == 50
    assert sheet["F6"].value == "=D6-E6"
    assert sheet["F9"].value == "=SUM(F5:F8)"
    assert cached["F9"].value == 2300
    print("XLSX", sheet["F6"].value, sheet["F9"].value, cached["F9"].value)


if __name__ == "__main__":
    verify(Path(sys.argv[1]))
