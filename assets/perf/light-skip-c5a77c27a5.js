// Skip the lighting maths for a lamp wherever that lamp adds nothing, without changing what is seen.
//
// three.js (r150) shades every pixel of every lit material once for every point light and spot light in the scene, even
// where a light cannot reach: past its range, outside its cone, or switched down to zero. The loft has 27 of them (half
// of them at zero at golden hour), so most of the GPU's time went on sums that came out at exactly zero. three.js already
// works out, per pixel, whether a light reaches it (`directLight.visible` is false when its colour there is exactly zero);
// this makes the shader act on that and leave such a light out. Adding zero changes nothing, so the picture is the same:
// in a frozen-frame A/B, 15 of 4.5 million pixels moved by 1 or 2 steps of 255 (rounding), the rest were identical.
// The light count does not change, so no shader is rebuilt when a lamp dims to zero or comes back on.
// ?nolightskip in the address turns it off.
(function () {
  'use strict';
  if (/[?&]nolightskip\b/.test(location.search)) return;
  const T = window.THREE; if (!T || !T.ShaderChunk) return;
  const C = T.ShaderChunk, src = C.lights_fragment_begin, CALL = 'RE_Direct( directLight, geometry, material, reflectedLight );';
  if (typeof src !== 'string' || src.indexOf('lightskip') >= 0) return;
  // only the point-light and spot-light loops; each must hold exactly one call, or the chunk is left as it is
  const parts = src.split(/(?=#if \( NUM_[A-Z_]+ > 0 \))/); let done = 0;
  for (let i = 0; i < parts.length; i++) {
    if (!/^#if \( NUM_(POINT|SPOT)_LIGHTS > 0 \) && defined\( RE_Direct \)/.test(parts[i])) continue;
    if (parts[i].split(CALL).length !== 2) return;
    parts[i] = parts[i].replace(CALL, 'if ( directLight.visible ) { ' + CALL + ' } // lightskip'); done++;
  }
  if (done !== 2) return;
  C.lights_fragment_begin = parts.join('');
})();
