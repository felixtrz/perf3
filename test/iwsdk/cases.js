/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

// Browser-side tests of the perf3 (IWSDK) fork changes (run by run.js in headless Chrome, once per backend
// and per perf mode: fast = default, verify = fast and original change detection side by side, original = every
// perf group off). Results: window.__tests.

import * as T from 'three/webgpu';
import {
	uniform,
	frameGroup,
	reference,
	texture as textureNode,
	positionLocal,
	uv,
} from 'three/tsl';

const q = new URLSearchParams( location.search );
const backend = q.get( 'backend' ) || 'webgpu';
const only = q.get( 'case' );
const mode = q.get( 'mode' ) || 'fast';

// refresh types (RenderObjectRefreshType): 0 none, 1 shared, 2 full
const SHARED = 1;
const FULL = 2;
// round 2: transform refreshes (only the world matrix changed), without/with the shared refresh
const TRANSFORM = 3;
const SHARED_TRANSFORM = 5;
// expectation for mutations of the world matrix: a full or a transform refresh
const MOVED = 'moved';

const state = { done: false, mode, backend, results: [], info: {} };
window.__tests = state;

const cases = [];
const test = ( name, fn, { webgpuOnly = false } = {} ) =>
	cases.push( { name, fn, webgpuOnly } );

class AssertionError extends Error {}
function assert( condition, message ) {

	if ( ! condition ) throw new AssertionError( message );

}

async function makeRenderer( parameters = {} ) {

	const renderer = new T.WebGPURenderer( {
		antialias: false,
		alpha: false,
		forceWebGL: backend === 'webgl',
		...parameters,
	} );
	renderer.setPixelRatio( 1 );
	renderer.setSize( 64, 64 );
	await renderer.init();
	return renderer;

}

// Records the strongest refresh type NodeManager.needsRefresh() returned per 3D object during the next renders.
function spyRefresh( renderer ) {

	const nodes = renderer._nodes;
	const original = nodes.needsRefresh;
	const types = new Map();
	nodes.needsRefresh = function ( renderObject ) {

		const type = original.call( this, renderObject );
		types.set(
			renderObject.object,
			Math.max( types.get( renderObject.object ) ?? - 1, type ),
		);
		return type;

	};

	return {
		reset: () => types.clear(),
		type: ( object ) => types.get( object ) ?? - 1,
	};

}

function standardScene(
	material,
	geometry = new T.BoxGeometry( 1, 1, 1 ),
	ObjectClass = T.Mesh,
) {

	const scene = new T.Scene();
	scene.add( new T.AmbientLight( 0xffffff, 0.5 ) );
	const light = new T.DirectionalLight( 0xffffff, 1.5 );
	light.position.set( 1, 2, 3 );
	scene.add( light );
	const object = new ObjectClass( geometry, material );
	object.position.z = - 3;
	scene.add( object );
	// a second object with its own material, so the target is not the first render object of its observer
	const other = new T.Mesh(
		new T.BoxGeometry( 0.2, 0.2, 0.2 ),
		new T.MeshStandardMaterial( { color: 0x336699 } ),
	);
	other.position.set( 1, 1, - 4 );
	scene.add( other );
	const camera = new T.PerspectiveCamera( 60, 1, 0.1, 100 );
	return { scene, camera, object, light, other };

}

function makeTexture() {

	const data = new Uint8Array( 4 * 4 * 4 );
	for ( let i = 0; i < data.length; i ++ ) data[ i ] = ( i * 37 ) & 255;
	const texture = new T.DataTexture( data, 4, 4 );
	texture.needsUpdate = true;
	return texture;

}

// Applies each mutation, renders once and expects a FULL refresh of the target (or `expect`), then expects the render
// object to settle: no refresh by the second render after the change. (A change that rebuilds the render object, such
// as material.needsUpdate, refreshes twice in three: the new render object's first render returns FULL before the
// material is checked, the next one sees the material change.)
async function mutations( ctx, list ) {

	const { renderer, scene, camera, object } = ctx;
	const spy = spyRefresh( renderer );
	for ( let i = 0; i < 3; i ++ ) renderer.render( scene, camera );
	const failures = [];
	for ( const [ label, mutate, expect = FULL ] of list ) {

		mutate( ctx );
		spy.reset();
		renderer.render( scene, camera );
		const type = spy.type( object );
		const ok =
      expect === FULL
      	? type === FULL
      	: expect === MOVED
      		? type === FULL || type === TRANSFORM || type === SHARED_TRANSFORM
      		: type <= expect;
		if ( ! ok )
			failures.push(
				`${label}: refresh ${type}, expected ${expect === FULL ? 'FULL' : expect === MOVED ? 'FULL or transform' : '<= ' + expect}`,
			);
		renderer.render( scene, camera );
		spy.reset();
		renderer.render( scene, camera );
		const again = spy.type( object );
		if ( again > SHARED )
			failures.push( `${label}: refreshed again without a change (${again})` );

	}

	assert( failures.length === 0, failures.join( '; ' ) );
	return list.length;

}

function verifyStats( renderer ) {

	const stats = renderer.iwsdkPerf?.verifyStats;
	if ( mode !== 'verify' ) return null;
	assert(
		stats !== null && stats !== undefined,
		'verify mode recorded no checks',
	);
	assert(
		stats.missed === 0,
		`fast change detection missed ${stats.missed} refreshes: ${JSON.stringify( stats.misses.slice( 0, 5 ) )}`,
	);
	const result = { checks: stats.checks, extra: stats.extra };
	// transform/partial refreshes and weaker fast refreshes checked against the full update (round 2)
	for ( const key of [ 'planChecks', 'refreshChecks' ] )
		if ( stats[ key ] ) result[ key ] = stats[ key ];
	return result;

}

// ------------------------------------------------------------------------------------------------------------------
// Change detection: every kind of material, geometry, object and scene change refreshes the render object.

test( 'MeshStandardMaterial: primitives, colors, vectors, euler', async () => {

	const renderer = await makeRenderer();
	const material = new T.MeshStandardMaterial( {
		color: 0x8899aa,
		roughness: 0.5,
		metalness: 0.1,
	} );
	const ctx = { renderer, ...standardScene( material ) };
	const n = await mutations( ctx, [
		[ 'roughness', () => ( material.roughness = 0.3 ) ],
		[ 'metalness', () => ( material.metalness = 0.7 ) ],
		[ 'opacity', () => ( material.opacity = 0.5 ) ],
		[ 'emissiveIntensity', () => ( material.emissiveIntensity = 2 ) ],
		[ 'envMapIntensity', () => ( material.envMapIntensity = 0.5 ) ],
		[ 'aoMapIntensity', () => ( material.aoMapIntensity = 0.5 ) ],
		[ 'lightMapIntensity', () => ( material.lightMapIntensity = 2 ) ],
		[ 'bumpScale', () => ( material.bumpScale = 2 ) ],
		[ 'displacementScale', () => ( material.displacementScale = 2 ) ],
		[ 'displacementBias', () => ( material.displacementBias = 0.1 ) ],
		[ 'alphaTest (accessor)', () => ( material.alphaTest = 0.25 ) ],
		[ 'alphaTest again', () => ( material.alphaTest = 0.5 ) ],
		[ 'color.setHex', () => material.color.setHex( 0x00ff00 ) ],
		[ 'color.r field', () => ( material.color.r = 0.1 ) ],
		[ 'emissive.setRGB', () => material.emissive.setRGB( 0.2, 0.1, 0 ) ],
		[ 'normalScale.set', () => material.normalScale.set( 2, 2 ) ],
		[ 'envMapRotation.y', () => ( material.envMapRotation.y = 1 ) ],
		[
			'color identity, same value',
			() => ( material.color = material.color.clone() ),
			mode === 'original' ? SHARED : FULL,
		],
		[ 'color.g after identity swap', () => ( material.color.g = 0.9 ) ],
		[ 'same value assigned', () => ( material.roughness = 0.3 ), SHARED ],
		[ 'wireframe', () => ( material.wireframe = true ) ],
	] );
	return { mutations: n, verify: verifyStats( renderer ) };

} );

