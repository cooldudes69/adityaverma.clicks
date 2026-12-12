// Static batching for the loft: draws many small meshes that never move as one, without changing a single pixel.
//
// The loft is built from thousands of small meshes (books, boards, mouldings, benches...). Every one of them costs the
// browser a draw call in every pass (outdoor view, room, floor and mirror reflections, shadow map), and on most machines
// that per-call cost, not the GPU, is what makes turning the camera stutter.
//
// What this does, once the loft is ready and then every few seconds for whatever has arrived since:
//  - meshes that share a parent, a material and the same render settings are merged into one mesh under that parent,
//    with each one's own transform baked into the vertices (so the parent can still move, hide or show them all);
//  - the originals stay exactly where they were in the scene, so every reference the page holds to them still works
//    (picking, previews, season changes); they are only kept out of the cameras, never out of raycasts;
//  - every frame, before the first pass, each original is checked against how it was when it was merged: if it has moved,
//    been hidden, changed material, shadow settings or geometry, its whole batch is undone on the spot and the originals
//    draw again, the same frame; batches that settle down are merged again a few seconds later.
// Anything unusual (skinned, instanced, morphing, transparent, multi-material, custom shaders that read object-space
// positions, own onBeforeRender hooks, draw ranges) is left alone.
(function () {
  'use strict';
  const MAX_MEMBER_VERTS = 20000, MAX_BATCH_VERTS = 250000, CELL = 12, SETTLE_MS = 3000, SCAN_MS = 2500;

  function install(T, scene, renderer, opts) {
    if (!T || !scene || !renderer || scene.__sb) return scene && scene.__sb;
    opts = opts || {};
    const S = scene.__sb = { batches: new Set(), byMesh: new Map(), dirty: new Map(), stats: { batches: 0, members: 0, undone: 0, built: 0 }, off: false };

    // raycasts must still see the originals: mark the raycaster's layers while it runs
    const RP = T.Raycaster.prototype;
    if (!RP.__sbPatched) { RP.__sbPatched = true;
      const io = RP.intersectObject, ios = RP.intersectObjects;
      RP.intersectObject = function () { this.layers.__ray = true; return io.apply(this, arguments); };
      RP.intersectObjects = function () { this.layers.__ray = true; return ios.apply(this, arguments); }; }
    const hideLayers = (mask) => { const L = new T.Layers(); L.mask = mask; L.__sbHide = true; L.test = function (l) { return !!(l && l.__ray) && (this.mask & l.mask) !== 0; }; return L; };

    // render depth: checks run only for an outermost render of this scene, never inside a reflection pass
    let depth = 0; const r0 = renderer.render;
    renderer.render = function () { depth++; try { return r0.apply(this, arguments); } finally { depth--; } };
    const ob0 = scene.onBeforeRender;
    scene.onBeforeRender = function () { if (depth === 1 && !S.off) check(); return ob0.apply(this, arguments); };

    // ---------- what may be merged ----------
    const srcOf = (f) => { let s = '', n = 0; while (f && n++ < 8) { s += String(f); f = f.__prev; } return s; };
    const shaderSafe = (m) => { const f = m.onBeforeCompile; if (!f || f === T.Material.prototype.onBeforeCompile) return true; if (f.__sbSafe !== undefined) return f.__sbSafe;
      let src = srcOf(f); const ok = !/textureMatrix/.test(src) && (() => { src = src.replace(/modelMatrix\s*\*\s*vec4\(\s*(position|transformed)/g, '').replace(/vViewPosition|\bPosition/g, ''); return !/\bposition\b|\btransformed\b|objectNormal|objectTangent/.test(src); })();
      try { f.__sbSafe = ok; } catch (e) {} return ok; };
    const geoOk = (g) => { if (!g || !g.isBufferGeometry || !g.attributes.position) return false; if (g.morphAttributes && Object.keys(g.morphAttributes).some((k) => g.morphAttributes[k].length)) return false;
      const dr = g.drawRange; if (dr.start !== 0 || (dr.count !== Infinity && dr.count < (g.index ? g.index.count : g.attributes.position.count))) return false;
      if (g.attributes.position.count > MAX_MEMBER_VERTS) return false; if (g.attributes.position.itemSize !== 3) return false; return true; };
    const cand = (o) => { if (!o.isMesh || o.isSkinnedMesh || o.isInstancedMesh || o.userData.__sbMerged || o.userData.noBatch) return false; if (!o.visible || !o.parent) return false;
      if (Object.prototype.hasOwnProperty.call(o, 'onBeforeRender') || Object.prototype.hasOwnProperty.call(o, 'onAfterRender')) return false;
      if (o.layers.__sbHide || o.morphTargetInfluences) return false; const m = o.material; if (!m || Array.isArray(m) || !m.isMaterial || m.isShaderMaterial || m.isRawShaderMaterial) return false;
      if (m.transparent || m.alphaToCoverage || (m.normalMap && m.normalMapType === T.ObjectSpaceNormalMap) || m.displacementMap) return false; if (!shaderSafe(m)) return false;
      if (o.customDepthMaterial && !shaderSafe(o.customDepthMaterial)) return false; if (o.customDistanceMaterial && !shaderSafe(o.customDistanceMaterial)) return false;
      return geoOk(o.geometry); };
    const sigOf = (g) => Object.keys(g.attributes).sort().map((k) => k + g.attributes[k].itemSize).join(',');
    const _v = new T.Vector3();
    const keyOf = (o) => { o.getWorldPosition(_v); return [o.parent.id, o.material.id, o.layers.mask, o.castShadow ? 1 : 0, o.receiveShadow ? 1 : 0, o.renderOrder, o.frustumCulled ? 1 : 0,
      o.customDepthMaterial ? o.customDepthMaterial.id : 0, o.customDistanceMaterial ? o.customDistanceMaterial.id : 0, sigOf(o.geometry), Math.floor(_v.x / CELL), Math.floor(_v.y / CELL), Math.floor(_v.z / CELL)].join('|'); };
    const verOf = (g) => { let v = g.index ? g.index.version : 0; for (const k in g.attributes) v += g.attributes[k].version; return v; };

    // ---------- merging ----------
    const nm = new T.Matrix3(), m4 = new T.Matrix4();
    function merge(list) {
      const g0 = list[0].geometry, names = Object.keys(g0.attributes); let nv = 0, ni = 0;
      for (const o of list) { const g = o.geometry; nv += g.attributes.position.count; ni += g.index ? g.index.count : g.attributes.position.count; }
      const out = new T.BufferGeometry(), arrs = {};
      for (const k of names) arrs[k] = new Float32Array(nv * g0.attributes[k].itemSize);
      const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
      let vo = 0, io = 0;
      for (const o of list) {
        const g = o.geometry, n = g.attributes.position.count; o.updateMatrix(); m4.copy(o.matrix); nm.getNormalMatrix(m4); const flip = m4.determinant() < 0, e = m4.elements, q = nm.elements;
        for (const k of names) { const a = g.attributes[k], s = a.itemSize, A = arrs[k];
          for (let i = 0; i < n; i++) { const j = (vo + i) * s;
            if (k === 'position') { const x = a.getX(i), y = a.getY(i), z = a.getZ(i), w = 1 / (e[3] * x + e[7] * y + e[11] * z + e[15]);
              A[j] = (e[0] * x + e[4] * y + e[8] * z + e[12]) * w; A[j + 1] = (e[1] * x + e[5] * y + e[9] * z + e[13]) * w; A[j + 2] = (e[2] * x + e[6] * y + e[10] * z + e[14]) * w; }
            else if (k === 'normal' && s === 3) { const x = a.getX(i), y = a.getY(i), z = a.getZ(i); let X = q[0] * x + q[3] * y + q[6] * z, Y = q[1] * x + q[4] * y + q[7] * z, Z = q[2] * x + q[5] * y + q[8] * z; const l = Math.hypot(X, Y, Z) || 1; A[j] = X / l; A[j + 1] = Y / l; A[j + 2] = Z / l; }
            else if (k === 'tangent' && s >= 3) { const x = a.getX(i), y = a.getY(i), z = a.getZ(i); let X = e[0] * x + e[4] * y + e[8] * z, Y = e[1] * x + e[5] * y + e[9] * z, Z = e[2] * x + e[6] * y + e[10] * z; const l = Math.hypot(X, Y, Z) || 1; A[j] = X / l; A[j + 1] = Y / l; A[j + 2] = Z / l; if (s > 3) A[j + 3] = a.getW(i); }
            else { A[j] = a.getX(i); if (s > 1) A[j + 1] = a.getY(i); if (s > 2) A[j + 2] = a.getZ(i); if (s > 3) A[j + 3] = a.getW(i); } } }
        if (g.index) { const I = g.index; for (let t = 0; t + 2 < I.count; t += 3) { const a = I.getX(t), b = I.getX(t + 1), c = I.getX(t + 2); idx[io++] = vo + a; if (flip) { idx[io++] = vo + c; idx[io++] = vo + b; } else { idx[io++] = vo + b; idx[io++] = vo + c; } } }
        else { for (let t = 0; t + 2 < n; t += 3) { idx[io++] = vo + t; if (flip) { idx[io++] = vo + t + 2; idx[io++] = vo + t + 1; } else { idx[io++] = vo + t + 1; idx[io++] = vo + t + 2; } } }
        vo += n; }
      for (const k of names) { const a0 = g0.attributes[k]; out.setAttribute(k, new T.BufferAttribute(arrs[k], a0.itemSize, false)); }
      out.setIndex(new T.BufferAttribute(io === idx.length ? idx : idx.slice(0, io), 1)); out.computeBoundingBox(); out.computeBoundingSphere(); return out; }

    function build(list) {
      const o0 = list[0], parent = o0.parent, geo = merge(list), mesh = new T.Mesh(geo, o0.material);
      mesh.name = 'static batch (' + list.length + ')'; mesh.userData.__sbMerged = true; mesh.userData.noBatch = true;
      mesh.castShadow = o0.castShadow; mesh.receiveShadow = o0.receiveShadow; mesh.renderOrder = o0.renderOrder; mesh.frustumCulled = o0.frustumCulled; mesh.layers.mask = o0.layers.mask;
      if (o0.customDepthMaterial) mesh.customDepthMaterial = o0.customDepthMaterial; if (o0.customDistanceMaterial) mesh.customDistanceMaterial = o0.customDistanceMaterial;
      mesh.raycast = () => {}; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      const B = { mesh, parent, members: [] };
      for (const o of list) { const real = o.layers, fake = hideLayers(real.mask); B.members.push({ o, real, fake, mat: o.material, geo: o.geometry, ver: verOf(o.geometry), cs: o.castShadow, rs: o.receiveShadow, ro: o.renderOrder, mx: o.matrix.elements.slice() });
        o.layers = fake; S.byMesh.set(o, B); }
      parent.add(mesh); mesh.updateMatrixWorld(true); S.batches.add(B); S.stats.built++; return B; }

    function undo(B, why) {
      if (!S.batches.has(B)) return; S.batches.delete(B); S.stats.undone++; const W = S.stats.why || (S.stats.why = {}); W[why] = (W[why] || 0) + 1; const now = performance.now();
      for (const M of B.members) { const o = M.o; if (o.layers === M.fake) { M.real.mask = M.fake.mask; o.layers = M.real; } S.byMesh.delete(o); S.dirty.set(o, now); }
      if (B.mesh.parent) B.mesh.parent.remove(B.mesh); B.mesh.geometry.dispose(); if (opts.debug) console.log('static batch undone:', why, B.members.length); }

    // ---------- the per-frame check ----------
    function check() {
      for (const B of S.batches) { let why = null;
        if (B.mesh.parent !== B.parent) why = 'batch moved';
        else for (let i = 0; i < B.members.length && !why; i++) { const M = B.members[i], o = M.o;
          if (o.parent !== B.parent) why = 'reparented'; else if (!o.visible) why = 'hidden'; else if (o.layers !== M.fake || M.fake.mask !== M.real.mask) why = 'layers';
          else if (o.material !== M.mat) why = 'material'; else if (o.geometry !== M.geo || verOf(o.geometry) !== M.ver) why = 'geometry';
          else if (o.castShadow !== M.cs || o.receiveShadow !== M.rs || o.renderOrder !== M.ro) why = 'flags';
          else { const a = o.matrix.elements, b = M.mx; for (let k = 0; k < 16; k++) if (a[k] !== b[k]) { why = 'moved'; break; } } }
        if (why) undo(B, why); } }

    // ---------- scanning, a slice at a time while the page is idle ----------
    function scan() {
      if (S.off) return; const now = performance.now(), groups = new Map();
      scene.traverse((o) => { if (S.byMesh.has(o) || !cand(o)) return; const d = S.dirty.get(o); if (d !== undefined && now - d < SETTLE_MS) return;
        const k = keyOf(o); let g = groups.get(k); if (!g) groups.set(k, g = []); g.push(o); });
      const jobs = []; groups.forEach((g) => { if (g.length < 2) return; let cur = [], nv = 0; for (const o of g) { const n = o.geometry.attributes.position.count; if (nv + n > MAX_BATCH_VERTS && cur.length) { jobs.push(cur); cur = []; nv = 0; } cur.push(o); nv += n; } if (cur.length > 1) jobs.push(cur); });
      if (!jobs.length) return;
      const run2 = (dl) => { const t0 = performance.now(); while (jobs.length && performance.now() - t0 < 8) { const list = jobs.shift().filter((o) => !S.byMesh.has(o) && cand(o)); if (list.length > 1 && list.every((o) => o.parent === list[0].parent)) { try { build(list); } catch (e) { console.warn('static batch skipped', e); } } }
        if (jobs.length) idle(run2); else count(); };
      idle(run2); }
    const idle = (f) => (window.requestIdleCallback ? requestIdleCallback(f, { timeout: 500 }) : setTimeout(f, 16));
    const count = () => { let m = 0; S.batches.forEach((B) => { m += B.members.length; }); S.stats.batches = S.batches.size; S.stats.members = m; };
    const tick = () => { if (S.off) return; try { scan(); } catch (e) { console.warn('static batch scan', e); } S.timer = setTimeout(tick, SCAN_MS); };
    tick();

    // switch it all off (for comparing): every batch is undone and the originals draw again
    S.disable = () => { S.off = true; clearTimeout(S.timer); [...S.batches].forEach((B) => undo(B, 'disabled')); };
    S.enable = () => { if (!S.off) return; S.off = false; S.dirty.clear(); tick(); };
    return S;
  }
  window.__staticBatch = install;
})();
