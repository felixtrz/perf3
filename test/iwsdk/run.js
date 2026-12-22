/**
 * Runs the perf3 (IWSDK) fork tests in headless Chrome (SwiftShader WebGPU and WebGL 2), once per suite, backend and
 * perf mode, and checks that every case that returns a pixel hash renders the same in every mode.
 *
 * usage: node test/iwsdk/run.js [--three <three package dir>] [--chrome <chrome binary>] [--iwer <iwer build dir>]
 *        [--suites perf3,gl,fix] [--backends webgpu,webgl] [--modes <modes>] [--case <name>] [--json <out.json>]
 *        [--verbose]
 *
 * Prints the failures and the summary; --verbose prints every result (also with --case), --json writes them all.
 *
 * --three defaults to this repository (run `npm run build` first). --chrome defaults to $CHROME, then to
 * puppeteer's Chrome. The XR cases need an IWER build with XRGPUBinding emulation (--iwer, or $IWER: the `build`
 * directory of immersive-web-emulation-runtime/packages/iwer); without one they are skipped.
 *
 * Suites: perf3 = cases.js (multiview, fixes, the perf groups' change detection and refreshes), gl = gl-cases.js
 * (the WebGL 2 backend changes from IWSDK's perf3-gl), fix = fix-cases.js (the null XR framebuffer on WebGL 2 and the
 * compileAsync() queue).
 *
 * Modes (--modes applies to every suite; by default each suite runs its list in SUITES):
 * fast / on = every perf group on (the default flags), verify = fast and original change detection side by side,
 * original = every perf group off (three's code paths), off = the perf3-gl groups off, and single-group variants:
 * eager / orphan / subdata (glArena variants), noDraw, noShared, noCpu2, noShadowLean, noShadowFast, kick0, noArena2.
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';

const here = path.dirname( fileURLToPath( import.meta.url ) );
const argv = process.argv.slice( 2 );

function opt( name, fallback ) {

	const i = argv.indexOf( '--' + name );
	return i >= 0 ? argv[ i + 1 ] : fallback;

}

const GL_VARIANTS = [ 'eager', 'noDraw', 'noShared', 'noCpu2', 'noShadowLean', 'noShadowFast', 'kick0', 'noArena2' ];

const SUITES = {
	perf3: [ 'fast', 'verify', 'original', ...GL_VARIANTS ],
	gl: [ 'on', 'off', 'original', 'verify', 'subdata', 'orphan', ...GL_VARIANTS ],
	fix: [ 'on', 'original' ],
	webgl: [ 'on', 'original' ]
};

// perf3-gl groups by area (see PERF3.md)
const CPU2 = { glUniforms: false, glPlan: false, glLookup: false, glAlloc: false };
const ARENA2 = { glAlias: false, glState: false, glPacket: false, glDirect: false, glPlanShare: false, glSort: false, glGroupSkip: false, glFlat: false };
const GL_OFF = { shadowsFirst: false, mvLights: false, mvHemi: false, xrClearOnAccess: false, xrOwnDepth: false, glArena: false, glDraw: false, glSharedBuffers: false, ...CPU2, glShadowLean: false, glShadowFast: false, glKick: false, ...ARENA2 };

// globalThis.__iwsdkPerf per mode (page.html parses it); null: not set
const PERF = {
	fast: null,
	on: null,
	verify: 'verify',
	original: '0',
	off: GL_OFF,
	eager: { glArena: 'eager' },
	orphan: { glArena: 'orphan' },
	subdata: { glArena: 'subdata' },
	noDraw: { glDraw: false },
	noShared: { glSharedBuffers: false },
	noCpu2: CPU2,
	noShadowLean: { glShadowLean: false, glKick: false },
	noShadowFast: { glShadowFast: false },
	kick0: { glKick: '0/8' },
	noArena2: ARENA2
};

const threeDir = path.resolve( opt( 'three', path.join( here, '../..' ) ) );
const chrome = opt( 'chrome', process.env.CHROME || undefined );
const iwerDir = opt( 'iwer', process.env.IWER || null );
const suites = opt( 'suites', 'perf3,gl,fix,webgl' ).split( ',' );
const backends = opt( 'backends', 'webgpu,webgl' ).split( ',' );
const modesOption = opt( 'modes', null );
const onlyCase = opt( 'case', null );
const jsonOut = opt( 'json', null );
const verbose = argv.includes( '--verbose' ) || onlyCase !== null;

for ( const suite of suites ) {

	if ( SUITES[ suite ] === undefined ) throw new Error( `unknown suite ${ suite }` );

}

for ( const mode of modesOption ? modesOption.split( ',' ) : [] ) {

	if ( PERF[ mode ] === undefined ) throw new Error( `unknown mode ${ mode }` );

}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json' };

function serve( mounts ) {

	const entries = Object.entries( mounts ).sort( ( a, b ) => b[ 0 ].length - a[ 0 ].length );

	const server = http.createServer( ( req, res ) => {

		const url = decodeURIComponent( new URL( req.url, 'http://x' ).pathname );

		for ( const [ prefix, dir ] of entries ) {

			if ( ! url.startsWith( prefix ) ) continue;

			const file = path.join( dir, url.slice( prefix.length ) );

			if ( ! file.startsWith( dir ) || ! fs.existsSync( file ) || fs.statSync( file ).isDirectory() ) break;

			res.writeHead( 200, { 'content-type': MIME[ path.extname( file ) ] || 'application/octet-stream', 'cache-control': 'no-store' } );
			res.end( fs.readFileSync( file ) );
			return;

		}

		res.writeHead( 404 );
		res.end();

	} );

	return new Promise( ( resolve ) => server.listen( 0, '127.0.0.1', () => resolve( server ) ) );

}

if ( ! fs.existsSync( path.join( threeDir, 'build/three.webgpu.js' ) ) ) {

	console.error( `no build in ${ threeDir }: run \`npm run build\` first` );
	process.exit( 1 );

}

const mounts = { '/three/': threeDir, '/': here };
if ( iwerDir !== null && fs.existsSync( path.join( iwerDir, 'iwer.module.js' ) ) ) mounts[ '/iwer/' ] = path.resolve( iwerDir );

const server = await serve( mounts );
const base = `http://127.0.0.1:${ server.address().port }`;

const browser = await puppeteer.launch( {
	executablePath: chrome,
	headless: true,
	args: [
		'--no-sandbox',
		'--enable-unsafe-webgpu',
		'--enable-features=Vulkan',
		'--use-angle=swiftshader',
		'--use-webgpu-adapter=swiftshader',
		'--use-vulkan=swiftshader',
		'--ignore-gpu-blocklist',
		'--disable-background-timer-throttling',
		'--disable-renderer-backgrounding'
	]
} );

const runs = [];
const start = performance.now();
let failed = 0;

try {

	for ( const suite of suites ) {

		const modes = modesOption ? modesOption.split( ',' ) : SUITES[ suite ];

		for ( const backend of ( suite === 'webgl' ? [ 'webgl' ] : backends ) ) {

			for ( const mode of modes ) {

				const params = new URLSearchParams( { suite, backend, mode } );
				const perf = PERF[ mode ];
				if ( perf !== null ) params.set( 'perf', typeof perf === 'string' ? perf : JSON.stringify( perf ) );
				if ( onlyCase ) params.set( 'case', onlyCase );

				const page = await browser.newPage();
				page.on( 'pageerror', ( error ) => console.error( `[${ suite } ${ backend } ${ mode }] ${ error.message }` ) );
				await page.goto( `${ base }/page.html?${ params }` );

				let state;

				try {

					await page.waitForFunction( () => window.__tests && window.__tests.done, { timeout: 300000, polling: 250 } );
					state = await page.evaluate( () => window.__tests );

				} catch ( error ) {

					state = { results: [ { name: '(page)', status: 'fail', detail: String( error ) } ] };

				}

				await page.close();

				let pageFailed = 0;

				for ( const result of state.results ) {

					if ( result.status === 'fail' ) pageFailed ++;
					runs.push( { suite, backend, mode, ...result } );

				}

				failed += pageFailed;

				// progress: the results are printed at the end
				console.error( `${ suite } ${ backend } ${ mode }: ${ state.results.length } cases, ${ pageFailed } failed (${ ( ( performance.now() - start ) / 1000 ).toFixed( 0 ) } s)` );

			}

		}

	}

} finally {

	await browser.close();
	server.close();

}

// pixels must not depend on the perf mode: every case that returned detail.hash, per suite and backend

for ( const suite of suites ) {

	for ( const backend of backends ) {

		const same = ( r ) => r.suite === suite && r.backend === backend;
		const names = new Set( runs.filter( ( r ) => same( r ) && r.detail && r.detail.hash ).map( ( r ) => r.name ) );

		for ( const name of names ) {

			const hashes = runs
				.filter( ( r ) => same( r ) && r.name === name && r.status === 'pass' && r.detail && r.detail.hash )
				.map( ( r ) => `${ r.mode }:${ r.detail.hash }` );

			if ( hashes.length < 2 ) continue;

			const identical = new Set( hashes.map( ( h ) => h.slice( h.indexOf( ':' ) + 1 ) ) ).size === 1;
			if ( identical === false ) failed ++;

			runs.push( { suite, backend, mode: '*', name: `${ name }: identical across modes`, status: identical ? 'pass' : 'fail', detail: hashes.join( ' ' ) } );

		}

	}

}

console.log( `three: ${ threeDir }\nchrome: ${ chrome || '(puppeteer)' }\n` );

for ( const r of runs ) {

	if ( r.status !== 'fail' && verbose === false ) continue;

	let detail = '';
	if ( r.status === 'fail' ) detail = `\n      ${ String( r.detail ).split( '\n' ).slice( 0, 4 ).join( '\n      ' ) }`;
	else if ( r.detail ) detail = ` ${ JSON.stringify( r.detail ) }`;

	console.log( `${ r.status.padEnd( 7 ) } ${ r.suite.padEnd( 5 ) } ${ r.backend.padEnd( 6 ) } ${ r.mode.padEnd( 12 ) } ${ r.name }${ detail }` );

}

const count = ( status ) => runs.filter( ( r ) => r.status === status ).length;
console.log( `\n${ count( 'pass' ) } passed, ${ failed } failed, ${ count( 'skipped' ) } skipped` );

if ( jsonOut ) fs.writeFileSync( jsonOut, JSON.stringify( { threeDir, chrome, runs }, null, 1 ) );

process.exit( failed ? 1 : 0 );
