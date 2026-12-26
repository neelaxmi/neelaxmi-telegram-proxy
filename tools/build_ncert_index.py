#!/usr/bin/env python3
"""Build data/ncert_bio.json from NCERT Biology PDFs. Requires pypdf."""
import argparse, json, os, re, sys
try:
    from pypdf import PdfReader
except ImportError:
    sys.exit("Install pypdf first: pip install pypdf")
def clean(t):
    t = t.replace("\u00ad", "")
    t = re.sub(r"-\n(?=[a-z])", "", t)
    t = re.sub(r"\s*\n\s*", " ", t)
    t = re.sub(r"\s{2,}", " ", t)
    t = re.sub(r"Reprint 20\d\d-\d\d|Rationalised \d{4}-\d{2}", "", t)
    return t.strip()
def chunks_of(pdf_path, cls, chapter, size, overlap):
    reader = PdfReader(pdf_path); words, pages = [], []
    for pno, page in enumerate(reader.pages, start=1):
        for w in clean(page.extract_text() or "").split(" "):
            if w: words.append(w); pages.append(pno)
    step = max(1, size - overlap); out = []
    for i in range(0, len(words), step):
        part = words[i:i + size]
        if len(part) < 25: continue
        p0, p1 = pages[i], pages[min(i + size, len(pages)) - 1]
        out.append({"cls": cls, "chapter": chapter, "page": ("p.%d" % p0) if p0 == p1 else ("p.%d-%d" % (p0, p1)), "text": " ".join(part)})
    return out
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="data/ncert_bio.json")
    ap.add_argument("--pdf", action="append", default=[], help='"11:Chapter title=path.pdf"')
    ap.add_argument("--dir", help='folder of PDFs named "11_Chapter title.pdf"')
    ap.add_argument("--size", type=int, default=140); ap.add_argument("--overlap", type=int, default=30)
    a = ap.parse_args(); jobs = []
    for spec in a.pdf:
        m = re.match(r"^\s*(\d+)\s*:\s*(.+?)\s*=\s*(.+)$", spec)
        if not m: sys.exit('Bad --pdf value: %r (use "11:Chapter title=path.pdf")' % spec)
        jobs.append((int(m.group(1)), m.group(2), m.group(3)))
    if a.dir:
        for f in sorted(os.listdir(a.dir)):
            m = re.match(r"^(\d+)[_ -]+(.+)\.pdf$", f, re.I)
            if m: jobs.append((int(m.group(1)), m.group(2).strip(), os.path.join(a.dir, f)))
    if not jobs: sys.exit("Nothing to do: give --pdf ... or --dir ...")
    allc = []
    for cls, chapter, path in jobs:
        cs = chunks_of(path, cls, chapter, a.size, a.overlap)
        print("%-45s class %s %4d chunks" % (chapter[:45], cls, len(cs))); allc.extend(cs)
    for i, c in enumerate(allc): c["id"] = "c%s-%04d" % (c["cls"], i)
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump({"version": 1, "chunks": allc}, f, ensure_ascii=False, separators=(",", ":"))
    print("wrote %s (%d chunks, %.1f MB)" % (a.out, len(allc), os.path.getsize(a.out) / 1e6))
    if not allc: print("WARNING: no text found — the PDFs are probably scanned; OCR them first.")
if __name__ == "__main__": main()
