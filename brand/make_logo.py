"""Redraws the Mid South Hauling truck-door logo as a clean vector (text converted to outlines)."""
import math, sys
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.boundsPen import BoundsPen

OUT = sys.argv[1]
RED = "#E31E24"
INK = "#111111"
FONT = TTFont("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf")
GS = FONT.getGlyphSet()
CMAP = FONT.getBestCmap()
UPM = FONT["head"].unitsPerEm

def text_path(text, x_left, baseline, cap_px, width_px, tracking=0.0):
    """Outline `text` so its caps are cap_px tall and the whole line is width_px wide (squeezed like Arial Narrow)."""
    cap = FONT["OS/2"].sCapHeight or 1409
    s = cap_px / cap
    # natural advance width
    adv = []
    for ch in text:
        g = CMAP[ord(ch)]
        adv.append(GS[g].width)
    track = tracking * UPM
    natural = sum(adv) + track * (len(text) - 1)
    sx = width_px / (natural * s)  # horizontal squeeze factor
    pen = SVGPathPen(GS)
    x = 0.0
    for ch, a in zip(text, adv):
        g = CMAP[ord(ch)]
        t = TransformPen(pen, (s * sx, 0, 0, -s, x_left + x * s * sx, baseline))
        GS[g].draw(t)
        x += a + track
    return pen.getCommands(), sx

# --- Alabama, simplified real outline (lng, lat) ---
AL = [
    (-88.20, 35.00), (-85.61, 35.00), (-85.52, 34.60), (-85.18, 32.87), (-85.00, 32.50), (-84.96, 32.20),
    (-85.07, 31.85), (-85.13, 31.55), (-85.00, 31.00), (-87.60, 31.00), (-87.45, 30.70), (-87.42, 30.45),
    (-87.55, 30.30), (-87.95, 30.24), (-88.03, 30.25), (-87.88, 30.40), (-87.92, 30.58), (-87.98, 30.69),
    (-88.08, 30.55), (-88.10, 30.40), (-88.20, 30.36), (-88.40, 30.38), (-88.45, 31.25), (-88.47, 31.89),
    (-88.33, 32.95), (-88.20, 34.00), (-88.10, 34.90),
]
W, H = 1000, 950
lat_top, lat_bot = 35.0, 30.24
lng_l, lng_r = -88.47, -84.96
k = 860 / (lat_top - lat_bot)
cosl = math.cos(math.radians(32.6))
state_w = (lng_r - lng_l) * cosl * k
x0, y0 = (W - state_w) / 2, 40
def P(lng, lat): return (x0 + (lng - lng_l) * cosl * k, y0 + (lat_top - lat) * k)
state_d = "M" + " L".join(f"{x:.1f},{y:.1f}" for x, y in (P(*p) for p in AL)) + " Z"

# --- Barn (white line art): a gambrel "lofted barn" in a 3/4 view, front gable on the right, long side on the left ---
bx, by, bw, bh = x0 + 92, y0 + 34, 292, 200  # box the barn sits in
sw = 9  # stroke width
fw = bw * 0.44                    # front (gable end) width
fx, fr = bx + bw - fw, bx + bw    # front face left/right
base = by + bh
eave = by + bh * 0.44             # top of the walls
brk = by + bh * 0.16              # where the roof changes pitch (gambrel break)
ridge = by + bh * 0.02
mid = (fx + fr) / 2
inset = fw * 0.15                 # how far in the break sits from the wall
# Front gable end
front = [(fx, base), (fx, eave), (fx + inset, brk), (mid, ridge), (fr - inset, brk), (fr, eave), (fr, base)]
front_d = "M" + " L".join(f"{x:.1f},{y:.1f}" for x, y in front) + " Z"
# The long side recedes to the left and slightly up (oblique view). Every roof line runs back by the same offset.
vx, vy = -(bw - fw) + 6, -bh * 0.07
def back(x, y): return (x + vx, y + vy)
over = 7  # roof overhang past the walls
roof_pts = [(fx - over * 0.6, eave + over * 0.5), (fx + inset, brk), (mid, ridge)]
lines = []
for (x, y) in roof_pts:  # eave, gambrel break and ridge lines running back along the side
    bxp, byp = back(x, y)
    lines.append(f"M{x:.1f},{y:.1f} L{bxp:.1f},{byp:.1f}")
