/* Small dependency-free encoder for looping animated GIFs. */
(function () {
  'use strict';

  // Median cut over a Map of 0xRRGGBB -> pixel count.
  function buildPalette(histogram, max) {
    const colors = [...histogram].map(([c, n]) => ({ r: c >> 16, g: (c >> 8) & 255, b: c & 255, n }));
    if (colors.length <= max) return colors.map((c) => [c.r, c.g, c.b]);
    const measure = (list) => {
      let channel = 'r', range = -1, n = 0;
      for (const k of ['r', 'g', 'b']) {
        let lo = 255, hi = 0;
        for (const c of list) { if (c[k] < lo) lo = c[k]; if (c[k] > hi) hi = c[k]; }
        if (hi - lo > range) { range = hi - lo; channel = k; }
      }
      for (const c of list) n += c.n;
      return { list, channel, n, score: list.length > 1 ? range * Math.sqrt(n) : -1 };
    };
    const boxes = [measure(colors)];
    while (boxes.length < max) {
      let best = 0;
      for (let i = 1; i < boxes.length; i++) if (boxes[i].score > boxes[best].score) best = i;
      const box = boxes[best];
      if (box.score <= 0) break;
      box.list.sort((a, b) => a[box.channel] - b[box.channel]);
      let sum = 0, cut = 1;
      for (let i = 0; i < box.list.length - 1; i++) {
        sum += box.list[i].n;
        cut = i + 1;
        if (sum >= box.n / 2) break;
      }
      boxes.splice(best, 1, measure(box.list.slice(0, cut)), measure(box.list.slice(cut)));
    }
    return boxes.map(({ list, n }) => ['r', 'g', 'b'].map((k) => Math.round(list.reduce((s, c) => s + c[k] * c.n, 0) / n)));
  }

  function lzw(pixels, out) {
    const CLEAR = 256, END = 257;
    let size = 9, next = 258, buffer = 0, bits = 0;
    const table = new Map(), block = [];
    const flush = () => { out.push(block.length, ...block); block.length = 0; };
    const emit = (code) => {
      buffer |= code << bits;
      bits += size;
      while (bits >= 8) {
        block.push(buffer & 255);
        buffer >>>= 8;
        bits -= 8;
        if (block.length === 255) flush();
      }
    };
    out.push(8);
    emit(CLEAR);
    let prefix = pixels[0];
    for (let i = 1; i < pixels.length; i++) {
      const k = pixels[i], key = (prefix << 8) | k;
      const found = table.get(key);
      if (found !== undefined) { prefix = found; continue; }
      emit(prefix);
      if (next < 4096) {
        table.set(key, next++);
        if (next > (1 << size) && size < 12) size++;
      } else {
        emit(CLEAR);
        table.clear();
        size = 9;
        next = 258;
      }
      prefix = k;
    }
    emit(prefix);
    if (next === (1 << size) && size < 12) size++;
    emit(END);
    if (bits > 0) block.push(buffer & 255);
    if (block.length) flush();
    out.push(0);
  }

  // histogram: colours sampled from across the animation
  window.GifEncoder = function (width, height, histogram) {
    const palette = buildPalette(histogram, 256);
    const cache = new Map();
    const nearest = (c) => {
      let index = cache.get(c);
      if (index !== undefined) return index;
      const r = c >> 16, g = (c >> 8) & 255, b = c & 255;
      let best = Infinity;
      for (let i = 0; i < palette.length; i++) {
        const p = palette[i];
        const d = (p[0] - r) ** 2 + (p[1] - g) ** 2 + (p[2] - b) ** 2;
        if (d < best) { best = d; index = i; }
      }
      cache.set(c, index);
      return index;
    };

    const word = (v) => [v & 255, v >> 8];
    const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
    const head = [...ascii('GIF89a'), ...word(width), ...word(height), 0xf7, 0, 0];
    for (let i = 0; i < 256; i++) head.push(...(palette[i] || [0, 0, 0]));
    head.push(0x21, 0xff, 11, ...ascii('NETSCAPE2.0'), 3, 1, 0, 0, 0); // loop forever
    const parts = [new Uint8Array(head)];
    let previous = null;

    return {
      // rgba: full-frame pixel data; delay in hundredths of a second
      addFrame(rgba, delay) {
        const frame = new Uint8Array(width * height);
        for (let i = 0, j = 0; i < frame.length; i++, j += 4) {
          frame[i] = nearest((rgba[j] << 16) | (rgba[j + 1] << 8) | rgba[j + 2]);
        }
        // Only store the rectangle that changed since the last frame.
        let x0 = 0, y0 = 0, x1 = width - 1, y1 = height - 1;
        if (previous) {
          x0 = width; y0 = height; x1 = -1; y1 = -1;
          for (let y = 0, i = 0; y < height; y++) {
            for (let x = 0; x < width; x++, i++) {
              if (frame[i] === previous[i]) continue;
              if (x < x0) x0 = x;
              if (x > x1) x1 = x;
              if (y < y0) y0 = y;
              y1 = y;
            }
          }
          if (x1 < 0) { x0 = y0 = x1 = y1 = 0; }
        }
        previous = frame;
        const w = x1 - x0 + 1, h = y1 - y0 + 1;
        const pixels = new Uint8Array(w * h);
        for (let y = 0; y < h; y++) pixels.set(frame.subarray((y0 + y) * width + x0, (y0 + y) * width + x0 + w), y * w);
        const out = [0x21, 0xf9, 4, 0x04, ...word(delay), 0, 0, 0x2c, ...word(x0), ...word(y0), ...word(w), ...word(h), 0];
        lzw(pixels, out);
        parts.push(new Uint8Array(out));
      },
      finish() {
        return new Blob([...parts, new Uint8Array([0x3b])], { type: 'image/gif' });
      },
    };
  };
})();
