/**
 * volumetric.js — the visible beam of a light in damp night air.
 *
 * A real volumetric would ray-march the shadow map. This instead draws the cone's surface
 * and shades it by how far a view ray travels through the volume, which for a cone or
 * cylinder is proportional to |dot(N, V)|: head-on through the middle the chord is longest,
 * at the silhouette it approaches zero. The result is a soft body with no hard outline, at
 * the cost of one additive draw call and no depth writes.
 *
 * This matters beyond looks: the beams give the pupil model something to be *wrong* about.
 * Miosis and the glare term in the eye pass are far more legible against visible light
 * cones than against bare point sources.
 */
import * as THREE from 'three';

const vertexShader = /* glsl */ `
  varying vec3 vNormalW;
  varying vec3 vViewW;
  varying float vAxis; // 0 at the wide end, 1 at the apex

  uniform float uHeight;

  void main() {
    vec4 world = modelMatrix * vec4( position, 1.0 );
    vNormalW = normalize( mat3( modelMatrix ) * normal );
    vViewW = cameraPosition - world.xyz;
    vAxis = clamp( position.y / uHeight + 0.5, 0.0, 1.0 );
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const fragmentShader = /* glsl */ `
  varying vec3 vNormalW;
  varying vec3 vViewW;
  varying float vAxis;

  uniform vec3 uColor;
  uniform float uIntensity;
  uniform float uTime;
  uniform float uFalloff;

  void main() {
    vec3 V = normalize( vViewW );

    // chord length through the cone, approximated by the facing ratio
    float chord = abs( dot( normalize( vNormalW ), V ) );
    chord = pow( chord, 1.45 );

    // brightest at the source, dissolving before it reaches the ground so the cone
    // never shows a hard rim where it intersects the pavement
    float along = pow( vAxis, uFalloff );
    float base = smoothstep( 0.0, 0.22, vAxis );

    // the air is not homogeneous
    float drift = 0.92 + 0.08 * sin( uTime * 0.6 + vAxis * 7.0 );

    float a = chord * along * base * drift * uIntensity;

    // distance fade keeps far-away lamps from stacking into a haze wall
    a *= 1.0 / ( 1.0 + length( vViewW ) * 0.02 );

    gl_FragColor = vec4( uColor * a, a );
  }
`;

/**
 * @param {object} opts
 * @param {number} opts.radius radius at the wide (far) end
 * @param {number} opts.height apex-to-base distance
 * @param {number|string} opts.color
 * @param {number} opts.intensity
 * @param {{value:number}} opts.time shared elapsed-seconds uniform
 * @param {number} opts.falloff higher = light dies off faster from the source
 * @returns {THREE.Mesh} apex at local +height/2, base at -height/2
 */
export function lightCone({ radius, height, color, intensity = 1, time, falloff = 1.6 }) {
  const geo = new THREE.ConeGeometry(radius, height, 22, 1, true);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(color) },
      uIntensity: { value: intensity },
      uHeight: { value: height },
      uFalloff: { value: falloff },
      uTime: time,
    },
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 10; // after opaque geometry
  mesh.matrixAutoUpdate = true;
  return mesh;
}
