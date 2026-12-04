/* ============================================================================
   ZUNIA — Best Sellers 3D curved gallery (scene.js)
   ----------------------------------------------------------------------------
   DRAFT ONLY. Standalone scene module for the Best Sellers section of
   landing.html. Do NOT edit landing.html or any other site file with this
   file — see INTEGRATION.md in this folder for the insertion steps.

   Adapted from the Zestwell 3D curved-gallery prompt (motion/geometry ideas
   only). No Zestwell assets, fonts, palette or artwork-sheet URL anywhere.

   How it loads:
   - ES module, single import: `three` from the page import map
     (three@0.160.0, jsdelivr). No other imports.
   - Reads its 4 bags from `window.ZB3D_BAGS` (defined by the integrator
     before this script). Falls back to the hardcoded defaults below.
   - NOTE: the 4 bags below are DUMMY best-seller picks until real order
     data exists (ZUNIA-02 / 01 / 04 / 10). Swap the array when real
     orders come. "Dummy" appears in code comments only, never in the UI.

   Fallback contract:
   - Sets `window.__ZB3D_READY = true` once the first frame renders.
   - If anything throws before that (no WebGL, CDN dead, init error),
     the class `zb3d-live` is never added, the static grid stays visible,
     and the classic fallback script (see INTEGRATION.md) adds
     `zb3d-fallback` to the section after 6 s.
   - A bag whose texture fails to load still renders its gold frame +
     label; the room (walls / floor / ceiling) always renders.

   Camera pose model (per spec):
   - pose (th, r, yaw, y, pitch); position (r·cos th, y, r·sin th).
   - forward = (sin(th + yaw), 0, −cos(th + yaw)); yaw 0 = down the
     passage, +π/2 = right (outer) wall, −π/2 = left (inner) wall.
   - Implemented with camera.rotation order 'YXZ':
     rotation.y = −th − yaw, rotation.x = pitch.
   - Walking forward = th DECREASES (drag left / wheel down / → key).
   ========================================================================== */

import * as THREE from 'three';

