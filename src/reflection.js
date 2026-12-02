/**
 * reflection.js — planar reflection, decoupled from the material that uses it.
 *
 * three's bundled Reflector draws itself with a raw ShaderMaterial, which would cost us
 * all of the PBR lighting, shadows and fog on the ground. We only want its *camera maths*:
 * mirror the view camera through the plane, render the scene into a target, and hand back
 * a texture plus the matrix that projects world space into it. The ground then stays an
 * ordinary MeshStandardMaterial with the reflection mixed in.
 *
 * Mirror camera and oblique near-plane clipping follow Lengyel's method, as used by
 * three/examples/jsm/objects/Reflector.js.
 */
import * as THREE from 'three';

export class PlanarReflector {
  /**
   * @param {object} opts
   * @param {THREE.Object3D} opts.plane object whose matrixWorld defines the mirror plane
   *   (local +Z is the plane normal, matching PlaneGeometry)
   * @param {THREE.Object3D[]} opts.hide objects to suppress while rendering the reflection
   */
  constructor({ plane, hide = [], width = 1024, height = 1024, clipBias = 0.003 } = {}) {
    this.plane = plane;
    this.hide = hide;
    this.clipBias = clipBias;

    this.target = new THREE.WebGLRenderTarget(width, height, {
      samples: 4,
      type: THREE.HalfFloatType,
      colorSpace: THREE.LinearSRGBColorSpace,
    });
    this.texture = this.target.texture;
    this.textureMatrix = new THREE.Matrix4();
    this.camera = new THREE.PerspectiveCamera();

    this._reflectorPlane = new THREE.Plane();
    this._normal = new THREE.Vector3();
    this._planePos = new THREE.Vector3();
    this._camPos = new THREE.Vector3();
    this._rotation = new THREE.Matrix4();
    this._lookAt = new THREE.Vector3();
    this._view = new THREE.Vector3();
    this._target = new THREE.Vector3();
    this._clipPlane = new THREE.Vector4();
    this._q = new THREE.Vector4();
  }

  setSize(w, h) {
    this.target.setSize(Math.max(2, w | 0), Math.max(2, h | 0));
  }

  /** Render the mirrored view. Call once per frame, before the main render. */
  update(renderer, scene, camera) {
    const {
      _normal: normal, _planePos: planePos, _camPos: camPos, _rotation: rotation,
      _lookAt: lookAt, _view: view, _target: target, _clipPlane: clipPlane, _q: q,
    } = this;
    const virtual = this.camera;

    planePos.setFromMatrixPosition(this.plane.matrixWorld);
    camPos.setFromMatrixPosition(camera.matrixWorld);

    rotation.extractRotation(this.plane.matrixWorld);
    normal.set(0, 0, 1).applyMatrix4(rotation);

    view.subVectors(planePos, camPos);
    if (view.dot(normal) > 0) return; // camera is behind the mirror

    view.reflect(normal).negate().add(planePos);

    rotation.extractRotation(camera.matrixWorld);
    lookAt.set(0, 0, -1).applyMatrix4(rotation).add(camPos);
    target.subVectors(planePos, lookAt).reflect(normal).negate().add(planePos);

    virtual.position.copy(view);
    virtual.up.set(0, 1, 0).applyMatrix4(rotation).reflect(normal);
    virtual.lookAt(target);
    virtual.far = camera.far;
    virtual.updateMatrixWorld();
    virtual.projectionMatrix.copy(camera.projectionMatrix);

    // world space -> reflection-texture space (projective)
    this.textureMatrix.set(
      0.5, 0.0, 0.0, 0.5,
      0.0, 0.5, 0.0, 0.5,
      0.0, 0.0, 0.5, 0.5,
      0.0, 0.0, 0.0, 1.0,
    );
    this.textureMatrix.multiply(virtual.projectionMatrix);
    this.textureMatrix.multiply(virtual.matrixWorldInverse);

    // Oblique near plane: clip everything behind the mirror so objects between the camera
    // and the surface cannot leak into the reflection.
    this._reflectorPlane
      .setFromNormalAndCoplanarPoint(normal, planePos)
      .applyMatrix4(virtual.matrixWorldInverse);
    const p = this._reflectorPlane;
    clipPlane.set(p.normal.x, p.normal.y, p.normal.z, p.constant);

    const proj = virtual.projectionMatrix;
    q.x = (Math.sign(clipPlane.x) + proj.elements[8]) / proj.elements[0];
    q.y = (Math.sign(clipPlane.y) + proj.elements[9]) / proj.elements[5];
    q.z = -1.0;
    q.w = (1.0 + proj.elements[10]) / proj.elements[14];
    clipPlane.multiplyScalar(2.0 / clipPlane.dot(q));
    proj.elements[2] = clipPlane.x;
    proj.elements[6] = clipPlane.y;
    proj.elements[10] = clipPlane.z + 1.0 - this.clipBias;
    proj.elements[14] = clipPlane.w;

    // ---- render -------------------------------------------------------------
    const prevTarget = renderer.getRenderTarget();
    const prevXr = renderer.xr.enabled;
    const prevShadow = renderer.shadowMap.autoUpdate;
    const vis = this.hide.map((o) => o.visible);

    this.hide.forEach((o) => { o.visible = false; });
    renderer.xr.enabled = false;
    renderer.shadowMap.autoUpdate = false; // reuse the shadow maps from the main pass

    renderer.setRenderTarget(this.target);
    renderer.state.buffers.depth.setMask(true);
    if (renderer.autoClear === false) renderer.clear();
    renderer.render(scene, virtual);

    this.hide.forEach((o, i) => { o.visible = vis[i]; });
    renderer.xr.enabled = prevXr;
    renderer.shadowMap.autoUpdate = prevShadow;
    renderer.setRenderTarget(prevTarget);
  }

