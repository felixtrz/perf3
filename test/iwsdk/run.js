/**
 * Runs the perf3 (IWSDK) fork tests in cases.js in headless Chrome (SwiftShader WebGPU and WebGL 2), once per
 * backend and perf mode, and checks that the pixel cases render the same in every mode.
 *
 * usage: node test/iwsdk/run.js [--three <three package dir>] [--chrome <chrome binary>] [--iwer <iwer build dir>]
 *        [--backends webgpu,webgl] [--modes fast,verify,original] [--case <name>] [--json <out.json>]
 *
 * --three defaults to this repository (run `npm run build` first). --chrome defaults to $CHROME, then to
 * puppeteer's Chrome. The XR cases need an IWER build with XRGPUBinding emulation (--iwer, or $IWER: the `build`
 * directory of immersive-web-emulation-runtime/packages/iwer); without one they are skipped.
 *
 * Modes: fast = every perf group on (default), verify = fast and original change detection side by side,
 * original = every perf group off (three's code paths).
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

const threeDir = path.resolve( opt( 'three', path.join( here, '../..' ) ) );
const chrome = opt( 'chrome', process.env.CHROME || undefined );
const iwerDir = opt( 'iwer', process.env.IWER || null );
const backends = opt( 'backends', 'webgpu,webgl' ).split( ',' );
const modes = opt( 'modes', 'fast,verify,original' ).split( ',' );
const onlyCase = opt( 'case', null );
const jsonOut = opt( 'json', null );
const perfParam = { fast: null, verify: 'verify', original: '0' };

const PIXEL_CASES = [
	'pixels',
	'pixels: bundle group',
	'pixels: two render contexts',
	'pixels: frame-group uniform in a nested render context',
	'pixels: moving objects, node uniforms and changes every frame',
	'pixels: uniform arena growth and slot reuse',
	'pixels: moving objects in render bundles',
	'xr pixels (msaa)',
	'xr pixels (no msaa)'
];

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
let failed = 0;

try {

	for ( const backend of backends ) {

		for ( const mode of modes ) {

			const params = new URLSearchParams( { backend, mode } );
			if ( perfParam[ mode ] !== null ) params.set( 'perf', perfParam[ mode ] );
			if ( onlyCase ) params.set( 'case', onlyCase );

			const page = await browser.newPage();
			page.on( 'pageerror', ( error ) => console.error( `[${ backend } ${ mode }] ${ error.message }` ) );
			await page.goto( `${ base }/page.html?${ params }` );

			let state;

			try {

				await page.waitForFunction( () => window.__tests && window.__tests.done, { timeout: 300000, polling: 250 } );
				state = await page.evaluate( () => window.__tests );

			} catch ( error ) {

				state = { results: [ { name: '(page)', status: 'fail', detail: String( error ) } ] };

			}

			await page.close();

			for ( const result of state.results ) {

				if ( result.status === 'fail' ) failed ++;
				runs.push( { backend, mode, ...result } );

			}

		}

	}

} finally {

	await browser.close();
	server.close();

}

// pixels must not depend on the perf mode

for ( const backend of backends ) {

	for ( const name of PIXEL_CASES ) {

		const hashes = runs
			.filter( ( r ) => r.backend === backend && r.name === name && r.status === 'pass' && r.detail && r.detail.hash )
			.map( ( r ) => `${ r.mode }:${ r.detail.hash }` );

		if ( hashes.length < 2 ) continue;

		const identical = new Set( hashes.map( ( h ) => h.split( ':' )[ 1 ] ) ).size === 1;
		if ( identical === false ) failed ++;

		runs.push( { backend, mode: '*', name: `${ name }: identical across modes`, status: identical ? 'pass' : 'fail', detail: hashes.join( ' ' ) } );

	}

}

console.log( `three: ${ threeDir }\nchrome: ${ chrome || '(puppeteer)' }\n` );

for ( const r of runs ) {

	let detail = '';
	if ( r.status === 'fail' ) detail = `\n      ${ String( r.detail ).split( '\n' ).slice( 0, 4 ).join( '\n      ' ) }`;
	else if ( r.detail ) detail = ` ${ JSON.stringify( r.detail ) }`;

	console.log( `${ r.status.padEnd( 7 ) } ${ r.backend.padEnd( 6 ) } ${ r.mode.padEnd( 8 ) } ${ r.name }${ detail }` );

}

const count = ( status ) => runs.filter( ( r ) => r.status === status ).length;
console.log( `\n${ count( 'pass' ) } passed, ${ failed } failed, ${ count( 'skipped' ) } skipped` );

if ( jsonOut ) fs.writeFileSync( jsonOut, JSON.stringify( { threeDir, chrome, runs }, null, 1 ) );

process.exit( failed ? 1 : 0 );
