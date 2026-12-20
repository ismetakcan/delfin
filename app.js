(() => {
  "use strict";

  const canvas = document.getElementById("portraitCanvas");
  const ctx = canvas.getContext("2d", { alpha: false });
  const wordStatsEl = document.getElementById("wordStats");
  const zoomReadoutEl = document.getElementById("zoomReadout");
  const hudHintEl = document.getElementById("hudHint");

  const langs = window.LOVE_LANGUAGES || [
    { lang: "TURKISH", text: "Seni seviyorum", color: "#ff7aa2" },
    { lang: "ENGLISH", text: "I love you", color: "#ffe082" },
  ];

  // Offscreen high-resolution (2x) per-pixel masked layers for razor-sharp 1.0x clarity
  const HI_SCALE = 2; // 2000 x 2738 internal texture
  const maskCanvas = document.createElement("canvas");
  const maskCtx = maskCanvas.getContext("2d");

  const bwCanvas = document.createElement("canvas");
  const bwCtx = bwCanvas.getContext("2d");

  const colorCanvas = document.createElement("canvas");
  const colorCtx = colorCanvas.getContext("2d");

  const glowCanvas = document.createElement("canvas");
  const glowCtx = glowCanvas.getContext("2d");

  // Compact reusable spotlight buffer (only around cursor -> massive speedup!)
  const spotCanvas = document.createElement("canvas");
  const spotCtx = spotCanvas.getContext("2d");
  let lastSpotPx = 0;

  // Pixel sampler strictly for word metadata (live vector mode when zoomed!)
  const sampleCanvas = document.createElement("canvas");
  const sampleCtx = sampleCanvas.getContext("2d", { willReadFrequently: true });

  // Logical world coordinate space (matches 16:9 widescreen portrait)
  let worldW = 1600;
  let worldH = 900;
  let viewW = 0;
  let viewH = 0;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);

  // Exact shared typography grid (used BOTH to bake 2x mask AND to render live vectors on zoom!)
  const FONT_PX = 6.4;
  const ROW_H = 7.0;
  const WORD_GAP = 2.0;

  let words = [];
  let rowIndex = [];
  let ready = false;

  // Interactive cursor & smooth camera zoom state
  const state = {
    mx: 0,
    my: 0,
    targetMx: 0,
    targetMy: 0,
    active: false,
    down: false,
    hoverGlow: 0,

    zoom: 1.0,
    targetZoom: 1.0,
    camNx: 0.5,
    camNy: 0.5,
    targetCamNx: 0.5,
    targetCamNy: 0.5,

    hasInteracted: false,
  };

  const img = new Image();
  img.crossOrigin = "anonymous";

  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const lerp = (a, b, t) => a + (b - a) * t;

  // True edge-to-edge fullscreen canvas; portrait stays centered proportionally inside it
  let portraitDrawX = 0;
  let portraitDrawY = 0;
  let portraitDrawW = 0;
  let portraitDrawH = 0;

  function fitCanvasToViewport() {
    if (!img.naturalWidth) return;
    viewW = window.innerWidth;
    viewH = window.innerHeight;
    const aspect = img.naturalWidth / img.naturalHeight;

    // Fill the entire widescreen viewport seamlessly (cover) centered on her portrait
    if (viewW / viewH > aspect) {
      portraitDrawW = viewW;
      portraitDrawH = Math.round(viewW / aspect);
    } else {
      portraitDrawH = viewH;
      portraitDrawW = Math.round(viewH * aspect);
    }
    portraitDrawX = (viewW - portraitDrawW) * 0.5;
    portraitDrawY = (viewH - portraitDrawH) * 0.5;

    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(viewW * dpr);
    canvas.height = Math.round(viewH * dpr);
    canvas.style.width = `${viewW}px`;
    canvas.style.height = `${viewH}px`;

    spotCanvas.width = 1;
    spotCanvas.height = 1;
    lastSpotPx = 0;
  }

  function hexToRgb(hex) {
    const clean = hex.replace("#", "");
    const n = parseInt(clean, 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }

  function buildHybridPortrait() {
    const aspect = img.naturalWidth / img.naturalHeight;
    worldW = 1600;
    worldH = Math.round(worldW / aspect);

    const hiW = worldW * HI_SCALE;
    const hiH = worldH * HI_SCALE;

    maskCanvas.width = hiW;
    maskCanvas.height = hiH;
    bwCanvas.width = hiW;
    bwCanvas.height = hiH;
    colorCanvas.width = hiW;
    colorCanvas.height = hiH;
    glowCanvas.width = Math.round(worldW * 0.7);
    glowCanvas.height = Math.round(worldH * 0.7);

    // Sample cutout pixels for live vector coloring
    sampleCanvas.width = worldW;
    sampleCanvas.height = worldH;
    sampleCtx.clearRect(0, 0, worldW, worldH);
    sampleCtx.drawImage(img, 0, 0, worldW, worldH);
    const data = sampleCtx.getImageData(0, 0, worldW, worldH).data;

    // Seeded pseudo-random for exact reproducible composition
    let seed = 202607;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    // Draw EVERY word onto the 2x hi-res mask AND save exact logical coords for vector zoom
    maskCtx.clearRect(0, 0, hiW, hiH);
    maskCtx.font = `600 ${FONT_PX * HI_SCALE}px "Playfair Display", Georgia, serif`;
    maskCtx.textBaseline = "middle";
    maskCtx.textAlign = "left";
    maskCtx.fillStyle = "#ffffff";

    words = [];
    rowIndex = [];

    for (let y = ROW_H * 0.5; y < worldH; y += ROW_H) {
      let x = -rand() * 38;
      const row = [];
      const cy = clamp(Math.round(y), 0, worldH - 1);

      while (x < worldW + 8) {
        const entry = langs[Math.floor(rand() * langs.length)];
        const text = entry.text;
        const w = maskCtx.measureText(text).width / HI_SCALE;

        // Check cutout alpha across word span
        const sx1 = clamp(Math.round(x + w * 0.15), 0, worldW - 1);
        const sx2 = clamp(Math.round(x + w * 0.50), 0, worldW - 1);
        const sx3 = clamp(Math.round(x + w * 0.85), 0, worldW - 1);
        const i1 = (cy * worldW + sx1) * 4;
        const i2 = (cy * worldW + sx2) * 4;
        const i3 = (cy * worldW + sx3) * 4;
        const a = (data[i1 + 3] + data[i2 + 3] + data[i3 + 3]) / (3 * 255);

        if (a > 0.06) {
          // Stamp word on exact 2x mask
          maskCtx.fillText(text, x * HI_SCALE, y * HI_SCALE);

          const pr = (data[i1] + data[i2] + data[i3]) / 3;
          const pg = (data[i1 + 1] + data[i2 + 1] + data[i3 + 1]) / 3;
          const pb = (data[i1 + 2] + data[i2 + 2] + data[i3 + 2]) / 3;
          let lum = (0.299 * pr + 0.587 * pg + 0.114 * pb) / 255;
          lum = clamp(Math.pow(lum, 0.90) * 1.18, 0.08, 1.0) * a;

          const tint = hexToRgb(entry.color);
          const wd = {
            text,
            lang: entry.lang,
            x,
            y,
            cx: x + w * 0.5,
            w,
            grey: clamp(Math.round(lum * 255), 0, 255),
            lum,
            r: clamp(Math.round(lerp(pr, tint.r, 0.24) * 1.32), 0, 255),
            g: clamp(Math.round(lerp(pg, tint.g, 0.24) * 1.30), 0, 255),
            b: clamp(Math.round(lerp(pb, tint.b, 0.24) * 1.30), 0, 255),
            phase: rand() * Math.PI * 2,
          };
          words.push(wd);
          row.push(wd);
        }

        x += w + WORD_GAP;
      }
      rowIndex.push(row);
    }

    // 1. ULTRA-SHARP 2x PER-PIXEL B&W TYPOGRAPHIC PORTRAIT (full 16:9 edge-to-edge on pure black!)
    bwCtx.clearRect(0, 0, hiW, hiH);
    bwCtx.drawImage(maskCanvas, 0, 0);
    bwCtx.globalCompositeOperation = "source-in";
    bwCtx.save();
    bwCtx.filter = "grayscale(1) contrast(1.26) brightness(1.18)";
    bwCtx.drawImage(img, 0, 0, hiW, hiH);
    bwCtx.restore();
    bwCtx.globalCompositeOperation = "source-over";

    // 2. ULTRA-SHARP 2x PER-PIXEL VIVID COLOR TYPOGRAPHIC PORTRAIT
    colorCtx.clearRect(0, 0, hiW, hiH);
    colorCtx.drawImage(maskCanvas, 0, 0);
    colorCtx.globalCompositeOperation = "source-in";
    colorCtx.save();
    colorCtx.filter = "saturate(1.62) contrast(1.16) brightness(1.32)";
    colorCtx.drawImage(img, 0, 0, hiW, hiH);
    colorCtx.restore();
    colorCtx.globalCompositeOperation = "source-over";

    // 3. Soft neon glow bloom texture
    glowCtx.clearRect(0, 0, glowCanvas.width, glowCanvas.height);
    glowCtx.save();
    glowCtx.filter = "blur(6px)";
    glowCtx.drawImage(colorCanvas, 0, 0, glowCanvas.width, glowCanvas.height);
    glowCtx.restore();

    wordStatsEl.textContent = `${words.length.toLocaleString("en-US")} words · ${langs.length} langs`;

    state.mx = viewW * 0.5;
    state.my = viewH * 0.44;
    state.targetMx = state.mx;
    state.targetMy = state.my;

    ready = true;
    needsRedraw = true;
  }

  function screenToWorld(sx, sy) {
    const camX = viewW * state.camNx;
    const camY = viewH * state.camNy;
    // Invert camera transform to viewport CSS coords
    const vx = camX + (sx - viewW * 0.5) / state.zoom;
    const vy = camY + (sy - viewH * 0.5) / state.zoom;
    // Map viewport CSS coords into portrait world coords
    const wx = ((vx - portraitDrawX) / portraitDrawW) * worldW;
    const wy = ((vy - portraitDrawY) / portraitDrawH) * worldH;
    return { wx, wy };
  }

  function findWordAtWorld(wx, wy) {
    if (!rowIndex.length) return null;
    const rIdx = clamp(Math.floor(wy / ROW_H), 0, rowIndex.length - 1);
    const row = rowIndex[rIdx];
    let best = null;
    let bestDist = Infinity;
    for (let i = 0; i < row.length; i++) {
      const wd = row[i];
      if (wx >= wd.x - 4 && wx <= wd.x + wd.w + 4) return wd;
      const d = Math.abs(wd.cx - wx);
      if (d < bestDist) {
        bestDist = d;
        best = wd;
      }
    }
    return best;
  }

  let lastHoverFloatTime = 0;
  let needsRedraw = true;

  function render(now) {
    requestAnimationFrame(render);
    if (!ready) return;

    // Liquid-smooth cursor & aura interpolation
    const prevMx = state.mx;
    const prevMy = state.my;
    const prevGlow = state.hoverGlow;
    const prevZoom = state.zoom;
    const prevCamX = state.camNx;
    const prevCamY = state.camNy;

    state.mx = lerp(state.mx, state.targetMx, 0.22);
    state.my = lerp(state.my, state.targetMy, 0.22);
    state.hoverGlow = lerp(state.hoverGlow, state.active ? 1 : 0, state.active ? 0.18 : 0.08);

    // Smooth camera zoom (hold click -> >=3.2x, wheel -> 1.0x..10.0x)
    const desiredZoom = state.down ? Math.max(state.targetZoom, 3.2) : state.targetZoom;
    state.zoom = lerp(state.zoom, desiredZoom, 0.12);

    if (state.zoom > 1.02 && state.active) {
      const panStrength = clamp((state.zoom - 1.0) / 1.4, 0, 1);
      const tx = lerp(0.5, state.targetMx / viewW, 0.96);
      const ty = lerp(0.5, state.targetMy / viewH, 0.96);
      state.targetCamNx = lerp(state.targetCamNx, tx, 0.14 * panStrength);
      state.targetCamNy = lerp(state.targetCamNy, ty, 0.14 * panStrength);
    } else {
      state.targetCamNx = lerp(state.targetCamNx, 0.5, 0.12);
      state.targetCamNy = lerp(state.targetCamNy, 0.5, 0.12);
    }

    const halfSpan = 0.5 / state.zoom;
    const minC = Math.min(0.5, halfSpan);
    const maxC = Math.max(0.5, 1 - halfSpan);
    state.camNx = clamp(lerp(state.camNx, state.targetCamNx, 0.14), minC, maxC);
    state.camNy = clamp(lerp(state.camNy, state.targetCamNy, 0.14), minC, maxC);

    // Skip redundant frames when completely idle
    const moved =
      Math.abs(state.mx - prevMx) > 0.05 ||
      Math.abs(state.my - prevMy) > 0.05 ||
      Math.abs(state.hoverGlow - prevGlow) > 0.002 ||
      Math.abs(state.zoom - prevZoom) > 0.001 ||
      Math.abs(state.camNx - prevCamX) > 0.0002 ||
      Math.abs(state.camNy - prevCamY) > 0.0002;
    const isAnimatingFloat = state.hoverGlow > 0.02 && state.zoom > 1.35;

    if (!needsRedraw && !moved && !isAnimatingFloat) return;
    needsRedraw = false;

    const zoomText = `${state.zoom.toFixed(1)}×`;
    if (zoomReadoutEl.textContent !== zoomText) {
      zoomReadoutEl.textContent = zoomText;
    }

    // Crossfade factor: 0 = crisp 2x per-pixel photo-masked portrait, 1 = 100% live vector typography!
    const vectorMix = clamp((state.zoom - 1.35) / 1.15, 0, 1);
    const hiResAlpha = 1 - vectorMix * 0.96;

    const applyCamera = (targetCtx) => {
      targetCtx.translate(viewW * 0.5, viewH * 0.5);
      targetCtx.scale(state.zoom, state.zoom);
      targetCtx.translate(-state.camNx * viewW, -state.camNy * viewH);
    };

    const scaleX = (portraitDrawW / worldW) * state.zoom;
    const scaleY = (portraitDrawH / worldH) * state.zoom;
    const scale = Math.min(scaleX, scaleY);
    const camScreenX = state.camNx * viewW;
    const camScreenY = state.camNy * viewH;
    const cursorWorld = screenToWorld(state.mx, state.my);
    const spotRadiusScreen = Math.min(viewW, viewH) * 0.25;
    const spotRadiusWorld = spotRadiusScreen / scale;
    const spotRadSq = spotRadiusWorld * spotRadiusWorld;

    // Pure velvet black fullscreen background (no boxed borders!)
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, viewW, viewH);

    // Subtle soft ambient aura behind hovered glowing words (unclipped edge-to-edge!)
    if (state.hoverGlow > 0.02) {
      const aura = ctx.createRadialGradient(
        state.mx,
        state.my,
        8,
        state.mx,
        state.my,
        spotRadiusScreen * 1.25
      );
      aura.addColorStop(0, `rgba(255, 170, 200, ${0.14 * state.hoverGlow})`);
      aura.addColorStop(0.55, `rgba(255, 205, 145, ${0.05 * state.hoverGlow})`);
      aura.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(state.mx, state.my, spotRadiusScreen * 1.25, 0, Math.PI * 2);
      ctx.fill();
    }

    // === LAYER A: 2x Hi-Res Per-Pixel Masked Portrait (centered seamlessly in fullscreen!) ===
    if (hiResAlpha > 0.02) {
      ctx.save();
      ctx.globalAlpha = hiResAlpha;
      applyCamera(ctx);
      ctx.drawImage(bwCanvas, portraitDrawX, portraitDrawY, portraitDrawW, portraitDrawH);
      ctx.restore();

      // FAST COMPACT LOCAL SPOTLIGHT (renders ONLY the small square around cursor!)
      if (state.hoverGlow > 0.015) {
        const boxSize = Math.ceil(spotRadiusScreen * 2);
        const boxPx = Math.max(2, Math.ceil(boxSize * dpr));
        if (lastSpotPx !== boxPx) {
          spotCanvas.width = boxPx;
          spotCanvas.height = boxPx;
          lastSpotPx = boxPx;
        }

        const ox = state.mx - spotRadiusScreen;
        const oy = state.my - spotRadiusScreen;

        spotCtx.save();
        spotCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        spotCtx.clearRect(0, 0, boxSize, boxSize);

        spotCtx.save();
        spotCtx.translate(-ox, -oy);
        applyCamera(spotCtx);
        spotCtx.globalAlpha = 0.65;
        spotCtx.drawImage(glowCanvas, portraitDrawX, portraitDrawY, portraitDrawW, portraitDrawH);
        spotCtx.globalAlpha = 1.0;
        spotCtx.drawImage(colorCanvas, portraitDrawX, portraitDrawY, portraitDrawW, portraitDrawH);
        spotCtx.restore();

        spotCtx.globalCompositeOperation = "destination-in";
        const sm = spotCtx.createRadialGradient(
          spotRadiusScreen,
          spotRadiusScreen,
          spotRadiusScreen * 0.08,
          spotRadiusScreen,
          spotRadiusScreen,
          spotRadiusScreen
        );
        sm.addColorStop(0, `rgba(255,255,255,${state.hoverGlow})`);
        sm.addColorStop(0.5, `rgba(255,255,255,${0.72 * state.hoverGlow})`);
        sm.addColorStop(0.82, `rgba(255,255,255,${0.22 * state.hoverGlow})`);
        sm.addColorStop(1, "rgba(255,255,255,0)");
        spotCtx.fillStyle = sm;
        spotCtx.fillRect(0, 0, boxSize, boxSize);
        spotCtx.globalCompositeOperation = "source-over";
        spotCtx.restore();

        ctx.save();
        ctx.globalCompositeOperation = "screen";
        ctx.globalAlpha = hiResAlpha;
        ctx.drawImage(spotCanvas, ox, oy, boxSize, boxSize);
        ctx.restore();
      }
    }

    // === LAYER B: LIVE TRUE VECTOR TYPOGRAPHY (NO shadowBlur -> locked 60fps, fullscreen!) ===
    if (vectorMix > 0.02) {
      const topLeftWorld = screenToWorld(-40, -30);
      const botRightWorld = screenToWorld(viewW + 40, viewH + 30);
      const minX = topLeftWorld.wx;
      const maxX = botRightWorld.wx;
      const minY = topLeftWorld.wy;
      const maxY = botRightWorld.wy;

      const rStart = clamp(Math.floor(minY / ROW_H), 0, rowIndex.length - 1);
      const rEnd = clamp(Math.ceil(maxY / ROW_H), 0, rowIndex.length - 1);
      const halfVW = viewW * 0.5;
      const halfVH = viewH * 0.5;
      const renderFontPx = FONT_PX * scale;

      ctx.save();
      ctx.font = `600 ${renderFontPx}px "Playfair Display", Georgia, serif`;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";

      const zoomReadBoost = clamp((state.zoom - 1.4) / 2.2, 0, 0.36);
      const tSinBase = now / 360;
      const invSpotDenom = 1 / (spotRadSq * 0.6);

      if (state.hoverGlow > 0.05) {
        const vecGlow = ctx.createRadialGradient(
          state.mx,
          state.my,
          4,
          state.mx,
          state.my,
          spotRadiusScreen * 0.95
        );
        vecGlow.addColorStop(0, `rgba(255, 190, 155, ${0.14 * state.hoverGlow * vectorMix})`);
        vecGlow.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = vecGlow;
        ctx.beginPath();
        ctx.arc(state.mx, state.my, spotRadiusScreen * 0.95, 0, Math.PI * 2);
        ctx.fill();
      }

      const wToScreenX = portraitDrawW / worldW;
      const wToScreenY = portraitDrawH / worldH;

      for (let r = rStart; r <= rEnd; r++) {
        const row = rowIndex[r];
        for (let i = 0; i < row.length; i++) {
          const wd = row[i];
          if (wd.x + wd.w < minX || wd.x > maxX) continue;

          let near = 0;
          if (state.hoverGlow > 0.01) {
            const dx = wd.cx - cursorWorld.wx;
            const dy = wd.y - cursorWorld.wy;
            const d2 = dx * dx + dy * dy;
            if (d2 < spotRadSq * 2.4) {
              near = Math.exp(-d2 * invSpotDenom) * state.hoverGlow;
            }
          }

          const alpha = clamp((0.20 + wd.lum * 0.85 + near * 0.28 + zoomReadBoost * 0.3) * vectorMix, 0, 1);
          if (alpha < 0.03) continue;

          const baseSX = portraitDrawX + wd.x * wToScreenX;
          const baseSY = portraitDrawY + wd.y * wToScreenY;
          const sx = (baseSX - camScreenX) * state.zoom + halfVW;
          const lift = near > 0.04 ? near * 3.8 * Math.sin(tSinBase + wd.phase) : 0;
          const sy = (baseSY - camScreenY) * state.zoom + halfVH - lift;

          const baseGrey = clamp(Math.round(wd.grey + zoomReadBoost * 80), 28, 255);
          const cr = near > 0.02 ? Math.round(lerp(baseGrey, wd.r, near)) : baseGrey;
          const cg = near > 0.02 ? Math.round(lerp(baseGrey, wd.g, near)) : baseGrey;
          const cb = near > 0.02 ? Math.round(lerp(baseGrey, wd.b, near)) : baseGrey;

          ctx.fillStyle = `rgba(${cr},${cg},${cb},${alpha})`;
          ctx.fillText(wd.text, sx, sy);
        }
      }

      ctx.restore();
    }

    // Minimal glass tooltip showing exact language & phrase under cursor
    if (state.hoverGlow > 0.08) {
      const hovered = findWordAtWorld(cursorWorld.wx, cursorWorld.wy);
      if (hovered) {
        const tip = `${hovered.lang} · ${hovered.text}`;
        ctx.save();
        ctx.globalAlpha = state.hoverGlow * 0.94;
        ctx.font = `500 11.5px "JetBrains Mono", monospace`;
        const tw = ctx.measureText(tip).width;
        const padX = 11;
        const bw = tw + padX * 2;
        const bh = 26;
        const bx = clamp(state.mx + 18, 12, viewW - bw - 12);
        const by = clamp(state.my - 36, 48, viewH - bh - 12);

        ctx.beginPath();
        ctx.roundRect(bx, by, bw, bh, 7);
        ctx.fillStyle = "rgba(10, 7, 14, 0.82)";
        ctx.fill();
        ctx.strokeStyle = "rgba(255, 210, 228, 0.30)";
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = "#fff2f7";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(tip, bx + padX, by + bh * 0.5 + 0.5);
        ctx.restore();
      }
    }

    ctx.restore();
    void lastHoverFloatTime;
  }

  function onPointerMove(e) {
    const rect = canvas.getBoundingClientRect();
    state.targetMx = clamp(e.clientX - rect.left, 0, viewW);
    state.targetMy = clamp(e.clientY - rect.top, 0, viewH);
    state.active = true;
    needsRedraw = true;
    if (!state.hasInteracted) {
      state.hasInteracted = true;
      hudHintEl.classList.add("hidden");
    }
  }

  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerdown", (e) => {
    state.down = true;
    onPointerMove(e);
  });
  window.addEventListener("pointerup", () => {
    state.down = false;
  });
  canvas.addEventListener("pointerleave", (e) => {
    if (e.pointerType === "mouse") {
      state.active = false;
      state.down = false;
    }
  });

  window.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2;
      state.targetZoom = clamp(state.targetZoom * factor, 1.0, 10.0);
      if (state.targetZoom <= 1.04) state.targetZoom = 1.0;
      needsRedraw = true;
      if (!state.hasInteracted) {
        state.hasInteracted = true;
        hudHintEl.classList.add("hidden");
      }
    },
    { passive: false }
  );

  canvas.addEventListener("dblclick", () => {
    state.targetZoom = 1.0;
    state.targetCamNx = 0.5;
    state.targetCamNy = 0.5;
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "r" || e.key === "R") {
      state.targetZoom = 1.0;
      state.targetCamNx = 0.5;
      state.targetCamNy = 0.5;
    }
  });

  window.addEventListener("resize", () => {
    fitCanvasToViewport();
    needsRedraw = true;
  });

  img.onload = () => {
    fitCanvasToViewport();
    buildHybridPortrait();
  };
  img.src = "portrait_16x9.png";

  requestAnimationFrame(render);
})();
