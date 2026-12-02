/**
 * rain.js — light drizzle, as one instanced draw call.
 *
 * Two details do most of the work:
 *
 *  1. The volume follows the observer. A fixed rain box either covers the whole map (most
 *     of it wasted) or runs out at the edges; a box parented to the camera keeps every
 *     droplet where it can be seen.
 *
 *  2. Rain at night is only visible where something lights it. A uniform grey veil reads
 *     as fog, not rain — what you actually see is streaks igniting as they cross a lamp
 *     beam. So each streak is shaded by its distance to the nearest few light sources,
 *     which also ties the rain into the same pools of light the pupil model works against.
 */
import * as THREE from 'three';

const MAX_LIGHTS = 8;

const vertexShader = /* glsl */ `
  attribute vec3 iOffset;
  attribute vec2 iRand;     // x: speed jitter, y: length jitter

  uniform float uTime;
  uniform float uSpeed;
  uniform float uHeight;
  uniform float uRadius;
  uniform vec3  uCenter;
  uniform vec3  uLights[ ${MAX_LIGHTS} ];
  uniform float uLightCount;
  uniform float uWind;

  varying float vAlpha;
  varying float vLit;

  void main() {
    float spd = uSpeed * ( 0.78 + iRand.x * 0.55 );

    // fall and wrap within the volume
    float y = mod( iOffset.y - uTime * spd, uHeight );
    vec3 base = uCenter + vec3(
      iOffset.x + y * uWind,
      y - uHeight * 0.3,
      iOffset.z
    );

    // billboard about the vertical axis so streaks always face the viewer edge-on
    vec3 toCam = cameraPosition - base;
    toCam.y = 0.0;
    vec3 right = normalize( cross( vec3( 0.0, 1.0, 0.0 ), normalize( toCam ) ) );

    // Drizzle, not a downpour: a streak is the distance a drop falls in one exposure,
    // and at a couple of metres even 30 cm already spans a sixth of the frame.
    float len = 0.11 + iRand.y * 0.26;
    vec3 world = base
      + right * position.x * 0.018
      + vec3( 0.0, position.y * len, 0.0 );

    // How much light this droplet is falling through.
    float lit = 0.015;
    for ( int i = 0; i < ${MAX_LIGHTS}; i++ ) {
      if ( float( i ) >= uLightCount ) break;
      float d = distance( base, uLights[ i ] );
      lit += 2.4 / ( 1.0 + d * d * 0.22 );
    }
    vLit = clamp( lit, 0.0, 1.6 );

    float d = length( cameraPosition - base );
    // near fade stops streaks smearing across the whole frame; far fade hides the wrap
    vAlpha = smoothstep( 1.6, 5.0, d ) * ( 1.0 - smoothstep( uRadius * 0.55, uRadius, d ) );

    gl_Position = projectionMatrix * viewMatrix * vec4( world, 1.0 );
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vAlpha;
  varying float vLit;

  void main() {
    float a = vAlpha * vLit * uOpacity;
    if ( a < 0.002 ) discard;
    gl_FragColor = vec4( uColor * vLit, a );
  }
`;

/**
 * @param {object} opts
 * @param {{value:number}} opts.time shared elapsed-seconds uniform
 * @param {number} opts.count droplets
 * @param {number} opts.radius horizontal half-extent of the volume
 * @param {number} opts.height vertical extent; droplets wrap over this
 */
export function createRain({
  time, count = 2600, radius = 16, height = 15, speed = 19, opacity = 0.34, wind = -0.08,
} = {}) {
  const geo = new THREE.InstancedBufferGeometry();
  const quad = new THREE.PlaneGeometry(1, 1);
  geo.index = quad.index;
  geo.attributes.position = quad.attributes.position;
  geo.attributes.uv = quad.attributes.uv;

  const offsets = new Float32Array(count * 3);
  const rands = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    // rejection-free disc sampling: sqrt keeps the density uniform
    const a = Math.random() * Math.PI * 2;
    const r = Math.sqrt(Math.random()) * radius;
    offsets[i * 3] = Math.cos(a) * r;
    offsets[i * 3 + 1] = Math.random() * height;
    offsets[i * 3 + 2] = Math.sin(a) * r;
    rands[i * 2] = Math.random();
    rands[i * 2 + 1] = Math.random();
  }
  geo.setAttribute('iOffset', new THREE.InstancedBufferAttribute(offsets, 3));
  geo.setAttribute('iRand', new THREE.InstancedBufferAttribute(rands, 2));
  geo.instanceCount = count;

  const lights = Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3());

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: time,
      uSpeed: { value: speed },
      uHeight: { value: height },
      uRadius: { value: radius },
      uCenter: { value: new THREE.Vector3() },
      uLights: { value: lights },
      uLightCount: { value: 0 },
      uWind: { value: wind },
      uColor: { value: new THREE.Color(0xc9d8f0) },
      uOpacity: { value: opacity },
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
  mesh.frustumCulled = false; // the vertex shader relocates every instance
  mesh.renderOrder = 9;

  /** Point the shader at the lamps that matter for this frame. */
  mesh.setLights = (positions) => {
    const n = Math.min(positions.length, MAX_LIGHTS);
    for (let i = 0; i < n; i++) lights[i].copy(positions[i]);
    mat.uniforms.uLightCount.value = n;
  };

  mesh.setCenter = (v) => {
    // quantise so the volume does not shimmer as the head sways
    mat.uniforms.uCenter.value.set(Math.round(v.x), 0, Math.round(v.z));
  };

  return mesh;
}
