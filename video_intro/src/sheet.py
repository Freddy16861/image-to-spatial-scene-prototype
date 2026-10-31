import sys, math
from PIL import Image
fs = sys.argv[2:]
im0 = Image.open(fs[0]); W = 640 if im0.width > im0.height else 300; H = int(W * im0.height / im0.width); c = 3 if W == 640 else 5; r = math.ceil(len(fs) / c)
s = Image.new('RGB', (W * c, H * r), 'white')
for i, f in enumerate(fs):
    im = Image.open(f).convert('RGB'); im = im.resize((W, int(W * im.height / im.width)))
    s.paste(im, ((i % c) * W, (i // c) * H))
s.save(sys.argv[1])