test( 'textures: assignment, version, transform, dispose', async () => {

	const renderer = await makeRenderer();
	const material = new T.MeshStandardMaterial( { color: 0xffffff } );
	const texture = makeTexture();
	const ctx = { renderer, ...standardScene( material ) };
	const n = await mutations( ctx, [
		[
			'map assigned',
			() => {

				material.map = texture;
				material.needsUpdate = true;

			},
		],
		[ 'texture.needsUpdate', () => ( texture.needsUpdate = true ) ],
		[ 'offset.x', () => ( texture.offset.x = 0.5 ) ],
		[ 'repeat.set', () => texture.repeat.set( 2, 2 ) ],
		[ 'center.set', () => texture.center.set( 0.5, 0.5 ) ],
		[ 'rotation', () => ( texture.rotation = 1 ) ],
		[
			'matrix (matrixAutoUpdate off)',
			() => {

				texture.matrixAutoUpdate = false;
				texture.matrix.setUvTransform( 0.1, 0, 1, 1, 0, 0, 0 );

			},
		],
		[ 'texture dispose', () => texture.dispose() ],
		[
			'map removed',
			() => {

				material.map = null;
				material.needsUpdate = true;

			},
		],
	] );
	return { mutations: n, verify: verifyStats( renderer ) };

} );

test( 'MeshPhysicalMaterial: accessors and physical properties', async () => {

	const renderer = await makeRenderer();
	const material = new T.MeshPhysicalMaterial( { color: 0x8899aa } );
	const ctx = { renderer, ...standardScene( material ) };
	const n = await mutations( ctx, [
		[ 'clearcoat on', () => ( material.clearcoat = 1 ) ],
		[ 'clearcoat value', () => ( material.clearcoat = 0.5 ) ],
		[ 'sheen on', () => ( material.sheen = 1 ) ],
		[ 'sheen value', () => ( material.sheen = 0.5 ) ],
		[ 'iridescence on', () => ( material.iridescence = 1 ) ],
		[ 'iridescence value', () => ( material.iridescence = 0.5 ) ],
		[ 'anisotropy on', () => ( material.anisotropy = 1 ) ],
		[ 'anisotropy value', () => ( material.anisotropy = 0.5 ) ],
		[ 'transmission on', () => ( material.transmission = 1 ) ],
		[ 'transmission value', () => ( material.transmission = 0.5 ) ],
		[ 'dispersion on', () => ( material.dispersion = 1 ) ],
		[ 'dispersion value', () => ( material.dispersion = 0.5 ) ],
		[ 'sheenColor', () => material.sheenColor.setHex( 0xff0000 ) ],
		[ 'clearcoatNormalScale', () => material.clearcoatNormalScale.set( 0.5, 0.5 ) ],
		[ 'specularColor', () => material.specularColor.setHex( 0x00ff00 ) ],
		[ 'attenuationColor', () => material.attenuationColor.setHex( 0x0000ff ) ],
		[ 'thickness', () => ( material.thickness = 2 ) ],
		[ 'ior', () => ( material.ior = 1.2 ) ],
		[ 'specularIntensity', () => ( material.specularIntensity = 0.5 ) ],
		[ 'sheenRoughness', () => ( material.sheenRoughness = 0.3 ) ],
		[ 'clearcoatRoughness', () => ( material.clearcoatRoughness = 0.3 ) ],
		[ 'iridescenceIOR', () => ( material.iridescenceIOR = 1.5 ) ],
		[ 'attenuationDistance', () => ( material.attenuationDistance = 2 ) ],
		[ 'anisotropyRotation', () => ( material.anisotropyRotation = 1 ) ],
	] );
	return { mutations: n, verify: verifyStats( renderer ) };

} );

test( 'other material classes', async () => {

	const renderer = await makeRenderer();
	const results = [];
	const basic = new T.MeshBasicMaterial( { color: 0x445566 } );
	results.push(
		await mutations( { renderer, ...standardScene( basic ) }, [
			[ 'basic color', () => basic.color.setHex( 0xffffff ) ],
			[ 'basic opacity', () => ( basic.opacity = 0.4 ) ],
			[ 'basic reflectivity', () => ( basic.reflectivity = 0.3 ) ],
			[ 'basic refractionRatio', () => ( basic.refractionRatio = 0.5 ) ],
			[ 'basic envMapRotation', () => ( basic.envMapRotation.x = 0.5 ) ],
		] ),
	);
	const phong = new T.MeshPhongMaterial( { color: 0x445566 } );
	results.push(
		await mutations( { renderer, ...standardScene( phong ) }, [
			[ 'phong shininess', () => ( phong.shininess = 10 ) ],
			[ 'phong specular', () => phong.specular.setHex( 0xff00ff ) ],
		] ),
	);
	const lambert = new T.MeshLambertMaterial( { color: 0x445566 } );
	results.push(
		await mutations( { renderer, ...standardScene( lambert ) }, [
			[ 'lambert emissive', () => lambert.emissive.setHex( 0x112233 ) ],
		] ),
	);
	const toon = new T.MeshToonMaterial( { color: 0x445566 } );
	results.push(
		await mutations( { renderer, ...standardScene( toon ) }, [
			[ 'toon color', () => toon.color.setHex( 0x223344 ) ],
		] ),
	);
	const points = new T.PointsMaterial( { color: 0xff0000, size: 2 } );
	const pointsGeometry = new T.BufferGeometry().setAttribute(
		'position',
		new T.Float32BufferAttribute( [ 0, 0, 0, 0.5, 0.5, 0 ], 3 ),
	);
	results.push(
		await mutations(
			{ renderer, ...standardScene( points, pointsGeometry, T.Points ) },
			[
				[ 'points size', () => ( points.size = 4 ) ],
				[ 'points color', () => points.color.setHex( 0x00ff00 ) ],
			],
		),
	);
	const dashed = new T.LineDashedMaterial( {
		color: 0xffffff,
		dashSize: 0.1,
		gapSize: 0.1,
	} );
	const lineGeometry = new T.BufferGeometry().setAttribute(
		'position',
		new T.Float32BufferAttribute( [ 0, 0, 0, 1, 1, 0, 1, 0, 0 ], 3 ),
	);
	results.push(
		await mutations(
			{ renderer, ...standardScene( dashed, lineGeometry, T.Line ) },
			[
				[ 'dashSize', () => ( dashed.dashSize = 0.2 ) ],
				[ 'gapSize', () => ( dashed.gapSize = 0.2 ) ],
				[ 'scale', () => ( dashed.scale = 2 ) ],
				[ 'linewidth', () => ( dashed.linewidth = 2 ) ],
			],
		),
	);
	const sprite = new T.SpriteMaterial( { color: 0xffffff } );
	const spriteCtx = { renderer, ...standardScene( sprite ) };
	spriteCtx.scene.remove( spriteCtx.object );
	spriteCtx.object = new T.Sprite( sprite );
	spriteCtx.object.position.z = - 3;
	spriteCtx.scene.add( spriteCtx.object );
	results.push(
		await mutations( spriteCtx, [
			[ 'sprite rotation', () => ( sprite.rotation = 1 ) ],
			[ 'sprite color', () => sprite.color.setHex( 0x00ffff ) ],
			[ 'sprite center', ( c ) => c.object.center.set( 0, 0 ) ],
		] ),
	);
	// an unknown refresh-property set (keyed fallback of the fast path)
	class SizedBasicMaterial extends T.MeshBasicMaterial {

		constructor() {

			super( { color: 0x777777 } );
			this.size = 1;

		}

	}
	const sized = new SizedBasicMaterial();
	results.push(
		await mutations( { renderer, ...standardScene( sized ) }, [
			[ 'unknown set: size', () => ( sized.size = 2 ) ],
			[ 'unknown set: color', () => sized.color.setHex( 0x111111 ) ],
		] ),
	);
	// a node material without node properties takes the observer path
	const nodeStandard = new T.MeshStandardNodeMaterial( { color: 0x777777 } );
	results.push(
		await mutations( { renderer, ...standardScene( nodeStandard ) }, [
			[ 'node material roughness', () => ( nodeStandard.roughness = 0.2 ) ],
			[ 'node material color', () => nodeStandard.color.setHex( 0x123456 ) ],
		] ),
	);
	return {
		mutations: results.reduce( ( s, v ) => s + v, 0 ),
		verify: verifyStats( renderer ),
	};

} );

