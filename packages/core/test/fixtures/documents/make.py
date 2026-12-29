#!/usr/bin/env python3
"""Rebuild the document fixtures: python3 make.py (see README.md)."""
import io, json, os, subprocess, tempfile
from PIL import Image, ImageDraw
from pypdf import PdfReader, PdfWriter
from reportlab import rl_config
from reportlab.lib.pagesizes import A4, A5
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas
from reportlab.platypus import BaseDocTemplate, Frame, ListFlowable, ListItem, PageTemplate, Paragraph, Spacer, Table

rl_config.invariant = 1
here = os.path.dirname(os.path.abspath(__file__))
at = lambda name: os.path.join(here, name)
css = getSampleStyleSheet()


def spec():
    d = json.load(open(at("spec.json"), encoding="utf-8"))

    class Doc(BaseDocTemplate):
        def afterFlowable(self, f):
            if getattr(f, "mark", None):
                key = f.getPlainText()
                self.canv.bookmarkPage(key)
                self.canv.addOutlineEntry(f.getPlainText(), key, f.mark - 1)

    def furniture(c, doc):
        c.setFont("Helvetica", 8)
        c.drawString(40, A5[1] - 25, d["header"])
        c.drawCentredString(A5[0] / 2, 20, f"Page {doc.page}")

    doc = Doc(at("spec.pdf"), pagesize=A5, title=d["title"], author="The parcel office")
    doc.addPageTemplates(PageTemplate(frames=Frame(40, 40, A5[0] - 80, A5[1] - 80), onPage=furniture))
    out = [Paragraph(d["title"], css["Title"])]
    for s in d["sections"]:
        h = Paragraph(s["heading"], css[f"Heading{s['level'] + 1}"]); h.mark = s["level"]; out.append(h)
        out += [Paragraph(p, css["BodyText"]) for p in s.get("paragraphs", [])]
        if "link" in s: out.append(Paragraph(f'<a href="{s["link"]["url"]}">{s["link"]["text"]}</a>', css["BodyText"]))
        if "items" in s: out.append(ListFlowable([ListItem(Paragraph(i, css["BodyText"])) for i in s["items"]], bulletType="bullet"))
        if "table" in s: out += [Spacer(1, 8), Table(s["table"], hAlign="LEFT")]
        out.append(Spacer(1, 110))
    doc.build(out)


def columns():
    doc = BaseDocTemplate(at("columns.pdf"), pagesize=A4)
    w = (A4[0] - 80 - 24) / 2
    top = Frame(40, A4[1] - 110, A4[0] - 80, 70)
    doc.addPageTemplates(PageTemplate(frames=[top, Frame(40, A4[1] - 330, w, 220), Frame(64 + w, A4[1] - 330, w, 220)]))
    text = open(at("columns.txt"), encoding="utf-8").read().strip().split("\n")
    from reportlab.platypus import FrameBreak
    p = [Paragraph(t, css["BodyText"]) for t in text]
    doc.build([Paragraph("The keepers of the light", css["Title"]), FrameBreak(), p[0], p[1], FrameBreak(), p[2], p[3]])


def scan():
    img = Image.new("L", (320, 200), 255)
    ImageDraw.Draw(img).text((20, 80), "Only a picture of words", fill=0)
    c = canvas.Canvas(at("scan.pdf"), pagesize=A5)
    c.drawImage(ImageReader(img), 40, 200, 320, 200); c.showPage(); c.save()


def office(src, to):
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(["soffice", f"-env:UserInstallation=file://{tmp}/profile", "--headless", "--convert-to", to, "--outdir", here, at(src)], check=True, stdout=subprocess.DEVNULL)


def encrypted():
    buf = io.BytesIO(); c = canvas.Canvas(buf, pagesize=A5); c.setTitle("Sealed"); c.drawString(40, 300, "The vault opens without a password."); c.save()
    for name, alg in [("rc4-40", "RC4-40"), ("rc4-128", "RC4-128"), ("aes-128", "AES-128"), ("aes-256-r5", "AES-256-R5"), ("aes-256", "AES-256")]:
        w = PdfWriter(clone_from=PdfReader(io.BytesIO(buf.getvalue()))); w.encrypt("", "owner", algorithm=alg); w.write(at(f"encrypted-{name}.pdf"))
    w = PdfWriter(clone_from=PdfReader(io.BytesIO(buf.getvalue()))); w.encrypt("secret", "owner", algorithm="AES-256"); w.write(at("locked.pdf"))


def slides():
    from pptx import Presentation
    from pptx.util import Inches
    p = Presentation(); p.core_properties.title = "Kiosk plan"
    s = p.slides.add_slide(p.slide_layouts[1]); s.shapes.title.text = "Self check-in"
    s.placeholders[1].text = "The kiosk must read a passport in five seconds.\nThe kiosk should speak three languages."
    s.notes_slide.notes_text_frame.text = "Ask the hotel about the third language."
    s = p.slides.add_slide(p.slide_layouts[5]); s.shapes.title.text = "Costs"
    t = s.shapes.add_table(2, 2, Inches(1), Inches(2), Inches(4), Inches(1)).table
    for r, row in enumerate([["Part", "Price"], ["Screen", "300"]]):
        for c, v in enumerate(row): t.cell(r, c).text = v
    p.save(at("deck.pptx"))


def sheet():
    import datetime
    from openpyxl import Workbook
    b = Workbook(); a = b.active; a.title = "Rules"; b.properties.title = "Rate rules"
    for row in [["ID", "Rule", "From"], ["REQ-1", "Weekend rates must be shown first", datetime.date(2027, 3, 1)], ["REQ-2", "Discounts should never stack", datetime.date(2027, 4, 15)]]: a.append(row)
    h = b.create_sheet("Old"); h.append(["x", 1.5, True]); h.sheet_state = "hidden"
    b.save(at("rules.xlsx"))


spec(); columns(); scan(); encrypted(); slides(); sheet()
office("languages.html", "pdf:writer_web_pdf_Export"); office("brief.html", "odt:writer8")
for ext, name in [("docx", "docx:Office Open XML Text"), ("rtf", "rtf:Rich Text Format"), ("pdf", "pdf")]: office("brief.odt", name)
