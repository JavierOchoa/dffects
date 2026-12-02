/**
 * scene.js — "the world", rendered in linear light.
 *
 * A street bench at night. Deliberately mundane: the point of the project is that the drug
 * changes the observer, not the scene. The world contains four probes you can watch degrade:
 *   1. a lit sign with small print   -> accommodation / blur
 *   2. a clock                       -> lost time during nodding
 *   3. bright point sources          -> glare, and pupil-driven dimming
 *   4. a passing pedestrian + cars   -> motion tracking and peripheral vision
 *
 * The scene is deliberately well-made. The piece works by contrast: the crisper and more
 * solid the sober world looks, the more its degradation registers as loss. Everything here
 * is procedural — no downloaded assets.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { asphalt, concreteWall, pavement, puddleMask, rippleNormal, windowPane } from './textures.js';
import { PlanarReflector, makeWet } from './reflection.js';
import { lightCone } from './volumetric.js';
import { createRain } from './rain.js';
import { bollard, car, drainGrate, litterBin, overheadCables } from './props.js';

function textTexture(lines, { w = 1024, h = 512, bg = '#0a0d12', fg = '#e9f2ff', accent = '#7fd3ff' } = {}) {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const g = cv.getContext('2d');
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);
  let y = h * 0.24;
  lines.forEach((ln, i) => {
    let size = i === 0 ? h * 0.2 : h * 0.105;
    const fontAt = (px) => `${i === 0 ? 700 : 400} ${px}px ui-sans-serif, system-ui, sans-serif`;
    g.font = fontAt(size);
    const maxW = w * 0.92;
    if (g.measureText(ln).width > maxW) {
      size *= maxW / g.measureText(ln).width;
      g.font = fontAt(size);
    }
    g.fillStyle = i === 0 ? accent : fg;
    g.textAlign = 'center';
    g.fillText(ln, w / 2, y);
    y += size * 1.5;
  });
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export function createWorld(renderer) {
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x0b1018, 0.0115);

  const time = { value: 0 }; // shared across every animated shader

  // Sky: a city night is never black — it is sodium haze fading to deep blue overhead.
  // Two gradients, cross-faded by a uniform, so day and night are one material.
  const skyGradient = (stops) => {
    const cv = document.createElement('canvas');
    cv.width = 4; cv.height = 256;
    const g = cv.getContext('2d');
    const grd = g.createLinearGradient(0, 0, 0, 256);
    for (const [at, col] of stops) grd.addColorStop(at, col);
    g.fillStyle = grd; g.fillRect(0, 0, 4, 256);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  };
  const skyMix = { value: 0 };
  {
    const night = skyGradient([[0, '#05070e'], [0.62, '#0c1220'], [0.84, '#1b2033'], [1, '#2a2435']]);
    const day = skyGradient([[0, '#3f74c4'], [0.5, '#7fa8d8'], [0.82, '#b9cde0'], [1, '#d8dfe4']]);
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(180, 24, 16),
      new THREE.ShaderMaterial({
        uniforms: { tNight: { value: night }, tDay: { value: day }, uMix: skyMix },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
          }`,
        fragmentShader: /* glsl */ `
          uniform sampler2D tNight; uniform sampler2D tDay; uniform float uMix;
          varying vec2 vUv;
          void main() {
            gl_FragColor = mix( texture2D( tNight, vUv ), texture2D( tDay, vUv ), uMix );
          }`,
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
      }),
    );
    sky.renderOrder = -1;
    scene.add(sky);
  }

  const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 400);
  const head = new THREE.Group(); // neck: receives droop and sway
  head.position.set(0.75, 1.25, 8.5); // seated eye height, on the bench below
  head.add(camera);
  scene.add(head);

  // ---- light -----------------------------------------------------------------
  const hemi = new THREE.HemisphereLight(0x33486b, 0x0d0f14, 0.45);
  scene.add(hemi);
  const moon = new THREE.DirectionalLight(0x9fb8e8, 0.22);
  moon.position.set(-8, 14, -6);
  scene.add(moon);

  // Mid-afternoon sun, off to the left and behind, so shadows rake across the pavement
  // toward the viewer rather than hiding behind their casters.
  const sun = new THREE.DirectionalLight(0xfff4e2, 0);
  sun.position.set(-26, 30, 26);
  sun.target.position.set(-4, 0, -8);
  sun.castShadow = true;
  // A directional shadow over a big flat ground plane is the classic acne case: the
  // frustum is kept tight (more texels per metre) and normalBias does the rest. Too wide
  // a box here and the whole pavement mottles with false self-shadowing.
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -21;
  sun.shadow.camera.right = 21;
  sun.shadow.camera.top = 21;
  sun.shadow.camera.bottom = -21;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 120;
  sun.shadow.bias = -0.0003;
  sun.shadow.normalBias = 0.11;
  scene.add(sun, sun.target);

  // ---- surfaces ---------------------------------------------------------------
  const texAsphalt = asphalt();
  const texPavement = pavement();
  const texWall = concreteWall();
  const wetMask = puddleMask();
  const ripple = rippleNormal();

  // Textures are shared objects: a material that needs its own tiling must clone them,
  // or setting `repeat` on one surface silently restretches every other surface using it.
  const retile = (set, rx, ry) =>
    Object.fromEntries(Object.entries(set).map(([k, t]) => {
      const c = t.clone();
      c.needsUpdate = true;
      c.repeat.set(rx, ry);
      return [k, c];
    }));

  // Plane UVs are normalised, so tiling has to be set per axis from the mesh's real size:
  // the road is 16 m x 220 m, and an equal repeat on both axes would stretch it 14:1.
  const mat = {
    road: new THREE.MeshStandardMaterial({ ...retile(texAsphalt, 16 / 5, 220 / 5), color: 0xffffff, roughness: 1, metalness: 0 }),
    walk: new THREE.MeshStandardMaterial({ ...retile(texPavement, 220 / 3.6, 220 / 3.6), color: 0xcfd7e4, roughness: 1, metalness: 0 }),
    wall: new THREE.MeshStandardMaterial({ ...retile(texWall, 2.5, 2.5), color: 0x9aa3b4, roughness: 0.92, metalness: 0.02 }),
    kerb: new THREE.MeshStandardMaterial({ ...retile(texPavement, 40, 1), color: 0x8d939d, roughness: 0.85 }),
    metal: new THREE.MeshStandardMaterial({ color: 0x2a2e36, roughness: 0.38, metalness: 0.85 }),
    // Street furniture is painted cast iron, not bare steel. Keeping it part-rough stops
    // it going to pure silhouette the moment it steps outside a light pool.
    iron: new THREE.MeshStandardMaterial({ color: 0x3e434c, roughness: 0.62, metalness: 0.45 }),
    wood: new THREE.MeshStandardMaterial({ color: 0x3a2b20, roughness: 0.8 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x0c0d11, roughness: 1 }),
  };
  // A ground plane seen at grazing incidence minifies its normal map to nothing, and
  // strong normals there turn every specular highlight into radial streaks. Keep the
  // relief subtle on the surfaces we look across; the road can afford a little more.
  mat.walk.normalScale.set(0.3, 0.3);
  mat.road.normalScale.set(0.4, 0.4);
  mat.kerb.normalScale.set(0.5, 0.5);

  const add = (geo, m, pos, rot, { cast = false, receive = true } = {}) => {
    const o = new THREE.Mesh(geo, m);
    o.position.set(...pos);
    if (rot) o.rotation.set(...rot);
    o.castShadow = cast;
    o.receiveShadow = receive;
    scene.add(o);
    return o;
  };

  // ---- ground, wet ------------------------------------------------------------
  // One mirror plane serves both surfaces; they sit within a centimetre of each other.
  const mirrorPlane = new THREE.Object3D();
  mirrorPlane.rotation.x = -Math.PI / 2; // local +Z becomes world +Y
  scene.add(mirrorPlane);

  const sidewalk = add(new THREE.PlaneGeometry(220, 220), mat.walk, [0, 0, 0], [-Math.PI / 2, 0, 0]);
  const road = add(new THREE.PlaneGeometry(16, 220), mat.road, [-9, 0.012, 0], [-Math.PI / 2, 0, 0]);

  const reflector = new PlanarReflector({
    plane: mirrorPlane,
    hide: [sidewalk, road],
    width: 1024,
    height: 1024,
  });

  // The road holds standing water; the pavement is merely damp, and is also where the
  // observer sits, so keeping it matte avoids a mirror filling the bottom of the frame.
  makeWet(mat.road, { reflector, wetMask, ripple, time, damp: 0.75, puddle: 1.0, maskScale: 0.085 });
  // Pavement is cambered and porous: it goes uniformly damp rather than pooling. Giving
  // it real puddles left big dark blotches that darkness hid and daylight did not.
  makeWet(mat.walk, { reflector, wetMask, ripple, time, damp: 0.26, puddle: 0.07, maskScale: 0.115 });

  // kerb
  add(new THREE.BoxGeometry(0.42, 0.24, 220), mat.kerb, [-1.2, 0.12, 0], null, { cast: true });

  // lane markings — worn paint, slightly proud of the asphalt.
  // Merged into one geometry: thirty identical boxes would otherwise cost thirty draw
  // calls in every pass, and the reflection pass doubles them.
  {
    const paint = new THREE.MeshStandardMaterial({ color: 0x9a9888, roughness: 0.55 });
    const dashes = [];
    for (let z = -100; z < 100; z += 7) {
      dashes.push(new THREE.BoxGeometry(0.16, 0.012, 2.6).translate(-9, 0.024, z));
    }
    const merged = new THREE.Mesh(mergeGeometries(dashes), paint);
    merged.receiveShadow = true;
    scene.add(merged);
  }

  // ---- buildings across the street ------------------------------------------
  const rnd = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
  // Lit windows are unlit-by-design (a room's light comes from inside it) and carry a
  // per-instance colour, so a facade becomes a hundred different rooms rather than one
  // repeated rectangle.
  const winOn = new THREE.MeshBasicMaterial({ map: windowPane(), toneMapped: false, fog: true });
  const winOff = new THREE.MeshStandardMaterial({ color: 0x12141a, roughness: 0.25, metalness: 0.5 });
  const tvWindows = []; // { mesh, index } — recoloured every frame
  // the facade plane is pre-rotated in geometry space so instance matrices stay pure
  // translations (rotating the InstancedMesh would rotate the instance offsets too)
  const paneGeo = new THREE.PlaneGeometry(1.1, 1.5).rotateY(Math.PI / 2);
  const MAXW = 900;
  const wOn = new THREE.InstancedMesh(paneGeo, winOn, MAXW);
  const wOff = new THREE.InstancedMesh(paneGeo, winOff, MAXW);
  const m4 = new THREE.Matrix4();
  const tint = new THREE.Color();

  /** Give one window a plausible bulb: tungsten, cheap CFL, or a television. */
  const tintWindow = (mesh, i) => {
    const roll = rnd();
    if (roll > 0.93) {
      tint.setHSL(0.58, 0.45, 0.5); // a television, animated later
      tvWindows.push({ mesh, index: i });
    } else if (roll > 0.72) {
      tint.setHSL(0.13, 0.12, 0.42 + rnd() * 0.3); // cool/fluorescent
    } else {
      tint.setHSL(0.09, 0.45, 0.32 + rnd() * 0.34); // warm tungsten
    }
    mesh.setColorAt(i, tint);
  };

  let nOn = 0, nOff = 0;
  // A continuous terrace down the far side. Darkness used to hide the fact that this row
  // stopped short; daylight does not, so it now runs the whole length of the street.
  // Pushed out to x = -27 so it clears the pharmacy block entirely.
  for (let i = 0; i < 18; i++) {
    const w = 6 + rnd() * 5;
    const hgt = 9 + rnd() * 16;
    const z = -74 + i * 9;
    const x = -27 - rnd() * 2;
    add(new THREE.BoxGeometry(w, hgt, 8.4), mat.wall, [x, hgt / 2, z]);
    const facade = x + w / 2 + 0.03;
    const rows = Math.max(2, Math.floor((hgt - 2) / 2.6));
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < 3; c++) {
        m4.makeTranslation(facade, 1.9 + r * 2.5, z - 2.4 + c * 2.4);
        if (rnd() > 0.55) { if (nOn < MAXW) { wOn.setMatrixAt(nOn, m4); tintWindow(wOn, nOn++); } }
        else if (nOff < MAXW) wOff.setMatrixAt(nOff++, m4);
      }
  }
  // the block behind the observer's shoulder, framing the right of the view
  const paneGeoR = new THREE.PlaneGeometry(1.1, 1.5).rotateY(-Math.PI / 2);
  const rOn = new THREE.InstancedMesh(paneGeoR, winOn, 400);
  const rOff = new THREE.InstancedMesh(paneGeoR, winOff, 400);
  let mOn = 0, mOff = 0;
  for (let i = 0; i < 10; i++) {
    const w = 7 + rnd() * 5;
    const hgt = 8 + rnd() * 14;
    const z = -46 + i * 9;
    const x = 17 + rnd() * 2;
    add(new THREE.BoxGeometry(w, hgt, 8.4), mat.wall, [x, hgt / 2, z], null, { cast: true });
    const facade = x - w / 2 - 0.03;
    const rows = Math.max(2, Math.floor((hgt - 2) / 2.6));
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < 3; c++) {
        m4.makeTranslation(facade, 1.9 + r * 2.5, z - 2.4 + c * 2.4);
        if (rnd() > 0.5) { if (mOn < 400) { rOn.setMatrixAt(mOn, m4); tintWindow(rOn, mOn++); } }
        else if (mOff < 400) rOff.setMatrixAt(mOff++, m4);
      }
  }
  rOn.count = mOn; rOff.count = mOff;
  wOn.count = nOn;
  wOff.count = nOff;
  for (const m of [wOn, rOn]) if (m.instanceColor) m.instanceColor.needsUpdate = true;
  scene.add(wOn, wOff, rOn, rOff);

  // ---- street lamps (the glare probes) ---------------------------------------
  // SpotLights, not PointLights: a street lamp *is* directional, and a spot needs one
  // shadow map instead of a cube — which is what makes shadowing them affordable at all.
  const lensMat = new THREE.MeshBasicMaterial({ color: 0xffd9a8, toneMapped: false });
  const lamps = [];
  // One lamp sits just behind the bench so the observer has a light source at their back:
  // it is what throws the bench and the kerb shadows forward into the frame.
  const LAMP_Z = [-8, -21, -34, -47, 16, 29];
  for (let i = 0; i < LAMP_Z.length; i++) {
    const z = LAMP_Z[i];
    const x = -0.6;
    add(new THREE.CylinderGeometry(0.085, 0.14, 6.6, 12), mat.iron, [x, 3.3, z], null, { cast: true });
    add(new THREE.BoxGeometry(0.16, 0.16, 0.16), mat.iron, [x, 6.6, z], null, { cast: true });
    // arm reaching over the kerb
    const arm = add(new THREE.CylinderGeometry(0.07, 0.07, 1.3, 10), mat.iron, [x - 0.58, 6.72, z], [0, 0, Math.PI / 2.35], { cast: true });
    // housing
    add(new THREE.CylinderGeometry(0.17, 0.33, 0.3, 14), mat.iron, [-1.62, 6.5, z], null, { cast: true });
    const lens = add(new THREE.CircleGeometry(0.31, 18), lensMat, [-1.62, 6.34, z], [-Math.PI / 2, 0, 0], { receive: false });

    // Aimed near-vertically so the pool spans kerb to pavement — which is what puts the
    // bench, the post and the pedestrian inside a cone that can actually cast a shadow.
    // A shorter throw leaves real darkness between the pools, which is what the pupil
    // model needs: somewhere for the scene to actually go when miosis sets in.
    const sl = new THREE.SpotLight(0xffcb9c, 950, 30, 1.12, 0.38, 2);
    sl.position.set(-1.62, 6.34, z);
    sl.target.position.set(-2.5, 0, z);
    scene.add(sl, sl.target);

    // Only the lamps actually framing the view pay for a shadow map.
    const ownsShadow = i === 0 || i === 1 || i === 4;
    if (ownsShadow) {
      sl.castShadow = true;
      sl.shadow.mapSize.set(1024, 1024);
      sl.shadow.camera.near = 0.6;
      sl.shadow.camera.far = 38;
      sl.shadow.bias = -0.0016;
      sl.shadow.normalBias = 0.035;
      sl.shadow.radius = 3;
    }

    const cone = lightCone({
      radius: 4.2, height: 7.6, color: 0xffc08a, intensity: 1.15, time, falloff: 1.5,
    });
    cone.position.set(-1.62, 6.34 - 3.6, z);
    scene.add(cone);

    lamps.push({ lens, sl, cone, arm, shadowed: ownsShadow });
  }

  // ---- bench the observer is sitting on --------------------------------------
  // Positioned around the camera rather than in front of it: the seat runs forward out of
  // frame, the backrest sits behind the head.
  // Seat at 0.45 m, the real height of a park bench. Any higher and the slats wedge up
  // into the bottom of the frame.
  for (let i = 0; i < 4; i++) {
    add(new THREE.BoxGeometry(3.2, 0.07, 0.22), mat.wood, [0.75, 0.45, 7.75 + i * 0.27], null, { cast: true });
  }
  add(new THREE.BoxGeometry(3.2, 0.5, 0.08), mat.wood, [0.75, 0.76, 9.05], null, { cast: true });
  for (const sx of [-0.7, 2.2]) {
    add(new THREE.BoxGeometry(0.09, 0.45, 1.3), mat.metal, [sx, 0.22, 8.4], null, { cast: true });
    add(new THREE.BoxGeometry(0.09, 0.5, 0.08), mat.metal, [sx, 0.72, 9.05], null, { cast: true });
  }

  // The observer's own body. It never renders — it sits below and behind the near plane —
  // but it casts, so the lamp behind the bench throws your shadow out across the pavement.
  // Seeing your own shadow is most of what makes a first-person view feel inhabited.
  {
    const body = new THREE.Group();
    const thigh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.2, 0.74), mat.dark);
    thigh.position.set(0.75, 0.56, 8.16);
    const shin = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.48, 0.24), mat.dark);
    shin.position.set(0.75, 0.24, 7.82);
    const trunk = new THREE.Mesh(new THREE.CapsuleGeometry(0.25, 0.56, 4, 10), mat.dark);
    trunk.position.set(0.75, 0.94, 8.7);
    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 10), mat.dark);
    skull.position.set(0.75, 1.34, 8.64);
    body.add(thigh, shin, trunk, skull);
    body.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = false; } });
    scene.add(body);
  }

  // ---- the pharmacy block closing the end of the street ----------------------
  // Its facade squarely faces the observer, so the sign and the clock stay legible
  // targets for as long as the eye can resolve them.
  add(new THREE.BoxGeometry(22, 13, 10), mat.wall, [-9, 6.5, -31], null, { cast: true });
  add(new THREE.BoxGeometry(22.6, 0.6, 10.4), mat.metal, [-9, 13.2, -31], null, { cast: true });
  add(new THREE.BoxGeometry(23, 0.5, 2.2), mat.metal, [-9, 8.4, -25.1], null, { cast: true }); // awning lip

  const signTex = textTexture([
    'ALL NIGHT PHARMACY',
    'naloxone available free — ask inside',
    'if someone will not wake up, call for help',
  ]);
  add(
    new THREE.PlaneGeometry(13, 6.5),
    new THREE.MeshBasicMaterial({ map: signTex, toneMapped: false }),
    [-10.5, 4.0, -25.85],
    null,
    { receive: false },
  );
  const signGlow = new THREE.PointLight(0x7fd3ff, 130, 22, 2);
  signGlow.position.set(-10.5, 4.0, -23.5);
  scene.add(signGlow);

  // ---- the clock (time-loss probe) -------------------------------------------
  const clockCv = document.createElement('canvas');
  clockCv.width = clockCv.height = 512;
  const clockTex = new THREE.CanvasTexture(clockCv);
  clockTex.colorSpace = THREE.SRGBColorSpace;
  add(
    new THREE.CircleGeometry(1.6, 48),
    new THREE.MeshBasicMaterial({ map: clockTex, toneMapped: false }),
    [-2.2, 8.6, -25.85], null, { receive: false },
  );
  add(new THREE.CylinderGeometry(1.75, 1.75, 0.2, 48), mat.metal, [-2.2, 8.6, -26.05], [Math.PI / 2, 0, 0]);
  const clockGlow = new THREE.PointLight(0xaec6ff, 90, 12, 2);
  clockGlow.position.set(-2.2, 8.6, -24);
  scene.add(clockGlow);

  function drawClock(minutes) {
    const g = clockCv.getContext('2d');
    const S = 512, R = S / 2;
    g.fillStyle = '#0b0f16';
    g.fillRect(0, 0, S, S);
    g.strokeStyle = '#8fa6c8';
    g.lineWidth = 8;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      g.beginPath();
      g.moveTo(R + Math.sin(a) * 200, R - Math.cos(a) * 200);
      g.lineTo(R + Math.sin(a) * 175, R - Math.cos(a) * 175);
      g.stroke();
    }
    const total = 9 * 60 + 40 + minutes; // the night starts at 21:40
    const hA = ((total % 720) / 720) * Math.PI * 2;
    const mA = ((total % 60) / 60) * Math.PI * 2;
    const hand = (a, len, w, col) => {
      g.strokeStyle = col; g.lineWidth = w; g.lineCap = 'round';
      g.beginPath(); g.moveTo(R, R);
      g.lineTo(R + Math.sin(a) * len, R - Math.cos(a) * len); g.stroke();
    };
    hand(hA, 110, 20, '#e9f2ff');
    hand(mA, 170, 12, '#e9f2ff');
    hand(((total * 60) % 60) / 60 * Math.PI * 2, 180, 4, '#ff6b5a');
    clockTex.needsUpdate = true;
  }

  // ---- street furniture --------------------------------------------------------
  // Scale references as much as decoration: a kerb, a bin and a bollard are objects whose
  // real size everyone already knows.
  // set back against the kerb line, where they would actually be — in the middle of the
  // pavement they simply block the view
  for (const z of [3.4, -4.5, -14, -25]) {
    const b = bollard(mat.iron);
    b.position.set(-0.72, 0, z);
    scene.add(b);
  }
  {
    // inside the near lamp's pool, where it is actually legible
    const bin = litterBin(mat.iron, mat.dark);
    bin.position.set(2.4, 0, -6.2);
    scene.add(bin);

    const grate = drainGrate(mat.iron);
    grate.position.set(-1.65, 0.021, 2.2);
    scene.add(grate);

    // Only the span between the observer and the pharmacy block is visible; a cable at
    // z = -30 would sit inside the building. 1.8 cm of tube also aliases into a dotted
    // line at this distance, so they are deliberately over-thick.
    scene.add(overheadCables(mat.iron, { x0: -26, x1: 19, y: 8.7, sag: 0.6, zs: [-6, -18] }));
  }

  // ---- traffic ----------------------------------------------------------------
  const cars = [];
  const CAR_COLORS = [0x2b3a55, 0x55232b, 0x1d2b22, 0x3a3a42, 0x4a3b1f];
  for (let i = 0; i < 5; i++) {
    const dir = i % 2 === 0 ? 1 : -1;
    let beam = null;
    if (dir > 0) {
      // only the oncoming beams are worth drawing
      const h = 13;
      beam = lightCone({ radius: 1.9, height: h, color: 0xfff0d2, intensity: 0.5, time, falloff: 1.1 });
      beam.rotation.x = -Math.PI / 2; // apex toward -z, body extending +z
      beam.position.set(0, 0.6, 2.2 + h / 2);
    }
    const g = car({ bodyColor: CAR_COLORS[i], matDark: mat.dark, beam });
    g.rotation.y = dir > 0 ? 0 : Math.PI;
    // Set ahead of the bumper and much weaker: a 260 cd source 30 cm from the car's own
    // panels turns the whole vehicle into a white box.
    const headlights = [];
    for (const sx of [-0.62, 0.62]) {
      const pl = new THREE.PointLight(0xfff2d8, 110, 20, 2);
      pl.position.set(sx, 0.6, 3.1);
      g.add(pl);
      headlights.push(pl);
    }
    g.position.set(dir > 0 ? -5.6 : -12.4, 0, -46 + i * 19);
    scene.add(g);
    cars.push({ g, dir, speed: 9 + i * 1.6, headlights, beam });
  }

  // a car parked on the observer's side, giving the near street some mass
  {
    const parked = car({ bodyColor: 0x33363d, matDark: mat.dark });
    parked.position.set(-2.7, 0, -9.5);
    parked.rotation.y = Math.PI + 0.02;
    scene.add(parked);
  }

  // ---- weather -----------------------------------------------------------------
  const rain = createRain({ time, count: 2600, radius: 17, height: 16 });
  rain.setLights(lamps.map((l) => l.sl.position));
  scene.add(rain);

  // ---- a pedestrian ------------------------------------------------------------
  const ped = new THREE.Group();
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.6, 4, 10), mat.dark);
  torso.position.y = 1.15;
  const headM = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 10), mat.dark);
  headM.position.y = 1.68;
  const legs = [-1, 1].map((s) => {
    const l = new THREE.Mesh(new THREE.CapsuleGeometry(0.09, 0.62, 4, 8), mat.dark);
    l.position.set(s * 0.12, 0.45, 0);
    return l;
  });
  ped.add(torso, headM, ...legs);
  ped.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  // On the far pavement. Walking them past the bench meant looping them straight through
  // the observer's lap, which at 1 m reads as a wall rather than a person.
  ped.position.set(-19.2, 0, -18);
  scene.add(ped);

  // ---- dust / air -------------------------------------------------------------
  const N = 1400;
  const pos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    pos[i * 3] = -24 + Math.random() * 30;
    pos[i * 3 + 1] = Math.random() * 9;
    pos[i * 3 + 2] = -50 + Math.random() * 70;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({
    color: 0xbcd0f0, size: 0.035, transparent: true, opacity: 0.5, depthWrite: false,
  }));
  scene.add(dust);

  // ---------------------------------------------------------------------------
  const base = { y: 1.25 };
  let flickerT = 0;

  // Honour the OS reduced-motion setting, live. It covers two different harms here:
  //  - photosensitivity: the failing lamp flickers at ~4.9 Hz, inside the 3-30 Hz band
  //    associated with photosensitive seizures, and the TVs flicker too;
  //  - vestibular sensitivity: head sway reaches ~14 degrees of continuous oscillation
  //    at deep sedation, which is a nausea trigger.
  // What it deliberately does NOT remove is the droop, the eyelids and the nodding: those
  // are slow, single movements rather than oscillation or flashing, and they are the
  // content of the module rather than decoration on it.
  const motionQuery = typeof matchMedia === 'function'
    ? matchMedia('(prefers-reduced-motion: reduce)')
    : null;
  let calm = !!motionQuery?.matches;
  motionQuery?.addEventListener?.('change', (e) => { calm = e.matches; });
  let tvAccum = 0;
  let dayness = 0;
  const eyeWorld = new THREE.Vector3();
  const tvTint = new THREE.Color();

  const NIGHT_FOG = new THREE.Color(0x0b1018);
  const DAY_FOG = new THREE.Color(0xbdcee2);
  const LENS_ON = new THREE.Color(0xffd9a8);
  const LENS_OFF = new THREE.Color(0x4a4640);
  const WIN_ON = new THREE.Color(0xffffff);
  const WIN_OFF = new THREE.Color(0x2f3740);

  /**
   * Cross-fade the whole scene between night and day.
   *
   * Worth saying what this is for: it is not a skin. Ambient light decides where the pupil
   * starts, and therefore how much the drug has left to take — so the same dose is a very
   * different visual experience at noon and at midnight. The lighting here and the pupil
   * baseline in pharmaco.js are two halves of the same point.
   *
   * @param {number} d 0 = night, 1 = daylight
   */
  function setDayness(d) {
    dayness = d;
    const night = 1 - d;

    // Sun well above ambient, or daylight reads as overcast: the ratio between the two
    // is what makes a scene look sunlit, not the absolute level.
    hemi.intensity = 0.45 + d * 0.95;
    hemi.color.setHSL(0.6, 0.38 - d * 0.12, 0.25 + d * 0.38);
    hemi.groundColor.setHSL(0.09, 0.1, 0.04 + d * 0.22);
    moon.intensity = 0.22 * night;
    sun.intensity = 9.5 * d;
    sun.castShadow = d > 0.05;

    skyMix.value = d;
    scene.fog.color.lerpColors(NIGHT_FOG, DAY_FOG, d);
    // Keep real haze in daylight too: it is what gives the street depth, and without it
    // you can see all the way to where the world stops.
    scene.fog.density = 0.0115 - d * 0.0042;

    // the lamps are on a photocell; in daylight they are simply off
    for (const l of lamps) {
      l.sl.intensity = 950 * night;
      l.sl.castShadow = l.shadowed && night > 0.25;
      l.cone.material.uniforms.uIntensity.value = 1.15 * night;
      l.cone.visible = night > 0.03;
    }
    lensMat.color.lerpColors(LENS_ON, LENS_OFF, d);

    // lit interiors read as plain glass once it is brighter outside than in
    winOn.color.lerpColors(WIN_ON, WIN_OFF, d);

    for (const c of cars) {
      for (const pl of c.headlights) pl.intensity = 110 * night;
      if (c.beam) {
        c.beam.material.uniforms.uIntensity.value = 0.5 * night;
        c.beam.visible = night > 0.03;
      }
    }

    // the drizzle stops; the wet ground it left behind does not
    rain.material.uniforms.uOpacity.value = 0.34 * night;
    rain.visible = night > 0.04;
    dust.material.opacity = 0.5 * (1 - d * 0.9);
  }

  /**
   * @param {number} dt wall-clock seconds
   * @param {number} simT simulated minutes since dose
   * @param {object} s physiological state
   * @param {object} pose {droop, sway, roll}
   */
  function update(dt, simT, s, pose) {
    const t = performance.now() / 1000;
    time.value = t;
    drawClock(simT);

    // traffic keeps moving even while the observer is out
    for (const c of cars) {
      c.g.position.z += c.dir * c.speed * dt;
      if (c.dir > 0 && c.g.position.z > 60) c.g.position.z = -24;
      if (c.dir < 0 && c.g.position.z < -24) c.g.position.z = 60;
    }

    // pedestrian walks the sidewalk, loops
    ped.position.z += 1.35 * dt;
    if (ped.position.z > 14) ped.position.z = -46;
    const ph = ped.position.z * 3.2;
    ped.children[2].rotation.x = Math.sin(ph) * 0.5;
    ped.children[3].rotation.x = -Math.sin(ph) * 0.5;
    ped.position.y = Math.abs(Math.sin(ph)) * 0.03;

    // one lamp with a failing ballast — a real-world flicker, useful as a strobe reference.
    // Held steady under reduced motion: see `calm` above.
    flickerT += dt;
    const f = calm ? 1 : 0.82 + 0.18 * (Math.sin(flickerT * 31) > 0.7 ? 0.2 : 1);
    lamps[2].sl.intensity = 950 * f * (1 - dayness);
    lamps[2].cone.material.uniforms.uIntensity.value = 1.15 * f * (1 - dayness);

    // televisions behind curtains. Throttled: recolouring re-uploads the instance buffer,
    // and nobody can read a TV flicker at 60 Hz from across a street anyway.
    tvAccum += dt;
    if (tvAccum > 0.08 && tvWindows.length && dayness < 0.9 && !calm) {
      tvAccum = 0;
      for (const { mesh, index } of tvWindows) {
        const k = index * 0.37;
        const v = 0.26 + 0.34 * Math.abs(Math.sin(t * (1.6 + (index % 5) * 0.45) + k));
        tvTint.setHSL(0.55 + 0.07 * Math.sin(t * 0.8 + k), 0.42, v);
        mesh.setColorAt(index, tvTint);
      }
      if (wOn.instanceColor) wOn.instanceColor.needsUpdate = true;
      if (rOn.instanceColor) rOn.instanceColor.needsUpdate = true;
    }

    dust.rotation.y += dt * 0.004;

    // ---- head pose: this is where sedation becomes embodied -----------------
    // Oscillation is damped under reduced motion; the droop is kept (see `calm`).
    const sway = pose.sway * (calm ? 0.2 : 1);
    const breath = Math.sin(t * (s.resp / 60) * Math.PI * 2) * (0.004 + 0.004 * (1 - s.sedation));
    head.position.y = base.y + breath - pose.droop * 0.26;
    head.position.x = Math.sin(t * 0.21) * 0.012 * sway;
    head.rotation.x = -pose.droop * 0.72 + Math.sin(t * 0.17) * 0.006 * sway;
    head.rotation.z = pose.roll + Math.sin(t * 0.13) * 0.004 * sway;
    // the observer is turned toward the far pavement: the sign, the clock, the traffic
    head.rotation.y = 0.26 + Math.sin(t * 0.09) * 0.03 * sway;

    // The mirror needs this frame's transforms, not last frame's.
    scene.updateMatrixWorld(true);

    // keep the rain volume centred on the observer
    camera.getWorldPosition(eyeWorld);
    rain.setCenter(eyeWorld);

    reflector.update(renderer, scene, camera);
  }

  function setSize(w, h) {
    reflector.setSize(Math.min(1280, w), Math.min(1280, h));
  }

  setDayness(0);

  return { scene, camera, update, setSize, setDayness };
}