test( 'geometry changes', async () => {

	const renderer = await makeRenderer();
	const material = new T.MeshStandardMaterial( { color: 0x8899aa } );
	const geometry = new T.BoxGeometry( 1, 1, 1 );
	const ctx = { renderer, ...standardScene( material, geometry ) };
	const n = await mutations( ctx, [
		[
			'position version',
			() => ( geometry.attributes.position.needsUpdate = true ),
		],
		[
			'normal replaced',
			() => geometry.setAttribute( 'normal', geometry.attributes.normal.clone() ),
		],
		[
			'attribute added',
			() =>
				geometry.setAttribute(
					'extra',
					new T.Float32BufferAttribute(
						new Float32Array( geometry.attributes.position.count ),
						1,
					),
				),
		],
		[ 'attribute removed', () => geometry.deleteAttribute( 'extra' ) ],
		[ 'index version', () => ( geometry.index.needsUpdate = true ) ],
		[ 'index replaced', () => geometry.setIndex( geometry.index.clone() ) ],
		[ 'drawRange', () => geometry.setDrawRange( 0, 18 ) ],
		[ 'drawRange count', () => ( geometry.drawRange.count = 24 ) ],
		[
			'geometry swapped',
			( c ) => ( c.object.geometry = new T.BoxGeometry( 0.5, 0.5, 0.5 ) ),
		],
		[ 'geometry dispose', ( c ) => c.object.geometry.dispose() ],
	] );
	return { mutations: n, verify: verifyStats( renderer ) };

} );

test( 'object, instancing, morph, scene, lights, output size', async () => {

	const renderer = await makeRenderer();
	renderer.shadowMap.enabled = true;
	const results = [];
	const material = new T.MeshStandardMaterial( { color: 0x8899aa } );
	const ctx = { renderer, ...standardScene( material ) };
	ctx.light.castShadow = true;
	ctx.object.castShadow = true;
	ctx.object.receiveShadow = true;
	const env = makeTexture();
	env.mapping = T.EquirectangularReflectionMapping;
	results.push(
		await mutations( ctx, [
			[ 'position', ( c ) => ( c.object.position.x = 0.3 ), MOVED ],
			[ 'negative scale', ( c ) => ( c.object.scale.x = - 1 ), MOVED ],
			[ 'shadow map size', ( c ) => c.light.shadow.mapSize.set( 256, 256 ) ],
			[ 'output size', () => renderer.setSize( 80, 80 ) ],
			[
				'scene.environment',
				( c ) => {

					c.scene.environment = env;
					material.needsUpdate = true;

				},
			],
			[ 'environmentIntensity', ( c ) => ( c.scene.environmentIntensity = 0.5 ) ],
			[ 'environmentRotation', ( c ) => ( c.scene.environmentRotation.y = 1 ) ],
		] ),
	);
	// instancing
	const instanced = new T.InstancedMesh(
		new T.BoxGeometry( 0.2, 0.2, 0.2 ),
		new T.MeshStandardMaterial(),
		4,
	);
	const m = new T.Matrix4();
	for ( let i = 0; i < 4; i ++ )
		instanced.setMatrixAt( i, m.makeTranslation( i * 0.3, 0, 0 ) );
	instanced.setColorAt( 0, new T.Color( 1, 0, 0 ) );
	const ictx = { renderer, ...standardScene( new T.MeshStandardMaterial() ) };
	ictx.scene.remove( ictx.object );
	ictx.object = instanced;
	instanced.position.z = - 3;
	ictx.scene.add( instanced );
	results.push(
		await mutations( ictx, [
			[
				'instanceMatrix',
				() => {

					instanced.setMatrixAt( 1, m.makeTranslation( 0, 0.5, 0 ) );
					instanced.instanceMatrix.needsUpdate = true;

				},
			],
			[
				'instanceColor',
				() => {

					instanced.setColorAt( 1, new T.Color( 0, 1, 0 ) );
					instanced.instanceColor.needsUpdate = true;

				},
			],
		] ),
	);
	// morph targets
	const morphGeometry = new T.BoxGeometry( 1, 1, 1 );
	morphGeometry.morphAttributes.position = [
		morphGeometry.attributes.position.clone(),
	];
	const mctx = {
		renderer,
		...standardScene( new T.MeshStandardMaterial(), morphGeometry ),
	};
	mctx.object.updateMorphTargets();
	results.push(
		await mutations( mctx, [
			[ 'morph influence', ( c ) => ( c.object.morphTargetInfluences[ 0 ] = 0.5 ) ],
		] ),
	);
	// static objects are skipped on purpose (three's opt-in): no refresh in every mode
	const sctx = {
		renderer,
		...standardScene( new T.MeshStandardMaterial( { color: 0x223344 } ) ),
	};
	results.push(
		await mutations( sctx, [
			[
				'static object',
				( c ) => {

					c.object.static = true;
					c.object.material.color.setHex( 0xffffff );

				},
				SHARED,
			],
		] ),
	);
	return {
		mutations: results.reduce( ( s, v ) => s + v, 0 ),
		verify: verifyStats( renderer ),
	};

} );

test( 'untouched frames: no refresh, no snapshot, no keyed loop', async () => {

	const renderer = await makeRenderer();
	const scene = new T.Scene();
	scene.add( new T.AmbientLight( 0xffffff, 0.5 ) );
	const classes = [
		T.MeshStandardMaterial,
		T.MeshBasicMaterial,
		T.MeshPhysicalMaterial,
		T.MeshPhongMaterial,
		T.MeshLambertMaterial,
	];
	const meshes = [];
	for ( let i = 0; i < 50; i ++ ) {

		const mesh = new T.Mesh(
			new T.BoxGeometry( 0.1, 0.1, 0.1 ),
			new classes[ i % classes.length ]( {
				color: new T.Color().setHSL( i / 50, 0.5, 0.5 ),
			} ),
		);
		mesh.position.set( ( i % 10 ) * 0.2 - 1, Math.floor( i / 10 ) * 0.2 - 0.5, - 3 );
		scene.add( mesh );
		meshes.push( mesh );

	}

	const camera = new T.PerspectiveCamera( 60, 1, 0.1, 100 );
	const spy = spyRefresh( renderer );
	for ( let i = 0; i < 3; i ++ ) renderer.render( scene, camera );
	const ObserverProto = Object.getPrototypeOf(
		renderer._objects._renderObjects.values().next().value.getMonitor(),
	);
	let snapshots = 0;
	const snapshot = ObserverProto._snapshotFastMaterialData;
	if ( snapshot )
		ObserverProto._snapshotFastMaterialData = function ( ...args ) {

			snapshots ++;
			return snapshot.apply( this, args );

		};

	let fullRefreshes = 0;
	for ( let f = 0; f < 10; f ++ ) {

		spy.reset();
		renderer.render( scene, camera );
		for ( const mesh of meshes ) if ( spy.type( mesh ) === FULL ) fullRefreshes ++;

	}

	if ( snapshot ) ObserverProto._snapshotFastMaterialData = snapshot;
	assert(
		fullRefreshes === 0,
		`${fullRefreshes} full refreshes in untouched frames`,
	);
	const info = { fullRefreshes, snapshots };
	if ( mode !== 'original' ) {

		assert(
			snapshots === 0,
			`${snapshots} material snapshots in untouched frames`,
		);
		// every built-in material is checked by a generated function (no keyed loop)
		// (after moving to a new three release, add the sets reported here to _fastMaterialChecks)
		let keyed = 0;
		const missing = new Set();
		for ( const renderObject of renderer._objects._renderObjects ) {

			const data = renderObject._observerData;
			if ( data && data.materialData.check === null ) {

				keyed ++;
				missing.add( `${renderObject.material.type}: '${data.materialData.keys.join( ',' )}'` );

			}

		}

		assert( keyed === 0, `${keyed} render objects use the keyed material check, sets missing from _fastMaterialChecks: ${[ ...missing ].join( '; ' )}` );
		info.keyedChecks = keyed;

	}

	info.verify = verifyStats( renderer );
	return info;

} );

