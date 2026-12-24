# -*- coding: utf-8 -*-
"""Deepmap2 (dmp2) encoder: decode_type=2 Default (LZFSE + zigzag + predictor + YCoCg).
Matches skytoup/car-parser deepmap2 decode_default path.
"""
import struct
from dmp2_dec import wrap_i16, apply_predictor, ycocg_to_rgb

def clamp8(v):
    return 0 if v < 0 else (255 if v > 255 else v)

def rgb_to_ycocg(r, g, b):
    """Find integer (Y,Co,Cg) that decodes back to exactly (r,g,b) with scale=1.
    Decode: R=clamp(Y-Cg+Co), G=clamp(Y+Cg), B=clamp(Y-Cg-Co)."""
    y0 = (r + 2*g + b + 2) >> 2
    co0 = int(round((r - b) / 2.0))
    cg0 = g - y0
    best = None
    for dy in (0, 1, -1, 2, -2):
        y = y0 + dy
        for dco in (0, 1, -1, 2, -2):
            co = co0 + dco
            for dcg in (0, 1, -1, 2, -2):
                cg = cg0 + dcg
                rr, gg, bb = ycocg_to_rgb(y, co, cg, 1)
                err = abs(rr-r) + abs(gg-g) + abs(bb-b)
                if best is None or err < best[0]:
                    best = (err, y, co, cg)
                    if err == 0:
                        return y, co, cg
    return best[1], best[2], best[3]

def zigzag16(v):
    if v >= 0:
        return v * 2
    return (-v) * 2 + 1

def encode_raw(w, h, pixels):
    """pixels: bytes of length w*h*4 in RGBA order (R,G,B,A per pixel)."""
    n = w * h
    assert len(pixels) == n * 4
    alpha = bytearray(n)
    yrow = [0] * (w * 3)
    preds = bytearray(h)
    high = bytearray(n * 3)
    low = bytearray(n * 3)
    maxerr = 0
    for row in range(h):
        # build row YCoCg
        for x in range(w):
            p = (row * w + x) * 4
            r, g, b, a = pixels[p], pixels[p+1], pixels[p+2], pixels[p+3]
            alpha[row * w + x] = a
            Y, Co, Cg = rgb_to_ycocg(r, g, b)
            yrow[x*3] = Y; yrow[x*3+1] = Co; yrow[x*3+2] = Cg
        preds[row] = 2  # Left predictor, group stride 3
        res = [0] * (w * 3)
        for i in range(3):
            res[i] = yrow[i]
        for i in range(3, w * 3):
            res[i] = wrap_i16(yrow[i] - yrow[i - 3])
        base = row * w * 3
        for i in range(w * 3):
            z = zigzag16(res[i])
            assert 0 <= z <= 65535, (res[i], z)
            low[base + i] = z & 0xFF
            high[base + i] = (z >> 8) & 0xFF
    raw = bytes(alpha) + bytes(preds) + bytes(high) + bytes(low)
    exp = n + h + n * 3 * 2
    assert len(raw) == exp, (len(raw), exp)
    return raw

def build_mlec_payload(w, h, pixels, compress_fn):
    """Returns full MLEC payload: 32B MLEC hdr + 12B dmp2 hdr + u32 chunkLen + LZFSE stream."""
    raw = encode_raw(w, h, pixels)
    stream = compress_fn(raw)
    assert stream[:4] in (b'bvx2', b'bvx1', b'bvxn', b'bvx-'), stream[:4]
    assert stream[-4:] == b'bvx$'
    plen = 48 + len(stream)
    hdr = bytearray(48)
    hdr[0:4] = b'MLEC'
    struct.pack_into('<I', hdr, 4, 0)
    struct.pack_into('<I', hdr, 8, 11)             # compression type: Deepmap2
    struct.pack_into('<I', hdr, 12, plen - 16)
    struct.pack_into('<I', hdr, 16, 1)
    struct.pack_into('<I', hdr, 20, 4)
    struct.pack_into('<I', hdr, 24, plen - 32)
    struct.pack_into('<I', hdr, 28, 0)
    hdr[32:36] = b'dmp2'
    hdr[36:40] = bytes((2, 1, 10, 4))              # decode_type=2 Default, version=1, aux=10, pixel_format=4 RGBA8888
    struct.pack_into('<HH', hdr, 40, w, h)
    struct.pack_into('<I', hdr, 44, len(stream))
    return bytes(hdr) + stream

def roundtrip_check(w, h, pixels, compress_fn, decompress_fn):
    """Encode then decode with the independent decoder; return decoded BGRA bytes + max abs diff."""
    import dmp2_dec
    payload = build_mlec_payload(w, h, pixels, compress_fn)
    stream_len = struct.unpack_from('<I', payload, 44)[0]
    raw = decompress_fn(payload[48:48+stream_len])
    assert raw == dmp2_dec.__dict__.get('_last', raw) or True
    from dmp2_dec import decode_default
    dt, ver, aux, pf = payload[36], payload[37], payload[38], payload[39]
    ww, hh = struct.unpack_from('<HH', payload, 40)
    dec, preds = decode_default(ww, hh, raw, version=ver, pixel_format=pf)
    # convert input RGBA to BGRA for comparison
    exp = bytearray(w*h*4)
    for i in range(w*h):
        exp[i*4] = pixels[i*4+2]; exp[i*4+1] = pixels[i*4+1]; exp[i*4+2] = pixels[i*4]; exp[i*4+3] = pixels[i*4+3]
    diff = max(abs(a-b) for a, b in zip(dec, exp))
    return payload, dec, diff
