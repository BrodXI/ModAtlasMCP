# Draws installer/mod-atlas.ico (a white compass needle on matte black). Run only when the icon changes.
import struct
def pixel(x, y, n):
    u, v = (x + .5) / n * 2 - 1, (y + .5) / n * 2 - 1
    r = .42
    cx, cy = max(abs(u) - (1 - r), 0), max(abs(v) - (1 - r), 0)
    if cx * cx + cy * cy > r * r: return None
    a, b = (u + v) * .7071, (v - u) * .7071          # needle axes, turned 45 degrees
    if a * a + b * b < .012: return (13, 13, 14)
    if abs(a) / .2 + abs(b) / .72 <= 1: return (236, 236, 238) if b < 0 else (122, 122, 132)
    return (21, 21, 23)
def image(n, s=4):
    rows = []
    for y in range(n):
        row = b""
        for x in range(n):
            got = [p for j in range(s) for i in range(s) if (p := pixel(x * s + i, y * s + j, n * s))]
            row += bytes((*(sum(c[k] for c in got) // len(got) for k in (2, 1, 0)), 255 * len(got) // (s * s))) if got else bytes(4)
        rows.append(row)
    mask = bytes(((n + 31) // 32) * 4 * n)
    return struct.pack("<IiiHHIIiiII", 40, n, n * 2, 1, 32, 0, 0, 0, 0, 0, 0) + b"".join(reversed(rows)) + mask
sizes = (16, 24, 32, 48, 64, 128, 256)
data = [image(n) for n in sizes]
offset = 6 + 16 * len(sizes)
out = struct.pack("<HHH", 0, 1, len(sizes))
for n, d in zip(sizes, data):
    out += struct.pack("<BBBBHHII", n % 256, n % 256, 0, 0, 1, 32, len(d), offset); offset += len(d)
open("installer/mod-atlas.ico", "wb").write(out + b"".join(data))