// ------------------------------------------------------------------------------------------------------------------
// Render object lookup and bookkeeping.

test( 'render objects: reuse, material swap, dispose, groups, lights', async () => {

	const renderer = await makeRenderer();
	const m1 = new T.MeshStandardMaterial( { color: 0xff0000 } );
	const m2 = new T.MeshStandardMaterial( { color: 0x00ff00 } );
	const { scene, camera, object } = standardScene( m1 );
	const objects = renderer._objects;
	const renderObjectsOf = ( o ) =>
		[ ...objects._renderObjects ].filter( ( ro ) => ro.object === o );
	renderer.render( scene, camera );
	const first = renderObjectsOf( object );
	assert( first.length === 1, `expected 1 render object, got ${first.length}` );
	renderer.render( scene, camera );
	assert( renderObjectsOf( object )[ 0 ] === first[ 0 ], 'render object not reused' );
	object.material = m2;
	renderer.render( scene, camera );
	assert(
		renderObjectsOf( object ).length === 2,
		'material swap did not create a render object',
	);
	object.material = m1;
	renderer.render( scene, camera );
	assert(
		renderObjectsOf( object ).includes( first[ 0 ] ),
		'swapping back did not reuse the first render object',
	);
	m2.dispose();
	assert(
		renderObjectsOf( object ).length === 1,
		'material dispose did not dispose its render object',
	);
	if ( objects._objectRenderObjects ) {

		const list = objects._objectRenderObjects.get( object );
		assert(
			list && list.length === 1 && list[ 0 ] === first[ 0 ],
			'object render object list out of sync after dispose',
		);

	}

	// lights change the dynamic cache key: rebuild
	const before = renderObjectsOf( object )[ 0 ];
	scene.add( new T.PointLight( 0xffffff, 1 ) );
	renderer.render( scene, camera );
	const after = renderObjectsOf( object );
	assert(
		after.length === 1 && after[ 0 ] !== before,
		'adding a light did not rebuild the render object',
	);
	// multi-material groups
	const grouped = new T.Mesh( new T.BoxGeometry( 1, 1, 1 ), [
		m1,
		new T.MeshStandardMaterial( { color: 0x0000ff } ),
	] );
	grouped.geometry.clearGroups();
	grouped.geometry.addGroup( 0, 18, 0 );
	grouped.geometry.addGroup( 18, 18, 1 );
	grouped.position.z = - 5;
	scene.add( grouped );
	renderer.render( scene, camera );
	renderer.render( scene, camera );
	assert(
		renderObjectsOf( grouped ).length === 2,
		`groups: expected 2 render objects, got ${renderObjectsOf( grouped ).length}`,
	);
	return { renderObjects: objects._renderObjects.size };

} );

test(
	'pipelines follow material and object state',
	async () => {

		const renderer = await makeRenderer();
		const material = new T.MeshStandardMaterial( { color: 0xff0000 } );
		const { scene, camera, object } = standardScene( material );
		renderer.render( scene, camera );
		const ro = () =>
			[ ...renderer._objects._renderObjects ].find( ( r ) => r.object === object );
		const pipelineOf = () => renderer._pipelines.get( ro() ).pipeline;
		const changes = [
			[ 'side', () => ( material.side = T.BackSide ) ],
			[ 'blending', () => ( material.blending = T.AdditiveBlending ) ],
			[ 'depthWrite', () => ( material.depthWrite = false ) ],
			[ 'colorWrite', () => ( material.colorWrite = false ) ],
			[ 'negative scale', () => ( object.scale.x = - 1 ) ],
		];
		const failures = [];
		for ( const [ label, change ] of changes ) {

			const before = pipelineOf();
			change();
			renderer.render( scene, camera );
			if ( pipelineOf() === before ) failures.push( label );

		}

		assert(
			failures.length === 0,
			'pipeline not updated after: ' + failures.join( ', ' ),
		);
		return { changes: changes.length };

	},
	{ webgpuOnly: true },
);

// ------------------------------------------------------------------------------------------------------------------
// Pixels: a scene with every material kind renders the same in every perf mode (run.mjs compares the hashes).

test( 'pixels', async () => {

	const renderer = await makeRenderer();
	renderer.shadowMap.enabled = true;
	const scene = new T.Scene();
	scene.background = new T.Color( 0x202830 );
	scene.add( new T.AmbientLight( 0xffffff, 0.3 ) );
	const light = new T.DirectionalLight( 0xffffff, 2 );
	light.position.set( 1, 3, 2 );
	light.castShadow = true;
	scene.add( light );
	const texture = makeTexture();
	const materials = [
		new T.MeshStandardMaterial( {
			color: 0x8899aa,
			roughness: 0.4,
			metalness: 0.2,
		} ),
		new T.MeshStandardMaterial( { map: texture } ),
		new T.MeshPhysicalMaterial( { color: 0xaa6633, clearcoat: 0.6, sheen: 0.5 } ),
		new T.MeshBasicMaterial( { color: 0x33aa66 } ),
		new T.MeshPhongMaterial( { color: 0x6633aa, shininess: 50 } ),
		new T.MeshLambertMaterial( {
			color: 0xaaaa33,
			transparent: true,
			opacity: 0.6,
		} ),
		new T.MeshStandardNodeMaterial( { roughness: 0.3 } ),
	];
	materials[ 6 ].colorNode = uniform( new T.Color( 0x9933cc ) );
	const meshes = materials.map( ( material, i ) => {

		const mesh = new T.Mesh(
			i % 2
				? new T.SphereGeometry( 0.3, 16, 8 )
				: new T.BoxGeometry( 0.5, 0.5, 0.5 ),
			material,
		);
		mesh.position.set( ( i % 4 ) * 0.7 - 1.05, Math.floor( i / 4 ) * 0.7 - 0.35, - 3 );
		mesh.castShadow = mesh.receiveShadow = true;
		scene.add( mesh );
		return mesh;

	} );
	const floor = new T.Mesh(
		new T.PlaneGeometry( 6, 6 ),
		new T.MeshStandardMaterial( { color: 0x556677 } ),
	);
	floor.rotation.x = - Math.PI / 2;
	floor.position.y = - 1;
	floor.receiveShadow = true;
	scene.add( floor );
	const camera = new T.PerspectiveCamera( 60, 1, 0.1, 100 );
	const target = new T.RenderTarget( 64, 64, { samples: 4 } );
	renderer.setRenderTarget( target );
	// a few frames with changes in between, so change detection matters for the final image
	for ( let f = 0; f < 6; f ++ ) {

		meshes[ 0 ].rotation.y = f * 0.2;
		materials[ 0 ].color.setHSL( f / 6, 0.5, 0.5 );
		materials[ 1 ].map.offset.x = f * 0.1;
		materials[ 2 ].clearcoat = 0.1 * f;
		materials[ 3 ].opacity = 1 - f * 0.05;
		materials[ 6 ].colorNode.value.setHSL( 1 - f / 6, 0.6, 0.5 );
		if ( f === 3 ) light.position.x = - 1;
		renderer.render( scene, camera );

	}

	const pixels = await renderer.readRenderTargetPixelsAsync(
		target,
		0,
		0,
		64,
		64,
	);
	renderer.setRenderTarget( null );
	let hash = 2166136261;
	for ( let i = 0; i < pixels.length; i ++ )
		hash = Math.imul( hash ^ pixels[ i ], 16777619 ) >>> 0;
	let lit = 0;
	for ( let i = 0; i < pixels.length; i += 4 )
		if ( pixels[ i ] + pixels[ i + 1 ] + pixels[ i + 2 ] > 0 ) lit ++;
	assert( lit > 64 * 64 * 0.5, `render target mostly black (${lit} lit pixels)` );
	return { hash: hash.toString( 16 ), lit };

} );

