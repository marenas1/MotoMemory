#!/usr/bin/env python3
"""Experimental Docling table-cell re-recognition; never writes application data."""
import argparse
import hashlib
import json
import statistics
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageOps, ImageFilter
import cv2
import numpy as np


def recognize(crop, psm):
    with tempfile.NamedTemporaryFile(suffix='.png') as image:
        crop.save(image.name)
        result = subprocess.run(
            ['tesseract', image.name, 'stdout', '-l', 'eng', '--psm', str(psm),
             '-c', 'tessedit_char_whitelist=ICRTA-'],
            capture_output=True, text=True, check=True, timeout=30,
        )
    return result.stdout.strip()


def symbol_shape(crop):
    image = np.array(crop)
    _, ink = cv2.threshold(image, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    count, _, stats, _ = cv2.connectedComponentsWithStats(ink, 8)
    h, w = ink.shape
    candidates = []
    for x, y, width, height, area in stats[1:count]:
        if area < 5 or width > w * .65 or height > h * .8:
            continue
        if x < w * .15 or x + width > w * .85 or y < h * .08 or y + height > h * .92:
            continue
        candidates.append((area, width, height))
    if not candidates:
        return None
    _, width, height = max(candidates)
    if height >= width * 2.0:
        return 'I'
    if width >= height * 2.0:
        return '-'
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('pdf', type=Path)
    parser.add_argument('docling_json', type=Path)
    parser.add_argument('--page', type=int, required=True, help='1-based PDF page')
    parser.add_argument('--table', type=int, default=0, help='zero-based table on the page')
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--shape-only', action='store_true', help='skip the optional Tesseract crop comparison')
    args = parser.parse_args()
    data = json.loads(args.docling_json.read_text())
    tables = [t for t in data['tables'] if any(p['page_no'] == args.page for p in t['prov'])]
    table = tables[args.table]['data']
    page = data['pages'][str(args.page)]['size']
    grid = table['grid']
    # A column centre is inferred from digit-bearing header cells. Empty cells
    # have no Docling bounding box; their region is inferred from row/column centres.
    header = next(row for row in grid if sum(bool(c.get('bbox')) and any(ch.isdigit() for ch in c['text']) for c in row) >= 3)
    columns = [(i, (c['bbox']['l'] + c['bbox']['r']) / 2, c['text']) for i, c in enumerate(header)
               if c.get('bbox') and any(ch.isdigit() for ch in c['text'])]
    if len(columns) < 3:
        raise ValueError('Unable to locate numeric table columns.')
    month_row = next((row for row in grid if any(c['text'].strip().lower() in ('month', 'months') for c in row)), None)
    if not month_row:
        raise ValueError('Unable to locate the schedule month headings.')
    months = [month_row[i]['text'].strip() for i, _, _ in columns]
    if any(not month.isdigit() for month in months):
        raise ValueError('The schedule month headings could not be read.')
    spacing = statistics.median(b[1] - a[1] for a, b in zip(columns, columns[1:]))
    with tempfile.TemporaryDirectory(prefix='motomemory-table-crops-') as tmp:
        prefix = str(Path(tmp) / 'page')
        subprocess.run(['pdftoppm', '-f', str(args.page), '-l', str(args.page), '-r', '300', '-png', '-singlefile', str(args.pdf), prefix], check=True, timeout=120)
        image = Image.open(prefix + '.png').convert('L')
        sx, sy = image.width / page['width'], image.height / page['height']
        output = []
        for row_index, row in enumerate(grid):
            label = row[0]
            if not label.get('bbox') or not label['text'].strip():
                continue
            box = label['bbox']
            cy = (box['t'] + box['b']) / 2
            height = box['b'] - box['t']
            if height < 3 or height > 20:
                continue
            cells = []
            for col, cx, heading in columns:
                if col >= len(row):
                    continue
                cell = row[col]
                if cell.get('col_span', 1) > 1 or cell.get('row_span', 1) > 1:
                    continue
                # Keep well inside each cell to avoid adjacent row/column rules.
                half_w = min(spacing * .32, 14)
                half_h = min(max(height * .55, 5), 8)
                bounds = (round((cx-half_w)*sx), round((cy-half_h)*sy), round((cx+half_w)*sx), round((cy+half_h)*sy))
                crop = image.crop(bounds)
                shape = symbol_shape(crop)
                crop = ImageOps.autocontrast(crop).filter(ImageFilter.MedianFilter(3))
                crop = ImageOps.expand(crop.resize((crop.width*2, crop.height*2)), border=32, fill='white')
                raw = cell['text'].strip()
                normalized = {'1': 'I', '一': '-', '–': '-', '—': '-'}.get(raw, raw)
                candidate = shape if normalized in ('I', '-', '') and shape else normalized
                result = {'column': col, 'heading': heading, 'docling_text': raw,
                          'shape': shape, 'candidate': candidate}
                if not args.shape_only:
                    result.update({'crop_psm10': recognize(crop, 10),
                                   'crop_psm13': recognize(crop, 13)})
                cells.append(result)
            if cells:
                output.append({'row': row_index, 'label': label['text'], 'cells': cells})
    # Include source identity so downstream experiments can bind evidence to
    # the exact manual rather than matching a filename or page number alone.
    pdf_sha256 = hashlib.sha256(args.pdf.read_bytes()).hexdigest()
    args.output.write_text(json.dumps({
        'pdf_sha256': pdf_sha256,
        'pdf_page': args.page,
        'table_index': args.table,
        'column_headings': [heading for _, _, heading in columns],
        'month_headings': months,
        'rows': output,
    }, indent=2) + '\n')
    print(f'Wrote {len(output)} candidate rows to {args.output}')


if __name__ == '__main__':
    main()