(function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Config                                                              */
  /* ------------------------------------------------------------------ */

  var R_OUT = 18;          // outer wall radius (m)
  var R_IN = 12.2;         // inner wall radius (m)
  var WALL_H = 6.2;        // wall height (m)
  var BAG_W = 1.36;        // bag plane width (m)
  var BAG_Y = 1.95;        // bag centre height (m)
  var D = 0.14;            // walk offset: step-back th = focus th + D
  // Outer-wall bags mount 60 mm INSIDE the nominal wall radius: the wall
  // is a prism, not a smooth cylinder — at 96 segments its flat faces sit
  // ~10 mm inside R_OUT, which swallowed the frame/halo/shadow mounted at
  // exactly R_OUT. 160 segments cuts the sagitta to ~3.5 mm; the 60 mm
  // mount inset + proud z-offsets below give ~45 mm of clearance.
  var OUTER_MOUNT_R = R_OUT - 0.06;
  // Opening pose: the camera starts just behind the inner-wall bag at
  // angle π/2 (ZUNIA-01), so a bag is in frame from the first paint.
  // D stays 0.14 — it is only the step-back offset from a focused bag.
  var START_TH = Math.PI / 2 + 0.35;
  var FOCUS_DIST = 4.26;   // camera distance from the wall when focused
  var FOCUS_DUR = 0.95;    // focus / step-back glide (s)
  var INTRO_DUR = 1.4;     // opening camera step-forward (s)
  var INTRO_FAILSAFE_MS = 4000; // opening waits for assets at most this long
  var DRAG_THRESHOLD_PX = 6;
  var DRAG_RATE = 0.0022;  // rad/px, desktop
  var DRAG_RATE_SMALL = 0.0042; // rad/px, small screens
  var WHEEL_RATE = 0.0016; // rad per wheel delta unit
  var SMOOTH_TAU = 0.36;   // walk smoothing time constant (s)
  var GOLD = 0xB08D57;
  var IVORY = 0xF9F2E9;
  var IVORY_TOP = '#F9F2E9';
  var IVORY_BOTTOM = '#F8EDD9';
  var CEILING = 0xFAF1E0;
  var TEXTURE_DIR = 'cutouts-web/'; // relative to the PAGE (landing.html)

  /* DUMMY best-seller picks — see header note. Order = wall order:
     outer, inner, outer, inner, at angles 0, π/2, π, 3π/2. */
  var DEFAULT_BAGS = [
    { file: 'pr8.png', ratio: 492 / 640, code: 'ZUNIA-02', name: 'Blush Pink Handbag',    category: 'handbags' },
    { file: 'pr1.png', ratio: 447 / 640, code: 'ZUNIA-01', name: 'Mirror Work Tote',     category: 'totes' },
    { file: 'pr9.png', ratio: 527 / 640, code: 'ZUNIA-04', name: 'White Leather Handbag', category: 'handbags' },
    { file: 'pr7.png', ratio: 470 / 640, code: 'ZUNIA-10', name: 'Black Floral Tote',    category: 'totes' }
  ];

  /* ------------------------------------------------------------------ */
  /* Small helpers                                                       */
  /* ------------------------------------------------------------------ */

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function easeOutQuart(t) { return 1 - Math.pow(1 - t, 4); }
  function easeOutQuad(t) { return 1 - (1 - t) * (1 - t); }
  function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
  function easeOutExpo(t) { return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t); }
  function nearestAngleCopy(angle, ref) {
    var twoPi = Math.PI * 2;
    return angle + twoPi * Math.round((ref - angle) / twoPi);
  }

  function isSmallScreen() { return window.innerWidth <= 700; }
  function isPortrait() {
    var w = wrap.clientWidth || window.innerWidth;
    var h = wrap.clientHeight || window.innerHeight;
    return h > w;
  }
  function reducedMotion() {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  /* Walk pose depends on viewport shape (spec). */
  function walkPose() {
    if (isPortrait()) return { r: 15.4, yaw: -0.42, y: 1.90, pitch: -0.10 };
    return { r: 15.6, yaw: -0.30, y: 1.92, pitch: -0.12 };
  }
  function fov() { return isPortrait() ? 70 : 56; }

  /* ------------------------------------------------------------------ */
  /* DOM hooks (must match fragment.html)                                */
  /* ------------------------------------------------------------------ */

  var section = document.getElementById('best-sellers');
  var wrap = document.getElementById('zb3d-canvas-wrap');
  var gallery = document.getElementById('zb3d-gallery');
  var veil = document.getElementById('zb3d-veil');
  var hintEl = document.getElementById('zb3d-hint');
  var pillEl = document.getElementById('zb3d-pill');
  var prevBtn = document.getElementById('zb3d-prev');
  var nextBtn = document.getElementById('zb3d-next');
  var heading = section ? section.querySelector('h2') : null;
  var introLine = section ? section.querySelector('.zb-best-sub') : null;

  if (!section || !wrap || !gallery) return; // section markup absent: nothing to do

  var bags = (Array.isArray(window.ZB3D_BAGS) && window.ZB3D_BAGS.length)
    ? window.ZB3D_BAGS.slice(0, 4)
    : DEFAULT_BAGS.slice();
  // Normalise: ratio may be given as w/h number or as {w,h}; default to PNG width.
  bags = bags.map(function (b, i) {
    var ratio = (typeof b.ratio === 'number' && b.ratio > 0) ? b.ratio : (DEFAULT_BAGS[i] ? DEFAULT_BAGS[i].ratio : 0.75);
    return {
      file: b.file, ratio: ratio, code: b.code || ('ZUNIA-0' + (i + 1)),
      name: b.name || '', category: b.category === 'handbags' ? 'handbags' : 'totes',
      wall: (i % 2 === 0) ? 'outer' : 'inner',          // 2 outer + 2 inner
      angle: i * Math.PI / 2                            // evenly spaced
    };
  });

  /* ------------------------------------------------------------------ */
  /* State                                                               */
  /* ------------------------------------------------------------------ */

  var mode = 'walk';            // 'walk' | 'focused' | 'intro'
  var pose = { th: START_TH, r: 15.6, yaw: -0.30, y: 1.92, pitch: -0.12 };
  var targetTh = START_TH;      // walk target angle (smoothing chases this)
  var glide = null;             // active glide or null
  var focusedBag = -1;          // index into bags, -1 = none
  var hoveredBag = -1;
  var introDone = false;
  var firstFrameDone = false;
  var dragging = false;
  var dragMoved = 0;
  var downX = 0, downY = 0, lastX = 0;
  var pointerDownAt = 0;

  function focusPoseFor(bag) {
    return {
      th: bag.angle,
      r: bag.wall === 'outer' ? R_OUT - FOCUS_DIST : R_IN + FOCUS_DIST,
      yaw: bag.wall === 'outer' ? Math.PI / 2 : -Math.PI / 2,
      y: BAG_Y - 0.52,
      pitch: 0
    };
  }

  function applyPose(p) {
    camera.position.set(p.r * Math.cos(p.th), p.y, p.r * Math.sin(p.th));
    camera.rotation.order = 'YXZ';
    camera.rotation.set(p.pitch, -p.th - p.yaw, 0);
  }

  /* ------------------------------------------------------------------ */
  /* Three.js setup — wrapped so any failure leaves the static grid     */
  /* ------------------------------------------------------------------ */

  var renderer, scene, camera, clock;
  var bagGroups = [];   // { bag, group, plane, labelTex, labelCanvas, labelCtx, hitMeshes }
  var hitMeshes = [];   // raycast targets (bag plane + gold frame)
  var raycaster = new THREE.Raycaster();
  var pointerNDC = new THREE.Vector2();

  function makeWallGradientTexture() {
    var c = document.createElement('canvas');
    c.width = 64; c.height = 512;
    var ctx = c.getContext('2d');
    var g = ctx.createLinearGradient(0, 0, 0, 512);
    g.addColorStop(0, IVORY_TOP);
    g.addColorStop(1, IVORY_BOTTOM);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 512);
    var tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  function makeRadialTexture(inner, outer) {
    var c = document.createElement('canvas');
    c.width = 256; c.height = 256;
    var ctx = c.getContext('2d');
    var g = ctx.createRadialGradient(128, 128, 8, 128, 128, 128);
    g.addColorStop(0, inner);
    g.addColorStop(1, outer);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 256, 256);
    var tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  function makeFloorTexture() {
    // Beige radial sweep: lighter towards the centre of the ring.
    return makeRadialTexture('rgba(239,228,207,1)', 'rgba(226,210,180,1)');
  }

  /* Label: transparent canvas, Cormorant name + Inter code. Drawn once
     immediately (fallback fonts) and re-drawn after document.fonts.ready. */
  function drawLabel(entry) {
    var ctx = entry.labelCtx;
    var W = entry.labelCanvas.width, H = entry.labelCanvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    try { ctx.letterSpacing = '6px'; } catch (e) { /* older browsers: ignore */ }
    ctx.fillStyle = '#3E3A3C';
    /* Auto-fit: shrink the name until it fits the canvas (long names like
       "WHITE LEATHER HANDBAG" overflowed 768 px at 58 px + 6 px tracking).
       Measure with letterSpacing off, then add the tracking manually, so the
       fit is exact in every browser regardless of measureText behaviour. */
    var labelName = entry.bag.name.toUpperCase();
    var labelSize = 58;
    var labelMaxW = W - 48;
    ctx.font = '600 ' + labelSize + 'px "Cormorant Garamond", Georgia, serif';
    try { ctx.letterSpacing = '0px'; } catch (e) {}
    var labelW = ctx.measureText(labelName).width + (labelName.length - 1) * 6;
    while (labelSize > 28 && labelW > labelMaxW) {
      labelSize -= 2;
      ctx.font = '600 ' + labelSize + 'px "Cormorant Garamond", Georgia, serif';
      labelW = ctx.measureText(labelName).width + (labelName.length - 1) * 6;
    }
    try { ctx.letterSpacing = '6px'; } catch (e) {}
    ctx.fillText(labelName, W / 2, H * 0.34);
    try { ctx.letterSpacing = '10px'; } catch (e) {}
    ctx.fillStyle = '#716D71';
    ctx.font = '500 30px Inter, system-ui, sans-serif';
    ctx.fillText(entry.bag.code, W / 2, H * 0.74);
    try { ctx.letterSpacing = '0px'; } catch (e) {}
    entry.labelTex.needsUpdate = true;
  }

  function buildBag(entry) {
    var bag = entry.bag;
    var h = BAG_W / bag.ratio;
    var group = new THREE.Group();
    var radius = bag.wall === 'outer' ? OUTER_MOUNT_R : R_IN;
    group.position.set(radius * Math.cos(bag.angle), BAG_Y, radius * Math.sin(bag.angle));
    // Face the passage: outer-wall bags look at the centre, inner-wall
    // bags look away from the centre.
    if (bag.wall === 'outer') group.lookAt(0, BAG_Y, 0);
    else group.lookAt(2 * group.position.x, BAG_Y, 2 * group.position.z);

    // Soft halo behind the bag (Zestwell technique). z is proud of the
    // group origin (towards the passage) on BOTH walls — local +z always
    // faces the viewer — so the halo can never sit behind the wall face.
    var halo = new THREE.Mesh(
      new THREE.PlaneGeometry(BAG_W * 1.7, h * 1.45),
      new THREE.MeshBasicMaterial({
        map: makeRadialTexture('rgba(176,141,87,0.30)', 'rgba(176,141,87,0)'),
        transparent: true, depthWrite: false
      })
    );
    halo.position.z = 0.01;
    group.add(halo);

    // Thin gold frame ring: gold backing plane, bag plane sits in front.
    var frame = new THREE.Mesh(
      new THREE.PlaneGeometry(BAG_W + 0.07, h + 0.07),
      new THREE.MeshBasicMaterial({ color: GOLD })
    );
    frame.position.z = 0.018;
    frame.userData.bagIndex = entry.index;
    group.add(frame);

    // The bag itself (texture assigned when it loads; a failed texture
    // leaves the gold frame + label only — the room still renders).
    var plane = new THREE.Mesh(
      new THREE.PlaneGeometry(BAG_W, h),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0 })
    );
    plane.position.z = 0.03;
    plane.userData.bagIndex = entry.index;
    group.add(plane);
    entry.plane = plane;

    // Soft shadow on the wall under the bag.
    var shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(BAG_W * 1.25, 0.42),
      new THREE.MeshBasicMaterial({
        map: makeRadialTexture('rgba(62,47,47,0.26)', 'rgba(62,47,47,0)'),
        transparent: true, depthWrite: false
      })
    );
    shadow.position.set(0, -h / 2 - 0.14, 0.022);
    group.add(shadow);

    // Label below the bag.
    var labelCanvas = document.createElement('canvas');
    labelCanvas.width = 768; labelCanvas.height = 160;
    var labelTex = new THREE.CanvasTexture(labelCanvas);
    labelTex.colorSpace = THREE.SRGBColorSpace;
    labelTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    var labelH = 1.5 * (160 / 768);
    var label = new THREE.Mesh(
      new THREE.PlaneGeometry(1.5, labelH),
      new THREE.MeshBasicMaterial({ map: labelTex, transparent: true, depthWrite: false })
    );
    label.position.set(0, -h / 2 - 0.28 - labelH / 2 + 0.06, 0.04);
    label.userData.bagIndex = entry.index;
    group.add(label);

    entry.group = group;
    entry.labelCanvas = labelCanvas;
    entry.labelCtx = labelCanvas.getContext('2d');
    entry.labelTex = labelTex;
    entry.height = h;
    drawLabel(entry);

    scene.add(group);
    hitMeshes.push(plane, frame);
    return entry;
  }

  /* Textures: one TextureLoader per bag; settle (load or error) each. */
  function loadBagTextures() {
    var loader = new THREE.TextureLoader();
    var maxAniso = renderer.capabilities.getMaxAnisotropy();
    return bags.map(function (bag, i) {
      return new Promise(function (resolve) {
        loader.load(
          TEXTURE_DIR + bag.file,
          function (tex) {
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.anisotropy = maxAniso;
            var entry = bagGroups[i];
            if (entry && entry.plane) {
              entry.plane.material.map = tex;
              entry.plane.material.opacity = 1;
              entry.plane.material.needsUpdate = true;
            }
            resolve(true);
          },
          undefined,
          function () { resolve(false); /* frame + label only */ }
        );
      });
    });
  }

  var texturesSettled;
  var fontsReady;

  function initThree() {
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.domElement.className = 'zb3d-canvas';
    renderer.domElement.setAttribute('aria-hidden', 'true');
    wrap.appendChild(renderer.domElement);

    scene = new THREE.Scene();
    scene.background = new THREE.Color(IVORY);
    scene.fog = new THREE.Fog(IVORY, 10, 46);

    camera = new THREE.PerspectiveCamera(fov(), 1, 0.05, 100);

    var wallTex = makeWallGradientTexture();

    // Outer wall (seen from inside -> BackSide). 160 radial segments:
    // the 96-segment prism's flat faces sat ~10 mm inside R_OUT and
    // swallowed the outer-wall bags; at 160 the sagitta is ~3.5 mm.
    var outer = new THREE.Mesh(
      new THREE.CylinderGeometry(R_OUT, R_OUT, WALL_H, 160, 1, true),
      new THREE.MeshBasicMaterial({ map: wallTex, side: THREE.BackSide })
    );
    outer.position.y = WALL_H / 2;
    scene.add(outer);

    // Inner wall (seen from outside -> FrontSide). 160 segments as well,
    // so its faces also sit within ~2.4 mm of R_IN.
    var inner = new THREE.Mesh(
      new THREE.CylinderGeometry(R_IN, R_IN, WALL_H, 160, 1, true),
      new THREE.MeshBasicMaterial({ map: wallTex, side: THREE.FrontSide })
    );
    inner.position.y = WALL_H / 2;
    scene.add(inner);

    // Floor: beige radial sweep (ring between the two walls).
    var floor = new THREE.Mesh(
      new THREE.RingGeometry(R_IN, R_OUT, 96),
      new THREE.MeshBasicMaterial({ map: makeFloorTexture(), side: THREE.FrontSide })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0;
    scene.add(floor);

    // Ceiling.
    var ceil = new THREE.Mesh(
      new THREE.RingGeometry(R_IN, R_OUT, 96),
      new THREE.MeshBasicMaterial({ color: CEILING, side: THREE.FrontSide })
    );
    ceil.rotation.x = Math.PI / 2;
    ceil.position.y = WALL_H;
    scene.add(ceil);

    // Bags.
    bagGroups = bags.map(function (bag, i) {
      return buildBag({ bag: bag, index: i });
    });

    texturesSettled = Promise.allSettled(loadBagTextures());
    fontsReady = (document.fonts && document.fonts.ready)
      ? document.fonts.ready.then(function () {
          bagGroups.forEach(drawLabel);
        }).catch(function () {})
      : Promise.resolve();

    resize();
    clock = new THREE.Clock();
    applyPose(pose);
  }

  /* ------------------------------------------------------------------ */
  /* Sizing                                                              */
  /* ------------------------------------------------------------------ */

  function resize() {
    if (!renderer || !camera) return;
    var w = wrap.clientWidth || 1;
    var h = wrap.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.fov = fov();
    camera.updateProjectionMatrix();
    // Walk pose values follow the viewport shape; keep th untouched.
    if (mode === 'walk' && !glide) {
      var wp = walkPose();
      pose.r = wp.r; pose.yaw = wp.yaw; pose.y = wp.y; pose.pitch = wp.pitch;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Glides                                                              */
  /* ------------------------------------------------------------------ */

  function startGlide(to, modeAfter, dur) {
    var from = {
      th: pose.th, r: pose.r, yaw: pose.yaw, y: pose.y, pitch: pose.pitch
    };
    to = {
      th: nearestAngleCopy(to.th, from.th),
      r: to.r, yaw: to.yaw, y: to.y, pitch: to.pitch
    };
    glide = { t: 0, dur: dur || FOCUS_DUR, from: from, to: to, modeAfter: modeAfter };
  }

  function stepGlide(dt) {
    if (!glide) return;
    glide.t += dt / glide.dur;
    var t = clamp(glide.t, 0, 1);
    var th = lerp(glide.from.th, glide.to.th, easeOutQuart(t));
    var yaw = lerp(glide.from.yaw, glide.to.yaw, easeOutQuad(t));
    var r = lerp(glide.from.r, glide.to.r, easeOutCubic(t));
    var y = lerp(glide.from.y, glide.to.y, easeOutCubic(t));
    var pitch = lerp(glide.from.pitch, glide.to.pitch, easeOutCubic(t));
    pose.th = th; pose.r = r; pose.yaw = yaw; pose.y = y; pose.pitch = pitch;
    if (t >= 1) {
      var after = glide.modeAfter;
      glide = null;
      if (after === 'focused') {
        mode = 'focused';
        targetTh = pose.th;
        setHint('focus');
      } else if (after === 'walk') {
        mode = 'walk';
        focusedBag = -1;
        targetTh = pose.th;
        setHint('walk');
      } else if (after === 'intro') {
        mode = 'walk';
        targetTh = pose.th;
      }
      hidePill();
    }
  }

  function focusBag(i) {
    if (i < 0 || i >= bags.length) return;
    focusedBag = i;
    hidePill();
    if (reducedMotion()) {
      var fp = focusPoseFor(bags[i]);
      pose.th = nearestAngleCopy(fp.th, pose.th);
      pose.r = fp.r; pose.yaw = fp.yaw; pose.y = fp.y; pose.pitch = fp.pitch;
      mode = 'focused';
      targetTh = pose.th;
      setHint('focus');
      return;
    }
    startGlide(focusPoseFor(bags[i]), 'focused', FOCUS_DUR);
  }

  function stepBack() {
    if (mode !== 'focused' && !glide) return;
    if (mode === 'focused' || (glide && glide.modeAfter === 'focused')) {
      glide = null;
      focusedBag = -1;
      hidePill();
      if (reducedMotion()) {
        var wp = walkPose();
        pose.r = wp.r; pose.yaw = wp.yaw; pose.y = wp.y; pose.pitch = wp.pitch;
        pose.th = pose.th + D;
        mode = 'walk';
        targetTh = pose.th;
        setHint('walk');
        return;
      }
      var wp2 = walkPose();
      startGlide({ th: pose.th + D, r: wp2.r, yaw: wp2.yaw, y: wp2.y, pitch: wp2.pitch }, 'walk', FOCUS_DUR);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Hint + hover pill                                                   */
  /* ------------------------------------------------------------------ */

  function setHint(state) {
    if (!hintEl) return;
    if (state === 'focus') {
      hintEl.textContent = 'Click the bag to open it · Esc or click away to step back';
    } else {
      hintEl.textContent = 'Drag to walk · click a bag to look closer';
    }
  }

  function showPill(clientX, clientY) {
    if (!pillEl || !gallery) return;
    if (isSmallScreen() && focusedBag >= 0) {
      // Small screens: pill sits at the focused bag's centre, 55% down.
      var entry = bagGroups[focusedBag];
      var v = new THREE.Vector3();
      if (entry && entry.group) {
        entry.group.getWorldPosition(v);
        v.project(camera);
        var rect = wrap.getBoundingClientRect();
        var x = (v.x * 0.5 + 0.5) * rect.width;
        pillEl.style.left = x + 'px';
        pillEl.style.top = (wrap.clientHeight * 0.55) + 'px';
      }
    } else {
      var gRect = gallery.getBoundingClientRect();
      pillEl.style.left = (clientX - gRect.left) + 'px';
      pillEl.style.top = (clientY - gRect.top) + 'px';
    }
    pillEl.classList.add('zb3d-pill-on');
  }

  function hidePill() {
    if (pillEl) pillEl.classList.remove('zb3d-pill-on');
  }

  /* ------------------------------------------------------------------ */
  /* Picking                                                             */
  /* ------------------------------------------------------------------ */

  function pickBag(clientX, clientY) {
    if (!renderer) return -1;
    var rect = renderer.domElement.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return -1;
    pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNDC, camera);
    var hits = raycaster.intersectObjects(hitMeshes, false);
    if (!hits.length) return -1;
    var idx = hits[0].object.userData.bagIndex;
    return (typeof idx === 'number') ? idx : -1;
  }

  function openFocusedBag() {
    var bag = bags[focusedBag];
    if (!bag) return;
    // openRingDetail (landing.html) opens the ring with this bag at front
    // AND opens its detail panel; plain openRing only opens the ring.
    if (window.ZUNIA && typeof window.ZUNIA.openRingDetail === 'function') {
      window.ZUNIA.openRingDetail(bag.category, bag.code);
    } else if (window.ZUNIA && typeof window.ZUNIA.openRing === 'function') {
      // openRing(category, bagCode): 'handbags' | 'totes' + e.g. 'ZUNIA-02'.
      window.ZUNIA.openRing(bag.category, bag.code);
    }
  }

  function handleClick(clientX, clientY) {
    var idx = pickBag(clientX, clientY);
    if (mode === 'focused') {
      if (idx === focusedBag) { openFocusedBag(); return; }
      if (idx >= 0) { focusBag(idx); return; }
      stepBack(); // clicked empty space
      return;
    }
    if (glide) return; // mid-glide: ignore clicks
    if (idx >= 0) focusBag(idx);
  }

  /* ------------------------------------------------------------------ */
  /* Walking: drag / wheel / arrows / keys                               */
  /* ------------------------------------------------------------------ */

  function snapSlot(dir) {
    // dir +1 = forward (th decreases, next slot ahead), -1 = back.
    var slot = Math.PI / 2;
    var k;
    if (dir > 0) k = Math.floor((targetTh - 0.02) / slot);
    else k = Math.ceil((targetTh + 0.02) / slot);
    targetTh = k * slot;
  }

  function arrowStep(dir) {
    if (mode === 'focused' || (glide && glide.modeAfter === 'focused')) { stepBack(); return; }
    if (glide) return;
    if (reducedMotion()) {
      snapSlot(dir);
      pose.th = targetTh;
      return;
    }
    snapSlot(dir);
  }

  function bindInput() {
    var canvas = renderer.domElement;
    canvas.style.touchAction = 'none';

    canvas.addEventListener('pointerdown', function (e) {
      dragging = false;
      dragMoved = 0;
      downX = e.clientX; downY = e.clientY; lastX = e.clientX;
      pointerDownAt = performance.now();
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
    });

    canvas.addEventListener('pointermove', function (e) {
      // Hover (mouse only, not while dragging).
      if (e.pointerType === 'mouse' && !dragging && e.buttons === 0) {
        var hov = pickBag(e.clientX, e.clientY);
        hoveredBag = hov;
        canvas.style.cursor = hov >= 0 ? 'pointer' : 'grab';
        if (mode === 'focused' && hov === focusedBag && hov >= 0) showPill(e.clientX, e.clientY);
        else hidePill();
        return;
      }
      if (e.buttons === 0 && !dragging) return;
      var dx = e.clientX - lastX;
      lastX = e.clientX;
      dragMoved = Math.max(dragMoved, Math.abs(e.clientX - downX), Math.abs(e.clientY - downY));
      if (dragMoved > DRAG_THRESHOLD_PX) {
        if (!dragging) {
          dragging = true;
          canvas.style.cursor = 'grabbing';
          hidePill();
          // A drag while focused steps back first (a plain click opens).
          if (mode === 'focused') { stepBack(); return; }
          if (glide) return;
        }
        if (mode !== 'walk' || glide) return;
        var rate = isSmallScreen() ? DRAG_RATE_SMALL : DRAG_RATE;
        targetTh += dx * rate; // drag left (dx < 0) = forward (th decreases)
        if (reducedMotion()) pose.th = targetTh;
      }
    });

    function endPointer(e) {
      var wasDragging = dragging;
      dragging = false;
      canvas.style.cursor = 'grab';
      if (!wasDragging && dragMoved <= DRAG_THRESHOLD_PX) {
        // Plain click (no drag): focus / open / step back.
        if (performance.now() - pointerDownAt < 2000) handleClick(e.clientX, e.clientY);
      }
    }
    canvas.addEventListener('pointerup', endPointer);
    canvas.addEventListener('pointercancel', function () { dragging = false; });
    canvas.addEventListener('pointerleave', function () {
      if (!dragging) { hoveredBag = -1; hidePill(); }
    });

    // Wheel walks ONLY over the canvas — never hijacks page scroll.
    // Non-passive listener on the canvas only; preventDefault only here.
    canvas.addEventListener('wheel', function (e) {
      e.preventDefault();
      if (mode === 'focused' || (glide && glide.modeAfter === 'focused')) { stepBack(); return; }
      if (glide) return;
      var d = e.deltaY * (e.deltaMode === 1 ? 33 : 1); // line mode ×33
      targetTh += -d * WHEEL_RATE; // wheel down = forward (th decreases)
      if (reducedMotion()) pose.th = targetTh;
    }, { passive: false });

    if (prevBtn) prevBtn.addEventListener('click', function () { arrowStep(-1); });
    if (nextBtn) nextBtn.addEventListener('click', function () { arrowStep(1); });

    // Arrow keys + Esc on the gallery region (tabindex=0). Esc also works
    // document-wide while focused, so keyboard users can always step back.
    gallery.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowRight') { e.preventDefault(); arrowStep(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); arrowStep(-1); }
      else if (e.key === 'Escape') { e.preventDefault(); stepBack(); }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && mode === 'focused') stepBack();
    });
  }

  /* ------------------------------------------------------------------ */
  /* Opening animation (runs once)                                       */
  /* ------------------------------------------------------------------ */

  function runOpening() {
    if (introDone) return;
    introDone = true;
    if (heading) heading.classList.add('zb3d-intro');
    if (introLine) introLine.classList.add('zb3d-intro');
    if (reducedMotion()) {
      if (veil) veil.classList.add('zb3d-veil-hide');
      section.classList.add('zb3d-intro-in');
      return;
    }
    // Veil fades 900 ms (CSS); heading + intro rise masked 1000 ms,
    // cubic-bezier(.2,.7,.2,1), sub staggered 60 ms (CSS).
    if (veil) veil.classList.add('zb3d-veil-hide');
    section.classList.add('zb3d-intro-in');
    // Camera steps gently forward into the passage, 1400 ms expo-out,
    // from th + 0.16 / r − 0.35 to the walk pose.
    var wp = walkPose();
    var from = { th: pose.th + 0.16, r: wp.r - 0.35, yaw: wp.yaw, y: wp.y, pitch: wp.pitch };
    var to = { th: pose.th, r: wp.r, yaw: wp.yaw, y: wp.y, pitch: wp.pitch };
    glide = {
      t: 0, dur: INTRO_DUR, from: from, to: to, modeAfter: 'intro',
      ease: easeOutExpo, perComponent: false
    };
    mode = 'intro';
  }

  function watchOpening() {
    if (!('IntersectionObserver' in window)) {
      // No observer: run as soon as assets settle (or the failsafe fires).
      Promise.race([
        Promise.all([texturesSettled, fontsReady]),
        new Promise(function (res) { setTimeout(res, INTRO_FAILSAFE_MS); })
      ]).then(runOpening);
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting && !introDone) {
          io.disconnect();
          Promise.race([
            Promise.all([texturesSettled, fontsReady]),
            new Promise(function (res) { setTimeout(res, INTRO_FAILSAFE_MS); })
          ]).then(runOpening);
        }
      });
    }, { threshold: 0.15 });
    io.observe(section);
  }

  /* ------------------------------------------------------------------ */
  /* Main loop                                                           */
  /* ------------------------------------------------------------------ */

  function tick() {
    requestAnimationFrame(tick);
    var dt = Math.min(clock.getDelta(), 0.05);
    if (glide) {
      if (glide.ease) {
        // Intro glide: single expo-out ease across all components.
        glide.t += dt / glide.dur;
        var t = clamp(glide.t, 0, 1);
        var e = glide.ease(t);
        pose.th = lerp(glide.from.th, glide.to.th, e);
        pose.r = lerp(glide.from.r, glide.to.r, e);
        pose.yaw = lerp(glide.from.yaw, glide.to.yaw, e);
        pose.y = lerp(glide.from.y, glide.to.y, e);
        pose.pitch = lerp(glide.from.pitch, glide.to.pitch, e);
        if (t >= 1) {
          var after = glide.modeAfter;
          glide = null;
          if (after === 'intro') { mode = 'walk'; targetTh = pose.th; }
        }
      } else {
        stepGlide(dt);
      }
    } else if (mode === 'walk') {
      if (reducedMotion()) {
        pose.th = targetTh;
      } else {
        // Soft glide tail ~0.8 s: th += (target − th) × (1 − e^(−dt/0.36)).
        pose.th += (targetTh - pose.th) * (1 - Math.exp(-dt / SMOOTH_TAU));
      }
      var wp = walkPose();
      pose.r = wp.r; pose.yaw = wp.yaw; pose.y = wp.y; pose.pitch = wp.pitch;
    }
    // In 'focused' mode the pose stays where the glide left it.
    applyPose(pose);
    renderer.render(scene, camera);

    if (!firstFrameDone) {
      firstFrameDone = true;
      // The room rendered: the section is live. Only now hide the grid.
      section.classList.add('zb3d-live');
      window.__ZB3D_READY = true;
      resize(); // size against the now-visible canvas wrap
    }
  }

  /* ------------------------------------------------------------------ */
  /* Boot                                                                */
  /* ------------------------------------------------------------------ */

  try {
    initThree();
  } catch (err) {
    // WebGL / init failure: never add zb3d-live, never set __ZB3D_READY.
    // The static grid stays visible; the fallback timeout (INTEGRATION.md)
    // adds zb3d-fallback as a belt-and-braces measure.
    if (section) section.classList.add('zb3d-fallback');
    return;
  }

  bindInput();
  setHint('walk');
  if (window.ResizeObserver) {
    new ResizeObserver(function () { resize(); }).observe(wrap);
  } else {
    window.addEventListener('resize', resize);
  }
  watchOpening();
  tick();

})();