// Two render contexts (canvas-format target and a half-float target, each with its own camera) share the scene's
// materials: three clones their shared bind groups per render context. Both images must match the original path
// every frame (cloned bindings must not share per-binding caches).

test( 'pixels: two render contexts', async () => {

	const renderer = await makeRenderer();
	const scene = new T.Scene();
	scene.background = new T.Color( 0x182028 );
	scene.add( new T.AmbientLight( 0xffffff, 0.5 ) );
	const light = new T.DirectionalLight( 0xffffff, 1.5 );
	light.position.set( 1, 2, 3 );
	scene.add( light );
	const meshes = [];
	for ( let i = 0; i < 8; i ++ ) {

		const mesh = new T.Mesh(
			new T.BoxGeometry( 0.4, 0.4, 0.4 ),
			new T.MeshStandardMaterial( {
				color: new T.Color().setHSL( i / 8, 0.6, 0.5 ),
			} ),
		);
		mesh.position.set( ( i % 4 ) * 0.6 - 0.9, Math.floor( i / 4 ) * 0.6 - 0.3, - 3 );
		scene.add( mesh );
		meshes.push( mesh );

	}

	const cameraA = new T.PerspectiveCamera( 60, 1, 0.1, 100 );
	const cameraB = new T.PerspectiveCamera( 40, 1, 0.1, 100 );
	const targetA = new T.RenderTarget( 64, 64 );
	const targetB = new T.RenderTarget( 64, 64, { type: T.HalfFloatType } );
	let hash = 2166136261;
	for ( let f = 0; f < 6; f ++ ) {

		cameraA.position.x = f * 0.1;
		cameraB.position.y = - f * 0.1;
		cameraB.lookAt( 0, 0, - 3 );
		meshes[ f ].material.color.setHex( 0xffffff );
		renderer.setRenderTarget( targetA );
		renderer.render( scene, cameraA );
		renderer.setRenderTarget( targetB );
		renderer.render( scene, cameraB );
		renderer.setRenderTarget( null );
		for ( const target of [ targetA, targetB ] ) {

			const pixels = await renderer.readRenderTargetPixelsAsync(
				target,
				0,
				0,
				64,
				64,
			);
			for ( let i = 0; i < pixels.length; i ++ )
				hash = Math.imul( ( hash ^ ( pixels[ i ] * 1000 ) ) | 0, 16777619 ) >>> 0;

		}

	}

	return { hash: hash.toString( 16 ), verify: verifyStats( renderer ) };

} );

// A frame-group uniform (updated once per frame) drawn in a pass and in a pass nested in it (onBeforeRender renders
// the scene into a second target of the same format: same pipelines, another render context). The nested pass uses
// its own clone of the shared bind group, which must be updated too (cloned bindings must not share per-binding
// caches with their source).

test( 'pixels: frame-group uniform in a nested render context', async () => {

	const renderer = await makeRenderer();
	const scene = new T.Scene();
	const color = uniform( new T.Color( 1, 0, 0 ) ).setGroup( frameGroup );
	const material = new T.MeshBasicNodeMaterial();
	material.colorNode = color;
	const mesh = new T.Mesh( new T.PlaneGeometry( 2, 2 ), material );
	mesh.position.z = - 1;
	scene.add( mesh );
	const camera = new T.PerspectiveCamera( 90, 1, 0.1, 10 );
	const targetA = new T.RenderTarget( 16, 16 );
	const targetB = new T.RenderTarget( 16, 16 );
	// a trigger object drawn after the plane renders the scene again into targetB (nested pass)
	const trigger = new T.Mesh(
		new T.PlaneGeometry( 0.01, 0.01 ),
		new T.MeshBasicMaterial( { color: 0x000000 } ),
	);
	trigger.position.set( 0, 0, - 5 );
	trigger.renderOrder = 1;
	let nesting = false;
	trigger.onBeforeRender = ( r ) => {

		if ( nesting ) return;
		nesting = true;
		const previous = r.getRenderTarget();
		r.setRenderTarget( targetB );
		r.render( scene, camera );
		r.setRenderTarget( previous );
		nesting = false;

	};

	scene.add( trigger );
	const samples = [];
	const nextFrame = () =>
		new Promise( ( resolve ) => requestAnimationFrame( resolve ) );
	for ( let f = 0; f < 4; f ++ ) {

		await nextFrame();
		color.value.setHSL( f / 4, 1, 0.5 );
		renderer.setRenderTarget( targetA );
		renderer.render( scene, camera );
		renderer.setRenderTarget( null );
		const a = await renderer.readRenderTargetPixelsAsync( targetA, 8, 8, 1, 1 );
		const b = await renderer.readRenderTargetPixelsAsync( targetB, 8, 8, 1, 1 );
		samples.push( 'A' + [ ...a ].join( ',' ), 'B' + [ ...b ].join( ',' ) );

	}

	assert(
		samples[ 0 ] === 'A255,0,0,255' && samples[ 1 ] === 'B255,0,0,255',
		'frame 0: ' + samples.slice( 0, 2 ).join( ' ' ),
	);
	for ( let f = 0; f < 4; f ++ )
		assert(
			samples[ 2 * f ].slice( 1 ) === samples[ 2 * f + 1 ].slice( 1 ),
			`frame ${f}: nested pass ${samples[ 2 * f + 1 ]} != outer pass ${samples[ 2 * f ]}`,
		);
	return { hash: samples.join( ' ' ), verify: verifyStats( renderer ) };

} );

// Render bundles (BundleGroup): static bundles skip change detection until their version changes; a material change
// followed by bundle.needsUpdate renders the same in every mode.

test( 'pixels: bundle group', async () => {

	const renderer = await makeRenderer();
	const scene = new T.Scene();
	scene.background = new T.Color( 0x101820 );
	scene.add( new T.AmbientLight( 0xffffff, 0.6 ) );
	const bundle = new T.BundleGroup();
	bundle.static = true;
	const materials = [];
	for ( let i = 0; i < 12; i ++ ) {

		const material = new T.MeshStandardMaterial( {
			color: new T.Color().setHSL( i / 12, 0.6, 0.5 ),
		} );
		const mesh = new T.Mesh( new T.BoxGeometry( 0.3, 0.3, 0.3 ), material );
		mesh.position.set( ( i % 4 ) * 0.5 - 0.75, Math.floor( i / 4 ) * 0.5 - 0.5, - 3 );
		bundle.add( mesh );
		materials.push( material );

	}

	scene.add( bundle );
	const camera = new T.PerspectiveCamera( 60, 1, 0.1, 100 );
	const target = new T.RenderTarget( 64, 64 );
	renderer.setRenderTarget( target );
	for ( let f = 0; f < 6; f ++ ) {

		if ( f === 2 ) {

			materials[ 0 ].color.setHex( 0xffffff );
			bundle.needsUpdate = true;

		}

		if ( f === 4 ) {

			materials[ 5 ].roughness = 0.1;
			bundle.children[ 5 ].position.x += 0.1;
			bundle.needsUpdate = true;

		}

		renderer.render( scene, camera );

	}

	const pixels = await renderer.readRenderTargetPixelsAsync(
		target,
		0,
		0,
		64,
		64,
	);
	renderer.setRenderTarget( null );
	let hash = 2166136261;
	for ( let i = 0; i < pixels.length; i ++ )
		hash = Math.imul( hash ^ pixels[ i ], 16777619 ) >>> 0;
	return { hash: hash.toString( 16 ), verify: verifyStats( renderer ) };

} );

// ------------------------------------------------------------------------------------------------------------------
// Round 2 (uniform arena, transform and partial refreshes from refresh plans, lights key, node updates): every change
// reaches the GPU in the frame it happens, in every perf mode.

// one render per animation frame: frame-type nodes (lights, shadows) update once per animation frame
const nextAnimationFrame = () =>
	new Promise( ( resolve ) => requestAnimationFrame( resolve ) );

function hashPixels( pixels, hash = 2166136261 ) {

	for ( let i = 0; i < pixels.length; i ++ )
		hash = Math.imul( hash ^ pixels[ i ], 16777619 ) >>> 0;
	return hash;

}

