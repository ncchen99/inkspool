"""Builds tests/fixtures/pm/book-club-notes.pptx: 4 slides, speaker notes, one embedded picture.
Run: uv run --with python-pptx python scripts/make-pptx.py
"""
from pptx import Presentation
from pptx.util import Inches, Pt

OUT = "tests/fixtures/pm/book-club-notes.pptx"
deck = Presentation()
deck.slide_width, deck.slide_height = Inches(13.333), Inches(7.5)

def bullets(title, items, notes):
    s = deck.slides.add_slide(deck.slide_layouts[1])
    s.shapes.title.text = title
    body = s.placeholders[1].text_frame
    body.text = items[0]
    for it in items[1:]:
        body.add_paragraph().text = it
    s.notes_slide.notes_text_frame.text = notes
    return s

t = deck.slides.add_slide(deck.slide_layouts[0])
t.shapes.title.text = "讀書會營運報告"
t.placeholders[1].text = "2026 上半年 · 科技讀書會"
t.notes_slide.notes_text_frame.text = "開場先感謝大家，提醒今天會錄音，結束後原始音檔會刪除。"

bullets("網站搬家計畫", ["從舊主機搬到 Cloudflare Workers", "網域維持不變", "三月十五號前上線"], "強調搬家不會影響舊連結，短網址會保留。")

pic = deck.slides.add_slide(deck.slide_layouts[5])
pic.shapes.title.text = "出席人數成長"
pic.shapes.add_picture("tests/fixtures/pm/chart.png", Inches(2.2), Inches(1.6), width=Inches(8.9))
pic.notes_slide.notes_text_frame.text = "六月 34 人是新高，主要來自 agent 主題的口碑。"

bullets("下一步", ["四月 agent 實作分享", "逐字稿公開與否待投票"], "請大家在群組投票，週五截止。")
deck.save(OUT)
print("wrote", OUT)
