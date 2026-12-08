"""
Generate FormPilot AI PNG icons (16, 32, 48, 128) without any third-party deps.
Uses only the Python standard library — writes raw PNG bytes.
"""
import struct, zlib, math, os

def write_png(filename, width, height, pixels):
    """pixels: flat list of (R,G,B,A) tuples, row-major."""
    def chunk(tag, data):
        c = struct.pack('>I', len(data)) + tag + data
        c += struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF)
        return c

    raw_rows = b''
    for y in range(height):
        raw_rows += b'\x00'  # filter type None
        for x in range(width):
            r, g, b, a = pixels[y * width + x]
            raw_rows += bytes([r, g, b, a])

    png  = b'\x89PNG\r\n\x1a\n'
    png += chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0))
    png += chunk(b'IDAT', zlib.compress(raw_rows, 9))
    png += chunk(b'IEND', b'')

    with open(filename, 'wb') as f:
        f.write(png)
    print(f"  Created {filename} ({width}x{height})")


def lerp(a, b, t):
    return a + (b - a) * t


def make_icon(size, path):
    pixels = []
    cx, cy = size / 2.0, size / 2.0
    radius = size / 2.0

    # Colours
    BG   = (8,  15, 29)       # #080f1d
    C1   = (37,  99, 235)     # #2563eb  deep blue
    C2   = (59, 130, 246)     # #3b82f6  mid blue
    C3   = (96, 165, 250)     # #60a5fa  light blue

    for y in range(size):
        for x in range(size):
            dx = x - cx
            dy = y - cy
            dist = math.sqrt(dx*dx + dy*dy)

            # Outside the circle → transparent background
            if dist > radius - 0.5:
                alpha = max(0, int(255 * (radius - dist)))
                r, g, b = BG
                pixels.append((r, g, b, alpha))
                continue

            # Radial gradient fill for circle: C1 centre → C2 edge
            t = min(dist / radius, 1.0)
            r = int(lerp(C1[0], C2[0], t))
            g = int(lerp(C1[1], C2[1], t))
            b = int(lerp(C1[2], C2[2], t))

            # Draw the letter "F" in light blue
            # Normalise coords to 0..1
            nx = (x - cx) / size + 0.5
            ny = (y - cy) / size + 0.5

            # "F" glyph bounding box: 0.28..0.68 x, 0.20..0.80 y
            in_f = False
            lw = 0.10   # stroke width (fraction of size)

            # Vertical stroke
            if 0.28 <= nx <= 0.28 + lw and 0.20 <= ny <= 0.80:
                in_f = True
            # Top horizontal bar
            if 0.28 <= nx <= 0.68 and 0.20 <= ny <= 0.20 + lw:
                in_f = True
            # Middle horizontal bar
            if 0.28 <= nx <= 0.60 and 0.47 <= ny <= 0.47 + lw:
                in_f = True

            if in_f:
                r, g, b = C3

            pixels.append((r, g, b, 255))

    write_png(path, size, size, pixels)


base = r"c:\node\exten01\icons"
os.makedirs(base, exist_ok=True)

for sz in [16, 32, 48, 128]:
    make_icon(sz, os.path.join(base, f"icon{sz}.png"))

print("All icons generated successfully.")