// Moving objects (built-in and node materials), node uniforms and material/texture changes, a shadow map (nested
// pass) and a texture node swap: the image of every frame is read back and hashed (run.mjs compares the hash across
// modes). In verify mode, no transform/partial refresh may differ from the full update.
test( 'pixels: moving objects, node uniforms and changes every frame', async () => {

	const renderer = await makeRenderer();
	renderer.shadowMap.enabled = true;
	const scene = new T.Scene();
	scene.background = new T.Color( 0x101418 );
	scene.add( new T.AmbientLight( 0xffffff, 0.4 ) );
	const light = new T.DirectionalLight( 0xffffff, 2 );
	light.position.set( 1, 3, 2 );
	light.castShadow = true;
	scene.add( light );
	const texA = makeTexture();
	const texB = makeTexture();
	texB.image.data.reverse();
	texB.needsUpdate = true;
	const offset = uniform( new T.Vector3( 0, 0, 0 ) );
	const tint = uniform( new T.Color( 0x3366ff ) );
	const swapNode = textureNode( texA );
	const makeMaterial = ( i ) => {

		switch ( i % 6 ) {

			case 0:
				return new T.MeshStandardMaterial( {
					color: new T.Color().setHSL( i / 30, 0.6, 0.5 ),
					roughness: 0.4,
				} );
			case 1:
				return new T.MeshStandardMaterial( { map: texA } );
			case 2: {

				const m = new T.MeshBasicNodeMaterial();
				m.colorNode = tint;
				return m;

			}

			case 3: {

				const m = new T.MeshStandardNodeMaterial( { roughness: 0.6 } );
				m.positionNode = positionLocal.add( offset );
				return m;

			}

			case 4: {

				const m = new T.MeshBasicNodeMaterial();
				m.colorNode = reference( 'userColor', 'color' );
				return m;

			}

			default: {

				const m = new T.MeshBasicNodeMaterial();
				m.colorNode = swapNode.sample( uv() );
				return m;

			}

		}

	};

	const meshes = [];
	for ( let i = 0; i < 30; i ++ ) {

		const mesh = new T.Mesh(
			i % 2
				? new T.SphereGeometry( 0.15, 12, 8 )
				: new T.BoxGeometry( 0.25, 0.25, 0.25 ),
			makeMaterial( i ),
		);
		mesh.userColor = new T.Color().setHSL( i / 30, 0.8, 0.5 );
		mesh.position.set( ( i % 6 ) * 0.45 - 1.1, Math.floor( i / 6 ) * 0.45 - 0.9, - 3 );
		mesh.castShadow = mesh.receiveShadow = true;
		scene.add( mesh );
		meshes.push( mesh );

	}

	const floor = new T.Mesh(
		new T.PlaneGeometry( 6, 6 ),
		new T.MeshStandardMaterial( { color: 0x556677 } ),
	);
	floor.rotation.x = - Math.PI / 2;
	floor.position.y = - 1.4;
	floor.receiveShadow = true;
	scene.add( floor );
	const camera = new T.PerspectiveCamera( 60, 1, 0.1, 100 );
	const target = new T.RenderTarget( 64, 64, { samples: 4 } );
	renderer.setRenderTarget( target );
	let hash = 2166136261;
	for ( let f = 0; f < 10; f ++ ) {

		// moving objects every other frame, all of them on frame 7
		for ( let i = 0; i < meshes.length; i ++ )
			if ( ( i + f ) % 2 === 0 || f === 7 ) meshes[ i ].rotation.y = f * 0.3 + i;
		if ( f === 2 ) meshes[ 0 ].material.color.setHex( 0xffffff );
		if ( f === 3 ) tint.value.setHex( 0xff3300 );
		if ( f >= 4 ) offset.value.set( 0, 0.05 * Math.sin( f ), 0 );
		if ( f === 5 ) meshes[ 4 ].userColor.setHex( 0x00ff00 );
		if ( f === 6 ) swapNode.value = texB;
		if ( f === 8 ) texA.offset.x = 0.25;
		if ( f === 9 ) light.position.x = - 1;
		await nextAnimationFrame();
		renderer.render( scene, camera );
		const pixels = await renderer.readRenderTargetPixelsAsync(
			target,
			0,
			0,
			64,
			64,
		);
		hash = hashPixels( pixels, hash );

	}

	renderer.setRenderTarget( null );
	const verify = verifyStats( renderer );
	if ( verify !== null && renderer.iwsdkPerf.transform !== undefined )
		assert( verify.planChecks > 0, 'no transform/partial refresh was checked' );
	return { hash: hash.toString( 16 ), verify };

} );

// A node material whose uniform changes every frame, alternating partial (static object) and transform (moving
// object) refreshes, and a moving built-in material: the exact colors of every frame reach the GPU.
test( 'refresh plans: per-frame values reach the GPU', async () => {

	const renderer = await makeRenderer();
	const scene = new T.Scene();
	const tint = uniform( new T.Color( 1, 0, 0 ) );
	const nodeMaterial = new T.MeshBasicNodeMaterial();
	nodeMaterial.colorNode = tint;
	const plane = new T.Mesh( new T.PlaneGeometry( 1, 1 ), nodeMaterial );
	plane.position.set( - 0.5, 0, - 1 );
	scene.add( plane );
	const basic = new T.Mesh(
		new T.PlaneGeometry( 1, 1 ),
		new T.MeshBasicMaterial( { color: 0x00ff00 } ),
	);
	basic.position.set( 0.5, 0, - 1 );
	scene.add( basic );
	// a second object per material, so the planes are not the first render objects of their observers
	for ( const material of [ nodeMaterial, basic.material ] ) {

		const other = new T.Mesh( new T.PlaneGeometry( 0.01, 0.01 ), material );
		other.position.set( 0, 0.9, - 2 );
		other.renderOrder = - 1;
		scene.add( other );

	}

	const camera = new T.OrthographicCamera( - 1, 1, 1, - 1, 0.1, 10 );
	const target = new T.RenderTarget( 16, 16 );
	renderer.setRenderTarget( target );
	for ( let i = 0; i < 3; i ++ ) renderer.render( scene, camera );
	const failures = [];
	for ( let f = 0; f < 8; f ++ ) {

		const r = ( f * 37 ) % 256;
		tint.value.setRGB( r / 255, 0, 1, T.LinearSRGBColorSpace );
		if ( f % 2 === 1 ) {

			plane.position.y = f % 4 === 1 ? 0.01 : 0;
			basic.position.y = f % 4 === 1 ? 0.01 : 0;

		}

		basic.material.color.setRGB(
			0,
			( ( f * 53 ) % 256 ) / 255,
			0,
			T.LinearSRGBColorSpace,
		);
		await nextAnimationFrame();
		renderer.render( scene, camera );
		const left = await renderer.readRenderTargetPixelsAsync( target, 4, 8, 1, 1 );
		const right = await renderer.readRenderTargetPixelsAsync(
			target,
			12,
			8,
			1,
			1,
		);
		// render targets store linear values
		const expectR = r;
		const expectG = ( f * 53 ) % 256;
		if ( Math.abs( left[ 0 ] - expectR ) > 1 )
			failures.push( `frame ${f}: node uniform ${left[ 0 ]} expected ${expectR}` );
		if ( Math.abs( right[ 1 ] - expectG ) > 1 )
			failures.push(
				`frame ${f}: material color ${right[ 1 ]} expected ${expectG}`,
			);

	}

	renderer.setRenderTarget( null );
	assert( failures.length === 0, failures.join( '; ' ) );
	return { frames: 8, verify: verifyStats( renderer ) };

} );

