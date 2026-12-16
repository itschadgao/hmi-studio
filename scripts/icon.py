# Renders the brand mark (same geometry as brandArtwork in tokens.ts) into the app .ico.
import sys
from PIL import Image, ImageDraw
S = 1024; k = S / 32
def box(x, y, w, h): return [x * k, y * k, (x + w) * k, (y + h) * k]
def mask_rect(x, y, w, h, r):
    m = Image.new('L', (S, S), 0); ImageDraw.Draw(m).rounded_rectangle(box(x, y, w, h), r * k, fill=255); return m
img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
grad = Image.new('RGBA', (S, S))
top, bottom = (59, 142, 255), (0, 89, 201)
gd = ImageDraw.Draw(grad)
for y in range(S):
    t = y / (S - 1); gd.line([(0, y), (S, y)], fill=tuple(round(a + (b - a) * t) for a, b in zip(top, bottom)) + (255,))
img.paste(grad, (0, 0), mask_rect(1, 1, 30, 30, 7.5))
d = ImageDraw.Draw(img)
d.rounded_rectangle(box(6.5, 8, 19, 13.5), 2.5 * k, fill=(255, 255, 255, 255))
d.rounded_rectangle(box(8.5, 10, 7.5, 9.5), 1.2 * k, fill=(11, 107, 220, 255))
d.rounded_rectangle(box(17.5, 10, 6, 4), 1.2 * k, fill=(127, 182, 255, 255))
d.rounded_rectangle(box(17.5, 15.5, 6, 4), 1.2 * k, fill=(127, 182, 255, 255))
d.rounded_rectangle(box(12, 23.5, 8, 1.9), 0.95 * k, fill=(255, 255, 255, 235))
sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
img.resize((256, 256), Image.LANCZOS).save(sys.argv[1], sizes=[(s, s) for s in sizes])
img.resize((512, 512), Image.LANCZOS).save(sys.argv[2])
