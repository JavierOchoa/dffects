/**
 * props.js — street furniture.
 *
 * These exist for two reasons beyond decoration. They are shadow casters, so the lamps
 * have something to prove themselves against; and they are *scale references* — a kerb, a
 * bin and a bollard are objects whose real size everyone knows, which is what lets a
 * viewer read the street as a place rather than as geometry.
 *
 * Every builder returns an Object3D with shadow flags already set, and leaves placement
 * to the caller.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const shadowed = (obj, { cast = true, receive = true } = {}) => {
  obj.traverse((o) => {
    if (o.isMesh) { o.castShadow = cast; o.receiveShadow = receive; }
  });
  return obj;
};

/** Cast-iron bollard: shaft, collar, domed cap. */
export function bollard(mat) {
  const parts = [
    new THREE.CylinderGeometry(0.085, 0.105, 0.86, 12).translate(0, 0.43, 0),
    new THREE.CylinderGeometry(0.115, 0.115, 0.06, 12).translate(0, 0.72, 0),
    new THREE.SphereGeometry(0.088, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 0.86, 0),
  ];
  return shadowed(new THREE.Mesh(mergeGeometries(parts), mat));
}

/** Litter bin: perforated drum on a post, with a dark mouth that reads as an opening. */
export function litterBin(matMetal, matDark) {
  const g = new THREE.Group();
  const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.24, 0.72, 16, 1, true), matMetal);
  drum.position.y = 0.76;
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.025, 6, 18), matMetal);
  rim.position.y = 1.12;
  rim.rotation.x = Math.PI / 2;
  // a dark interior disc so the open top does not show the sky through it
  const mouth = new THREE.Mesh(new THREE.CircleGeometry(0.27, 16), matDark);
  mouth.position.y = 1.06;
  mouth.rotation.x = -Math.PI / 2;
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.42, 8), matMetal);
  post.position.y = 0.21;
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 0.05, 12), matMetal);
  base.position.y = 0.025;
  g.add(drum, rim, mouth, post, base);
  return shadowed(g);
}

/** Gully grate set into the kerb line. Flat, so it only ever receives. */
export function drainGrate(matMetal) {
  const parts = [
    new THREE.BoxGeometry(0.62, 0.04, 0.44).translate(0, 0, 0),
  ];
  for (let i = 0; i < 5; i++) {
    parts.push(new THREE.BoxGeometry(0.5, 0.05, 0.035).translate(0, 0.012, -0.15 + i * 0.075));
  }
  const m = new THREE.Mesh(mergeGeometries(parts), matMetal);
  return shadowed(m, { cast: false, receive: true });
}

/**
 * Overhead cables strung across the street. A catenary, not a straight line — the sag is
 * the whole reason a cable reads as a cable, and it breaks up an otherwise empty sky.
 */
export function overheadCables(mat, { x0, x1, y, sag, zs }) {
  const g = new THREE.Group();
  for (const z of zs) {
    const pts = [];
    for (let i = 0; i <= 12; i++) {
      const t = i / 12;
      const x = x0 + (x1 - x0) * t;
      // cosh profile normalised so the ends sit at y and the middle at y - sag
      const u = (t - 0.5) * 2;
      pts.push(new THREE.Vector3(x, y - sag * (1 - Math.cosh(u * 1.3) / Math.cosh(1.3)) - sag, z));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.035, 5, false), mat);
    // thin geometry in a shadow map is all acne and no benefit
    tube.castShadow = false;
    tube.receiveShadow = false;
    g.add(tube);
  }
  return g;
}

/**
 * A car. `beam` is injected rather than imported so props.js stays free of the
 * volumetric module.
 */
export function car({ bodyColor, matDark, beam = null, taillights = true }) {
  const g = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color: bodyColor, roughness: 0.26, metalness: 0.55 });

  const body = new THREE.Mesh(new THREE.BoxGeometry(1.9, 1.25, 4.3), paint);
  body.position.y = 0.75;
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.62, 1.95), matDark);
  cabin.position.set(0, 1.44, -0.2);
  g.add(body, cabin);

  for (const sz of [-1, 1]) {
    for (const sx of [-1, 1]) {
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.33, 0.22, 14), matDark);
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(sx * 0.95, 0.33, sz * 1.45);
      g.add(wheel);
    }
  }

  shadowed(g, { cast: true, receive: true });

  // lamps are emissive and must not be shadow casters
  const addLamp = (color, x, z) => {
    const m = new THREE.Mesh(
      new THREE.BoxGeometry(0.3, 0.18, 0.1),
      new THREE.MeshBasicMaterial({ color, toneMapped: false }),
    );
    m.position.set(x, 0.62, z);
    g.add(m);
    return m;
  };
  if (taillights) {
    for (const sx of [-0.62, 0.62]) addLamp(0xff4430, sx, -2.15);
  }
  for (const sx of [-0.62, 0.62]) addLamp(0xfff2d8, sx, 2.15);

  if (beam) g.add(beam);
  return g;
}
