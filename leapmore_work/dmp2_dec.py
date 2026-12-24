# -*- coding: utf-8 -*-
"""Deepmap2 (dmp2) decoder - Python port of skytoup/car-parser deepmap2 decode_default path."""
import struct

def trunc_div2(v):  # toward zero
    return int(v / 2)

def wrap_i16(v):
    v &= 0xFFFF
    return v - 0x10000 if v >= 0x8000 else v

def ycocg_to_rgb(y, co, cg, scale):
    co_s = co << scale
    cg_s = cg << scale
    co_h = trunc_div2(co_s)
    cg_h = trunc_div2(cg_s)
    temp = y - cg_h
    r = max(0, min(255, temp + co_s - co_h))
    g = max(0, min(255, temp + cg_s))
    b = max(0, min(255, temp - co_h))
    return r, g, b

def apply_predictor(pred, row, prev, stride=3):
    n = len(row)
    if pred == 0:
        return list(row)
    out = [0]*n
    if pred == 2:  # left
        for i in range(min(stride, n)):
            out[i] = row[i]
        for i in range(stride, n):
            out[i] = wrap_i16(row[i] + out[i - stride])
        return out
    if pred == 3:  # up
        for i in range(n):
            up = prev[i] if prev is not None else 0
            out[i] = wrap_i16(row[i] + up)
        return out
    if pred == 4:  # mean
        for i in range(min(stride, n)):
            up = prev[i] if prev is not None else 0
            out[i] = wrap_i16(row[i] + up)
        for i in range(stride, n):
            left = out[i - stride]
            up = prev[i] if prev is not None else 0
            p = trunc_div2(left + up + 1)
            out[i] = wrap_i16(row[i] + p)
        return out
    if pred == 1:  # paeth (group granularity)
        for i in range(min(stride, n)):
            up = prev[i] if prev is not None else 0
            out[i] = wrap_i16(row[i] + up)
        i = stride
        while i < n:
            gs = min(stride, n - i)
            left0 = out[i - stride]
            up0 = prev[i] if prev is not None else 0
            ul0 = prev[i - stride] if prev is not None else 0
            dl = abs(up0 - ul0); du = abs(left0 - ul0)
            use_left = dl <= du
            for off in range(gs):
                left = out[i + off - stride]
                up = prev[i + off] if prev is not None else 0
                base = left if use_left else up
                out[i + off] = wrap_i16(row[i + off] + base)
            i += stride
        return out
    return list(row)

def decode_default(w, h, decompressed, version=1, pixel_format=4, save_rgba_order=False):
    """Returns bytearray in BGRA order (like car-parser's 'rgba' vec)."""
    has_alpha = pixel_format in (2, 4)
    color = pixel_format in (3, 4)
    components = 3 if color else 1
    pixel_count = w * h
    alpha_size = pixel_count if has_alpha else 0
    split = pixel_count * components
    pred_off = alpha_size
    high_off = pred_off + h
    low_off = high_off + split
    assert len(decompressed) >= low_off + split, (len(decompressed), low_off + split)
    alpha = decompressed[:alpha_size] if has_alpha else None
    preds = decompressed[pred_off:pred_off+h]
    high = decompressed[high_off:high_off+split]
    low = decompressed[low_off:low_off+split]
    scale = 1 if version != 0 else 0
    out = bytearray(w*h*4)
    prev = None
    rw = w * components
    for row in range(h):
        hr = high[row*rw:(row+1)*rw]
        lr = low[row*rw:(row+1)*rw]
        vals = []
        for lo, hi in zip(lr, hr):
            combined = lo | (hi << 8)
            mag = combined >> 1
            vals.append(-mag if (combined & 1) else mag)
        if not color:
            vals = [x for v in vals for x in (v, 0, 0)]
        pr = apply_predictor(preds[row], vals, prev, 3)
        prev = pr
        base = row * w * 4
        for px in range(w):
            y, co, cg = pr[px*3], pr[px*3+1], pr[px*3+2]
            r, g, b = ycocg_to_rgb(y, co, cg, scale)
            a = alpha[row*w+px] if alpha is not None else 255
            if save_rgba_order:
                out[base+px*4:base+px*4+4] = bytes((r, g, b, a))
            else:
                out[base+px*4:base+px*4+4] = bytes((b, g, r, a))
    return bytes(out), preds
