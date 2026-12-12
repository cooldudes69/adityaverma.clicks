// Frustum culling for the park's instanced meshes, without changing what is seen.
//
// Trees, shrubs, boulders, street trees and lamp heads are drawn as InstancedMesh, and three.js (r150) can only cull an
// InstancedMesh by the bounding sphere of ONE instance at the mesh origin, so the page had to switch culling off for all
// of them: millions of triangles went through the GPU in every pass (outdoor view, mirror) even when the camera was
// facing the back wall of the loft. This gives each such mesh a sphere that encloses all of its instances (plus a
// margin for the wind sway the shaders add) and lets three.js cull it again: anything that could touch the view is still
// drawn exactly as before, only work that can never reach the screen is skipped.
//
// Instances that move (people walking, anything whose instance matrices keep changing) are recognised and left unculled.
(function () {
  'use strict';
  const MARGIN_K = 0.35, MARGIN_ABS = 2.5;

  function install(T, scene, renderer, opts) {
    if (!T || !scene || scene.__ic) return scene && scene.__ic;
    opts = opts || {};
    const S = scene.__ic = { list: new Map(), stats: { culled: 0, dynamic: 0 }, off: false };

    // three.js asks the frustum about each object's geometry sphere; an object with its own cull sphere answers instead
    const FP = T.Frustum.prototype;
    if (!FP.__icPatched) { FP.__icPatched = true; const io = FP.intersectsObject, sp = new T.Sphere();
      FP.intersectsObject = function (o) { const cs = o.__cullSphere; if (cs) { sp.copy(cs).applyMatrix4(o.matrixWorld); return this.intersectsSphere(sp); } return io.call(this, o); }; }

    const m4 = new T.Matrix4(), v = new T.Vector3();
    function sphereOf(im) {
      const g = im.geometry; if (!g.boundingSphere) g.computeBoundingSphere(); const gs = g.boundingSphere; if (!gs || !isFinite(gs.radius)) return null;
      const n = im.count, A = im.instanceMatrix.array; if (!n) return null;
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity; const cs = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) { m4.fromArray(A, i * 16); v.copy(gs.center).applyMatrix4(m4); const r = gs.radius * m4.getMaxScaleOnAxis(); cs[i * 4] = v.x; cs[i * 4 + 1] = v.y; cs[i * 4 + 2] = v.z; cs[i * 4 + 3] = r;
        if (v.x - r < x0) x0 = v.x - r; if (v.y - r < y0) y0 = v.y - r; if (v.z - r < z0) z0 = v.z - r; if (v.x + r > x1) x1 = v.x + r; if (v.y + r > y1) y1 = v.y + r; if (v.z + r > z1) z1 = v.z + r; }
      if (!isFinite(x0 + x1 + y0 + y1 + z0 + z1)) return null;
      const c = new T.Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2); let R = 0, rmax = 0;
      for (let i = 0; i < n; i++) { const d = Math.hypot(cs[i * 4] - c.x, cs[i * 4 + 1] - c.y, cs[i * 4 + 2] - c.z) + cs[i * 4 + 3]; if (d > R) R = d; if (cs[i * 4 + 3] > rmax) rmax = cs[i * 4 + 3]; }
      return new T.Sphere(c, R + rmax * MARGIN_K + MARGIN_ABS); }

    function adopt(im) {
      const e = { im, ver: im.instanceMatrix.version, count: im.count, changes: 0, last: performance.now(), on: false, fc0: im.frustumCulled };
      S.list.set(im, e); enable(e); }
    function enable(e) { const s = sphereOf(e.im); if (!s) return; e.im.__cullSphere = s; e.im.frustumCulled = true; e.on = true; e.ver = e.im.instanceMatrix.version; e.count = e.im.count; }
    function disable(e) { if (!e.on) return; e.im.__cullSphere = null; e.im.frustumCulled = e.fc0; e.on = false; }

    // every frame (outermost render only): an instanced mesh whose instances changed is unculled at once, and culled
    // again from a fresh sphere once it has been still for a while; one that keeps changing is left alone for good
    let depth = 0; const r0 = renderer.render;
    renderer.render = function () { depth++; try { return r0.apply(this, arguments); } finally { depth--; } };
    const ob0 = scene.onBeforeRender;
    scene.onBeforeRender = function () { if (depth === 1 && !S.off) check(); return ob0.apply(this, arguments); };
    function check() { const now = performance.now();
      S.list.forEach((e) => { const im = e.im;
        if (im.instanceMatrix.version !== e.ver || im.count !== e.count) { e.ver = im.instanceMatrix.version; e.count = im.count; e.changes++; e.last = now; if (e.on) disable(e); }
        else if (!e.on && !e.dyn && e.changes < 6 && now - e.last > 1500) enable(e);
        if (e.changes >= 6 && !e.dyn) { e.dyn = true; disable(e); } }); }

    function scan() { if (S.off) return; scene.traverse((o) => { if (!o.isInstancedMesh || S.list.has(o) || o.frustumCulled) return; if (!o.geometry || !o.geometry.attributes.position) return; adopt(o); });
      let c = 0, d = 0; S.list.forEach((e) => { if (e.on) c++; if (e.dyn) d++; }); S.stats.culled = c; S.stats.dynamic = d; }
    const tick = () => { if (S.off) return; try { scan(); } catch (e) { console.warn('instance cull scan', e); } S.timer = setTimeout(tick, 2500); };
    tick();
    S.disable = () => { S.off = true; clearTimeout(S.timer); S.list.forEach(disable); };
    S.enable = () => { if (!S.off) return; S.off = false; S.list.forEach((e) => { if (!e.dyn) enable(e); }); tick(); };
    return S;
  }
  window.__instanceCull = install;
})();