  dispose() {
    this.target.dispose();
  }
}

/**
 * Patch a MeshStandardMaterial so the surface behaves like wet ground:
 * darker and smoother where water stands, with a Fresnel-weighted planar reflection.
 *
 * Wet asphalt is dark because water fills the surface pores and light that would have
 * scattered back out is instead refracted into the film — so albedo drops *and* roughness
 * collapses at the same time. Both, together, are what reads as "wet".
 *
 * @param {THREE.MeshStandardMaterial} material
 * @param {object} opts
 * @param {PlanarReflector} opts.reflector
 * @param {THREE.Texture} opts.wetMask standing water, sampled in world XZ
 * @param {THREE.Texture} opts.ripple scrolling normal noise
 * @param {{value:number}} opts.time shared elapsed-seconds uniform
 * @param {number} opts.damp 0..1 uniform film over the whole surface — darkens it and adds a
 *   weak sheen, but it stays diffuse. This is most of a wet street.
 * @param {number} opts.puddle 0..1 strength of the standing water in the mask, which is the
 *   only place actual mirroring happens.
 * @param {number} opts.maskScale world units per mask tile
 */
export function makeWet(material, { reflector, wetMask, ripple, time, damp = 0.5, puddle = 1, maskScale = 0.02 }) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.tReflect = { value: reflector.texture };
    shader.uniforms.uReflectMatrix = { value: reflector.textureMatrix };
    shader.uniforms.tWet = { value: wetMask };
    shader.uniforms.tRipple = { value: ripple };
    shader.uniforms.uTime = time;
    shader.uniforms.uDamp = { value: damp };
    shader.uniforms.uPuddle = { value: puddle };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
        uniform mat4 uReflectMatrix;
        varying vec4 vReflectUv;
        varying vec3 vWorldPos;`,
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `#include <begin_vertex>
        vec4 wPos = modelMatrix * vec4( position, 1.0 );
        vWorldPos = wPos.xyz;
        vReflectUv = uReflectMatrix * wPos;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
        uniform sampler2D tReflect;
        uniform sampler2D tWet;
        uniform sampler2D tRipple;
        uniform float uTime;
        uniform float uDamp;
        uniform float uPuddle;
        varying vec4 vReflectUv;
        varying vec3 vWorldPos;
        float wetFilm;   // uniform damp sheen
        float wetPool;   // standing water

        vec2 hash22( vec2 p ) {
          vec3 a = fract( vec3( p.xyx ) * vec3( 0.1031, 0.1030, 0.0973 ) );
          a += dot( a, a.yzx + 33.33 );
          return fract( ( a.xx + a.yz ) * a.zy );
        }

        // Rings expanding from impact points, one drop per grid cell. Only the 2x2 cells
        // around the sample are visited, which is enough because a ring never outlives
        // its own cell.
        float rainRings( vec2 p, float t ) {
          vec2 cell = floor( p );
          float sum = 0.0;
          for ( int j = 0; j <= 1; j++ ) {
            for ( int i = 0; i <= 1; i++ ) {
              vec2 c = cell + vec2( float( i ), float( j ) );
              vec2 h = hash22( c );
              float phase = fract( t * 0.55 + h.x );
              float d = distance( p, c + 0.15 + h * 0.7 );
              float r = phase * 0.62;
              // a thin crest that expands and dies
              float crest = exp( -abs( d - r ) * 22.0 ) * ( 1.0 - phase ) * ( 1.0 - phase );
              sum += crest * sin( ( d - r ) * 52.0 );
            }
          }
          return sum;
        }`
      )
      // water darkens the albedo
      .replace(
        '#include <map_fragment>',
        /* glsl */ `#include <map_fragment>
        wetPool = uPuddle * texture2D( tWet, vWorldPos.xz * ${maskScale.toFixed(5)} ).r;
        wetFilm = max( uDamp, wetPool );
        // water fills the surface pores, so light that would have scattered back out is
        // refracted into the film instead: wet ground is darker ground
        diffuseColor.rgb *= mix( 1.0, 0.62, wetFilm ) * mix( 1.0, 0.62, wetPool );`,
      )
      // ...and flattens it, which is what produces the long specular streaks from the lamps
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `#include <roughnessmap_fragment>
        roughnessFactor = mix( roughnessFactor, 0.34, wetFilm );
        roughnessFactor = mix( roughnessFactor, 0.045, wetPool );`,
      )
      // reflection goes in before fog, so distance haze applies to it too
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
        {
          vec2 ruv = vReflectUv.xy / max( vReflectUv.w, 1e-4 );

          vec2 r1 = texture2D( tRipple, vWorldPos.xz * 0.11 + vec2( uTime * 0.013, uTime * 0.021 ) ).xy;
          vec2 r2 = texture2D( tRipple, vWorldPos.xz * 0.06 - vec2( uTime * 0.008, uTime * 0.015 ) ).xy;
          ruv += ( ( r1 - 0.5 ) + ( r2 - 0.5 ) ) * 0.013 * wetPool;

          // rain striking standing water — skipped entirely on dry ground
          if ( wetPool > 0.02 ) {
            float rings = rainRings( vWorldPos.xz * 1.35, uTime );
            ruv += vec2( rings ) * 0.004 * wetPool;
            outgoingLight += vec3( 0.55, 0.60, 0.72 ) * abs( rings ) * 0.03 * wetPool;
          }

          // Asphalt stays rough under the film, so its reflection is a smear, not an image.
          // The blur widens with distance, which also stops the far road aliasing to sparkle.
          float dist = length( vViewPosition );
          float spread = ( 0.0022 + dist * 0.00035 ) * mix( 3.2, 0.6, wetPool );
          // diagonal taps: an axis-aligned cross smears window grids into vertical bars
          vec2 dA = vec2( spread, spread * 1.5 );
          vec2 dB = vec2( spread, -spread * 1.5 );
          vec3 refl  = texture2D( tReflect, clamp( ruv, 0.002, 0.998 ) ).rgb * 0.28;
          refl += texture2D( tReflect, clamp( ruv + dA, 0.002, 0.998 ) ).rgb * 0.18;
          refl += texture2D( tReflect, clamp( ruv - dA, 0.002, 0.998 ) ).rgb * 0.18;
          refl += texture2D( tReflect, clamp( ruv + dB, 0.002, 0.998 ) ).rgb * 0.18;
          refl += texture2D( tReflect, clamp( ruv - dB, 0.002, 0.998 ) ).rgb * 0.18;
          refl = min( refl, vec3( 3.0 ) ); // clip fireflies from the emissive sources

          // Schlick: water is barely reflective head-on and a mirror at grazing angles,
          // which is why a wet street only lights up in the distance.
          vec3 V = normalize( vViewPosition );
          float f = pow( 1.0 - clamp( dot( normalize( normal ), V ), 0.0, 1.0 ), 5.0 );
          // a damp film scatters most of what it reflects; only true pools mirror
          outgoingLight += refl * ( 0.02 + 0.98 * f ) * ( wetPool * 0.8 + wetFilm * 0.05 );
        }
        #include <opaque_fragment>`,
      );

    material.userData.shader = shader;
  };
  // force a recompile if the material was already used
  material.needsUpdate = true;
  return material;
}
