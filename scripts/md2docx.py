# -*- coding: utf-8 -*-
"""把项目里的 Markdown 讲稿转成排好版的 docx（标题层级 / 代码块 / 表格 / 列表）。

用法： python scripts/md2docx.py docs/演示讲稿-代码篇.md docs/演示讲稿-代码篇.docx
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

CN_FONT = "微软雅黑"
MONO_FONT = "Consolas"
CODE_BG = "F4F1EA"
CODE_SIZE = 8.0
INLINE_RE = re.compile(r"(\*\*.+?\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))")


def set_cn_font(run, name: str = CN_FONT) -> None:
    run.font.name = name
    run._element.rPr.rFonts.set(qn("w:eastAsia"), name)


def shade(paragraph, fill: str = CODE_BG) -> None:
    pPr = paragraph._p.get_or_add_pPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill)
    pPr.append(shd)


def add_code_block(doc: Document, text: str) -> None:
    for line in text.rstrip("\n").split("\n"):
        p = doc.add_paragraph()
        p.paragraph_format.space_before = Pt(0)
        p.paragraph_format.space_after = Pt(0)
        p.paragraph_format.left_indent = Cm(0.35)
        p.paragraph_format.line_spacing = 1.0
        run = p.add_run(line if line else " ")
        run.font.name = MONO_FONT
        run.font.size = Pt(CODE_SIZE)
        run.font.color.rgb = RGBColor(0x2A, 0x2A, 0x2A)
        shade(p)
    doc.add_paragraph().paragraph_format.space_after = Pt(2)


def add_inline(paragraph, text: str, bold: bool = False) -> None:
    text = re.sub(r"<((?:https?://)[^>\s]+)>", r"\1", text)
    for part in INLINE_RE.split(text):
        if not part:
            continue
        if part.startswith("**") and part.endswith("**") and len(part) > 4:
            add_inline(paragraph, part[2:-2], bold=True)
        elif part.startswith("`") and part.endswith("`") and len(part) > 2:
            run = paragraph.add_run(part[1:-1])
            run.font.name = MONO_FONT
            run.font.size = Pt(9)
            run.font.color.rgb = RGBColor(0x8A, 0x4B, 0x1F)
            run.bold = bold
        elif part.startswith("[") and "](" in part:
            m = re.match(r"\[([^\]]+)\]\(([^)]+)\)", part)
            if not m:
                run = paragraph.add_run(part)
                set_cn_font(run)
                run.bold = bold
                continue
            label, url = m.group(1), m.group(2)
            run = paragraph.add_run(url if label == url else label + "（" + url + "）")
            run.font.color.rgb = RGBColor(0x1F, 0x4E, 0x79)
            set_cn_font(run)
            run.bold = bold
        else:
            run = paragraph.add_run(part)
            set_cn_font(run)
            run.bold = bold


def add_table(doc: Document, rows: list[list[str]]) -> None:
    cols = max(len(r) for r in rows)
    table = doc.add_table(rows=0, cols=cols)
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    for idx, row in enumerate(rows):
        cells = table.add_row().cells
        for c, text in enumerate(row + [""] * (cols - len(row))):
            cell = cells[c]
            cell.text = ""
            p = cell.paragraphs[0]
            p.paragraph_format.space_before = Pt(1)
            p.paragraph_format.space_after = Pt(1)
            add_inline(p, text.strip(), bold=(idx == 0))
            for run in p.runs:
                run.font.size = Pt(9)
    doc.add_paragraph().paragraph_format.space_after = Pt(2)


def convert(src: Path, dst: Path) -> None:
    doc = Document()
    style = doc.styles["Normal"]
    style.font.size = Pt(10.5)
    style.font.name = CN_FONT
    style.element.rPr.rFonts.set(qn("w:eastAsia"), CN_FONT)

    lines = src.read_text(encoding="utf-8").split("\n")
    i = 0
    while i < len(lines):
        line = lines[i]
        stripped = line.strip()

        if stripped.startswith("```"):
            i += 1
            buf = []
            while i < len(lines) and not lines[i].strip().startswith("```"):
                buf.append(lines[i])
                i += 1
            add_code_block(doc, "\n".join(buf))
            i += 1
            continue

        is_table = stripped.startswith("|") and i + 1 < len(lines) and re.match(
            r"^\|[\s:|-]+\|$", lines[i + 1].strip()
        )
        if is_table:
            rows = [[c.strip() for c in stripped.strip("|").split("|")]]
            i += 2
            while i < len(lines) and lines[i].strip().startswith("|"):
                rows.append([c.strip() for c in lines[i].strip().strip("|").split("|")])
                i += 1
            add_table(doc, rows)
            continue

        if stripped.startswith("# "):
            p = doc.add_paragraph()
            p.paragraph_format.space_before = Pt(6)
            add_inline(p, stripped[2:])
            for run in p.runs:
                run.bold = True
                run.font.size = Pt(20)
        elif stripped.startswith("## "):
            p = doc.add_paragraph(style="Heading 1")
            add_inline(p, stripped[3:])
        elif stripped.startswith("### "):
            p = doc.add_paragraph(style="Heading 2")
            add_inline(p, stripped[4:])
        elif stripped.startswith(">"):
            body = stripped[1:].lstrip()
            if body:
                p = doc.add_paragraph()
                p.paragraph_format.left_indent = Cm(0.6)
                p.paragraph_format.space_after = Pt(2)
                add_inline(p, body)
                for run in p.runs:
                    run.italic = True
                    run.font.color.rgb = RGBColor(0x60, 0x60, 0x60)
        elif re.match(r"^[-*] ", stripped):
            p = doc.add_paragraph(style="List Bullet")
            add_inline(p, stripped[2:])
        elif re.match(r"^\d+\. ", stripped):
            p = doc.add_paragraph(style="List Number")
            add_inline(p, re.sub(r"^\d+\. ", "", stripped))
        elif stripped == "---":
            pass
        elif stripped:
            p = doc.add_paragraph()
            p.paragraph_format.space_after = Pt(4)
            p.alignment = WD_ALIGN_PARAGRAPH.LEFT
            add_inline(p, stripped)
        i += 1

    dst.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(dst))
    print("saved", dst.name, dst.stat().st_size, "bytes")


if __name__ == "__main__":
    convert(Path(sys.argv[1]), Path(sys.argv[2]))