// updateBefore nodes can swap the texture of a texture node during a partial refresh: EnvironmentNode/PMREMNode put a
// new PMREM texture into theirs when `envNode.value` changes. The sphere must reflect the new environment (the
// partial refresh checked the plan's textures before the updateBefore nodes ran and kept the old binding).
function makeEnvironment( red, blue, width ) {

	const height = width / 2;
	const data = new Uint8Array( width * height * 4 );
	for ( let i = 0; i < data.length; i += 4 ) {

		data[ i ] = red;
		data[ i + 2 ] = blue;
		data[ i + 3 ] = 255;

	}

	const texture = new T.DataTexture( data, width, height );
	texture.mapping = T.EquirectangularReflectionMapping;
	texture.needsUpdate = true;
	return texture;

}

async function environmentSwap( withOther ) {

	const renderer = await makeRenderer();
	const red = makeEnvironment( 255, 0, 32 );
	const blue = makeEnvironment( 0, 255, 64 );
	const envNode = textureNode( red );
	const material = new T.MeshStandardNodeMaterial( {
		metalness: 1,
		roughness: 0.15,
	} );
	material.envNode = envNode;
	const scene = new T.Scene();
	const sphere = new T.Mesh( new T.SphereGeometry( 0.8, 16, 8 ), material );
	scene.add( sphere );
	// optionally a second object with the material drawn first: its updateBefore nodes then run before the sphere's
	if ( withOther ) {

		const other = new T.Mesh( new T.PlaneGeometry( 0.01, 0.01 ), material );
		other.position.set( 0, 0.9, - 2 );
		other.renderOrder = - 1;
		scene.add( other );

	}

	const camera = new T.OrthographicCamera( - 1, 1, 1, - 1, 0.1, 10 );
	camera.position.z = 5;
	const target = new T.RenderTarget( 32, 32 );
	target.texture.colorSpace = T.LinearSRGBColorSpace;
	renderer.setRenderTarget( target );
	const read = async () => {

		renderer.render( scene, camera );
		return renderer.readRenderTargetPixelsAsync( target, 16, 16, 1, 1 );

	};

	const failures = [];
	for ( let i = 0; i < 3; i ++ ) await read();
	let pixel = await read();
	if ( ! ( pixel[ 0 ] > 50 && pixel[ 2 ] < 5 ) ) failures.push( `red: ${Array.from( pixel )}` );
	envNode.value = blue;
	for ( let i = 0; i < 2; i ++ ) {

		pixel = await read();
		if ( ! ( pixel[ 2 ] > 50 && pixel[ 0 ] < 5 ) ) failures.push( `blue, frame ${i}: ${Array.from( pixel )}` );

	}

	envNode.value = red;
	pixel = await read();
	if ( ! ( pixel[ 0 ] > 50 && pixel[ 2 ] < 5 ) ) failures.push( `red again: ${Array.from( pixel )}` );
	renderer.setRenderTarget( null );
	assert( failures.length === 0, failures.join( '; ' ) );
	return { verify: verifyStats( renderer ) };

}

test( 'refresh plans: environment texture swap', () => environmentSwap( false ) );
test( 'refresh plans: environment texture swap, shared material', () =>
	environmentSwap( true ),
);

// More uniform groups than one arena chunk holds (WebGPU: 256 KiB of 256-byte slots), then half of them disposed
// and replaced (slots are reused): the images match every mode.
test( 'pixels: uniform arena growth and slot reuse', async () => {

	const renderer = await makeRenderer();
	const scene = new T.Scene();
	scene.add( new T.AmbientLight( 0xffffff, 1 ) );
	const geometry = new T.PlaneGeometry( 0.05, 0.05 );
	const meshes = [];
	const add = ( i, hueOffset ) => {

		const mesh = new T.Mesh(
			geometry,
			new T.MeshBasicMaterial( {
				color: new T.Color().setHSL( ( i / 1200 + hueOffset ) % 1, 0.7, 0.5 ),
			} ),
		);
		mesh.position.set(
			( i % 40 ) * 0.05 - 1,
			Math.floor( i / 40 ) * 0.065 - 1,
			- 1.2,
		);
		scene.add( mesh );
		return mesh;

	};

	for ( let i = 0; i < 1200; i ++ ) meshes.push( add( i, 0 ) );
	const camera = new T.PerspectiveCamera( 90, 1, 0.1, 10 );
	const target = new T.RenderTarget( 64, 64 );
	renderer.setRenderTarget( target );
	await nextAnimationFrame();
	renderer.render( scene, camera );
	let hash = hashPixels(
		await renderer.readRenderTargetPixelsAsync( target, 0, 0, 64, 64 ),
	);
	const arena = renderer.backend._uniformArena;
	const chunks = arena ? arena.chunks.length : 0;
	if ( backend === 'webgpu' && renderer.iwsdkPerf.arena !== false )
		assert( chunks >= 2, `arena has ${chunks} chunks for 1200 groups` );
	for ( let i = 0; i < 1200; i += 2 ) {

		scene.remove( meshes[ i ] );
		meshes[ i ].material.dispose();
		meshes[ i ] = add( i, 0.5 );

	}

	// move some of the survivors (transform refreshes write into reused neighborhoods)
	for ( let i = 1; i < 1200; i += 4 ) meshes[ i ].position.z = - 1.1;
	await nextAnimationFrame();
	renderer.render( scene, camera );
	hash = hashPixels(
		await renderer.readRenderTargetPixelsAsync( target, 0, 0, 64, 64 ),
		hash,
	);
	await nextAnimationFrame();
	renderer.render( scene, camera );
	hash = hashPixels(
		await renderer.readRenderTargetPixelsAsync( target, 0, 0, 64, 64 ),
		hash,
	);
	renderer.setRenderTarget( null );
	return { hash: hash.toString( 16 ), chunks, verify: verifyStats( renderer ) };

} );

// Moving objects inside render bundles: a dynamic bundle and a static bundle re-recorded every frame.
test( 'pixels: moving objects in render bundles', async () => {

	const renderer = await makeRenderer();
	const scene = new T.Scene();
	scene.add( new T.AmbientLight( 0xffffff, 0.6 ) );
	const light = new T.DirectionalLight( 0xffffff, 1.5 );
	light.position.set( 1, 2, 3 );
	scene.add( light );
	const dynamicBundle = new T.BundleGroup();
	const staticBundle = new T.BundleGroup();
	staticBundle.static = true;
	const meshes = [];
	for ( let i = 0; i < 16; i ++ ) {

		const mesh = new T.Mesh(
			new T.BoxGeometry( 0.3, 0.3, 0.3 ),
			new T.MeshStandardMaterial( {
				color: new T.Color().setHSL( i / 16, 0.6, 0.5 ),
			} ),
		);
		mesh.position.set( ( i % 4 ) * 0.5 - 0.75, Math.floor( i / 4 ) * 0.5 - 0.75, - 3 );
		( i % 2 ? staticBundle : dynamicBundle ).add( mesh );
		meshes.push( mesh );

	}

	scene.add( dynamicBundle, staticBundle );
	const camera = new T.PerspectiveCamera( 60, 1, 0.1, 100 );
	const target = new T.RenderTarget( 64, 64 );
	renderer.setRenderTarget( target );
	let hash = 2166136261;
	for ( let f = 0; f < 6; f ++ ) {

		for ( const mesh of meshes ) mesh.rotation.y = f * 0.4;
		staticBundle.needsUpdate = true;
		await nextAnimationFrame();
		renderer.render( scene, camera );
		hash = hashPixels(
			await renderer.readRenderTargetPixelsAsync( target, 0, 0, 64, 64 ),
			hash,
		);

	}

	renderer.setRenderTarget( null );
	return { hash: hash.toString( 16 ), verify: verifyStats( renderer ) };

} );

