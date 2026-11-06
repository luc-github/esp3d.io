"""
Generate a multi-resolution favicon.ico from PNG source files.
Pillow's built-in ICO save only keeps the first image, so this script
builds the ICO file manually by embedding each PNG per the ICO spec.

Usage: python make_favicon.py
Expected input files: icon-16.png, icon-32.png, ... in the same folder.
"""

import struct
from io import BytesIO
from pathlib import Path
from PIL import Image

# --- Configuration ---
INPUT_DIR = Path(".")       # folder containing the PNG files
OUTPUT_FILE = Path("favicon.ico")

# Sizes to include — adapt to match your available PNG files
SIZES = [16, 24, 32, 48, 64, 96, 128, 256]


def build_ico(images: list) -> bytes:
    """
    Build a valid ICO file from a list of PIL images.
    Each image is stored as a PNG chunk inside the ICO container (Vista+ format).
    The 256x256 size is stored as 0 per the ICO spec.
    """
    num = len(images)

    # ICO file header: reserved(2) + type=1(2) + count(2)
    header = struct.pack("<HHH", 0, 1, num)

    # Encode each image as PNG bytes
    png_chunks = []
    for img in images:
        buf = BytesIO()
        img.convert("RGBA").save(buf, format="PNG")
        png_chunks.append(buf.getvalue())

    # Directory entries start right after header + all 16-byte directory entries
    data_offset = 6 + num * 16
    directory = b""
    for img, chunk in zip(images, png_chunks):
        w, h = img.size
        # Per ICO spec: 256 is encoded as 0
        w_byte = 0 if w >= 256 else w
        h_byte = 0 if h >= 256 else h
        directory += struct.pack(
            "<BBBBHHII",
            w_byte, h_byte,  # width, height
            0, 0,            # color count (0 = no palette), reserved
            1, 32,           # color planes, bits per pixel
            len(chunk),      # byte size of this image's data
            data_offset,     # byte offset of this image's data in the file
        )
        data_offset += len(chunk)

    return header + directory + b"".join(png_chunks)


# --- Load images ---
images = []

for size in SIZES:
    png_path = INPUT_DIR / f"icon-{size}.png"
    if png_path.exists():
        img = Image.open(png_path)
        # Resize if actual dimensions differ from expected
        if img.size != (size, size):
            print(f"  [warn] icon-{size}.png: actual size {img.size}, resizing to ({size}, {size})")
            img = img.resize((size, size), Image.LANCZOS)
        images.append(img)
        print(f"  [ok]   icon-{size}.png loaded ({img.size})")
    else:
        print(f"  [skip] icon-{size}.png not found")

if not images:
    print("\n[error] No PNG files found. Check INPUT_DIR and file naming.")
    exit(1)

# --- Build and write ICO ---
ico_data = build_ico(images)
OUTPUT_FILE.write_bytes(ico_data)

sizes_list = [img.size for img in images]
print(f"\n[done] {OUTPUT_FILE} — {len(ico_data)} bytes — sizes: {sizes_list}")
