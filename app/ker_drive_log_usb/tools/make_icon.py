# SPDX-License-Identifier: GPL-3.0-or-later
# 140x140 tile icon: a white down arrow into a tray (copy to USB) on a green rounded tile.
# Supersampled 4x then downscaled, as carplay_map_toggle/tools/make_icon.py. Needs Pillow.
#
#   python tools/make_icon.py <out.png>
import sys
from PIL import Image, ImageDraw

out = sys.argv[1] if len(sys.argv) > 1 else "ker_drive_log_usb_icon.png"
S = 4
N = 140 * S
img = Image.new("RGBA", (N, N), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
d.rounded_rectangle([8 * S, 8 * S, N - 8 * S, N - 8 * S], radius=28 * S, fill=(20, 150, 90, 255))
white = (240, 242, 245, 255)
w = 11 * S
d.line([(70 * S, 36 * S), (70 * S, 84 * S)], fill=white, width=w)
d.polygon([(48 * S, 70 * S), (92 * S, 70 * S), (70 * S, 94 * S)], fill=white)
d.line([(40 * S, 88 * S), (40 * S, 106 * S), (100 * S, 106 * S), (100 * S, 88 * S)], fill=white, width=w, joint="curve")
for (x, y) in [(70 * S, 36 * S), (40 * S, 88 * S), (100 * S, 88 * S), (40 * S, 106 * S), (100 * S, 106 * S)]:
    d.ellipse([x - w // 2, y - w // 2, x + w // 2, y + w // 2], fill=white)
img.resize((140, 140), Image.LANCZOS).save(out)