# back edge of the roof (the far gable outline as seen past the side)
be = [back(*p) for p in roof_pts]
lines.append("M" + " L".join(f"{x:.1f},{y:.1f}" for x, y in be))
# side wall: back corner post and the ground line
bwx, bwy = back(fx, eave)
lines.append(f"M{bwx + over*0.6:.1f},{bwy + 2:.1f} L{bwx + over*0.6:.1f},{base:.1f} L{fx:.1f},{base:.1f}")
# small overhang trim on the front gable
trim = f"M{fx - over:.1f},{eave + over:.1f} L{fx + inset - 2:.1f},{brk - 3:.1f} L{mid:.1f},{ridge - 6:.1f} L{fr - inset + 2:.1f},{brk - 3:.1f} L{fr + over:.1f},{eave + over:.1f}"
side_d = " ".join(lines)
# Loft window, and double doors with a center seam and panes
lw = fw * 0.30
loft = f'<rect x="{mid - lw/2:.1f}" y="{brk + bh*0.02:.1f}" width="{lw:.1f}" height="{bh*0.13:.1f}" rx="1.5"/>'
dw, dt = fw * 0.60, eave + bh * 0.08
dl = mid - dw / 2
doors = (f'<rect x="{dl:.1f}" y="{dt:.1f}" width="{dw:.1f}" height="{base - dt:.1f}"/>'
         f'<path d="M{mid:.1f},{dt:.1f} V{base:.1f} M{dl:.1f},{dt + (base-dt)*0.36:.1f} H{dl+dw:.1f} M{dl:.1f},{dt + (base-dt)*0.68:.1f} H{dl+dw:.1f}"/>')
barn = (f'<g fill="none" stroke="#fff" stroke-width="{sw}" stroke-linejoin="round" stroke-linecap="round">'
        f'<path d="{side_d}"/><path d="{front_d}"/><path d="{trim}" stroke-width="{sw*0.7:.1f}"/>{loft}{doors}</g>')

# --- Lettering ---
l1, _ = text_path("MID SOUTH", 60, y0 + 400, 128, 880, tracking=0.04)
l2, _ = text_path("HAULING,LLC", 95, y0 + 585, 128, 810, tracking=0.03)
l3, _ = text_path("(256)-399-3562", 120, y0 + 715, 104, 760, tracking=0.02)

def svg(bg=None, mono=None):
    red = mono or RED
    ink = mono or INK
    back = f'<rect width="{W}" height="{H}" fill="{bg}"/>' if bg else ""
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}">
<title>Mid South Hauling, LLC</title>{back}
<path d="{state_d}" fill="{red}"/>
{barn if not mono else barn.replace('stroke="#fff"', f'stroke="{bg or "#fff"}"')}
<g fill="{ink}" stroke="{ink}" stroke-width="3.5" stroke-linejoin="round"><path d="{l1}"/><path d="{l2}"/><path d="{l3}"/></g>
</svg>'''

open(f"{OUT}/midsouth-hauling-logo.svg", "w").write(svg())
open(f"{OUT}/midsouth-hauling-logo-white-bg.svg", "w").write(svg(bg="#ffffff"))
# Icon: just the state and barn, square.
side = 860 + 60  # square frame around the whole state
icon = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="{x0 + state_w/2 - side/2:.0f} {y0 - 30:.0f} {side:.0f} {side:.0f}" >
<path d="{state_d}" fill="{RED}"/>{barn}</svg>'''
open(f"{OUT}/midsouth-hauling-icon.svg", "w").write(icon)
print("ok", round(state_w))
