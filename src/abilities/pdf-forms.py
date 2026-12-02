import io
import json
import math
import os
import sys

try:
    from pypdf import PdfReader, PdfWriter
    from pypdf.annotations import FreeText
    from pypdf.errors import PyPdfError
except ImportError:
    sys.exit("python3 with pypdf is required for PDF forms")


def form_fields(reader):
    acroform = reader.root_object.get("/AcroForm")
    if acroform is not None and "/XFA" in acroform.get_object():
        raise ValueError("XFA forms are unsupported")
    return reader.get_fields() or {}


def field_options(field):
    return [
        str(option[0] if isinstance(option, list) else option)
        for option in field.get("/_States_", [])
    ]


def describe(reader, fields):
    pages = [
        {"page": number, "width": float(page.cropbox.width),
         "height": float(page.cropbox.height), "rotation": page.rotation}
        for number, page in enumerate(reader.pages, 1)
    ]
    descriptors = []
    for name, field in fields.items():
        kind = field.get("/FT")
        if kind is None:
            continue
        flags = field.get("/Ff", 0)
        if kind == "/Btn":
            label = "pushbutton" if flags & (1 << 16) else "radio" if flags & (1 << 15) else "checkbox"
        else:
            label = {"/Tx": "text", "/Ch": "choice", "/Sig": "signature"}.get(kind, "unsupported")
        value = field.get("/V")
        descriptors.append({
            "name": name,
            "label": str(field.get("/TU", name)),
            "type": label,
            "pages": sorted({page.page_number + 1 for page in reader.get_pages_showing_field(field)}),
            "readOnly": bool(flags & 1),
            "options": field_options(field),
            "value": [str(item) for item in value] if isinstance(value, list) else None if value is None else str(value),
        })
    return {"pages": pages, "fields": descriptors}


def fill_fields(writer, fields, values):
    if not isinstance(values, dict) or not 1 <= len(values) <= 100:
        raise ValueError("values must contain 1 to 100 named fields")
    for name, value in values.items():
        field = fields.get(name)
        if field is None or field.get("/FT") not in ("/Tx", "/Btn", "/Ch"):
            raise ValueError(f"unknown or unsupported form field: {name}")
        flags = field.get("/Ff", 0)
        if flags & 1 or (field["/FT"] == "/Btn" and flags & (1 << 16)):
            raise ValueError(f"form field is not writable: {name}")
        if not isinstance(value, str) or len(value) > 4096 or "\x00" in value:
            raise ValueError(f"invalid text for form field: {name}")
        maximum = field.indirect_reference.get_object().get_inherited("/MaxLen")
        if field["/FT"] == "/Tx" and isinstance(maximum, int) and maximum > 0 and len(value) > maximum:
            raise ValueError(f"text exceeds the maximum length for form field: {name}")
        options = field_options(field)
        if field["/FT"] in ("/Btn", "/Ch") and value not in options:
            raise ValueError(f"invalid option for form field: {name}")
    writer.update_page_form_field_values(None, values, auto_regenerate=False)
    written_fields = writer.get_fields() or {}
    for name, value in values.items():
        if written_fields.get(name, {}).get("/V") != value:
            raise ValueError(f"form field did not update: {name}")
    for name in fields.keys() - values.keys():
        if fields[name].get("/V") != written_fields.get(name, {}).get("/V"):
            raise ValueError(f"ambiguous form field mapping changed an unrelated field: {name}")


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def add_placements(writer, placements):
    if not isinstance(placements, list) or not 1 <= len(placements) <= 100:
        raise ValueError("placements must contain 1 to 100 entries")
    for placement in placements:
        if not isinstance(placement, dict):
            raise ValueError("placement must be an object")
        page_number, box, text = (placement.get(key) for key in ("page", "box", "text"))
        font_size = placement.get("fontSize", 10)
        if type(page_number) is not int or not 1 <= page_number <= len(writer.pages):
            raise ValueError("placement page is out of range")
        page = writer.pages[page_number - 1]
        if page.rotation:
            raise ValueError("placement requires an unrotated page")
        if not isinstance(text, str) or not 1 <= len(text) <= 4096 or "\x00" in text:
            raise ValueError("placement text must contain 1 to 4096 characters")
        if not finite(font_size) or not 4 <= font_size <= 72:
            raise ValueError("placement fontSize must be between 4 and 72")
        crop = page.cropbox
        if not isinstance(box, list) or len(box) != 4 or not all(map(finite, box)):
            raise ValueError("placement box must contain four finite coordinates")
        left, top, right, bottom = box
        if not (0 <= left < right <= float(crop.width) and 0 <= top < bottom <= float(crop.height)):
            raise ValueError("placement box must fit inside the page crop box")
        x, y = float(crop.left), float(crop.top)
        writer.add_annotation(
            page_number - 1,
            FreeText(text=text, rect=(x + left, y - bottom, x + right, y - top),
                     font="Helvetica", font_size=f"{font_size}pt", border_color=None,
                     background_color=None, font_color="000000"),
        )


def main():
    request = json.load(sys.stdin)
    with os.fdopen(3, "rb") as stream:
        reader = PdfReader(stream)
        if reader.is_encrypted:
            raise ValueError("encrypted PDFs are unsupported")
        fields = form_fields(reader)
        if request["operation"] == "inspect":
            print(json.dumps(describe(reader, fields)))
            return
        writer = PdfWriter(clone_from=reader)
        if "values" in request:
            fill_fields(writer, fields, request["values"])
        else:
            add_placements(writer, request["placements"])
        with io.BytesIO() as result:
            writer.write(result)
            sys.stdout.buffer.write(result.getbuffer())


if __name__ == "__main__":
    try:
        main()
    except (ValueError, PyPdfError, KeyError, TypeError, OverflowError) as error:
        sys.exit(str(error))
