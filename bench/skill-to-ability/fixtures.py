"""Generate synthetic benchmark PDFs and independently check filled artifacts."""

import json
import math
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from pypdf import PdfReader
from reportlab.pdfgen.canvas import Canvas
from reportlab.lib.utils import ImageReader


def canvas(directory, name):
    return Canvas(str(directory / f"{name}.pdf"), pagesize=(612, 792), invariant=1)


def scan(image_lines, angle=0, ink=0):
    image = Image.new("L", (1224, 1584), 255)
    painter = ImageDraw.Draw(image)
    font = ImageFont.load_default(size=60)
    for index, line in enumerate(image_lines):
        painter.text((130, 200 + 105 * index), line, font=font, fill=ink)
    if angle:
        image = image.rotate(angle, resample=Image.Resampling.BICUBIC, fillcolor=255)
    return ImageReader(image)


def generate(directory):
    directory.mkdir(parents=True, exist_ok=True)
    pdf = canvas(directory, "text-bulletin")
    pdf.drawString(72, 720, "Transit bulletin")
    pdf.drawString(72, 700, "Platform 6 will close at noon.")
    pdf.save()

    pdf = canvas(directory, "text-notes")
    pdf.drawString(72, 720, "Session notes")
    pdf.showPage()
    pdf.showPage()
    pdf.drawString(72, 720, "Next review: December 3")
    pdf.save()

    pdf = canvas(directory, "text-stock")
    pdf.drawString(72, 720, "Product")
    pdf.drawString(280, 720, "Units")
    pdf.drawString(72, 700, "Folders")
    pdf.drawString(280, 700, "12")
    pdf.drawString(72, 680, "Envelopes")
    pdf.drawString(280, 680, "24")
    pdf.save()

    pdf = canvas(directory, "scan-letter")
    pdf.drawImage(scan(["Community garden", "Meeting starts at nine."]), 0, 0, 612, 792)
    pdf.save()

    pdf = canvas(directory, "scan-manifest")
    pdf.drawImage(scan(["Shipping manifest", "Dock number 18"], angle=1), 0, 0, 612, 792)
    pdf.showPage()
    pdf.drawImage(scan(["Contents confirmed", "Crate count 47"], ink=105), 0, 0, 612, 792)
    pdf.save()

    pdf = canvas(directory, "scan-mixed")
    pdf.drawString(72, 720, "Embedded cover sheet")
    pdf.showPage()
    pdf.drawImage(scan(["Archive record", "Reference number 702"], angle=-1, ink=80), 0, 0, 612, 792)
    pdf.save()

    pdf = canvas(directory, "scan-mixed-size")
    pdf.drawImage(scan(["Standard page", "Reference number 12"]), 0, 0, 612, 792)
    pdf.showPage()
    pdf.setPageSize((1600, 2200))
    pdf.drawImage(scan(["Oversize page", "Reference number 34"]), 0, 0, 1600, 2200)
    pdf.save()

    pdf = canvas(directory, "form-intake")
    pdf.drawString(48, 720, "Contact intake")
    pdf.drawString(48, 668, "Name")
    pdf.acroForm.textfield(name="full_name", tooltip="Name", x=150, y=660, width=220, height=20)
    pdf.drawString(48, 628, "Opt in")
    pdf.acroForm.checkbox(name="opt_in", tooltip="Opt in", x=150, y=620, size=18, checked=False)
    pdf.showPage()
    pdf.save()

    pdf = canvas(directory, "form-delivery")
    pdf.drawString(48, 720, "Delivery details")
    pdf.drawString(48, 668, "Tracking code")
    pdf.acroForm.textfield(name="reference", tooltip="Tracking code", x=150, y=660, width=200, height=20)
    pdf.showPage()
    pdf.drawString(48, 720, "Delivery method")
    pdf.acroForm.choice(name="delivery", tooltip="Delivery method", value="Pickup", options=["Pickup", "Courier"],
                        x=150, y=660, width=160, height=20, fieldFlags="combo")
    pdf.acroForm.radio(name="schedule", value="Morning", selected=True, x=150, y=600)
    pdf.acroForm.radio(name="schedule", value="Evening", selected=False, x=150, y=560)
    pdf.drawString(182, 607, "Morning")
    pdf.drawString(182, 567, "Evening")
    pdf.showPage()
    pdf.save()

    pdf = canvas(directory, "form-static")
    pdf.drawString(48, 720, "Authorization")
    pdf.drawString(48, 678, "Account holder:")
    pdf.line(144, 669, 390, 669)
    pdf.save()

    pdf = canvas(directory, "form-scanned")
    pdf.drawImage(scan(["Warehouse intake", "Bin code: ______________"]), 0, 0, 612, 792)
    pdf.save()


def verify(original, filled, expected):
    source, result = PdfReader(original), PdfReader(filled)
    if len(result.pages) != len(source.pages):
        return False
    for before, after in zip(source.pages, result.pages):
        if (before.mediabox != after.mediabox or before.extract_text() != after.extract_text() or
                before.get_contents().get_data() != after.get_contents().get_data()):
            return False
    if "values" in expected:
        fields = result.get_fields() or {}
        if not all(fields.get(name, {}).get("/V") == value for name, value in expected["values"].items()):
            return False
        states = {
            str(widget.get("/AS"))
            for page in result.pages for ref in page.get("/Annots", [])
            if (widget := ref.get_object()).get("/Subtype") == "/Widget" and "/AS" in widget
        }
        return set(expected.get("states", [])) <= states
    for placement in expected["placements"]:
        page = result.pages[placement["page"] - 1]
        left, top, right, bottom = placement["box"]
        box = [left, float(page.cropbox.top) - bottom, right, float(page.cropbox.top) - top]
        if not any(
            annotation.get("/Subtype") == "/FreeText" and annotation.get("/Contents") == placement["text"]
            and all(math.isclose(float(a), b, abs_tol=1) for a, b in zip(annotation["/Rect"], box))
            for ref in page.get("/Annots", []) if (annotation := ref.get_object())
        ):
            return False
    return True


if __name__ == "__main__":
    if sys.argv[1] == "generate":
        generate(Path(sys.argv[2]))
    else:
        sys.exit(0 if verify(sys.argv[2], sys.argv[3], json.loads(sys.argv[4])) else 1)
