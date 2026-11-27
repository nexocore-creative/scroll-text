(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const FIELDS = ['axis', 'dir', 'speed', 'text', 'font', 'size', 'color', 'width', 'height', 'bg'];
  const PX_PER_SPEED = 40; // pixels per second for each speed step
  const MAX_FRAMES = 900;
  const preview = $('preview');
  let scene = null;
  let busy = false;
  let started = performance.now();

  /* ---------- drawing ---------- */

  // Everything needed to draw any moment of one loop.
  function buildScene() {
    const s = Object.fromEntries(FIELDS.map((id) => [id, $(id).value]));
    const width = Number(s.width), height = Number(s.height), size = Number(s.size);
    const font = `${size}px "${s.font}", sans-serif`;
    const lines = s.text.split('\n');
    const ctx = preview.getContext('2d');
    ctx.font = font;
    const textWidth = Math.ceil(Math.max(1, ...lines.map((l) => ctx.measureText(l).width)));
    const lineHeight = Math.round(size * 1.35);
    const blockW = textWidth + size; // padding so edges are never clipped
    const blockH = lines.length * lineHeight;
    const horizontal = s.axis === 'x';
    const view = horizontal ? width : height;
    const block = horizontal ? blockW : blockH;
    const distance = view + block; // text enters, crosses and fully leaves
    return {
      width, height, font, lines, lineHeight, blockW, blockH, horizontal, view, block, distance,
      color: s.color, bg: s.bg,
      forward: s.dir === 'forward',
      speed: Number(s.speed) * PX_PER_SPEED,
    };
  }

  // travelled: pixels moved since the loop began (0 .. distance)
  function draw(ctx, sc, travelled) {
    // Begin with the text centred so the first frame is never blank.
    const offset = (travelled + sc.distance / 2) % sc.distance;
    const position = Math.round(sc.forward ? sc.view - offset : offset - sc.block);
    const x = sc.horizontal ? position + sc.blockW / 2 : sc.width / 2;
    const y = sc.horizontal ? Math.round((sc.height - sc.blockH) / 2) : position;
    ctx.fillStyle = sc.bg;
    ctx.fillRect(0, 0, sc.width, sc.height);
    ctx.font = sc.font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = sc.color;
    sc.lines.forEach((line, i) => ctx.fillText(line, x, y + sc.lineHeight * (i + 0.5)));
  }

  function refresh() {
    for (const id of ['size', 'width', 'height']) $(`${id}Out`).textContent = `${$(id).value}px`;
    $('speedOut').textContent = $('speed').value;
    scene = buildScene();
    if (preview.width !== scene.width) preview.width = scene.width;
    if (preview.height !== scene.height) preview.height = scene.height;
    $('status').textContent = '';
    started = performance.now();
    draw(preview.getContext('2d'), scene, 0);
  }

  function animate(now) {
    const travelled = (Math.max(0, now - started) / 1000) * scene.speed;
    draw(preview.getContext('2d'), scene, travelled % scene.distance);
    requestAnimationFrame(animate);
  }

  /* ---------- downloads ---------- */

  function save(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  function setBusy(value) {
    busy = value;
    document.querySelectorAll('#form input, #form select, #form textarea, #form button').forEach((el) => { el.disabled = value; });
    if (!value) $('video').disabled = !videoType();
  }

  // Lets the page repaint between frames without background-tab timer delays.
  const pause = () => new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => { channel.port1.close(); resolve(); };
    channel.port2.postMessage(0);
  });

  async function makeGif() {
    const sc = scene;
    // Pick a frame delay (in 1/100 s) that keeps long loops within the frame limit.
    const seconds = sc.distance / sc.speed;
    const delay = Math.max(4, Math.ceil((seconds * 100) / MAX_FRAMES));
    const count = Math.max(2, Math.round((seconds * 100) / delay));
    const step = sc.distance / count;
    const canvas = document.createElement('canvas');
    canvas.width = sc.width;
    canvas.height = sc.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const frame = (travelled) => {
      draw(ctx, sc, travelled);
      return ctx.getImageData(0, 0, sc.width, sc.height).data;
    };

    // Sample enough evenly spaced moments to see every part of the message.
    const samples = Math.min(count, Math.ceil(sc.distance / sc.view) * 2 + 4);
    const histogram = new Map();
    for (let i = 0; i < samples; i++) {
      const data = frame((i * sc.distance) / samples);
      for (let j = 0; j < data.length; j += 4) {
        const c = (data[j] << 16) | (data[j + 1] << 8) | data[j + 2];
        histogram.set(c, (histogram.get(c) || 0) + 1);
      }
      await pause();
    }

    const gif = window.GifEncoder(sc.width, sc.height, histogram);
    for (let i = 0; i < count; i++) {
      gif.addFrame(frame(i * step), delay);
      if (i % 5 === 0) {
        $('status').textContent = `Making GIF… ${Math.round((i / count) * 100)}%`;
        await pause();
      }
    }
    return gif.finish();
  }

  function videoType() {
    if (!window.MediaRecorder || !preview.captureStream) return '';
    return ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
  }

  // Records whole loops in real time, at least three seconds long.
  function makeVideo() {
    const sc = scene;
    const loop = (sc.distance / sc.speed) * 1000;
    const duration = Math.ceil(3000 / loop) * loop;
    const canvas = document.createElement('canvas');
    canvas.width = sc.width;
    canvas.height = sc.height;
    const ctx = canvas.getContext('2d');
    draw(ctx, sc, 0);
    const stream = canvas.captureStream(30);
    const recorder = new MediaRecorder(stream, { mimeType: videoType(), videoBitsPerSecond: 6000000 });
    const chunks = [];
    return new Promise((resolve, reject) => {
      let hidden = document.hidden;
      const watch = () => { if (document.hidden) hidden = true; };
      const done = () => {
        document.removeEventListener('visibilitychange', watch);
        stream.getTracks().forEach((t) => t.stop());
      };
      document.addEventListener('visibilitychange', watch);
      recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      recorder.onerror = () => { done(); reject(new Error('The video could not be recorded.')); };
      recorder.onstop = () => {
        done();
        if (hidden) reject(new Error('Recording was interrupted. Keep this tab visible and try again.'));
        else if (chunks.reduce((n, c) => n + c.size, 0) < 1000) reject(new Error('The video came out empty. Keep this tab visible and try again.'));
        else resolve(new Blob(chunks, { type: 'video/webm' }));
      };
      recorder.start();
      const begin = performance.now();
      const tick = (now) => {
        if (recorder.state !== 'recording') return;
        const elapsed = Math.max(0, now - begin);
        if (elapsed >= duration || hidden) { recorder.stop(); return; }
        draw(ctx, sc, ((elapsed / 1000) * sc.speed) % sc.distance);
        $('status').textContent = `Recording video… ${Math.round((elapsed / duration) * 100)}% of ${Math.ceil(duration / 1000)} s`;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      if (hidden) recorder.stop();
    });
  }

  async function download(make, name) {
    if (busy) return;
    if (!$('text').value.trim()) { $('status').textContent = 'Type a message first.'; return; }
    setBusy(true);
    let message = `Saved ${name}.`;
    try {
      save(await make(), name);
    } catch (err) {
      message = err.message || 'Something went wrong. Try a smaller size.';
    }
    setBusy(false);
    $('status').textContent = message;
  }

  $('gif').onclick = () => download(makeGif, 'scrolling-text.gif');
  $('video').onclick = () => download(makeVideo, 'scrolling-text.webm');
  /* ---------- custom fonts ---------- */

  let uploads = 0;

  // Loads font files from the device and adds them to the font list for this visit.
  async function addFonts(files) {
    const added = [], failed = [];
    for (const file of files) {
      const family = `custom-font-${++uploads}`;
      try {
        const face = new FontFace(family, await file.arrayBuffer());
        await face.load();
        document.fonts.add(face);
        $('font').add(new Option(file.name.replace(/\.[^.]+$/, ''), family));
        added.push(family);
      } catch (e) {
        failed.push(file.name);
      }
    }
    if (busy) return;
    if (added.length) $('font').value = added[added.length - 1];
    refresh();
    if (failed.length) $('status').textContent = `Could not read ${failed.join(', ')}. Use a TTF, OTF, WOFF or WOFF2 font.`;
    else if (added.length) $('status').textContent = added.length > 1 ? `${added.length} fonts added.` : 'Font added.';
  }

  $('fontFile').addEventListener('change', (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    addFonts(files);
  });

  $('form').addEventListener('input', (e) => { if (e.target.id !== 'fontFile') refresh(); });
  $('form').addEventListener('submit', (e) => e.preventDefault());

  refresh();
  $('video').disabled = !videoType();
  requestAnimationFrame(animate);
})();
