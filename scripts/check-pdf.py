
"""Open the registration delivered by the workbench or the local model, independently of PDF.js."""
import sys
from pathlib import Path
import pypdf
import pypdfium2

def check(path):
    reader = pypdf.PdfReader(path, strict=True)
    assert len(reader.pages) == 2
    assert len(reader.trailer["/Root"]["/AcroForm"]["/Fields"]) == 6
    # Field names repeat in the sample. Check the widget dictionaries by page.
    first, second = [[r.get_object() for r in p["/Annots"]] for p in reader.pages]
    assert [str(field["/V"]) for field in first] == ["南湖艺术家 李明", "E", "wk_b", "/On", "KEEP-37"]
    assert [field["/I"] for field in first[1:3]] == [[1],[1]]
    assert first[1]["/Opt"][1] == ["E", "East"] and first[2]["/Opt"][1] == ["wk_b", "Printmaking"]
    assert first[3]["/AS"] == first[3]["/V"]
    assert first[4]["/Ff"] & 1
    assert second[0]["/T"] == first[0]["/T"] and second[0]["/V"] == "SECOND"
    with pypdfium2.PdfDocument(path) as document:
        document.init_forms()
        page = document[0]
        image = page.render(scale=1,may_draw_forms=True).to_pil()
        assert image.size == (432,570)
        assert image.crop((39,137,160,164)).convert("L").getextrema()[0] < 80
        image.save(path.with_suffix(".pdfium.png"))
    print(path.name, "OK, 2 pages, 6 widgets, 2 export IDs, original checkbox state updated")

if __name__ == "__main__":
    if len(sys.argv)<2:
        raise SystemExit("Pass the downloaded registration.pdf or exhibitor.pdf")
    for arg in sys.argv[1:]:
        check(Path(arg))