// The lights cache key of the fast path equals three's forced getCacheKey(true) for every lights setup.
test( 'lights cache key', async () => {

	const renderer = await makeRenderer();
	const { scene, camera } = standardScene(
		new T.MeshStandardMaterial( { color: 0x8899aa } ),
	);
	const nodes = renderer._nodes;
	if ( typeof nodes._getLightsCacheKey !== 'function' )
		return { skipped: 'no fast lights key' };
	const spot = new T.SpotLight( 0xffffff, 2 );
	const point = new T.PointLight( 0xff0000, 1 );
	const steps = [
		[ 'initial', () => {} ],
		[ 'add point light', () => scene.add( point ) ],
		[ 'add spot light', () => scene.add( spot ) ],
		[ 'spot casts shadow', () => ( spot.castShadow = true ) ],
		[ 'spot map', () => ( spot.map = makeTexture() ) ],
		[ 'point casts shadow', () => ( point.castShadow = true ) ],
		[ 'remove point light', () => scene.remove( point ) ],
		[ 'spot shadow off', () => ( spot.castShadow = false ) ],
	];
	const failures = [];
	for ( const [ label, step ] of steps ) {

		step();
		renderer.render( scene, camera );
		renderer.render( scene, camera );
		const lightsNode = renderer.lighting.getNode( scene );
		// the lights node holds the render's lights only during the render: set them like the render list does
		const lights = [];
		scene.traverse( ( o ) => o.isLight && lights.push( o ) );
		lightsNode.setLights( lights );
		const fast = nodes._getLightsCacheKey( lightsNode );
		const forced = lightsNode.getCacheKey( true );
		if ( fast !== forced ) failures.push( `${label}: ${fast} != ${forced}` );

	}

	assert( failures.length === 0, failures.join( '; ' ) );
	return { steps: steps.length };

} );

// ------------------------------------------------------------------------------------------------------------------
// Transient attachments: clear() on a render target whose multisampled attachments are transient is valid.

test(
	'clear() with transient multisampled attachments',
	async () => {

		const renderer = await makeRenderer( { antialias: true } );
		if (
			typeof GPUTextureUsage === 'undefined' ||
      GPUTextureUsage.TRANSIENT_ATTACHMENT === undefined
		)
			return { skipped: 'no TRANSIENT_ATTACHMENT' };
		const device = renderer.backend.device;
		const target = new T.RenderTarget( 64, 64, {
			samples: 4,
			storeMultisampledColorBuffer: false,
			storeMultisampledDepthBuffer: false,
		} );
		const { scene, camera } = standardScene(
			new T.MeshStandardMaterial( { color: 0x88aaff } ),
		);
		device.pushErrorScope( 'validation' );
		renderer.setRenderTarget( target );
		renderer.render( scene, camera );
		renderer.clear();
		renderer.clearDepth();
		renderer.render( scene, camera );
		renderer.setRenderTarget( null );
		const error = await device.popErrorScope();
		const transient =
      renderer.backend.get( target.texture ).transientAttachment === true;
		if ( mode === 'original' )
			return {
				transient,
				validationError: error ? error.message.slice( 0, 200 ) : null,
				note: 'upstream behavior',
			};
		assert( error === null, 'validation error: ' + ( error && error.message ) );
		return { transient };

	},
	{ webgpuOnly: true },
);

// ------------------------------------------------------------------------------------------------------------------
// XR (IWER's XRGPUBinding emulation, when run.mjs found an IWER build): the XR render pass descriptors are reused
// across frames (no texture views created after warm-up in the fast modes) and the XR image matches every mode.

async function xrCase( antialias ) {

	let iwer;
	try {

		iwer = await import( '/iwer/iwer.module.js' );

	} catch ( e ) {

		return { skipped: 'no IWER build' };

	}

	if ( ! window.__iwerInstalled ) {

		new iwer.XRDevice( iwer.metaQuest3 ).installRuntime( { forceInstall: true } );
		window.__iwerInstalled = true;

	}

	const renderer = await makeRenderer( { antialias, multiview: true } );
	renderer.xr.enabled = true;
	renderer.xr.setReferenceSpaceType( 'local' );
	const { scene, camera, object } = standardScene(
		new T.MeshStandardMaterial( { color: 0x88aaff } ),
	);
	object.position.set( 0, 1.6, - 2 );
	const GPUTextureProto = Object.getPrototypeOf(
		renderer.backend.device.createTexture( {
			size: [ 1, 1 ],
			format: 'rgba8unorm',
			usage: GPUTextureUsage.TEXTURE_BINDING,
		} ),
	);
	const createView = GPUTextureProto.createView;
	let views = 0;
	let frames = 0;
	let viewsAfterWarmup = 0;
	let gpuTexture = null;
	// count three's views only (IWER creates one per frame for its own presentation pass)
	GPUTextureProto.createView = function ( ...args ) {

		if ( ! String( new Error().stack ).includes( '/iwer/' ) ) views ++;
		return createView.apply( this, args );

	};

	let resolveDone;
	const done = new Promise( ( resolve ) => ( resolveDone = resolve ) );
	// the loop is set before the session starts, as apps do; only XR frames count
	await renderer.setAnimationLoop( ( time, frame ) => {

		if ( ! frame ) return;
		object.rotation.y = frames * 0.05;
		renderer.render( scene, camera );
		frames ++;
		if ( frames === 5 ) views = 0;
		if ( frames === 20 ) {

			viewsAfterWarmup = views;
			gpuTexture = renderer.backend.get(
				renderer.xr._xrRenderTarget.texture,
			).texture;
			renderer.setAnimationLoop( null );
			resolveDone();

		}

	} );
	const session = await navigator.xr.requestSession( 'immersive-vr', { // eslint-disable-line compat/compat
		requiredFeatures: [ 'webgpu' ],
		optionalFeatures: [ 'layers' ],
	} );
	await renderer.xr.setSession( session );
	await done;
	GPUTextureProto.createView = createView;
	const multiview = renderer.xr.useMultiview();
	assert( gpuTexture, 'no XR texture' );
	const device = renderer.backend.device;
	const bytesPerRow = Math.ceil( ( gpuTexture.width * 4 ) / 256 ) * 256;
	const buffer = device.createBuffer( {
		size: bytesPerRow * gpuTexture.height * gpuTexture.depthOrArrayLayers,
		usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
	} );
	const encoder = device.createCommandEncoder();
	encoder.copyTextureToBuffer(
		{ texture: gpuTexture },
		{ buffer, bytesPerRow, rowsPerImage: gpuTexture.height },
		[ gpuTexture.width, gpuTexture.height, gpuTexture.depthOrArrayLayers ],
	);
	device.queue.submit( [ encoder.finish() ] );
	await buffer.mapAsync( GPUMapMode.READ );
	const pixels = new Uint8Array( buffer.getMappedRange() );
	let hash = 2166136261;
	let lit = 0;
	for ( let i = 0; i < pixels.length; i ++ )
		hash = Math.imul( hash ^ pixels[ i ], 16777619 ) >>> 0;
	for ( let i = 0; i < pixels.length; i += 4 )
		if ( pixels[ i ] | pixels[ i + 1 ] | pixels[ i + 2 ] ) lit ++;
	buffer.unmap();
	await session.end();
	assert( lit > 0, 'XR image is black' );
	if ( mode !== 'original' )
		assert(
			viewsAfterWarmup === 0,
			`${viewsAfterWarmup} texture views created in 15 XR frames after warm-up`,
		);
	return {
		hash: hash.toString( 16 ),
		viewsPer15Frames: viewsAfterWarmup,
		multiview,
		verify: verifyStats( renderer ),
	};

}

test( 'xr pixels (msaa)', () => xrCase( true ), { webgpuOnly: true } );
test( 'xr pixels (no msaa)', () => xrCase( false ), { webgpuOnly: true } );

// ------------------------------------------------------------------------------------------------------------------

async function main() {

	for ( const c of cases ) {

		if ( only && c.name !== only ) continue;
		if ( c.webgpuOnly && backend !== 'webgpu' ) {

			state.results.push( {
				name: c.name,
				status: 'skipped',
				detail: 'WebGPU backend only',
			} );
			continue;

		}

		const t0 = performance.now();
		try {

			const detail = await c.fn();
			state.results.push( {
				name: c.name,
				status: detail && detail.skipped ? 'skipped' : 'pass',
				ms: Math.round( performance.now() - t0 ),
				detail,
			} );

		} catch ( e ) {

			state.results.push( {
				name: c.name,
				status: 'fail',
				ms: Math.round( performance.now() - t0 ),
				detail: String( ( e && e.stack ) || e ).slice( 0, 2000 ),
			} );

		}

	}

	state.done = true;

}

main();
