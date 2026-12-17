import GLSLNodeBuilder from './nodes/GLSLNodeBuilder.js';
import Backend from '../common/Backend.js';
import { getCacheKey } from '../common/RenderContext.js';
import { AttributeType } from '../common/Constants.js';

import WebGLAttributeUtils from './utils/WebGLAttributeUtils.js';
import WebGLVertexArrayUtils from './utils/WebGLVertexArrayUtils.js';
import WebGLState from './utils/WebGLState.js';
import WebGLUtils from './utils/WebGLUtils.js';
import WebGLTextureUtils from './utils/WebGLTextureUtils.js';
import WebGLExtensions from './utils/WebGLExtensions.js';
import WebGLCapabilities from './utils/WebGLCapabilities.js';
import { GLFeatureName } from './utils/WebGLConstants.js';
import { WebGLBufferRenderer } from './WebGLBufferRenderer.js';

import { isTypedArray, warnOnce, warn, error } from '../../utils.js';
import { WebGLCoordinateSystem, TimestampQuery, Compatibility } from '../../constants.js';
import WebGLTimestampQueryPool from './utils/WebGLTimestampQueryPool.js';

const _invalidationArray = [];

/**
 * Records the GL calls of draws for a later replay (IWSDK perf, group `glArena`). While the uniform arena holds data
 * that is not on the GPU yet, the backend's draws run against this object instead of the context: the state cache
 * (WebGLState) decides which calls a draw needs as usual, and the calls are appended to a list that `replay()`
 * issues on the context after the arena upload. Calls that create objects run right away.
 *
 * @private
 */
class WebGLDrawRecorder {

	/**
	 * Constructs a new recorder.
	 *
	 * @param {WebGL2RenderingContext} gl - The context.
	 */
	constructor( gl ) {

		// the context's constants (gl.TRIANGLES, gl.UNIFORM_BUFFER, ...): the recorder stands in for the context

		for ( const key in gl ) {

			if ( /^[A-Z][A-Z0-9_]*$/.test( key ) === true && typeof gl[ key ] === 'number' ) this[ key ] = gl[ key ];

		}

		this.context = gl;
		this.ops = [];
		this.n = 0; // IWSDK perf (glAlloc): the used part of ops
		this.draws = 0;

	}

	enable( cap ) {

		const o = this.ops; const n = this.n; o[ n ] = 0; o[ n + 1 ] = cap; this.n = n + 2;

	}
	disable( cap ) {

		const o = this.ops; const n = this.n; o[ n ] = 1; o[ n + 1 ] = cap; this.n = n + 2;

	}
	frontFace( mode ) {

		const o = this.ops; const n = this.n; o[ n ] = 2; o[ n + 1 ] = mode; this.n = n + 2;

	}
	cullFace( mode ) {

		const o = this.ops; const n = this.n; o[ n ] = 3; o[ n + 1 ] = mode; this.n = n + 2;

	}
	lineWidth( width ) {

		const o = this.ops; const n = this.n; o[ n ] = 4; o[ n + 1 ] = width; this.n = n + 2;

	}
	blendEquation( mode ) {

		const o = this.ops; const n = this.n; o[ n ] = 5; o[ n + 1 ] = mode; this.n = n + 2;

	}
	blendEquationSeparate( modeRGB, modeAlpha ) {

		const o = this.ops; const n = this.n; o[ n ] = 6; o[ n + 1 ] = modeRGB; o[ n + 2 ] = modeAlpha; this.n = n + 3;

	}
	blendFunc( sfactor, dfactor ) {

		const o = this.ops; const n = this.n; o[ n ] = 7; o[ n + 1 ] = sfactor; o[ n + 2 ] = dfactor; this.n = n + 3;

	}
	blendFuncSeparate( srcRGB, dstRGB, srcAlpha, dstAlpha ) {

		const o = this.ops; const n = this.n; o[ n ] = 8; o[ n + 1 ] = srcRGB; o[ n + 2 ] = dstRGB; o[ n + 3 ] = srcAlpha; o[ n + 4 ] = dstAlpha; this.n = n + 5;

	}
	blendColor( r, g, b, a ) {

		const o = this.ops; const n = this.n; o[ n ] = 9; o[ n + 1 ] = r; o[ n + 2 ] = g; o[ n + 3 ] = b; o[ n + 4 ] = a; this.n = n + 5;

	}
	colorMask( r, g, b, a ) {

		const o = this.ops; const n = this.n; o[ n ] = 10; o[ n + 1 ] = r; o[ n + 2 ] = g; o[ n + 3 ] = b; o[ n + 4 ] = a; this.n = n + 5;

	}
	depthFunc( func ) {

		const o = this.ops; const n = this.n; o[ n ] = 11; o[ n + 1 ] = func; this.n = n + 2;

	}
	depthMask( flag ) {

		const o = this.ops; const n = this.n; o[ n ] = 12; o[ n + 1 ] = flag; this.n = n + 2;

	}
	stencilMask( mask ) {

		const o = this.ops; const n = this.n; o[ n ] = 13; o[ n + 1 ] = mask; this.n = n + 2;

	}
	stencilFunc( func, ref, mask ) {

		const o = this.ops; const n = this.n; o[ n ] = 14; o[ n + 1 ] = func; o[ n + 2 ] = ref; o[ n + 3 ] = mask; this.n = n + 4;

	}
	stencilOp( fail, zfail, zpass ) {

		const o = this.ops; const n = this.n; o[ n ] = 15; o[ n + 1 ] = fail; o[ n + 2 ] = zfail; o[ n + 3 ] = zpass; this.n = n + 4;

	}
	polygonOffset( factor, units ) {

		const o = this.ops; const n = this.n; o[ n ] = 16; o[ n + 1 ] = factor; o[ n + 2 ] = units; this.n = n + 3;

	}
	useProgram( program ) {

		const o = this.ops; const n = this.n; o[ n ] = 17; o[ n + 1 ] = program; this.n = n + 2;

	}
	bindVertexArray( vao ) {

		const o = this.ops; const n = this.n; o[ n ] = 18; o[ n + 1 ] = vao; this.n = n + 2;

	}
	bindBuffer( target, buffer ) {

		const o = this.ops; const n = this.n; o[ n ] = 19; o[ n + 1 ] = target; o[ n + 2 ] = buffer; this.n = n + 3;

	}
	bindBufferBase( target, index, buffer ) {

		const o = this.ops; const n = this.n; o[ n ] = 20; o[ n + 1 ] = target; o[ n + 2 ] = index; o[ n + 3 ] = buffer; this.n = n + 4;

	}
	bindBufferRange( target, index, buffer, offset, size ) {

		const o = this.ops; const n = this.n; o[ n ] = 21; o[ n + 1 ] = target; o[ n + 2 ] = index; o[ n + 3 ] = buffer; o[ n + 4 ] = offset; o[ n + 5 ] = size; this.n = n + 6;

	}
	activeTexture( texture ) {

		const o = this.ops; const n = this.n; o[ n ] = 22; o[ n + 1 ] = texture; this.n = n + 2;

	}
	bindTexture( target, texture ) {

		const o = this.ops; const n = this.n; o[ n ] = 23; o[ n + 1 ] = target; o[ n + 2 ] = texture; this.n = n + 3;

	}
	viewport( x, y, width, height ) {

		const o = this.ops; const n = this.n; o[ n ] = 24; o[ n + 1 ] = x; o[ n + 2 ] = y; o[ n + 3 ] = width; o[ n + 4 ] = height; this.n = n + 5;

	}
	scissor( x, y, width, height ) {

		const o = this.ops; const n = this.n; o[ n ] = 25; o[ n + 1 ] = x; o[ n + 2 ] = y; o[ n + 3 ] = width; o[ n + 4 ] = height; this.n = n + 5;

	}
	drawArrays( mode, first, count ) {

		const o = this.ops; const n = this.n; o[ n ] = 26; o[ n + 1 ] = mode; o[ n + 2 ] = first; o[ n + 3 ] = count; this.n = n + 4; this.draws ++;

	}
	drawElements( mode, count, type, offset ) {

		const o = this.ops; const n = this.n; o[ n ] = 27; o[ n + 1 ] = mode; o[ n + 2 ] = count; o[ n + 3 ] = type; o[ n + 4 ] = offset; this.n = n + 5; this.draws ++;

	}
	drawArraysInstanced( mode, first, count, instanceCount ) {

		const o = this.ops; const n = this.n; o[ n ] = 28; o[ n + 1 ] = mode; o[ n + 2 ] = first; o[ n + 3 ] = count; o[ n + 4 ] = instanceCount; this.n = n + 5; this.draws ++;

	}
	drawElementsInstanced( mode, count, type, offset, instanceCount ) {

		const o = this.ops; const n = this.n; o[ n ] = 29; o[ n + 1 ] = mode; o[ n + 2 ] = count; o[ n + 3 ] = type; o[ n + 4 ] = offset; o[ n + 5 ] = instanceCount; this.n = n + 6; this.draws ++;

	}
	enableVertexAttribArray( index ) {

		const o = this.ops; const n = this.n; o[ n ] = 30; o[ n + 1 ] = index; this.n = n + 2;

	}
	vertexAttribPointer( index, size, type, normalized, stride, offset ) {

		const o = this.ops; const n = this.n; o[ n ] = 31; o[ n + 1 ] = index; o[ n + 2 ] = size; o[ n + 3 ] = type; o[ n + 4 ] = normalized; o[ n + 5 ] = stride; o[ n + 6 ] = offset; this.n = n + 7;

	}
	vertexAttribIPointer( index, size, type, stride, offset ) {

		const o = this.ops; const n = this.n; o[ n ] = 32; o[ n + 1 ] = index; o[ n + 2 ] = size; o[ n + 3 ] = type; o[ n + 4 ] = stride; o[ n + 5 ] = offset; this.n = n + 6;

	}
	vertexAttribDivisor( index, divisor ) {

		const o = this.ops; const n = this.n; o[ n ] = 33; o[ n + 1 ] = index; o[ n + 2 ] = divisor; this.n = n + 3;

	}
	beginQuery( target, query ) {

		const o = this.ops; const n = this.n; o[ n ] = 34; o[ n + 1 ] = target; o[ n + 2 ] = query; this.n = n + 3;

	}
	endQuery( target ) {

		const o = this.ops; const n = this.n; o[ n ] = 35; o[ n + 1 ] = target; this.n = n + 2;

	}

	// a VAO released while draws are recorded (a render object's geometry changed) is deleted in command order: a
	// recorded draw before it may still bind it

	deleteVertexArray( vao ) {

		const o = this.ops; const n = this.n; o[ n ] = 36; o[ n + 1 ] = vao; this.n = n + 2;

	}

	// object creation does not depend on the order of calls

	createVertexArray() {

		return this.context.createVertexArray();

	}
	createQuery() {

		return this.context.createQuery();

	}

	/**
	 * Issues the recorded calls on the context and empties the list.
	 */
	replay( keepCapacity = false ) {

		const gl = this.context;
		const ops = this.ops;
		const used = this.n;

		try {

			for ( let i = 0, l = used; i < l; ) {

				switch ( ops[ i ] ) {

					case 0: gl.enable( ops[ i + 1 ] ); i += 2; break;
					case 1: gl.disable( ops[ i + 1 ] ); i += 2; break;
					case 2: gl.frontFace( ops[ i + 1 ] ); i += 2; break;
					case 3: gl.cullFace( ops[ i + 1 ] ); i += 2; break;
					case 4: gl.lineWidth( ops[ i + 1 ] ); i += 2; break;
					case 5: gl.blendEquation( ops[ i + 1 ] ); i += 2; break;
					case 6: gl.blendEquationSeparate( ops[ i + 1 ], ops[ i + 2 ] ); i += 3; break;
					case 7: gl.blendFunc( ops[ i + 1 ], ops[ i + 2 ] ); i += 3; break;
					case 8: gl.blendFuncSeparate( ops[ i + 1 ], ops[ i + 2 ], ops[ i + 3 ], ops[ i + 4 ] ); i += 5; break;
					case 9: gl.blendColor( ops[ i + 1 ], ops[ i + 2 ], ops[ i + 3 ], ops[ i + 4 ] ); i += 5; break;
					case 10: gl.colorMask( ops[ i + 1 ], ops[ i + 2 ], ops[ i + 3 ], ops[ i + 4 ] ); i += 5; break;
					case 11: gl.depthFunc( ops[ i + 1 ] ); i += 2; break;
					case 12: gl.depthMask( ops[ i + 1 ] ); i += 2; break;
					case 13: gl.stencilMask( ops[ i + 1 ] ); i += 2; break;
					case 14: gl.stencilFunc( ops[ i + 1 ], ops[ i + 2 ], ops[ i + 3 ] ); i += 4; break;
					case 15: gl.stencilOp( ops[ i + 1 ], ops[ i + 2 ], ops[ i + 3 ] ); i += 4; break;
					case 16: gl.polygonOffset( ops[ i + 1 ], ops[ i + 2 ] ); i += 3; break;
					case 17: gl.useProgram( ops[ i + 1 ] ); i += 2; break;
					case 18: gl.bindVertexArray( ops[ i + 1 ] ); i += 2; break;
					case 19: gl.bindBuffer( ops[ i + 1 ], ops[ i + 2 ] ); i += 3; break;
					case 20: gl.bindBufferBase( ops[ i + 1 ], ops[ i + 2 ], ops[ i + 3 ] ); i += 4; break;
					case 21: gl.bindBufferRange( ops[ i + 1 ], ops[ i + 2 ], ops[ i + 3 ], ops[ i + 4 ], ops[ i + 5 ] ); i += 6; break;
					case 22: gl.activeTexture( ops[ i + 1 ] ); i += 2; break;
					case 23: gl.bindTexture( ops[ i + 1 ], ops[ i + 2 ] ); i += 3; break;
					case 24: gl.viewport( ops[ i + 1 ], ops[ i + 2 ], ops[ i + 3 ], ops[ i + 4 ] ); i += 5; break;
					case 25: gl.scissor( ops[ i + 1 ], ops[ i + 2 ], ops[ i + 3 ], ops[ i + 4 ] ); i += 5; break;
					case 26: gl.drawArrays( ops[ i + 1 ], ops[ i + 2 ], ops[ i + 3 ] ); i += 4; break;
					case 27: gl.drawElements( ops[ i + 1 ], ops[ i + 2 ], ops[ i + 3 ], ops[ i + 4 ] ); i += 5; break;
					case 28: gl.drawArraysInstanced( ops[ i + 1 ], ops[ i + 2 ], ops[ i + 3 ], ops[ i + 4 ] ); i += 5; break;
					case 29: gl.drawElementsInstanced( ops[ i + 1 ], ops[ i + 2 ], ops[ i + 3 ], ops[ i + 4 ], ops[ i + 5 ] ); i += 6; break;
					case 30: gl.enableVertexAttribArray( ops[ i + 1 ] ); i += 2; break;
					case 31: gl.vertexAttribPointer( ops[ i + 1 ], ops[ i + 2 ], ops[ i + 3 ], ops[ i + 4 ], ops[ i + 5 ], ops[ i + 6 ] ); i += 7; break;
					case 32: gl.vertexAttribIPointer( ops[ i + 1 ], ops[ i + 2 ], ops[ i + 3 ], ops[ i + 4 ], ops[ i + 5 ] ); i += 6; break;
					case 33: gl.vertexAttribDivisor( ops[ i + 1 ], ops[ i + 2 ] ); i += 3; break;
					case 34: gl.beginQuery( ops[ i + 1 ], ops[ i + 2 ] ); i += 3; break;
					case 35: gl.endQuery( ops[ i + 1 ] ); i += 2; break;
					case 36: gl.deleteVertexArray( ops[ i + 1 ] ); i += 2; break;
					default: throw new Error( 'WebGLDrawRecorder: unknown op ' + ops[ i ] );

				}

			}

		} finally {

			// IWSDK perf (glAlloc): keep the capacity (the array grew back from nothing every batch)

			if ( keepCapacity === true ) ops.fill( 0, 0, used );
			else ops.length = 0;

			this.n = 0;

		}

	}

}

/**
 * A chunk of the WebGL uniform arena (IWSDK perf, group `glArena`): one uniform buffer and its CPU copy.
 *
 * @private
 */
class WebGLUniformArenaChunk {

	constructor( gl, size ) {

		this.buffer = gl.createBuffer();
		this.data = new ArrayBuffer( size );
		this.bytes = new Uint8Array( this.data );
		this.words = new Uint32Array( this.data );
		this.size = size;
		this.top = 0; // end of the allocated slots (bytes)
		this.gpuSize = 0; // size of the buffer's storage (bytes)
		this.dirtyStart = - 1; // dirty byte range, -1: clean
		this.dirtyEnd = - 1;

	}

}

/**
 * The uniform arena of the WebGL 2 backend (IWSDK perf, group `glArena`): uniform groups live in aligned slots of a
 * few large uniform buffers, updates go to the chunks' CPU copies and `upload()` writes the dirty chunks (see
 * WebGLBackend._flushDraws()).
 *
 * @private
 */
class WebGLUniformArena {

	constructor( gl, alignment, maxSlotSize, mode ) {

		this.gl = gl;
		this.alignment = alignment;
		this.maxSlotSize = maxSlotSize;
		this.mode = mode === 'orphan' || mode === 'subdata' ? mode : 'auto';
		this.eager = mode === 'eager'; // every uniform group in the arena from its creation (else on its third write frame)
		this.chunks = [];
		this.dirtyChunks = [];
		this.freeSlots = new Map(); // slot size in bytes -> released slots
		this.nextChunkSize = 64 * 1024;
		this.uploads = 0; // bufferData()/bufferSubData() calls (statistics)
		this.flushes = 0;

	}

	/**
	 * Returns a slot for `byteLength` bytes, or `null` if the group does not fit in a slot.
	 *
	 * @param {number} byteLength - The byte length.
	 * @return {?Object} The slot: `{ chunk, offset, size, byteLength, batch }`.
	 */
	allocate( byteLength ) {

		const alignment = this.alignment;
		const size = Math.ceil( byteLength / alignment ) * alignment;

		if ( size === 0 || byteLength > this.maxSlotSize ) return null;

		const free = this.freeSlots.get( size );

		if ( free !== undefined && free.length > 0 ) {

			const slot = free.pop();

			slot.byteLength = byteLength;

			return slot;

		}

		let chunk = this.chunks.length > 0 ? this.chunks[ this.chunks.length - 1 ] : null;

		if ( chunk === null || chunk.top + size > chunk.size ) {

			chunk = new WebGLUniformArenaChunk( this.gl, Math.max( this.nextChunkSize, size ) );
			this.chunks.push( chunk );
			this.nextChunkSize = Math.min( this.nextChunkSize * 2, 1024 * 1024 );

		}

		const slot = { chunk, offset: chunk.top, size, byteLength, batch: 0 };

		chunk.top += size;

		return slot;

	}

	/**
	 * Returns a slot to the arena.
	 *
	 * @param {Object} slot - The slot.
	 */
	release( slot ) {

		let free = this.freeSlots.get( slot.size );

		if ( free === undefined ) {

			free = [];
			this.freeSlots.set( slot.size, free );

		}

		free.push( slot );

	}

	/**
	 * Copies 32-bit words of a group's buffer into its slot (word copies keep integer bit patterns).
	 *
	 * @param {Object} slot - The slot.
	 * @param {Uint32Array} words - The group's buffer as 32-bit words.
	 * @param {number} start - The first word.
	 * @param {number} end - The end word (exclusive).
	 */
	write( slot, words, start, end ) {

		const chunk = slot.chunk;
		const target = chunk.words;
		const base = slot.offset >> 2;

		if ( end - start > 64 ) {

			target.set( words.subarray( start, end ), base + start );

		} else {

			for ( let i = start; i < end; i ++ ) target[ base + i ] = words[ i ];

		}

		this.markDirty( chunk, slot.offset + start * 4, slot.offset + end * 4 );

	}

	/**
	 * Zeroes a slot (a reused slot starts like a new buffer).
	 *
	 * @param {Object} slot - The slot.
	 */
	clear( slot ) {

		slot.chunk.bytes.fill( 0, slot.offset, slot.offset + slot.size );

		this.markDirty( slot.chunk, slot.offset, slot.offset + slot.size );

	}

	markDirty( chunk, start, end ) {

		if ( chunk.dirtyStart === - 1 ) {

			chunk.dirtyStart = start;
			chunk.dirtyEnd = end;

			this.dirtyChunks.push( chunk );

		} else {

			if ( start < chunk.dirtyStart ) chunk.dirtyStart = start;
			if ( end > chunk.dirtyEnd ) chunk.dirtyEnd = end;

		}

	}

	/**
	 * Uploads the dirty chunks: the used bytes with bufferData() (new storage: no wait on draws in flight) when the
	 * dirty range is at least half of them or the storage is too small, else the dirty range with bufferSubData().
	 */
	upload() {

		const dirtyChunks = this.dirtyChunks;

		if ( dirtyChunks.length === 0 ) return;

		const gl = this.gl;
		const mode = this.mode;

		for ( let i = 0; i < dirtyChunks.length; i ++ ) {

			const chunk = dirtyChunks[ i ];
			const start = chunk.dirtyStart;
			const end = chunk.dirtyEnd;

			gl.bindBuffer( gl.UNIFORM_BUFFER, chunk.buffer );

			if ( chunk.gpuSize < chunk.top || mode === 'orphan' || ( mode === 'auto' && ( end - start ) * 2 >= chunk.top ) ) {

				gl.bufferData( gl.UNIFORM_BUFFER, chunk.bytes, gl.DYNAMIC_DRAW, 0, chunk.top );
				chunk.gpuSize = chunk.top;

			} else {

				gl.bufferSubData( gl.UNIFORM_BUFFER, start, chunk.bytes, start, end - start );

			}

			this.uploads ++;

			chunk.dirtyStart = - 1;
			chunk.dirtyEnd = - 1;

		}

		dirtyChunks.length = 0;
		this.flushes ++;

	}

	/**
	 * Frees the GPU buffers.
	 */
	dispose() {

		for ( const chunk of this.chunks ) this.gl.deleteBuffer( chunk.buffer );

		this.chunks.length = 0;
		this.dirtyChunks.length = 0;
		this.freeSlots.clear();

	}

}

/**
 * A backend implementation targeting WebGL 2.
 *
 * @private
 * @augments Backend
 */
class WebGLBackend extends Backend {

	/**
	 * WebGLBackend options.
	 *
	 * @typedef {Object} WebGLBackend~Options
	 * @property {boolean} [logarithmicDepthBuffer=false] - Whether logarithmic depth buffer is enabled or not.
	 * @property {boolean} [reversedDepthBuffer=false] - Whether reversed depth buffer is enabled or not.
	 * @property {boolean} [alpha=true] - Whether the default framebuffer (which represents the final contents of the canvas) should be transparent or opaque.
	 * @property {boolean} [depth=true] - Whether the default framebuffer should have a depth buffer or not.
	 * @property {boolean} [stencil=false] - Whether the default framebuffer should have a stencil buffer or not.
	 * @property {boolean} [antialias=false] - Whether MSAA as the default anti-aliasing should be enabled or not.
	 * @property {number} [samples=0] - When `antialias` is `true`, `4` samples are used by default. Set this parameter to any other integer value than 0 to overwrite the default.
	 * @property {boolean} [forceWebGL=false] - If set to `true`, the renderer uses a WebGL 2 backend no matter if WebGPU is supported or not.
	 * @property {WebGL2RenderingContext} [context=undefined] - A WebGL 2 rendering context.
	 */

	/**
	 * Constructs a new WebGPU backend.
	 *
	 * @param {WebGLBackend~Options} [parameters] - The configuration parameter.
	 */
	constructor( parameters = {} ) {

		super( parameters );

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isWebGLBackend = true;

		/**
		 * A reference to a backend module holding shader attribute-related
		 * utility functions.
		 *
		 * @type {?WebGLAttributeUtils}
		 * @default null
		 */
		this.attributeUtils = null;

		/**
		 * A reference to a backend module holding vertex array object-related
		 * utility functions.
		 *
		 * @type {?WebGLVertexArrayUtils}
		 * @default null
		 */
		this.vertexArrayUtils = null;

		/**
		 * A reference to a backend module holding extension-related
		 * utility functions.
		 *
		 * @type {?WebGLExtensions}
		 * @default null
		 */
		this.extensions = null;

		/**
		 * A reference to a backend module holding capability-related
		 * utility functions.
		 *
		 * @type {?WebGLCapabilities}
		 * @default null
		 */
		this.capabilities = null;

		/**
		 * A reference to a backend module holding texture-related
		 * utility functions.
		 *
		 * @type {?WebGLTextureUtils}
		 * @default null
		 */
		this.textureUtils = null;

		/**
		 * A reference to a backend module holding renderer-related
		 * utility functions.
		 *
		 * @type {?WebGLBufferRenderer}
		 * @default null
		 */
		this.bufferRenderer = null;

		/**
		 * A reference to the rendering context.
		 *
		 * @type {?WebGL2RenderingContext}
		 * @default null
		 */
		this.gl = null;

		/**
		 * A reference to a backend module holding state-related
		 * utility functions.
		 *
		 * @type {?WebGLState}
		 * @default null
		 */
		this.state = null;

		/**
		 * A reference to a backend module holding common
		 * utility functions.
		 *
		 * @type {?WebGLUtils}
		 * @default null
		 */
		this.utils = null;

		/**
		 * Controls if `gl.RASTERIZER_DISCARD` should be enabled or not.
		 * Only relevant when using compute shaders.
		 *
		 * @type {boolean}
		 * @default false
		 */
		this.discard = false;

		/**
		 * A reference to the `EXT_disjoint_timer_query_webgl2` extension. `null` if the
		 * device does not support the extension.
		 *
		 * @type {?EXTDisjointTimerQueryWebGL2}
		 * @default null
		 */
		this.disjoint = null;

		/**
		* A reference to the `KHR_parallel_shader_compile` extension. `null` if the
		* device does not support the extension.
		*
		* @type {?KHRParallelShaderCompile}
		* @default null
		*/
		this.parallel = null;

		/**
		 * A reference to the current render context.
		 *
		 * @private
		 * @type {RenderContext}
		 * @default null
		 */
		this._currentContext = null;

		/**
		 * A unique collection of bindings.
		 *
		 * @private
		 * @type {WeakSet<Array<BindGroup>>}
		 */
		this._knownBindings = new WeakSet();

		/**
		 * Whether the device supports framebuffers invalidation or not.
		 *
		 * @private
		 * @type {boolean}
		 */
		this._supportsInvalidateFramebuffer = typeof navigator === 'undefined' ? false : /OculusBrowser/g.test( navigator.userAgent );

		/**
		 * The target framebuffer when rendering with
		 * the WebXR device API.
		 *
		 * @private
		 * @type {?WebGLFramebuffer}
		 * @default null
		 */
		this._xrFramebuffer = null;

		/**
		 * The uniform arena and the draw recorder (IWSDK perf, group `glArena`), `null` without the group.
		 *
		 * @private
		 * @type {?WebGLUniformArena}
		 */
		this._uniformArena = null;

		/**
		 * @private
		 * @type {?WebGLDrawRecorder}
		 */
		this._drawRecorder = null;

		/**
		 * Whether a batch is open: the arena holds data that is not uploaded yet, and draws are recorded.
		 *
		 * @private
		 * @type {boolean}
		 */
		this._drawsDeferred = false;

		/**
		 * Command stream kicks (IWSDK perf, group `glKick`): draws since the last time check, time of the last kick,
		 * and the pad program, its uniform location and the pad data (created at the first kick).
		 *
		 * @private
		 */
		this._kickDraws = 0;
		this._kickMask = 7;
		this._kickFlag = null;
		this._kickInterval = 0.25;
		this._kickTime = 0;
		this._kickProgram = null;
		this._kickLocation = null;
		this._kickData = null;

		/**
		 * The number of the current (or next) batch; arena slots read by a recorded draw carry it.
		 *
		 * @private
		 * @type {number}
		 */
		this._drawBatch = 1;

		/**
		 * Changes of the GL objects behind bindings (IWSDK perf, group `glPacket`): binding packets made at another
		 * count are rebuilt.
		 *
		 * @private
		 * @type {number}
		 */
		this._packetEpoch = 1;

		/**
		 * perf3-gl `glShadowFast`: the render object of the last draw (read after a full-path shadow caster) and the
		 * shadow material state of the last fast draw (material, side, frontFaceCW, transparent; `null`: unknown).
		 *
		 * @private
		 */
		this._shadowFastLast = null;
		this._shadowFastState = null;
		this._shadowFastStateSide = 0;
		this._shadowFastStateCW = false;
		this._shadowFastStateTransparent = false;

		/**
		 * Shared GPU buffers of uniform array nodes (IWSDK perf, group `glSharedBuffers`): node -> entry
		 * `{ bufferGPU, byteLength, words, refs }` (`words`: the buffer's contents as uploaded).
		 *
		 * @private
		 * @type {?WeakMap<Node,Object>}
		 */
		this._sharedUniformBuffers = null;

	}

	/**
	 * Writes a binding's data into its shared uniform buffer unless the buffer holds it already (IWSDK perf, group
	 * `glSharedBuffers`): the whole data is compared with the buffer's CPU copy and uploaded whole if it differs
	 * (bindings of one node may come from different builders: their update ranges say nothing about the buffer).
	 *
	 * @private
	 * @param {Object} entry - The shared buffer.
	 * @param {TypedArray} array - The binding's data.
	 */
	_writeSharedBuffer( entry, array ) {

		let words = entry.source === array ? entry.sourceWords : null;

		if ( words === null ) {

			words = new Uint32Array( array.buffer, array.byteOffset, array.byteLength >> 2 );
			entry.source = array;
			entry.sourceWords = words;

		}

		const resized = array.byteLength !== entry.byteLength; // the node's array was replaced by one of another size

		if ( resized === true ) {

			entry.byteLength = array.byteLength;
			entry.words = new Uint32Array( array.byteLength >> 2 );

		}

		const copy = entry.words;
		const last = copy.length;

		let i = 0;

		if ( resized === false ) while ( i < last && copy[ i ] === words[ i ] ) i ++;

		if ( i === last ) return;

		for ( ; i < last; i ++ ) copy[ i ] = words[ i ];

		if ( this._drawsDeferred === true ) this._flushDraws(); // the arena's pending draws read the old contents

		const gl = this.gl;

		gl.bindBuffer( gl.UNIFORM_BUFFER, entry.bufferGPU );

		if ( resized === true ) gl.bufferData( gl.UNIFORM_BUFFER, array, gl.DYNAMIC_DRAW );
		else gl.bufferSubData( gl.UNIFORM_BUFFER, 0, array );

	}


	/**
	 * Uploads the arena's dirty data and replays the recorded draws (IWSDK perf, group `glArena`). Every entry point
	 * of the backend that issues GL calls other than draws calls this first while a batch is open, so the GL
	 * command stream keeps its order.
	 *
	 * @private
	 */
	_flushDraws() {

		this._drawsDeferred = false;
		this._drawBatch ++;

		this._uniformArena.upload();
		this._drawRecorder.replay( this.renderer.iwsdkPerf.glAlloc !== false );

	}

	/**
	 * Kicks the command stream when `glKick` ms passed since the last kick (IWSDK perf, group `glKick`): pending arena
	 * draws are replayed, then 64 KiB of uniform data for a pad program make the command buffer client flush its
	 * commands to the GPU process (no driver flush).
	 *
	 * @private
	 */
	_kick() {

		const flag = this.renderer.iwsdkPerf.glKick;

		if ( flag !== this._kickFlag ) {

			// `true`, `<ms>` or `'<ms>/<draws>'` (draws: a power of two)
			this._kickFlag = flag;
			const parts = typeof flag === 'string' ? flag.split( '/' ) : [ flag ];
			const ms = Number( parts[ 0 ] );
			const draws = parts.length > 1 ? Number( parts[ 1 ] ) : 8;
			this._kickInterval = typeof parts[ 0 ] !== 'boolean' && Number.isFinite( ms ) ? ms : 0.25;
			this._kickMask = draws >= 1 ? ( 1 << Math.round( Math.log2( draws ) ) ) - 1 : 7;

		}

		const now = performance.now();

		if ( now - this._kickTime < this._kickInterval ) return;

		this._kickTime = now;

		const gl = this.gl;

		if ( this._kickProgram === null ) {

			const vs = gl.createShader( gl.VERTEX_SHADER );
			gl.shaderSource( vs, '#version 300 es\nuniform vec4 u[ 2 ];\nvoid main() { gl_Position = u[ 0 ] + u[ 1 ]; }' );
			gl.compileShader( vs );

			const fs = gl.createShader( gl.FRAGMENT_SHADER );
			gl.shaderSource( fs, '#version 300 es\nprecision lowp float;\nout vec4 c;\nvoid main() { c = vec4( 0.0 ); }' );
			gl.compileShader( fs );

			const program = gl.createProgram();
			gl.attachShader( program, vs );
			gl.attachShader( program, fs );
			gl.linkProgram( program );
			gl.deleteShader( vs );
			gl.deleteShader( fs );

			this._kickProgram = program;
			this._kickLocation = gl.getUniformLocation( program, 'u' );
			this._kickData = new Float32Array( 16384 ); // 64 KiB

		}

		if ( this._kickLocation === null ) return; // no pad program (link failed or context lost)

		if ( this._drawsDeferred === true ) this._flushDraws();

		gl.useProgram( this._kickProgram );
		gl.uniform4fv( this._kickLocation, this._kickData );
		gl.useProgram( this.state.currentProgram );

	}

	/**
	 * Whether a draw of the given render object can be recorded (IWSDK perf, group `glArena`): draws that call
	 * extension functions, create buffers or switch framebuffers are issued right away after a flush.
	 *
	 * @private
	 * @param {RenderObject} renderObject - The render object.
	 * @return {boolean} Whether the draw can be recorded.
	 */
	_canRecordDraw( renderObject ) {

		const { object, context, camera } = renderObject;

		if ( object.isBatchedMesh === true ) return false;
		if ( context.mrt !== null && context.textures !== null ) return false;

		if ( camera.isArrayCamera === true && camera.cameras.length > 0 && camera.isMultiViewCamera === false ) {

			const cameraData = this.get( camera );

			if ( cameraData.indexesGPU === undefined || cameraData.indexesGPU.length !== camera.cameras.length ) return false;
			if ( this._isRenderCameraDepthArray( this._currentContext ) ) return false;

		}

		return true;

	}

	/**
	 * Called before a uniform group whose buffer is a view of its arena slot is written (IWSDK perf, group
	 * `glAlias`): flushes the batch if a recorded draw reads the slot, since the write goes straight into the chunk.
	 *
	 * @private
	 * @param {Object} slot - The slot.
	 */
	_beforeArenaWrite( slot ) {

		if ( this._drawsDeferred === true && slot.batch === this._drawBatch ) this._flushDraws();

	}

	/**
	 * Marks elements [lo, hi) of a uniform group whose buffer is a view of its arena slot as written (IWSDK perf,
	 * group `glDirect`): uploaded with the batch.
	 *
	 * @private
	 * @param {UniformsGroup} binding - The uniform group.
	 * @param {number} lo - The first changed element.
	 * @param {number} hi - The end of the changed elements (exclusive).
	 */
	_markArenaWrite( binding, lo, hi ) {

		const slot = binding._glArenaSlot;

		this._uniformArena.markDirty( slot.chunk, slot.offset + lo * 4, slot.offset + hi * 4 );

		this._drawsDeferred = true;

	}

	/**
	 * Writes a uniform group into its arena slot (IWSDK perf, group `glArena`): the changed elements (from the
	 * first to the last update range) or the whole group. Flushes first if a recorded draw reads the slot.
	 *
	 * @private
	 * @param {Buffer} binding - The uniform group.
	 * @param {Object} bindingData - The binding's backend data.
	 */
	_writeArenaBinding( binding, bindingData ) {

		const slot = bindingData.arenaSlot;

		if ( this._drawsDeferred === true && slot.batch === this._drawBatch ) this._flushDraws();

		const array = binding.buffer;

		if ( array.buffer === slot.chunk.data ) {

			// IWSDK perf (glAlias): the buffer is a view of the slot, the data is in place

			const updateRanges = binding.updateRanges;

			let first = 0;
			let last = array.length;

			if ( updateRanges.length > 0 ) {

				first = Infinity;
				last = 0;

				for ( let i = 0, l = updateRanges.length; i < l; i ++ ) {

					const range = updateRanges[ i ];

					if ( range.start < first ) first = range.start;
					if ( range.start + range.count > last ) last = range.start + range.count;

				}

			}

			this._uniformArena.markDirty( slot.chunk, slot.offset + first * 4, slot.offset + last * 4 );

			this._drawsDeferred = true;

			return;

		}

		let words = bindingData.arenaWords;

		if ( words === undefined || words.buffer !== array.buffer || words.byteOffset !== array.byteOffset || words.length !== array.byteLength >> 2 ) {

			words = bindingData.arenaWords = new Uint32Array( array.buffer, array.byteOffset, array.byteLength >> 2 );

		}

		const updateRanges = binding.updateRanges;

		let first = 0;
		let last = words.length;

		if ( updateRanges.length > 0 ) {

			first = Infinity;
			last = 0;

			for ( let i = 0, l = updateRanges.length; i < l; i ++ ) {

				const range = updateRanges[ i ];

				if ( range.start < first ) first = range.start;
				if ( range.start + range.count > last ) last = range.start + range.count;

			}

		}

		this._uniformArena.write( slot, words, first, last );

		this._drawsDeferred = true;

	}

	/**
	 * Moves a uniform group that is written in its third frame into the uniform arena (IWSDK perf, group
	 * `glArena`): groups that never change keep their own buffer (one bindBufferBase() per draw, as without the
	 * arena); groups that change every frame (moving objects, cameras) are written into the arena and uploaded with
	 * the batch. The whole group is copied (its CPU buffer holds every current value) and its own buffer deleted.
	 *
	 * @private
	 * @param {UniformsGroup} binding - The uniform group, about to be written.
	 * @param {Object} bindingData - The binding's backend data.
	 * @return {boolean} Whether the group moved (and its write is done).
	 */
	_promoteToArena( binding, bindingData ) {

		const frameId = this.renderer._nodes.nodeFrame.frameId;

		if ( bindingData.arenaFrame === frameId ) return false;

		bindingData.arenaFrame = frameId;
		bindingData.arenaWriteFrames = ( bindingData.arenaWriteFrames || 0 ) + 1;

		if ( bindingData.arenaWriteFrames < 3 ) return false;

		const slot = this._uniformArena.allocate( binding.buffer.byteLength );

		if ( slot === null ) {

			bindingData.arenaWriteFrames = - Infinity; // does not fit: keeps its buffer

			return false;

		}

		// a recorded draw may read the group's own buffer or the reused slot

		if ( this._drawsDeferred === true ) this._flushDraws();

		this._packetEpoch ++; // IWSDK perf (glPacket)

		this.gl.deleteBuffer( bindingData.bufferGPU );

		bindingData.arenaSlot = slot;
		bindingData.bufferGPU = slot.chunk.buffer;

		const array = binding.buffer;

		this._uniformArena.write( slot, new Uint32Array( array.buffer, array.byteOffset, array.byteLength >> 2 ), 0, array.byteLength >> 2 );

		// IWSDK perf (glAlias): from now on the group's buffer is a view of its slot

		if ( this.renderer.iwsdkPerf.glAlias !== false && binding._buffer === array && array instanceof Float32Array ) {

			binding._buffer = new Float32Array( slot.chunk.data, slot.offset, array.length );
			binding._glArenaSlot = slot;

		}

		this._drawsDeferred = true;

		return true;

	}

	/**
	 * Initializes the backend so it is ready for usage.
	 *
	 * @param {Renderer} renderer - The renderer.
	 */
	init( renderer ) {

		super.init( renderer );

		//

		const parameters = this.parameters;

		const contextAttributes = {
			antialias: renderer.currentSamples > 0,
			alpha: true, // always true for performance reasons
			depth: renderer.depth,
			stencil: renderer.stencil
		};

		const glContext = ( parameters.context !== undefined ) ? parameters.context : renderer.domElement.getContext( 'webgl2', contextAttributes );

	 	function onContextLost( event ) {

			event.preventDefault();

			const contextLossInfo = {
				api: 'WebGL',
				message: event.statusMessage || 'Unknown reason',
				reason: null,
				originalEvent: event
			};

			renderer.onDeviceLost( contextLossInfo );

		}

		this._onContextLost = onContextLost;

		renderer.domElement.addEventListener( 'webglcontextlost', onContextLost, false );

		this.gl = glContext;

		this.extensions = new WebGLExtensions( this );
		this.capabilities = new WebGLCapabilities( this );
		this.attributeUtils = new WebGLAttributeUtils( this );
		this.vertexArrayUtils = new WebGLVertexArrayUtils( this );
		this.textureUtils = new WebGLTextureUtils( this );
		this.bufferRenderer = new WebGLBufferRenderer( this );

		this.state = new WebGLState( this );
		this.utils = new WebGLUtils( this );

		// IWSDK perf (group `glArena`): uniform arena and draw recorder

		if ( renderer.iwsdkPerf.glSharedBuffers !== false ) this._sharedUniformBuffers = new WeakMap(); // IWSDK perf

		if ( renderer.iwsdkPerf.glArena !== false ) {

			const gl = glContext;
			const alignment = Math.max( 16, gl.getParameter( gl.UNIFORM_BUFFER_OFFSET_ALIGNMENT ) );
			const maxSlotSize = Math.min( 16384, gl.getParameter( gl.MAX_UNIFORM_BLOCK_SIZE ) );

			this._uniformArena = new WebGLUniformArena( gl, alignment, maxSlotSize, renderer.iwsdkPerf.glArena );
			this._drawRecorder = new WebGLDrawRecorder( gl );

		}

		this.extensions.get( 'EXT_color_buffer_float' );
		this.extensions.get( 'WEBGL_clip_cull_distance' );
		this.extensions.get( 'OES_texture_float_linear' );
		this.extensions.get( 'EXT_color_buffer_half_float' );
		this.extensions.get( 'WEBGL_multisampled_render_to_texture' );
		this.extensions.get( 'WEBGL_render_shared_exponent' );
		this.extensions.get( 'WEBGL_multi_draw' );
		this.extensions.get( 'OVR_multiview2' );
		this.extensions.get( 'EXT_clip_control' );

		this.disjoint = this.extensions.get( 'EXT_disjoint_timer_query_webgl2' );
		this.parallel = this.extensions.get( 'KHR_parallel_shader_compile' );
		this.drawBuffersIndexedExt = this.extensions.get( 'OES_draw_buffers_indexed' );

		if ( parameters.reversedDepthBuffer ) {

			if ( this.extensions.has( 'EXT_clip_control' ) ) {

				renderer.reversedDepthBuffer = true;

			} else {

				warn( 'WebGPURenderer: Unable to use reversed depth buffer due to missing EXT_clip_control extension. Fallback to default depth buffer.' );

				renderer.reversedDepthBuffer = false;

			}

		}

		if ( renderer.reversedDepthBuffer ) {

			this.state.setReversedDepth( true );

		}

	}

	/**
	 * The coordinate system of the backend.
	 *
	 * @type {number}
	 * @readonly
	 */
	get coordinateSystem() {

		return WebGLCoordinateSystem;

	}

	/**
	 * Whether the backend supports query timestamps or not.
	 *
	 * @type {boolean}
	 * @readonly
	 */
	get hasTimestamp() {

		return this.disjoint !== null;

	}

	/**
	 * This method performs a readback operation by moving buffer data from
	 * a storage buffer attribute from the GPU to the CPU. ReadbackBuffer can
	 * be used to retain and reuse handles to the intermediate buffers and prevent
	 * new allocation.
	 *
	 * @async
	 * @param {BufferAttribute} attribute - The storage buffer attribute to read from.
	 * @param {?(ReadbackBuffer|ArrayBuffer)} [target=null] - The readback buffer or array buffer that receives the data. If `null`, a new array buffer is returned.
	 * @param {number} [offset=0] - The byte offset to start reading from. Must be a multiple of 4.
	 * @param {number} [count=-1] - The number of bytes to read. Must be a multiple of 4, or `-1` to read to the end of the buffer.
	 * @return {Promise<ArrayBuffer|ReadbackBuffer>} A promise that resolves with the buffer data when the data are ready.
	 */
	async getArrayBufferAsync( attribute, target = null, offset = 0, count = - 1 ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		return await this.attributeUtils.getArrayBufferAsync( attribute, target, offset, count );

	}

	/**
	 * Ensures the backend is XR compatible.
	 *
	 * @async
	 * @return {Promise} A Promise that resolve when the renderer is XR compatible.
	 */
	async makeXRCompatible() {

		const attributes = this.gl.getContextAttributes();

		if ( attributes.xrCompatible !== true ) {

			await this.gl.makeXRCompatible();

		}

	}
	/**
	 * Sets the XR rendering destination.
	 *
	 * @param {WebGLFramebuffer} xrFramebuffer - The XR framebuffer.
	 */
	setXRTarget( xrFramebuffer ) {

		this._xrFramebuffer = xrFramebuffer;

	}

	/**
	 * perf3-gl `xrOwnDepth`: the backend's own depth texture for a multiview XR render target whose layer ignores depth
	 * values (a 2D array texture with one layer per view, the render target's size), made on first use and when the
	 * size changes, deleted with the render target.
	 *
	 * @param {XRRenderTarget} renderTarget - The XR render target.
	 * @return {WebGLTexture} The depth texture.
	 */
	getXROwnDepthTexture( renderTarget ) {

		const gl = this.gl;
		const renderTargetData = this.get( renderTarget );
		const width = renderTarget.width, height = renderTarget.height, layers = renderTarget.depth > 1 ? renderTarget.depth : 2;
		const internalFormat = renderTarget.stencilBuffer ? gl.DEPTH24_STENCIL8 : gl.DEPTH_COMPONENT24;

		let own = renderTargetData.xrOwnDepth;

		if ( own === undefined || own.width !== width || own.height !== height || own.layers !== layers || own.internalFormat !== internalFormat ) {

			if ( own !== undefined ) gl.deleteTexture( own.texture );
			else renderTarget.addEventListener( 'dispose', () => {

				const data = this.get( renderTarget );
				if ( data.xrOwnDepth !== undefined ) gl.deleteTexture( data.xrOwnDepth.texture );
				data.xrOwnDepth = undefined;

			} );

			const texture = gl.createTexture();
			this.state.bindTexture( gl.TEXTURE_2D_ARRAY, texture );
			gl.texStorage3D( gl.TEXTURE_2D_ARRAY, 1, internalFormat, width, height, layers );

			own = renderTargetData.xrOwnDepth = { texture, width, height, layers, internalFormat };

		}

		return own.texture;

	}

	/**
	 * Configures the given XR render target with external textures.
	 *
	 * This method is only relevant when using the WebXR Layers API.
	 *
	 * @param {XRRenderTarget} renderTarget - The XR render target.
	 * @param {WebGLTexture} colorTexture - A native color texture.
	 * @param {?WebGLTexture} [depthTexture=null] - A native depth texture.
	 */
	setXRRenderTargetTextures( renderTarget, colorTexture, depthTexture = null ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		const gl = this.gl;

		this.set( renderTarget.texture, {
			textureGPU: colorTexture,
			glTextureType: this.textureUtils.getGLTextureType( renderTarget.texture ),
			glInternalFormat: gl.RGBA8 // see #24698 why RGBA8 and not SRGB8_ALPHA8 is used
		} );

		if ( depthTexture !== null ) {

			this.set( renderTarget.depthTexture, {
				textureGPU: depthTexture,
				glTextureType: this.textureUtils.getGLTextureType( renderTarget.depthTexture ),
				glInternalFormat: renderTarget.stencilBuffer ? gl.DEPTH24_STENCIL8 : gl.DEPTH_COMPONENT24
			} );

			// The multisample_render_to_texture extension doesn't work properly if there
			// are midframe flushes and an external depth texture.
			if ( ( this.extensions.has( 'WEBGL_multisampled_render_to_texture' ) === true ) && renderTarget._autoAllocateDepthBuffer === true && renderTarget.multiview === false ) {

				warn( 'WebGLBackend: Render-to-texture extension was disabled because an external texture was provided' );

			}

			renderTarget._autoAllocateDepthBuffer = false;

		}

	}

	/**
	 * Inits a time stamp query for the given render context.
	 *
	 * @param {string} type - The type of the timestamp query.
	 * @param {string} uid - A unique identifier for the timestamp query.
	 */
	initTimestampQuery( type, uid ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		if ( ! this.disjoint || ! this.trackTimestamp ) return;

		if ( ! this.timestampQueryPool[ type ] ) {

			// TODO: Variable maxQueries?
			this.timestampQueryPool[ type ] = new WebGLTimestampQueryPool( this.gl, type, 2048 );

		}

		const timestampQueryPool = this.timestampQueryPool[ type ];

		const baseOffset = timestampQueryPool.allocateQueriesForContext( uid );

		if ( baseOffset !== null ) {

			timestampQueryPool.beginQuery( uid );

		}

	}

	// timestamp utils

	/**
	 * Prepares the timestamp buffer.
	 *
	 * @param {string} type - The type of the timestamp query.
	 * @param {string} uid - A unique identifier for the timestamp query.
	 */
	prepareTimestampBuffer( type, uid ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		if ( ! this.disjoint || ! this.trackTimestamp ) return;

		const timestampQueryPool = this.timestampQueryPool[ type ];

		timestampQueryPool.endQuery( uid );

	}


	/**
	 * Returns the backend's rendering context.
	 *
	 * @return {WebGL2RenderingContext} The rendering context.
	 */
	getContext() {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		return this.gl;

	}

	/**
	 * This method is executed at the beginning of a render call and prepares
	 * the WebGL state for upcoming render calls
	 *
	 * @param {RenderContext} renderContext - The render context.
	 */
	beginRender( renderContext ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		const { state } = this;
		const renderContextData = this.get( renderContext );

		//

		if ( renderContext.viewport ) {

			this.updateViewport( renderContext );

		} else {

			const { width, height } = renderContext;
			state.viewport( 0, 0, width, height );

		}

		if ( renderContext.scissor ) {

			this.updateScissor( renderContext );

		} else {

			const { width, height } = renderContext;
			state.scissor( 0, 0, width, height );

		}

		state.setScissorTest( renderContext.scissor );

		//

		this.initTimestampQuery( TimestampQuery.RENDER, this.getTimestampUID( renderContext ) );

		renderContextData.previousContext = this._currentContext;
		this._currentContext = renderContext;

		this._setFramebuffer( renderContext );
		this.clear( renderContext.clearColor, renderContext.clearDepth, renderContext.clearStencil, renderContext, false );

		const occlusionQueryCount = renderContext.occlusionQueryCount;
		const occlusionData = this.getOcclusionData( renderContext );

		if ( occlusionQueryCount > 0 ) {

			// Get a reference to the array of objects with queries. The occlusionData property
			// can be changed by another render pass before the async reading of all previous queries complete
			occlusionData.currentOcclusionQueries = occlusionData.occlusionQueries;
			occlusionData.currentOcclusionQueryObjects = occlusionData.occlusionQueryObjects;

			occlusionData.lastOcclusionObject = null;
			occlusionData.occlusionQueries = new Array( occlusionQueryCount );
			occlusionData.occlusionQueryObjects = new Array( occlusionQueryCount );
			occlusionData.occlusionQueryIndex = 0;

		} else if ( occlusionData.lastOcclusionObject !== undefined ) {

			// invalidate if there is a stale query

			occlusionData.lastOcclusionObject = undefined;

		}

	}

	/**
	 * This method is executed at the end of a render call and finalizes work
	 * after draw calls.
	 *
	 * @param {RenderContext} renderContext - The render context.
	 */
	finishRender( renderContext ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		const { gl, state } = this;
		const renderContextData = this.get( renderContext );
		const previousContext = renderContextData.previousContext;

		state.resetVertexState();

		const occlusionQueryCount = renderContext.occlusionQueryCount;

		if ( occlusionQueryCount > 0 ) {

			const lastOcclusionObject = this.getOcclusionData( renderContext ).lastOcclusionObject;

			if ( lastOcclusionObject && lastOcclusionObject.occlusionTest === true ) {

				gl.endQuery( gl.ANY_SAMPLES_PASSED );

			}

			this.resolveOccludedAsync( renderContext );

		}

		const textures = renderContext.textures;

		if ( textures !== null ) {

			for ( let i = 0; i < textures.length; i ++ ) {

				const texture = textures[ i ];

				if ( texture.generateMipmaps === true && texture.mipmapsAutoUpdate === true ) {

					this.generateMipmaps( texture );

				}

			}

		}

		this._currentContext = previousContext;

		this._resolveRenderTarget( renderContext );

		if ( previousContext !== null ) {

			this._setFramebuffer( previousContext );

			if ( previousContext.viewport ) {

				this.updateViewport( previousContext );

			} else {

				const { width, height } = previousContext;
				state.viewport( 0, 0, width, height );

			}

			if ( previousContext.scissor ) {

				this.updateScissor( previousContext );

			} else {

				const { width, height } = previousContext;
				state.scissor( 0, 0, width, height );

			}

			state.setScissorTest( previousContext.scissor );

			const previousRenderTarget = previousContext.renderTarget;

			if ( previousContext.textures !== null && previousContext.depth === true && previousRenderTarget !== null && previousRenderTarget.samples > 0 && this._useMultisampledExtension( previousRenderTarget ) ) {

				this.clear( false, true, previousContext.stencil, previousContext, false, false );

			}

		}

		this.prepareTimestampBuffer( TimestampQuery.RENDER, this.getTimestampUID( renderContext ) );

	}

	/**
	 * This method processes the result of occlusion queries and writes it
	 * into the occlusion data of the render context.
	 *
	 * @async
	 * @param {RenderContext} renderContext - The render context.
	 */
	resolveOccludedAsync( renderContext ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		const occlusionData = this.getOcclusionData( renderContext );

		// handle occlusion query results

		const { currentOcclusionQueries, currentOcclusionQueryObjects } = occlusionData;

		if ( currentOcclusionQueries && currentOcclusionQueryObjects ) {

			const occluded = new WeakSet();
			const { gl } = this;

			occlusionData.currentOcclusionQueryObjects = null;
			occlusionData.currentOcclusionQueries = null;

			const check = () => {

				let completed = true;

				// check all queries and requeue as appropriate
				for ( let i = 0; i < currentOcclusionQueries.length; i ++ ) {

					const query = currentOcclusionQueries[ i ];

					if ( ! query ) continue;

					if ( gl.getQueryParameter( query, gl.QUERY_RESULT_AVAILABLE ) ) {

						if ( gl.getQueryParameter( query, gl.QUERY_RESULT ) === 0 ) occluded.add( currentOcclusionQueryObjects[ i ] );

						currentOcclusionQueries[ i ] = null;
						gl.deleteQuery( query );

					} else {

						completed = false;

					}

				}

				if ( completed === false ) {

					requestAnimationFrame( check );

				} else {

					occlusionData.occluded = occluded;

				}

			};

			check();

		}

	}

	/**
	 * Returns `true` if the given 3D object is fully occluded by other
	 * 3D objects in the scene.
	 *
	 * @param {RenderContext} renderContext - The render context.
	 * @param {Object3D} object - The 3D object to test.
	 * @return {boolean} Whether the 3D object is fully occluded or not.
	 */
	isOccluded( renderContext, object ) {

		const occlusionData = this.getOcclusionData( renderContext );

		return occlusionData.occluded && occlusionData.occluded.has( object );

	}

	/**
	 * Updates the viewport with the values from the given render context.
	 *
	 * @param {RenderContext} renderContext - The render context.
	 */
	updateViewport( renderContext ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		const { state } = this;
		const { x, y, width, height } = renderContext.viewportValue;

		state.viewport( x, renderContext.height - height - y, width, height );

	}

	/**
	 * Updates the scissor with the values from the given render context.
	 *
	 * @param {RenderContext} renderContext - The render context.
	 */
	updateScissor( renderContext ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		const { state } = this;
		const { x, y, width, height } = renderContext.scissorValue;

		state.scissor( x, renderContext.height - height - y, width, height );

	}

	/**
	 * Defines the scissor test.
	 *
	 * @param {boolean} boolean - Whether the scissor test should be enabled or not.
	 */
	setScissorTest( boolean ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		const state = this.state;

		state.setScissorTest( boolean );

	}

	/**
	 * Restores the WebGL state to its default and invalidates the internal state cache.
	 */
	resetState() {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		this.state.reset();

	}

	/**
	 * Returns the clear color and alpha into a single
	 * color object.
	 *
	 * @return {Color4} The clear color.
	 */
	getClearColor() {

		const clearColor = super.getClearColor();

		// Since the canvas is always created with alpha: true,
		// WebGL must always premultiply the clear color.

		clearColor.r *= clearColor.a;
		clearColor.g *= clearColor.a;
		clearColor.b *= clearColor.a;

		return clearColor;

	}

	/**
	 * Performs a clear operation.
	 *
	 * @param {boolean} color - Whether the color buffer should be cleared or not.
	 * @param {boolean} depth - Whether the depth buffer should be cleared or not.
	 * @param {boolean} stencil - Whether the stencil buffer should be cleared or not.
	 * @param {?Object} [descriptor=null] - The render context of the current set render target.
	 * @param {boolean} [setFrameBuffer=true] - Controls whether the intermediate framebuffer should be set or not.
	 * @param {boolean} [resolveRenderTarget=true] - Controls whether an active render target should be resolved
	 * or not. Only relevant for explicit clears.
	 */
	clear( color, depth, stencil, descriptor = null, setFrameBuffer = true, resolveRenderTarget = true ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		const { gl, renderer } = this;

		if ( descriptor === null ) {

			const clearColor = this.getClearColor();

			descriptor = {
				textures: null,
				clearColorValue: clearColor
			};

		}

		//

		let clear = 0;

		if ( color ) clear |= gl.COLOR_BUFFER_BIT;
		if ( depth ) clear |= gl.DEPTH_BUFFER_BIT;
		if ( stencil ) clear |= gl.STENCIL_BUFFER_BIT;

		if ( clear !== 0 ) {

			let clearColor;

			if ( descriptor.clearColorValue ) {

				clearColor = descriptor.clearColorValue;

			} else {

				clearColor = this.getClearColor();

			}

			const clearDepth = renderer.getClearDepth();
			const clearStencil = renderer.getClearStencil();

			if ( color ) this.state.setColorMask( true );
			if ( depth ) this.state.setDepthMask( true );
			if ( stencil ) this.state.setStencilMask( 0xffffffff );

			if ( descriptor.textures === null ) {

				if ( color ) gl.clearColor( clearColor.r, clearColor.g, clearColor.b, clearColor.a );
				if ( depth ) gl.clearDepth( clearDepth );
				if ( stencil ) gl.clearStencil( clearStencil );

				gl.clear( clear );

			} else {

				if ( setFrameBuffer ) this._setFramebuffer( descriptor );

				if ( color ) {

					for ( let i = 0; i < descriptor.textures.length; i ++ ) {

						const mrtClearColor = descriptor.mrt ? descriptor.mrt.getClearColor( descriptor.textures[ i ].name ) : null;

						if ( mrtClearColor !== null ) {

							gl.clearBufferfv( gl.COLOR, i, [ mrtClearColor.r, mrtClearColor.g, mrtClearColor.b, mrtClearColor.a ] );

						} else if ( i === 0 ) {

							gl.clearBufferfv( gl.COLOR, i, [ clearColor.r, clearColor.g, clearColor.b, clearColor.a ] );

						} else {

							gl.clearBufferfv( gl.COLOR, i, [ 0, 0, 0, 1 ] );

						}

					}

				}

				if ( depth && stencil ) {

					gl.clearBufferfi( gl.DEPTH_STENCIL, 0, clearDepth, clearStencil );

				} else if ( depth ) {

					gl.clearBufferfv( gl.DEPTH, 0, [ clearDepth ] );

				} else if ( stencil ) {

					gl.clearBufferiv( gl.STENCIL, 0, [ clearStencil ] );

				}

				if ( setFrameBuffer && resolveRenderTarget ) this._resolveRenderTarget( descriptor );

				// Restore the framebuffer of the active render pass when clearing an unrelated
				// render target, so subsequent draws in the pass don't bind to the cleared target.
				if ( setFrameBuffer && this._currentContext !== null && this._currentContext !== descriptor ) {

					this._setFramebuffer( this._currentContext );

				}

			}

		}

	}

	/**
	 * This method is executed at the beginning of a compute call and
	 * prepares the state for upcoming compute tasks.
	 *
	 * @param {Node|Array<Node>} computeGroup - The compute node(s).
	 */
	beginCompute( computeGroup ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		const { state, gl } = this;

		//

		state.bindFramebuffer( gl.FRAMEBUFFER, null );
		this.initTimestampQuery( TimestampQuery.COMPUTE, this.getTimestampUID( computeGroup ) );

	}

	/**
	 * Executes a compute command for the given compute node.
	 *
	 * @param {Node|Array<Node>} computeGroup - The group of compute nodes of a compute call. Can be a single compute node.
	 * @param {Node} computeNode - The compute node.
	 * @param {Array<BindGroup>} bindings - The bindings.
	 * @param {ComputePipeline} pipeline - The compute pipeline.
	 * @param {?number} [count=null] - The count of compute invocations. If `null`, the count is determined by the compute node.
	 */
	compute( computeGroup, computeNode, bindings, pipeline, count = null ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		const { state, gl } = this;

		if ( this.discard === false ) {

			// required here to handle async behaviour of render.compute()
			state.enable( gl.RASTERIZER_DISCARD );
			this.discard = true;

		}

		const { programGPU, transformAttributes, attributes } = this.get( pipeline );

		// the buffers are managed by the renderer's attributes so they are re-created after disposal

		for ( let i = 0; i < attributes.length; i ++ ) this._updateComputeAttribute( attributes[ i ] );
		for ( let i = 0; i < transformAttributes.length; i ++ ) this._updateComputeAttribute( transformAttributes[ i ] );

		const vaoGPU = this.vertexArrayUtils.getVAO( pipeline, attributes );

		state.setVertexState( vaoGPU );

		state.useProgram( programGPU );

		this._bindUniforms( bindings );

		// the buffers are only bound to the default transform feedback object during the dispatch so
		// no transform feedback object keeps the memory of disposed buffers allocated

		for ( let i = 0; i < transformAttributes.length; i ++ ) {

			gl.bindBufferBase( gl.TRANSFORM_FEEDBACK_BUFFER, i, this.get( transformAttributes[ i ] ).transformBuffer );

		}

		gl.beginTransformFeedback( gl.POINTS );

		count = ( count !== null ) ? count : computeNode.count;

		if ( Array.isArray( count ) ) {

			warnOnce( 'WebGLBackend.compute(): The count parameter must be a single number, not an array.' );

			count = count[ 0 ];

		} else if ( count && typeof count === 'object' && count.isIndirectStorageBufferAttribute ) {

			warnOnce( 'WebGLBackend.compute(): The count parameter must be a single number, not IndirectStorageBufferAttribute' );

			count = computeNode.count;

		}

		if ( attributes[ 0 ].isStorageInstancedBufferAttribute ) {

			gl.drawArraysInstanced( gl.POINTS, 0, 1, count );

		} else {

			gl.drawArrays( gl.POINTS, 0, count );

		}

		gl.endTransformFeedback();

		for ( let i = 0; i < transformAttributes.length; i ++ ) {

			gl.bindBufferBase( gl.TRANSFORM_FEEDBACK_BUFFER, i, null );

		}

		// switch active buffers

		for ( let i = 0; i < transformAttributes.length; i ++ ) {

			const dualAttributeData = this.get( transformAttributes[ i ] );

			if ( dualAttributeData.pbo && this.has( dualAttributeData.pbo ) ) {

				this.textureUtils.copyBufferToTexture( dualAttributeData.transformBuffer, dualAttributeData.pbo );

			}

			dualAttributeData.switchBuffers();

			this.vertexArrayUtils._switchEpoch ++; // IWSDK perf (glLookup)


		}

	}

	/**
	 * Creates or updates the GPU buffer of the given compute attribute via the renderer's
	 * attributes so it is tracked like other attributes.
	 *
	 * @private
	 * @param {BufferAttribute|InterleavedBufferAttribute} attribute - The buffer attribute.
	 */
	_updateComputeAttribute( attribute ) {

		const bufferAttribute = this.getBufferAttribute( attribute );
		const attributeType = ( attribute.isStorageBufferAttribute || attribute.isStorageInstancedBufferAttribute ) ? AttributeType.STORAGE : AttributeType.VERTEX;

		this.renderer._attributes.update( bufferAttribute, attributeType );

	}

	/**
	 * This method is executed at the end of a compute call and
	 * finalizes work after compute tasks.
	 *
	 * @param {Node|Array<Node>} computeGroup - The compute node(s).
	 */
	finishCompute( computeGroup ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		const { state, gl } = this;

		this.discard = false;

		state.disable( gl.RASTERIZER_DISCARD );

		this.prepareTimestampBuffer( TimestampQuery.COMPUTE, this.getTimestampUID( computeGroup ) );

		if ( this._currentContext ) {

			this._setFramebuffer( this._currentContext );

		}

	}

	/**
	 * Internal to determine if the current render target is a render target array with depth 2D array texture.
	 *
	 * @param {RenderContext} renderContext - The render context.
	 * @return {boolean} Whether the render target is a render target array with depth 2D array texture.
	 *
	 * @private
	 */
	_isRenderCameraDepthArray( renderContext ) {

		return renderContext.depthTexture && renderContext.depthTexture.isArrayTexture && renderContext.camera.isArrayCamera;

	}

	/**
	 * Internal draw function.
	 *
	 * @private
	 * @param {Object3D} object - The object to render.
	 * @param {WebGLBufferRenderer} renderer - The internal renderer.
	 * @param {number} firstVertex - The first vertex to render.
	 * @param {number} vertexCount - The vertex count.
	 * @param {number} instanceCount - The intance count.
	 * @param {WebGLProgram} programGPU - The raw WebGL shader program.
	 */
	_draw( object, renderer, firstVertex, vertexCount, instanceCount, programGPU ) {

		if ( object.isBatchedMesh ) {

			if ( this.hasFeature( 'WEBGL_multi_draw' ) === false ) {

				const { gl } = this;

				const drawIdLocation = gl.getUniformLocation( programGPU, 'nodeUniformDrawId' );

				const starts = object._multiDrawStarts;
				const counts = object._multiDrawCounts;
				const drawCount = object._multiDrawCount;

				for ( let i = 0; i < drawCount; i ++ ) {

					gl.uniform1ui( drawIdLocation, i );
					renderer.render( starts[ i ], counts[ i ] );

				}

			} else {

				renderer.renderMultiDraw( object._multiDrawStarts, object._multiDrawCounts, object._multiDrawCount );

			}

		} else if ( instanceCount > 1 ) {

			renderer.renderInstances( firstVertex, vertexCount, instanceCount );

		} else {

			renderer.render( firstVertex, vertexCount );

		}

	}

	/**
	 * Executes a draw command for the given render object.
	 *
	 * @param {RenderObject} renderObject - The render object to draw.
	 * @param {Info} info - Holds a series of statistical information about the GPU memory and the rendering process.
	 */
	draw( renderObject, info ) {

		this._shadowFastLast = renderObject; // perf3-gl `glShadowFast`

		// IWSDK perf (glKick): every 8 draws, see whether the command stream is due for a kick
		if ( ( ++ this._kickDraws & this._kickMask ) === 0 && this.renderer.iwsdkPerf.glKick !== false ) this._kick();

		if ( this._drawsDeferred === true ) {

			// IWSDK perf (glArena): uniform data of this batch is not on the GPU yet, record the draw

			if ( this._canRecordDraw( renderObject ) === true ) {

				const gl = this.gl;
				const recorder = this._drawRecorder;

				this.gl = recorder;
				this.state.gl = recorder;
				this.bufferRenderer.gl = recorder;

				try {

					this._drawNow( renderObject, info );

				} finally {

					this.gl = gl;
					this.state.gl = gl;
					this.bufferRenderer.gl = gl;

				}

				return;

			}

			this._flushDraws();

		}

		this._drawNow( renderObject, info );

	}

	/**
	 * Prepares the private part of a shadow fast record (perf3-gl `glShadowFast`): an arena slot per non-shared
	 * uniform group of the render object, holding a copy of the group (the uniforms of the refresh plan are written
	 * into it per draw), and the binding packet with the slots in place of the groups.
	 *
	 * @param {Object} rec - The fast record.
	 * @param {RenderObject} renderObject - The render object.
	 * @param {Object} plan - The render object's refresh plan.
	 * @return {boolean} Whether the record can be drawn fast.
	 */
	shadowFastPrepare( rec, renderObject, plan ) {

		const arena = this._uniformArena;
		const groups = [];

		rec.groups = groups;
		rec.packet = null;
		rec.packetEpoch = - 1;

		const pipelineData = this.get( renderObject.pipeline );

		if ( pipelineData.programGPU === undefined || pipelineData.programGPU === null ) return false;

		rec.programGPU = pipelineData.programGPU;

		for ( const bindGroup of renderObject.getBindings() ) {

			if ( bindGroup.bindings.length === 0 || bindGroup.bindings[ 0 ].groupNode.shared === true ) continue;

			for ( const binding of bindGroup.bindings ) {

				if ( binding.isSampledTexture === true || binding.isSampler === true ) continue;

				if ( binding.isUniformsGroup !== true ) return false;

				const array = binding.buffer;
				const slot = arena.allocate( array.byteLength );

				if ( slot === null ) return false;

				const words = array.byteLength >> 2;
				const group = {
					binding,
					slot,
					f32: new Float32Array( slot.chunk.data, slot.offset, words ),
					i32: new Int32Array( slot.chunk.data, slot.offset, words ),
					u32: new Uint32Array( slot.chunk.data, slot.offset, words ),
					mirror: new Float64Array( words ).fill( NaN ),
					uniforms: [],
					kinds: null,
					views: null
				};

				groups.push( group );

				// a reused slot may be read by a recorded draw of this batch

				if ( this._drawsDeferred === true && slot.batch === this._drawBatch ) this._flushDraws();

				arena.write( slot, new Uint32Array( array.buffer, array.byteOffset, words ), 0, words );

				this._drawsDeferred = true;

				// the uniforms the refresh plan writes (untracked ones; tracked ones keep the copied values)

				const planGroup = plan.groups.find( ( g ) => g.binding === binding );

				if ( planGroup !== undefined ) {

					const kinds = planGroup.transformKinds;
					const views = new Uint8Array( kinds.length );

					for ( let i = 0; i < kinds.length; i ++ ) {

						if ( kinds[ i ] > 6 ) return false;

						const type = planGroup.transformUniforms[ i ].getType();

						views[ i ] = ( type === 'int' || type === 'ivec2' || type === 'ivec3' || type === 'ivec4' ) ? 1 : ( type === 'uint' || type === 'uvec2' || type === 'uvec3' || type === 'uvec4' ) ? 2 : 0;

					}

					group.uniforms = planGroup.transformUniforms;
					group.kinds = kinds;
					group.views = views;

				}

			}

		}

		const index = renderObject.getIndex();

		rec.indexData = index !== null ? this.get( index ) : null;

		if ( index !== null && rec.indexData.type === undefined ) return false;

		return true;

	}

	/**
	 * Returns the arena slots of a shadow fast record (perf3-gl `glShadowFast`).
	 *
	 * @param {Object} rec - The fast record.
	 */
	shadowFastRelease( rec ) {

		const groups = rec.groups;

		if ( groups === null ) return;

		rec.groups = null;
		rec.packet = null;

		if ( this._uniformArena === null ) return;

		for ( let i = 0; i < groups.length; i ++ ) this._uniformArena.release( groups[ i ].slot );

	}

	/**
	 * Makes the binding packet of a shadow fast record (perf3-gl `glShadowFast`): `_makeBindingPacket()` with the
	 * record's slots in place of the render object's non-shared uniform groups.
	 *
	 * @private
	 * @param {Object} rec - The fast record.
	 * @return {Array} The packet.
	 */
	_shadowFastPacket( rec ) {

		const bindings = rec.renderObject.getBindings();

		let list = bindings._glBindingList;

		if ( list === undefined ) {

			const uniformBuffers = [];
			const textures = [];

			for ( const bindGroup of bindings ) {

				for ( const binding of bindGroup.bindings ) {

					if ( binding.isUniformsGroup || binding.isUniformBuffer ) uniformBuffers.push( binding );
					else if ( binding.isSampledTexture ) textures.push( binding );

				}

			}

			list = bindings._glBindingList = { uniformBuffers, textures };

		}

		const packet = [ this._packetEpoch, list.uniformBuffers.length ];
		const groups = rec.groups;

		for ( const binding of list.uniformBuffers ) {

			let group = null;

			for ( let i = 0; i < groups.length; i ++ ) if ( groups[ i ].binding === binding ) group = groups[ i ];

			if ( group !== null ) {

				packet.push( group.slot.chunk.buffer, group.slot.offset, group.slot.byteLength, group.slot );
				continue;

			}

			let bindingData = binding._backendData;

			if ( bindingData === null || bindingData === undefined ) bindingData = binding._backendData = this.get( binding );

			const slot = bindingData.arenaSlot;

			if ( slot !== undefined ) packet.push( slot.chunk.buffer, slot.offset, slot.byteLength, slot );
			else packet.push( bindingData.bufferGPU, 0, 0, null );

		}

		packet.push( list.textures.length );

		for ( const binding of list.textures ) {

			let bindingData = binding._backendData;

			if ( bindingData === null || bindingData === undefined ) bindingData = binding._backendData = this.get( binding );

			packet.push( bindingData.glTextureType, bindingData.textureGPU );

		}

		rec.packet = packet;
		rec.packetEpoch = this._packetEpoch;

		return packet;

	}

	/**
	 * Draws a shadow caster from its fast record (perf3-gl `glShadowFast`): writes the refresh plan's uniforms
	 * (after the renderer ran the plan's node updates) into the record's arena slots where they changed, then binds
	 * the record's packet, the shadow material state, program and VAO and issues the draw (recorded while a batch is
	 * open, like `draw()`).
	 *
	 * @param {Object} rec - The fast record.
	 * @param {boolean} frontFaceCW - Whether the caster's world matrix mirrors (front faces clockwise).
	 */
	shadowFastDraw( rec, frontFaceCW ) {

		if ( ( ++ this._kickDraws & this._kickMask ) === 0 && this.renderer.iwsdkPerf.glKick !== false ) this._kick();

		// the plan's uniforms into the private slots (UniformsGroup's update methods against a mirror)

		const groups = rec.groups;

		for ( let g = 0, gl = groups.length; g < gl; g ++ ) {

			const group = groups[ g ];
			const uniforms = group.uniforms;
			const l = uniforms.length;

			if ( l === 0 ) continue;

			const kinds = group.kinds;
			const views = group.views;
			const m = group.mirror;
			const f = group.f32;

			let lo = Infinity;
			let hi = 0;

			for ( let i = 0; i < l; i ++ ) {

				const uniform = uniforms[ i ];
				const o = uniform.offset;
				const kind = kinds[ i ];

				if ( kind === 6 ) {

					const e = uniform.getValue().elements;

					let k = 0;

					while ( k < 16 && m[ o + k ] === e[ k ] ) k ++;

					if ( k < 16 ) {

						if ( lo === Infinity ) this._shadowFastBeforeWrite( group.slot );

						for ( ; k < 16; k ++ ) f[ o + k ] = m[ o + k ] = e[ k ];

						if ( o < lo ) lo = o;
						if ( o + 16 > hi ) hi = o + 16;

					}

				} else if ( kind === 5 ) {

					const e = uniform.getValue().elements;

					if ( m[ o ] !== e[ 0 ] || m[ o + 1 ] !== e[ 1 ] || m[ o + 2 ] !== e[ 2 ] ||
						m[ o + 4 ] !== e[ 3 ] || m[ o + 5 ] !== e[ 4 ] || m[ o + 6 ] !== e[ 5 ] ||
						m[ o + 8 ] !== e[ 6 ] || m[ o + 9 ] !== e[ 7 ] || m[ o + 10 ] !== e[ 8 ] ) {

						if ( lo === Infinity ) this._shadowFastBeforeWrite( group.slot );

						f[ o ] = m[ o ] = e[ 0 ];
						f[ o + 1 ] = m[ o + 1 ] = e[ 1 ];
						f[ o + 2 ] = m[ o + 2 ] = e[ 2 ];
						f[ o + 4 ] = m[ o + 4 ] = e[ 3 ];
						f[ o + 5 ] = m[ o + 5 ] = e[ 4 ];
						f[ o + 6 ] = m[ o + 6 ] = e[ 5 ];
						f[ o + 8 ] = m[ o + 8 ] = e[ 6 ];
						f[ o + 9 ] = m[ o + 9 ] = e[ 7 ];
						f[ o + 10 ] = m[ o + 10 ] = e[ 8 ];

						if ( o < lo ) lo = o;
						if ( o + 11 > hi ) hi = o + 11;

					}

				} else {

					// numbers, vectors, colors (in the int / uint / float view of the uniform's type)

					const value = uniform.getValue();
					const b = views[ i ] === 0 ? f : views[ i ] === 1 ? group.i32 : group.u32;

					let n, x, y = 0, z = 0, w = 0;

					if ( kind === 0 ) {

						n = 1;
						x = typeof value === 'boolean' ? ( value === true ? 1 : 0 ) : value;

					} else if ( kind === 4 ) {

						n = 3; x = value.r; y = value.g; z = value.b;

					} else {

						n = kind + 1; x = value.x; y = value.y;

						if ( n > 2 ) z = value.z;
						if ( n > 3 ) w = value.w;

					}

					if ( m[ o ] !== x || ( n > 1 && m[ o + 1 ] !== y ) || ( n > 2 && m[ o + 2 ] !== z ) || ( n > 3 && m[ o + 3 ] !== w ) ) {

						if ( lo === Infinity ) this._shadowFastBeforeWrite( group.slot );

						b[ o ] = m[ o ] = x;

						if ( n > 1 ) b[ o + 1 ] = m[ o + 1 ] = y;
						if ( n > 2 ) b[ o + 2 ] = m[ o + 2 ] = z;
						if ( n > 3 ) b[ o + 3 ] = m[ o + 3 ] = w;

						if ( o < lo ) lo = o;
						if ( o + n > hi ) hi = o + n;

					}

				}

			}

			if ( lo < hi ) {

				const slot = group.slot;

				this._uniformArena.markDirty( slot.chunk, slot.offset + lo * 4, slot.offset + hi * 4 );

				this._drawsDeferred = true;

			}

		}

		if ( this._drawsDeferred === true ) {

			// uniform data of this batch is not on the GPU yet: record the draw (see draw())

			const gl = this.gl;
			const recorder = this._drawRecorder;

			this.gl = recorder;
			this.state.gl = recorder;
			this.bufferRenderer.gl = recorder;

			try {

				this._shadowFastDrawNow( rec, frontFaceCW );

			} finally {

				this.gl = gl;
				this.state.gl = gl;
				this.bufferRenderer.gl = gl;

			}

			return;

		}

		this._shadowFastDrawNow( rec, frontFaceCW );

	}

	/**
	 * Flushes the batch before a shadow fast record's slot is written if a recorded draw reads it (perf3-gl
	 * `glShadowFast`, see `_beforeArenaWrite()`).
	 *
	 * @private
	 * @param {Object} slot - The slot.
	 */
	_shadowFastBeforeWrite( slot ) {

		if ( this._drawsDeferred === true && slot.batch === this._drawBatch ) this._flushDraws();

	}

	/**
	 * The GL calls of a shadow fast draw (perf3-gl `glShadowFast`): `_drawNow()` for a mesh drawn with the shadow
	 * material (no array camera, MRT, occlusion query or clipping planes).
	 *
	 * @private
	 * @param {Object} rec - The fast record.
	 * @param {boolean} frontFaceCW - Whether the front faces are clockwise.
	 */
	_shadowFastDrawNow( rec, frontFaceCW ) {

		const renderObject = rec.renderObject;
		const drawParams = renderObject.getDrawParameters();

		if ( drawParams === null ) return;

		const { gl, state } = this;

		// bindings (_bindUniforms() with the record's packet)

		let packet = rec.packet;

		if ( packet === null || rec.packetEpoch !== this._packetEpoch ) packet = this._shadowFastPacket( rec );

		const UNIFORM_BUFFER = gl.UNIFORM_BUFFER;
		const deferred = this._drawsDeferred;
		const batch = this._drawBatch;
		const uniformBufferCount = packet[ 1 ];

		let p = 2;

		for ( let i = 0; i < uniformBufferCount; i ++, p += 4 ) {

			const slot = packet[ p + 3 ];

			if ( slot !== null ) {

				if ( deferred === true ) slot.batch = batch;

				state.bindBufferRange( UNIFORM_BUFFER, i, packet[ p ], packet[ p + 1 ], packet[ p + 2 ] );

			} else {

				state.bindBufferBase( UNIFORM_BUFFER, i, packet[ p ] );

			}

		}

		const textureCount = packet[ p ];

		p ++;

		for ( let i = 0; i < textureCount; i ++, p += 2 ) {

			state.bindTexture( packet[ p ], packet[ p + 1 ], gl.TEXTURE0 + i );

		}

		// the shadow material's state: only its side and the winding change between the casters of a render

		const material = renderObject.material;

		if ( this._shadowFastState !== material || this._shadowFastStateSide !== material.side || this._shadowFastStateCW !== frontFaceCW || this._shadowFastStateTransparent !== material.transparent ) {

			state.setMaterial( material, frontFaceCW, 0 );

			this._shadowFastState = material;
			this._shadowFastStateSide = material.side;
			this._shadowFastStateCW = frontFaceCW;
			this._shadowFastStateTransparent = material.transparent;

		}

		state.useProgram( rec.programGPU );

		const index = renderObject.getIndex();

		state.setVertexState( this.vertexArrayUtils.getVAO( renderObject, renderObject.getAttributes(), index ) );

		const renderer = this.bufferRenderer;
		const object = renderObject.object;

		renderer.mode = gl.TRIANGLES;
		renderer.object = object;

		const { vertexCount, instanceCount } = drawParams;
		let { firstVertex } = drawParams;

		if ( index !== null ) {

			firstVertex *= index.array.BYTES_PER_ELEMENT;

			renderer.index = index.count;
			renderer.type = rec.indexData.type;

		} else {

			renderer.index = 0;

		}

		this._draw( object, renderer, firstVertex, vertexCount, instanceCount, rec.programGPU );

	}

	/**
	 * Issues the GL calls of a draw (`draw()` without the IWSDK perf deferral).
	 *
	 * @private
	 * @param {RenderObject} renderObject - The render object to draw.
	 */
	_drawNow( renderObject/*, info*/ ) {

		const { object, pipeline, material, context, hardwareClippingPlanes } = renderObject;

		let pipelineData = renderObject._pipelineBackendDataFor === pipeline ? renderObject._pipelineBackendData : null;

		if ( pipelineData === null ) {

			pipelineData = this.get( pipeline );

			if ( this.renderer.iwsdkPerf.draw !== false ) {

				renderObject._pipelineBackendData = pipelineData;
				renderObject._pipelineBackendDataFor = pipeline;

			}

		}

		const { programGPU } = pipelineData;

		const { gl, state } = this;

		const drawParams = renderObject.getDrawParameters();

		if ( drawParams === null ) return;

		//

		this._bindUniforms( renderObject.getBindings() );

		const frontFaceCW = ( object.isMesh && object.matrixWorld.determinantAffine() < 0 );

		state.setMaterial( material, frontFaceCW, hardwareClippingPlanes );

		if ( context.mrt !== null && context.textures !== null ) {

			state.setMRTBlending( context.textures, context.mrt, material );

		}

		state.useProgram( programGPU );

		// vertex state

		const index = renderObject.getIndex();

		const vaoGPU = this.vertexArrayUtils.getVAO( renderObject, renderObject.getAttributes(), index );

		state.setVertexState( vaoGPU );

		//

		if ( context.occlusionQueryCount > 0 ) {

			const occlusionData = this.getOcclusionData( context );

			const lastObject = occlusionData.lastOcclusionObject;

			if ( lastObject !== object ) {

				if ( lastObject !== null && lastObject.occlusionTest === true ) {

					gl.endQuery( gl.ANY_SAMPLES_PASSED );

					occlusionData.occlusionQueryIndex ++;

				}

				if ( object.occlusionTest === true ) {

					const query = gl.createQuery();

					gl.beginQuery( gl.ANY_SAMPLES_PASSED, query );

					occlusionData.occlusionQueries[ occlusionData.occlusionQueryIndex ] = query;
					occlusionData.occlusionQueryObjects[ occlusionData.occlusionQueryIndex ] = object;

				}

				occlusionData.lastOcclusionObject = object;

			}

		}

		//
		const renderer = this.bufferRenderer;

		if ( object.isPoints ) renderer.mode = gl.POINTS;
		else if ( object.isLineSegments ) renderer.mode = gl.LINES;
		else if ( object.isLine ) renderer.mode = gl.LINE_STRIP;
		else if ( object.isLineLoop ) renderer.mode = gl.LINE_LOOP;
		else {

			if ( material.wireframe === true ) {

				state.setLineWidth( material.wireframeLinewidth * this.renderer.getPixelRatio() );
				renderer.mode = gl.LINES;

			} else {

				renderer.mode = gl.TRIANGLES;

			}

		}

		//

		const { vertexCount, instanceCount } = drawParams;
		let { firstVertex } = drawParams;

		renderer.object = object;

		if ( index !== null ) {

			firstVertex *= index.array.BYTES_PER_ELEMENT;

			// IWSDK perf (glState): the index data the VAO check of glDraw keeps (the last buffer data object)

			const vertexState = renderObject._glVertexState;

			const indexData = vertexState !== undefined && vertexState !== null && vertexState.index === index && this.renderer.iwsdkPerf.glState !== false ?
				vertexState.buffersData[ vertexState.buffersData.length - 1 ] : this.get( index );

			renderer.index = index.count;
			renderer.type = indexData.type;

		} else {

			renderer.index = 0;

		}

		if ( renderObject.camera.isArrayCamera === true && renderObject.camera.cameras.length > 0 && renderObject.camera.isMultiViewCamera === false ) {

			const cameraData = this.get( renderObject.camera );
			const cameras = renderObject.camera.cameras;
			const cameraIndex = renderObject.getBindingGroup( 'cameraIndex' ).bindings[ 0 ];

			if ( cameraData.indexesGPU === undefined || cameraData.indexesGPU.length !== cameras.length ) {

				const data = new Uint32Array( [ 0, 0, 0, 0 ] );
				const indexesGPU = [];

				for ( let i = 0, len = cameras.length; i < len; i ++ ) {

					const bufferGPU = gl.createBuffer();

					data[ 0 ] = i;

					gl.bindBuffer( gl.UNIFORM_BUFFER, bufferGPU );
					gl.bufferData( gl.UNIFORM_BUFFER, data, gl.STATIC_DRAW );

					indexesGPU.push( bufferGPU );

				}

				cameraData.indexesGPU = indexesGPU; // TODO: Create a global library for this

			}

			let cameraIndexBufferIndex = 0;

			// IWSDK perf (glLookup): the slot of the camera index buffer, kept per bindings array

			const bindingsArray = renderObject.getBindings();
			const keptSlot = bindingsArray._glCameraIndexSlot;

			if ( keptSlot !== undefined && keptSlot.binding === cameraIndex && this.renderer.iwsdkPerf.glLookup !== false ) cameraIndexBufferIndex = keptSlot.index;
			else bindingsSearch: for ( const bindGroup of bindingsArray ) {

				for ( const binding of bindGroup.bindings ) {

					if ( binding === cameraIndex ) break bindingsSearch;

					if ( binding.isUniformsGroup || binding.isUniformBuffer ) cameraIndexBufferIndex ++;

				}

			}

			if ( keptSlot === undefined || keptSlot.binding !== cameraIndex ) bindingsArray._glCameraIndexSlot = { binding: cameraIndex, index: cameraIndexBufferIndex };

			const renderTarget = this._currentContext.renderTarget;

			const pixelRatio = ( renderTarget === null || renderTarget.isPostProcessingRenderTarget === true ) ? this.renderer.getPixelRatio() : 1;
			const isRenderCameraDepthArray = this._isRenderCameraDepthArray( this._currentContext );
			const prevActiveCubeFace = this._currentContext.activeCubeFace;

			if ( isRenderCameraDepthArray ) {

				// Clear the depth texture
				const textureData = this.get( this._currentContext.depthTexture );

				if ( textureData.clearedRenderId !== this.renderer._nodes.nodeFrame.renderId ) {

					textureData.clearedRenderId = this.renderer._nodes.nodeFrame.renderId;

					const { stencilBuffer } = renderTarget;

					for ( let i = 0, len = cameras.length; i < len; i ++ ) {

						this.renderer._activeCubeFace = i;
						this._currentContext.activeCubeFace = i;

						this._setFramebuffer( this._currentContext );
						this.clear( false, true, stencilBuffer, this._currentContext, false, false );

					}

					this.renderer._activeCubeFace = prevActiveCubeFace;
					this._currentContext.activeCubeFace = prevActiveCubeFace;

				}

			}

			const frustumArray = context.frustumArray;

			for ( let i = 0, len = cameras.length; i < len; i ++ ) {

				const subCamera = cameras[ i ];

				if ( object.layers.test( subCamera.layers ) && ( renderObject.camera.perCameraFrustumCulled === false || object.frustumCulled === false || object.intersectsFrustum( frustumArray.getFrustum( i ) ) ) ) {

					if ( isRenderCameraDepthArray ) {

						// Update the active layer
						this.renderer._activeCubeFace = i;
						this._currentContext.activeCubeFace = i;

						this._setFramebuffer( this._currentContext );

					}

					const vp = subCamera.viewport;

					if ( vp !== undefined ) {

						const x = vp.x * pixelRatio;
						const y = vp.y * pixelRatio;
						const width = vp.width * pixelRatio;
						const height = vp.height * pixelRatio;

						state.viewport(
							Math.floor( x ),
							Math.floor( renderObject.context.height - height - y ),
							Math.floor( width ),
							Math.floor( height )
						);

					}

					state.bindBufferBase( gl.UNIFORM_BUFFER, cameraIndexBufferIndex, cameraData.indexesGPU[ i ] );

					this._draw( object, renderer, firstVertex, vertexCount, instanceCount, programGPU );

				}

				this._currentContext.activeCubeFace = prevActiveCubeFace;
				this.renderer._activeCubeFace = prevActiveCubeFace;

			}

		} else {

			this._draw( object, renderer, firstVertex, vertexCount, instanceCount, programGPU );

		}

	}

	/**
	 * Releases the VAO of the given render object.
	 *
	 * @param {RenderObject} renderObject - The render object.
	 */
	deleteVertexState( renderObject ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		this.vertexArrayUtils.releaseVAO( renderObject );

	}

	/**
	 * Always returns `false` since WebGL has no pipeline state objects. Render state
	 * like blending, depth/stencil or the vertex layout is set per draw, so a render
	 * pipeline only represents a linked shader program which never needs an update.
	 *
	 * @param {RenderObject} renderObject - The render object.
	 * @return {boolean} Whether the render pipeline requires an update or not.
	 */
	needsRenderUpdate( /*renderObject*/ ) {

		return false;

	}

	/**
	 * Returns an empty string since a render pipeline only represents a linked shader
	 * program in WebGL. The program is fully identified by its shader stages, which are
	 * already part of the pipeline cache key.
	 *
	 * @param {RenderObject} renderObject - The render object.
	 * @return {string} The cache key.
	 */
	getRenderCacheKey( /*renderObject*/ ) {

		return '';

	}

	// textures

	/**
	 * Creates a default texture for the given texture that can be used
	 * as a placeholder until the actual texture is ready for usage.
	 *
	 * @param {Texture} texture - The texture to create a default texture for.
	 */
	createDefaultTexture( texture ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		this.textureUtils.createDefaultTexture( texture );

	}

	/**
	 * Defines a texture on the GPU for the given texture object.
	 *
	 * @param {Texture} texture - The texture.
	 * @param {Object} [options={}] - Optional configuration parameter.
	 */
	createTexture( texture, options ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		this.textureUtils.createTexture( texture, options );

	}

	/**
	 * Uploads the updated texture data to the GPU.
	 *
	 * @param {Texture} texture - The texture.
	 * @param {Object} [options={}] - Optional configuration parameter.
	 */
	updateTexture( texture, options ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		this.textureUtils.updateTexture( texture, options );

	}

	/**
	 * Generates mipmaps for the given texture.
	 *
	 * @param {Texture} texture - The texture.
	 */
	generateMipmaps( texture ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		this.textureUtils.generateMipmaps( texture );

	}

	/**
	 * Destroys the GPU data for the given texture object.
	 *
	 * @param {Texture} texture - The texture.
	 * @param {boolean} [isDefaultTexture=false] - Whether the texture uses a default GPU texture or not.
	 */
	destroyTexture( texture, isDefaultTexture = false ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		this.textureUtils.destroyTexture( texture, isDefaultTexture );

	}

	/**
	 * Returns texture data as a typed array.
	 *
	 * @async
	 * @param {Texture} texture - The texture to copy.
	 * @param {number} x - The x coordinate of the copy origin.
	 * @param {number} y - The y coordinate of the copy origin.
	 * @param {number} width - The width of the copy.
	 * @param {number} height - The height of the copy.
	 * @param {number} faceIndex - The cube face, depth slice or array layer index.
	 * @return {Promise<TypedArray>} A Promise that resolves with a typed array when the copy operation has finished.
	 */
	async copyTextureToBuffer( texture, x, y, width, height, faceIndex ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		return this.textureUtils.copyTextureToBuffer( texture, x, y, width, height, faceIndex );

	}

	/**
	 * This method does nothing since WebGL 2 has no concept of samplers.
	 *
	 * @param {Sampler} binding - The sampler binding to update.
	 * @return {string} The current sampler key.
	 */
	updateSampler( /*binding*/ ) {

		return '';

	}

	// node builder

	/**
	 * Returns a node builder for the given render object.
	 *
	 * @param {RenderObject} object - The render object.
	 * @param {Renderer} renderer - The renderer.
	 * @return {GLSLNodeBuilder} The node builder.
	 */
	createNodeBuilder( object, renderer ) {

		return new GLSLNodeBuilder( object, renderer );

	}

	// program

	/**
	 * Creates a shader program from the given programmable stage.
	 *
	 * @param {ProgrammableStage} program - The programmable stage.
	 */
	createProgram( program ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		const gl = this.gl;
		const { stage, code } = program;

		const shader = stage === 'fragment' ? gl.createShader( gl.FRAGMENT_SHADER ) : gl.createShader( gl.VERTEX_SHADER );

		gl.shaderSource( shader, code );
		gl.compileShader( shader );

		this.set( program, {
			shaderGPU: shader
		} );

	}

	/**
	 * Destroys the shader program of the given programmable stage.
	 *
	 * @param {ProgrammableStage} program - The programmable stage.
	 */
	destroyProgram( program ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		const gl = this.gl;
		const data = this.get( program );

		gl.deleteShader( data.shaderGPU );

		this.delete( program );

	}

	/**
	 * Creates a render pipeline for the given render object.
	 *
	 * @param {RenderObject} renderObject - The render object.
	 * @param {Array<Promise>} promises - An array of compilation promises which are used in `compileAsync()`.
	 */
	createRenderPipeline( renderObject, promises ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		const gl = this.gl;
		const pipeline = renderObject.pipeline;

		// Program

		const { fragmentProgram, vertexProgram } = pipeline;

		const programGPU = gl.createProgram();

		const fragmentShader = this.get( fragmentProgram ).shaderGPU;
		const vertexShader = this.get( vertexProgram ).shaderGPU;

		gl.attachShader( programGPU, fragmentShader );
		gl.attachShader( programGPU, vertexShader );
		gl.linkProgram( programGPU );

		this.set( pipeline, {
			programGPU,
			fragmentShader,
			vertexShader
		} );

		if ( promises !== null && this.parallel ) {

			const p = new Promise( ( resolve /*, reject*/ ) => {

				const parallel = this.parallel;
				const checkStatus = () => {

					if ( gl.getProgramParameter( programGPU, parallel.COMPLETION_STATUS_KHR ) ) {

						this._completeCompile( renderObject, pipeline );
						resolve();

					} else {

						requestAnimationFrame( checkStatus );

					}

				};

				checkStatus();

			} );

			promises.push( p );

			return;

		}

		this._completeCompile( renderObject, pipeline );

	}

	/**
	 * Destroys the given pipeline.
	 *
	 * @param {Pipeline} pipeline - The pipeline.
	 */
	destroyPipeline( pipeline ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		const gl = this.gl;
		const data = this.get( pipeline );

		if ( pipeline.isComputePipeline === true ) {

			// Compute pipeline manage their own VAOs (without render objects)

			this.vertexArrayUtils.releaseVAO( pipeline );

		}

		// IWSDK perf (glKick): a kick restores the state's current program, which must not be a deleted one

		if ( this.state.currentProgram === data.programGPU ) this.state.currentProgram = null;

		gl.deleteProgram( data.programGPU );

		this.delete( pipeline );

	}

	/**
	 * Formats the source code of error messages.
	 *
	 * @private
	 * @param {string} string - The code.
	 * @param {number} errorLine - The error line.
	 * @return {string} The formatted code.
	 */
	_handleSource( string, errorLine ) {

		const lines = string.split( '\n' );
		const lines2 = [];

		const from = Math.max( errorLine - 6, 0 );
		const to = Math.min( errorLine + 6, lines.length );

		for ( let i = from; i < to; i ++ ) {

			const line = i + 1;
			lines2.push( `${line === errorLine ? '>' : ' '} ${line}: ${lines[ i ]}` );

		}

		return lines2.join( '\n' );

	}

	/**
	 * Gets the shader compilation errors from the info log.
	 *
	 * @private
	 * @param {WebGL2RenderingContext} gl - The rendering context.
	 * @param {WebGLShader} shader - The WebGL shader object.
	 * @param {string} type - The shader type.
	 * @return {string} The shader errors.
	 */
	_getShaderErrors( gl, shader, type ) {

		const status = gl.getShaderParameter( shader, gl.COMPILE_STATUS );

		const shaderInfoLog = gl.getShaderInfoLog( shader ) || '';
		const errors = shaderInfoLog.trim();

		if ( status && errors === '' ) return '';

		const errorMatches = /ERROR: 0:(\d+)/.exec( errors );
		if ( errorMatches ) {

			const errorLine = parseInt( errorMatches[ 1 ] );
			return type.toUpperCase() + '\n\n' + errors + '\n\n' + this._handleSource( gl.getShaderSource( shader ), errorLine );

		} else {

			return errors;

		}

	}

	/**
	 * Logs shader compilation errors.
	 *
	 * @private
	 * @param {WebGLProgram} programGPU - The WebGL program.
	 * @param {WebGLShader} glFragmentShader - The fragment shader as a native WebGL shader object.
	 * @param {WebGLShader} glVertexShader - The vertex shader as a native WebGL shader object.
	 */
	_logProgramError( programGPU, glFragmentShader, glVertexShader ) {

		if ( this.renderer.debug.checkShaderErrors ) {

			const gl = this.gl;

			const programInfoLog = gl.getProgramInfoLog( programGPU ) || '';
			const programLog = programInfoLog.trim();

			if ( gl.getProgramParameter( programGPU, gl.LINK_STATUS ) === false ) {

				if ( typeof this.renderer.debug.onShaderError === 'function' ) {

					this.renderer.debug.onShaderError( gl, programGPU, glVertexShader, glFragmentShader );

				} else {

					// default error reporting

					const vertexErrors = this._getShaderErrors( gl, glVertexShader, 'vertex' );
					const fragmentErrors = this._getShaderErrors( gl, glFragmentShader, 'fragment' );

					error(
						'WebGLProgram: Shader Error ' + gl.getError() + ' - ' +
						'VALIDATE_STATUS ' + gl.getProgramParameter( programGPU, gl.VALIDATE_STATUS ) + '\n\n' +
						'Program Info Log: ' + programLog + '\n' +
						vertexErrors + '\n' +
						fragmentErrors
					);

				}

			} else if ( programLog !== '' ) {

				warn( 'WebGLProgram: Program Info Log:', programLog );

			}

		}

	}

	/**
	 * Completes the shader program setup for the given render object.
	 *
	 * @private
	 * @param {RenderObject} renderObject - The render object.
	 * @param {RenderPipeline} pipeline - The render pipeline.
	 */
	_completeCompile( renderObject, pipeline ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		const { state, gl } = this;
		const pipelineData = this.get( pipeline );
		const { programGPU, fragmentShader, vertexShader } = pipelineData;

		if ( gl.getProgramParameter( programGPU, gl.LINK_STATUS ) === false ) {

			this._logProgramError( programGPU, fragmentShader, vertexShader );

		}

		state.useProgram( programGPU );

		// Bindings

		const bindings = renderObject.getBindings();

		this._setupBindings( bindings, programGPU );

		//

		this.set( pipeline, {
			programGPU,
			pipeline: programGPU
		} );

	}

	/**
	 * Creates a compute pipeline for the given compute node.
	 *
	 * @param {ComputePipeline} computePipeline - The compute pipeline.
	 * @param {Array<BindGroup>} bindings - The bindings.
	 * @param {?Array<Promise>} [promises=null] - Optional compilation promises.
	 */
	createComputePipeline( computePipeline, bindings, promises = null ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		const { gl } = this;

		// Program

		const fragmentProgram = {
			stage: 'fragment',
			code: '#version 300 es\nprecision highp float;\nvoid main() {}'
		};

		this.createProgram( fragmentProgram );

		const { computeProgram } = computePipeline;

		const programGPU = gl.createProgram();

		const fragmentShader = this.get( fragmentProgram ).shaderGPU;
		const vertexShader = this.get( computeProgram ).shaderGPU;

		const transforms = computePipeline.transforms;

		const transformVaryingNames = [];
		const transformAttributeNodes = [];

		for ( let i = 0; i < transforms.length; i ++ ) {

			const transform = transforms[ i ];

			transformVaryingNames.push( transform.varyingName );
			transformAttributeNodes.push( transform.attributeNode );

		}

		gl.attachShader( programGPU, fragmentShader );
		gl.attachShader( programGPU, vertexShader );

		gl.transformFeedbackVaryings(
			programGPU,
			transformVaryingNames,
			gl.SEPARATE_ATTRIBS
		);

		gl.linkProgram( programGPU );

		// only the attributes are stored since their buffers are re-created when they are disposed (see compute())

		const attributeNodes = computePipeline.attributes;
		const attributes = [];
		const transformAttributes = [];

		for ( let i = 0; i < attributeNodes.length; i ++ ) {

			attributes.push( attributeNodes[ i ].node.attribute );

		}

		for ( let i = 0; i < transformAttributeNodes.length; i ++ ) {

			transformAttributes.push( transformAttributeNodes[ i ].attribute );

		}

		// Store pipeline data

		this.set( computePipeline, {
			programGPU,
			fragmentShader,
			vertexShader,
			transformAttributes,
			attributes
		} );

		if ( promises !== null && this.parallel ) {

			const parallel = this.parallel;

			const p = new Promise( ( resolve ) => {

				const checkStatus = () => {

					if ( gl.getProgramParameter( programGPU, parallel.COMPLETION_STATUS_KHR ) ) {

						this._completeComputeCompile( computePipeline, bindings );
						resolve();

					} else {

						requestAnimationFrame( checkStatus );

					}

				};

				checkStatus();

			} );

			promises.push( p );
			return;

		}

		// Sync fallback
		this._completeComputeCompile( computePipeline, bindings );

	}

	/**
	 * Completes the compute pipeline setup for the given compute pipeline.
	 *
	 * @param {ComputePipeline} computePipeline - The compute pipeline.
	 * @param {Array<BindGroup>} bindings - Array of bind groups.
	 */
	_completeComputeCompile( computePipeline, bindings ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		const { state, gl } = this;
		const { programGPU, fragmentShader, vertexShader } = this.get( computePipeline );

		if ( gl.getProgramParameter( programGPU, gl.LINK_STATUS ) === false ) {

			this._logProgramError( programGPU, fragmentShader, vertexShader );

		}

		state.useProgram( programGPU );

		// Bindings (must be after link completion)
		this._setupBindings( bindings, programGPU );

	}

	/**
	 * Creates bindings from the given bind group definition.
	 *
	 * @param {BindGroup} bindGroup - The bind group.
	 * @param {Array<BindGroup>} bindings - Array of bind groups.
	 * @param {string} cacheKey - The cache key.
	 * @param {number} version - The version.
	 */
	createBindings( bindGroup, bindings /*, cacheKey, version*/ ) {

		if ( this._knownBindings.has( bindings ) === false ) {

			this._knownBindings.add( bindings );

			let uniformBuffers = 0;
			let textures = 0;

			for ( const bindGroup of bindings ) {

				this.set( bindGroup, {
					textures: textures,
					uniformBuffers: uniformBuffers
				} );

				for ( const binding of bindGroup.bindings ) {

					if ( binding.isUniformBuffer ) uniformBuffers ++;
					if ( binding.isSampledTexture ) textures ++;

				}

			}

		}

		this.updateBindings( bindGroup, bindings );

	}

	/**
	 * Updates the given bind group definition.
	 *
	 * @param {BindGroup} bindGroup - The bind group.
	 * @param {Array<BindGroup>} bindings - Array of bind groups.
	 * @param {string} cacheKey - The cache key.
	 * @param {number} version - The version.
	 */
	updateBindings( bindGroup /*, bindings, cacheKey, version*/ ) {

		const { gl } = this;

		for ( const binding of bindGroup.bindings ) {

			const map = this.get( binding );

			if ( map.arenaSlot !== undefined ) {

				// IWSDK perf (glArena)

				this._writeArenaBinding( binding, map );

			} else if ( binding.isUniformsGroup || binding.isUniformBuffer ) {

				// IWSDK perf (glSharedBuffers): nothing to upload if the shared buffer holds this data already

				if ( map.sharedBuffer !== undefined ) {

					this._writeSharedBuffer( map.sharedBuffer, binding.buffer );

					continue;

				}

				if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

				const array = binding.buffer;
				const bufferGPU = map.bufferGPU;

				gl.bindBuffer( gl.UNIFORM_BUFFER, bufferGPU );

				// update

				const updateRanges = binding.updateRanges;

				gl.bindBuffer( gl.UNIFORM_BUFFER, bufferGPU );

				if ( updateRanges.length === 0 ) {

					gl.bufferData( gl.UNIFORM_BUFFER, array, gl.DYNAMIC_DRAW );

				} else {

					const isTyped = isTypedArray( array );
					const byteOffsetFactor = isTyped ? 1 : array.BYTES_PER_ELEMENT;

					for ( let i = 0, l = updateRanges.length; i < l; i ++ ) {

						const range = updateRanges[ i ];

						const dataOffset = range.start * byteOffsetFactor;
						const size = range.count * byteOffsetFactor;

						const bufferOffset = dataOffset * ( isTyped ? array.BYTES_PER_ELEMENT : 1 ); // bufferOffset is always in bytes

						gl.bufferSubData( gl.UNIFORM_BUFFER, bufferOffset, array, dataOffset, size );

					}

				}

				this.set( binding, map );

			} else if ( binding.isSampledTexture ) {

				const { textureGPU, glTextureType } = this.get( binding.texture );

				if ( map.textureGPU !== textureGPU || map.glTextureType !== glTextureType ) this._packetEpoch ++; // IWSDK perf (glPacket)

				map.textureGPU = textureGPU;
				map.glTextureType = glTextureType;

				this.set( binding, map );

			}

		}

	}

	/**
	 * Updates a buffer binding.
	 *
	 *  @param {Buffer} binding - The buffer binding to update.
	 */
	updateBinding( binding ) {

		const gl = this.gl;

		if ( binding.isUniformsGroup || binding.isUniformBuffer ) {

			// IWSDK perf (glPlan): the backend data the binding keeps (cleared when its buffer is destroyed)

			let bindingData = this.renderer.iwsdkPerf.glPlan !== false ? binding._backendData : null;

			if ( bindingData === null || bindingData === undefined ) bindingData = this.get( binding );

			if ( bindingData.arenaSlot !== undefined ) {

				// IWSDK perf (glArena): into the arena slot, uploaded before the next draw that reads it

				this._writeArenaBinding( binding, bindingData );

				return;

			}

			// IWSDK perf (glSharedBuffers): nothing to upload if the shared buffer holds this data already

			const shared = bindingData.sharedBuffer;

			if ( shared !== undefined ) {

				this._writeSharedBuffer( shared, binding.buffer );

				return;

			}

			// IWSDK perf (glArena): an object's uniform group written in three different frames moves into the arena
			// (shared groups, written once per render and bound once per pass, keep their buffer: deferring every draw
			// of the pass would cost more than their upload)

			if ( this._uniformArena !== null && binding.isUniformsGroup === true && ( binding.groupNode === undefined || binding.groupNode.shared !== true ) && this._promoteToArena( binding, bindingData ) === true ) return;

			if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

			const bufferGPU = bindingData.bufferGPU;
			const array = binding.buffer;

			const updateRanges = binding.updateRanges;

			gl.bindBuffer( gl.UNIFORM_BUFFER, bufferGPU );

			if ( updateRanges.length === 0 ) {

				gl.bufferData( gl.UNIFORM_BUFFER, array, gl.DYNAMIC_DRAW );

			} else if ( updateRanges.length > 1 && binding.isUniformsGroup === true && this.renderer.iwsdkPerf.uniforms !== false ) {

				// IWSDK perf: one write from the first to the last changed element (the elements in between hold what the
				// GPU buffer holds)

				const isTyped = isTypedArray( array );
				const byteOffsetFactor = isTyped ? 1 : array.BYTES_PER_ELEMENT;

				let first = Infinity;
				let last = 0;

				for ( let i = 0, l = updateRanges.length; i < l; i ++ ) {

					const range = updateRanges[ i ];

					if ( range.start < first ) first = range.start;
					if ( range.start + range.count > last ) last = range.start + range.count;

				}

				const dataOffset = first * byteOffsetFactor;

				gl.bufferSubData( gl.UNIFORM_BUFFER, dataOffset * ( isTyped ? array.BYTES_PER_ELEMENT : 1 ), array, dataOffset, ( last - first ) * byteOffsetFactor );

			} else {

				const isTyped = isTypedArray( array );
				const byteOffsetFactor = isTyped ? 1 : array.BYTES_PER_ELEMENT;

				// Update ranges arrive sorted and non-overlapping which makes
				// it easy to merge contiguous ranges.

				let start = updateRanges[ 0 ].start; // start of the current merged range

				for ( let i = 0, l = updateRanges.length; i < l; i ++ ) {

					const range = updateRanges[ i ];
					const next = updateRanges[ i + 1 ];

					const end = range.start + range.count; // exclusive end of the current range

					// keep merging while the next range is contiguous

					if ( next !== undefined && next.start === end ) continue;

					// write the merged range

					const dataOffset = start * byteOffsetFactor;
					const size = ( end - start ) * byteOffsetFactor;

					const bufferOffset = dataOffset * ( isTyped ? array.BYTES_PER_ELEMENT : 1 ); // bufferOffset is always in bytes

					gl.bufferSubData( gl.UNIFORM_BUFFER, bufferOffset, array, dataOffset, size );

					// start next if possible

					if ( next !== undefined ) start = next.start;

				}

			}

		}

	}

	// attributes

	/**
	 * Creates a uniform buffer.
	 *
	 * @param {Buffer} uniformBuffer - The uniform buffer.
	 */
	createUniformBuffer( uniformBuffer ) {

		const uniformBufferData = this.get( uniformBuffer );

		this._packetEpoch ++; // IWSDK perf (glPacket)

		if ( uniformBufferData.bufferGPU === undefined && uniformBuffer.isUniformsGroup === true && this._uniformArena !== null && this._uniformArena.eager === true ) {

			// IWSDK perf (glArena): a slot of the uniform arena, zeroed like a new buffer

			const slot = this._uniformArena.allocate( uniformBuffer.buffer.byteLength );

			if ( slot !== null ) {

				if ( this._drawsDeferred === true && slot.batch === this._drawBatch ) this._flushDraws();

				this._uniformArena.clear( slot );
				this._drawsDeferred = true;

				uniformBufferData.arenaSlot = slot;
				uniformBufferData.bufferGPU = slot.chunk.buffer;

				return;

			}

		}

		if ( uniformBufferData.bufferGPU === undefined && uniformBuffer.isNodeUniformBuffer === true && this._sharedUniformBuffers !== null ) {

			// IWSDK perf (glSharedBuffers): one GPU buffer per uniform array node and byte length

			const node = uniformBuffer.nodeUniform;
			const array = uniformBuffer.buffer;

			if ( node !== null && typeof node === 'object' && ArrayBuffer.isView( array ) && ( array.byteLength & 3 ) === 0 ) {

				let entry = this._sharedUniformBuffers.get( node );

				if ( entry === undefined || entry.byteLength !== array.byteLength ) {

					if ( this._drawsDeferred === true ) this._flushDraws();

					const gl = this.gl;

					entry = { bufferGPU: gl.createBuffer(), byteLength: array.byteLength, words: new Uint32Array( array.byteLength >> 2 ), refs: 0, source: null, sourceWords: null, node };

					gl.bindBuffer( gl.UNIFORM_BUFFER, entry.bufferGPU );
					gl.bufferData( gl.UNIFORM_BUFFER, array.byteLength, gl.DYNAMIC_DRAW );

					// a node with buffers of two sizes keeps sharing the newest one
					this._sharedUniformBuffers.set( node, entry );

				}

				entry.refs ++;

				uniformBufferData.sharedBuffer = entry;
				uniformBufferData.bufferGPU = entry.bufferGPU;

				return;

			}

		}

		if ( uniformBufferData.bufferGPU === undefined ) {

			if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

			const gl = this.gl;
			const array = uniformBuffer.buffer;

			uniformBufferData.bufferGPU = gl.createBuffer();

			gl.bindBuffer( gl.UNIFORM_BUFFER, uniformBufferData.bufferGPU );
			gl.bufferData( gl.UNIFORM_BUFFER, array.byteLength, gl.DYNAMIC_DRAW );

		}

	}

	/**
	 * Destroys the GPU data for the given uniform buffer.
	 *
	 * @param {Buffer} uniformBuffer - The uniform buffer.
	 */
	destroyUniformBuffer( uniformBuffer ) {

		const uniformBufferData = this.get( uniformBuffer );

		if ( uniformBufferData.arenaSlot !== undefined ) {

			// IWSDK perf (glArena): the slot goes back to the arena (a reuse in this batch flushes first: the slot
			// keeps the batch number of the draws that read it)

			this._packetEpoch ++; // IWSDK perf (glPacket)

			if ( uniformBuffer._glArenaSlot === uniformBufferData.arenaSlot ) {

				// IWSDK perf (glAlias): the group gets its own buffer again

				uniformBuffer._buffer = uniformBuffer._buffer.slice();
				uniformBuffer._glArenaSlot = null;

			}

			this._uniformArena.release( uniformBufferData.arenaSlot );

			this.delete( uniformBuffer );

			uniformBuffer._backendData = null;

			return;

		}

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		this._packetEpoch ++; // IWSDK perf (glPacket)

		const shared = uniformBufferData.sharedBuffer;

		if ( shared !== undefined ) {

			// IWSDK perf (glSharedBuffers): the buffer goes with its last binding

			shared.refs --;

			if ( shared.refs === 0 ) {

				if ( this._sharedUniformBuffers.get( shared.node ) === shared ) this._sharedUniformBuffers.delete( shared.node );

				this.gl.deleteBuffer( uniformBufferData.bufferGPU );

			}

			this.delete( uniformBuffer );

			uniformBuffer._backendData = null;

			return;

		}

		this.gl.deleteBuffer( uniformBufferData.bufferGPU );

		this.delete( uniformBuffer );

		uniformBuffer._backendData = null;

	}

	/**
	 * Creates the GPU buffer of an indexed shader attribute.
	 *
	 * @param {BufferAttribute} attribute - The indexed buffer attribute.
	 */
	createIndexAttribute( attribute ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		const gl = this.gl;

		this.attributeUtils.createAttribute( attribute, gl.ELEMENT_ARRAY_BUFFER );

	}

	/**
	 * Creates the GPU buffer of a shader attribute.
	 *
	 * @param {BufferAttribute} attribute - The buffer attribute.
	 */
	createAttribute( attribute ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		if ( this.has( attribute ) ) return;

		const gl = this.gl;

		this.attributeUtils.createAttribute( attribute, gl.ARRAY_BUFFER );

	}

	/**
	 * Creates the GPU buffer of a storage attribute.
	 *
	 * @param {BufferAttribute} attribute - The buffer attribute.
	 */
	createStorageAttribute( attribute ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		if ( this.has( attribute ) ) return;

		const gl = this.gl;

		this.attributeUtils.createAttribute( attribute, gl.ARRAY_BUFFER );

	}

	/**
	 * Updates the GPU buffer of a shader attribute.
	 *
	 * @param {BufferAttribute} attribute - The buffer attribute to update.
	 */
	updateAttribute( attribute ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		this.attributeUtils.updateAttribute( attribute );

	}

	/**
	 * Destroys the GPU buffer of a shader attribute.
	 *
	 * @param {BufferAttribute} attribute - The buffer attribute to destroy.
	 */
	destroyAttribute( attribute ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		// VAOs keep the memory of attached buffers allocated

		this.vertexArrayUtils.releaseBuffer( this.get( this.getBufferAttribute( attribute ) ) );

		this.attributeUtils.destroyAttribute( attribute );

	}

	/**
	 * Checks if the given feature is supported  by the backend.
	 *
	 * @param {string} name - The feature's name.
	 * @return {boolean} Whether the feature is supported or not.
	 */
	hasFeature( name ) {

		const keysMatching = Object.keys( GLFeatureName ).filter( key => GLFeatureName[ key ] === name );

		const extensions = this.extensions;

		for ( let i = 0; i < keysMatching.length; i ++ ) {

			if ( extensions.has( keysMatching[ i ] ) ) return true;

		}

		return false;

	}

	/**
	 * Copies data of the given source texture to the given destination texture.
	 *
	 * @param {Texture} srcTexture - The source texture.
	 * @param {Texture} dstTexture - The destination texture.
	 * @param {?(Box3|Box2)} [srcRegion=null] - The region of the source texture to copy.
	 * @param {?(Vector2|Vector3)} [dstPosition=null] - The destination position of the copy.
	 * @param {number} [srcLevel=0] - The source mip level to copy from.
	 * @param {number} [dstLevel=0] - The destination mip level to copy to.
	 */
	copyTextureToTexture( srcTexture, dstTexture, srcRegion = null, dstPosition = null, srcLevel = 0, dstLevel = 0 ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		this.textureUtils.copyTextureToTexture( srcTexture, dstTexture, srcRegion, dstPosition, srcLevel, dstLevel );

	}

	/**
	 * Copies the current bound framebuffer to the given texture.
	 *
	 * @param {Texture} texture - The destination texture.
	 * @param {RenderContext} renderContext - The render context.
	 * @param {Vector4} rectangle - A four dimensional vector defining the origin and dimension of the copy.
	 */
	copyFramebufferToTexture( texture, renderContext, rectangle ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		this.textureUtils.copyFramebufferToTexture( texture, renderContext, rectangle );

	}

	/**
	 * Checks if the given compatibility is supported by the backend.
	 *
	 * @param {string} name - The compatibility name.
	 * @return {boolean} Whether the compatibility is supported or not.
	 */
	hasCompatibility( name ) {

		if ( name === Compatibility.TEXTURE_COMPARE ) return true;

		return super.hasCompatibility( name );

	}

	/**
	 * Initializes the render target defined in the given render context.
	 *
	 * @param {RenderContext} renderContext - The render context.
	 */
	initRenderTarget( renderContext ) {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		const { gl, state } = this;

		this._setFramebuffer( renderContext );

		state.bindFramebuffer( gl.FRAMEBUFFER, null );

	}

	/**
	 * Configures the active framebuffer from the given render context.
	 *
	 * @private
	 * @param {RenderContext} descriptor - The render context.
	 */
	_setFramebuffer( descriptor ) {

		const { gl, state } = this;

		let currentFrameBuffer = null;

		if ( descriptor.textures !== null ) {

			const renderTarget = descriptor.renderTarget;
			const renderTargetContextData = this.get( renderTarget );
			const { depthBuffer, stencilBuffer } = renderTarget;

			const isCube = renderTarget.isCubeRenderTarget === true;
			const isXRRenderTarget = renderTarget.isXRRenderTarget === true;
			const _hasExternalTextures = ( isXRRenderTarget === true && renderTarget._hasExternalTextures === true );

			let msaaFb = renderTargetContextData.msaaFrameBuffer;
			let depthRenderbuffer = renderTargetContextData.depthRenderbuffer;
			const multisampledRTTExt = this.extensions.get( 'WEBGL_multisampled_render_to_texture' );
			const multiviewExt = this.extensions.get( 'OVR_multiview2' );
			const useMultisampledRTT = this._useMultisampledExtension( renderTarget );

			let samples = renderTarget.samples;

			if ( descriptor.depthTexture !== null && descriptor.depthTexture.renderTarget !== renderTarget && useMultisampledRTT === false ) {

				if ( samples > 0 ) {

					warnOnce( 'WebGLBackend: Shared depth texture is not supported with MSAA when "WEBGL_multisampled_render_to_texture" is unsupported. Falling back to single-sample rendering.' );
					samples = 0;

				}

			}

			const cacheKey = getCacheKey( descriptor );

			let fb;

			if ( isCube ) {

				renderTargetContextData.cubeFramebuffers || ( renderTargetContextData.cubeFramebuffers = {} );

				fb = renderTargetContextData.cubeFramebuffers[ cacheKey ];

			} else if ( isXRRenderTarget && _hasExternalTextures === false ) {

				fb = this._xrFramebuffer;

			} else {

				renderTargetContextData.framebuffers || ( renderTargetContextData.framebuffers = {} );

				fb = renderTargetContextData.framebuffers[ cacheKey ];

			}

			if ( fb === undefined ) {

				fb = gl.createFramebuffer();

				state.bindFramebuffer( gl.FRAMEBUFFER, fb );

				const textures = descriptor.textures;
				const depthInvalidationArray = [];

				if ( isCube ) {

					renderTargetContextData.cubeFramebuffers[ cacheKey ] = fb;

					const { textureGPU } = this.get( textures[ 0 ] );

					const cubeFace = descriptor.activeCubeFace;
					const mipLevel = descriptor.activeMipmapLevel;

					gl.framebufferTexture2D( gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + cubeFace, textureGPU, mipLevel );

				} else {

					renderTargetContextData.framebuffers[ cacheKey ] = fb;

					for ( let i = 0; i < textures.length; i ++ ) {

						const texture = textures[ i ];
						const textureData = this.get( texture );

						const attachment = gl.COLOR_ATTACHMENT0 + i;

						if ( renderTarget.multiview ) {

							multiviewExt.framebufferTextureMultisampleMultiviewOVR( gl.FRAMEBUFFER, attachment, textureData.textureGPU, 0, samples, 0, 2 );

						} else if ( textureData.glTextureType === gl.TEXTURE_2D_ARRAY || textureData.glTextureType === gl.TEXTURE_3D ) {

							const layer = descriptor.activeCubeFace;
							const mipLevel = descriptor.activeMipmapLevel;

							gl.framebufferTextureLayer( gl.FRAMEBUFFER, attachment, textureData.textureGPU, mipLevel, layer );

						} else {

							if ( useMultisampledRTT ) {

								multisampledRTTExt.framebufferTexture2DMultisampleEXT( gl.FRAMEBUFFER, attachment, gl.TEXTURE_2D, textureData.textureGPU, 0, samples );

							} else {

								const mipLevel = descriptor.activeMipmapLevel;

								gl.framebufferTexture2D( gl.FRAMEBUFFER, attachment, gl.TEXTURE_2D, textureData.textureGPU, mipLevel );

							}

						}

					}

				}

				const depthStyle = stencilBuffer ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT;

				if ( renderTarget._autoAllocateDepthBuffer === true ) {

					const renderbuffer = gl.createRenderbuffer();
					this.textureUtils.setupRenderBufferStorage( renderbuffer, descriptor, 0, useMultisampledRTT );
					renderTargetContextData.xrDepthRenderbuffer = renderbuffer;
					depthInvalidationArray.push( stencilBuffer ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT );

					gl.bindRenderbuffer( gl.RENDERBUFFER, renderbuffer );
					gl.framebufferRenderbuffer( gl.FRAMEBUFFER, depthStyle, gl.RENDERBUFFER, renderbuffer );


				} else {

					if ( descriptor.depthTexture !== null ) {

						depthInvalidationArray.push( stencilBuffer ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT );

						const textureData = this.get( descriptor.depthTexture );

						if ( renderTarget.multiview ) {

							multiviewExt.framebufferTextureMultisampleMultiviewOVR( gl.FRAMEBUFFER, depthStyle, textureData.textureGPU, 0, samples, 0, 2 );
							renderTargetContextData.xrDepthAttached = textureData.textureGPU; // perf3-gl `xrOwnDepth`

						} else if ( useMultisampledRTT && descriptor.depthTexture.isArrayTexture !== true && descriptor.depthTexture.isCubeTexture !== true ) {

							// perf3-gl `msrttDepth`: the color is attached through the extension, so the depth must be
							// too (same sample count), not only for external XR textures; else the framebuffer is
							// incomplete until the rebind below runs on the next bind.

							multisampledRTTExt.framebufferTexture2DMultisampleEXT( gl.FRAMEBUFFER, depthStyle, gl.TEXTURE_2D, textureData.textureGPU, 0, samples );

						} else {

							if ( descriptor.depthTexture.isArrayTexture ) {

								const layer = descriptor.activeCubeFace;

								gl.framebufferTextureLayer( gl.FRAMEBUFFER, depthStyle, textureData.textureGPU, 0, layer );

							} else if ( descriptor.depthTexture.isCubeTexture ) {

								const cubeFace = descriptor.activeCubeFace;

								gl.framebufferTexture2D( gl.FRAMEBUFFER, depthStyle, gl.TEXTURE_CUBE_MAP_POSITIVE_X + cubeFace, textureData.textureGPU, 0 );

							} else {

								gl.framebufferTexture2D( gl.FRAMEBUFFER, depthStyle, gl.TEXTURE_2D, textureData.textureGPU, 0 );

							}

						}

					}

				}

				renderTargetContextData.depthInvalidationArray = depthInvalidationArray;


			} else {

				const isRenderCameraDepthArray = this._isRenderCameraDepthArray( descriptor );

				// perf3-gl `xrOwnDepth`: a multiview XR target's own depth texture stays attached (re-attaching a
				// multiview multisampled depth texture costs Adreno its per-bin visibility for that framebuffer); the
				// single-layer attach below would replace it and is skipped with it.

				const xrOwnDepthAttached = renderTarget.multiview === true && renderTargetContextData.xrOwnDepth !== undefined && renderTargetContextData.xrDepthAttached === renderTargetContextData.xrOwnDepth.texture && descriptor.depthTexture !== null && this.get( descriptor.depthTexture ).textureGPU === renderTargetContextData.xrOwnDepth.texture;

				if ( isRenderCameraDepthArray && xrOwnDepthAttached === false ) {

					state.bindFramebuffer( gl.FRAMEBUFFER, fb );

					const layer = descriptor.activeCubeFace;

					const depthData = this.get( descriptor.depthTexture );
					const depthStyle = stencilBuffer ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT;
					gl.framebufferTextureLayer(
						gl.FRAMEBUFFER,
						depthStyle,
						depthData.textureGPU,
						0,
						layer
					);

				}

				// rebind external XR textures

				if ( ( isXRRenderTarget || useMultisampledRTT || renderTarget.multiview ) && ( renderTarget._isOpaqueFramebuffer !== true ) ) {

					state.bindFramebuffer( gl.FRAMEBUFFER, fb );

					// rebind color

					if ( descriptor.textures.length > 0 ) {

						const textureData = this.get( descriptor.textures[ 0 ] );

						if ( renderTarget.multiview ) {

							multiviewExt.framebufferTextureMultisampleMultiviewOVR( gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, textureData.textureGPU, 0, samples, 0, 2 );

						} else if ( useMultisampledRTT ) {

							multisampledRTTExt.framebufferTexture2DMultisampleEXT( gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, textureData.textureGPU, 0, samples );

						} else {

							gl.framebufferTexture2D( gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, textureData.textureGPU, 0 );

						}

					}

					// rebind depth

					const depthStyle = stencilBuffer ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT;

					if ( renderTarget._autoAllocateDepthBuffer === true ) {

						const renderbuffer = renderTargetContextData.xrDepthRenderbuffer;
						gl.bindRenderbuffer( gl.RENDERBUFFER, renderbuffer );
						gl.framebufferRenderbuffer( gl.FRAMEBUFFER, depthStyle, gl.RENDERBUFFER, renderbuffer );

					} else {

						const textureData = this.get( descriptor.depthTexture );

						if ( renderTarget.multiview ) {

							if ( xrOwnDepthAttached === false ) {

								multiviewExt.framebufferTextureMultisampleMultiviewOVR( gl.FRAMEBUFFER, depthStyle, textureData.textureGPU, 0, samples, 0, 2 );
								renderTargetContextData.xrDepthAttached = textureData.textureGPU; // perf3-gl `xrOwnDepth`

							}

						} else if ( useMultisampledRTT ) {

							multisampledRTTExt.framebufferTexture2DMultisampleEXT( gl.FRAMEBUFFER, depthStyle, gl.TEXTURE_2D, textureData.textureGPU, 0, samples );

						} else {

							gl.framebufferTexture2D( gl.FRAMEBUFFER, depthStyle, gl.TEXTURE_2D, textureData.textureGPU, 0 );

						}

					}

				}

			}

			if ( samples > 0 && useMultisampledRTT === false && ! renderTarget.multiview ) {

				if ( msaaFb === undefined ) {

					msaaFb = gl.createFramebuffer();

					state.bindFramebuffer( gl.FRAMEBUFFER, msaaFb );

					const msaaRenderbuffers = [];

					const textures = descriptor.textures;

					for ( let i = 0; i < textures.length; i ++ ) {

						msaaRenderbuffers[ i ] = gl.createRenderbuffer();

						gl.bindRenderbuffer( gl.RENDERBUFFER, msaaRenderbuffers[ i ] );

						const texture = descriptor.textures[ i ];
						const textureData = this.get( texture );

						gl.renderbufferStorageMultisample( gl.RENDERBUFFER, samples, textureData.glInternalFormat, descriptor.width, descriptor.height );
						gl.framebufferRenderbuffer( gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.RENDERBUFFER, msaaRenderbuffers[ i ] );


					}

					gl.bindRenderbuffer( gl.RENDERBUFFER, null );

					renderTargetContextData.msaaFrameBuffer = msaaFb;
					renderTargetContextData.msaaRenderbuffers = msaaRenderbuffers;

					if ( depthBuffer && depthRenderbuffer === undefined ) {

						depthRenderbuffer = gl.createRenderbuffer();
						this.textureUtils.setupRenderBufferStorage( depthRenderbuffer, descriptor, samples );

						renderTargetContextData.depthRenderbuffer = depthRenderbuffer;

					}

				}

				currentFrameBuffer = renderTargetContextData.msaaFrameBuffer;

			} else {

				currentFrameBuffer = fb;

			}

			state.drawBuffers( descriptor, fb );

		}

		state.bindFramebuffer( gl.FRAMEBUFFER, currentFrameBuffer );

	}

	/**
	 * Setups the given bindings.
	 *
	 * @private
	 * @param {Array<BindGroup>} bindings - The bindings.
	 * @param {WebGLProgram} programGPU - The WebGL program.
	 */
	_setupBindings( bindings, programGPU ) {

		const gl = this.gl;

		let uniformBuffers = 0;
		let textures = 0;

		for ( const bindGroup of bindings ) {

			for ( const binding of bindGroup.bindings ) {

				if ( binding.isUniformsGroup || binding.isUniformBuffer ) {

					const index = uniformBuffers ++;
					const location = gl.getUniformBlockIndex( programGPU, binding.name );
					gl.uniformBlockBinding( programGPU, location, index );

				} else if ( binding.isSampledTexture ) {

					const index = textures ++;
					const location = gl.getUniformLocation( programGPU, binding.name );
					gl.uniform1i( location, index );

				}

			}

		}

	}

	/**
	 * Binds the given uniforms.
	 *
	 * @private
	 * @param {Array<BindGroup>} bindings - The bindings.
	 */
	_bindUniforms( bindings ) {

		const { gl, state } = this;

		if ( this.renderer.iwsdkPerf.glDraw !== false && this.renderer.iwsdkPerf.renderObject !== false ) {

			// IWSDK perf (glDraw): the uniform buffer and texture bindings of this bindings array in binding order
			// (bind groups do not change after creation)

			let list = bindings._glBindingList;

			if ( list === undefined ) {

				const uniformBuffers = [];
				const textures = [];

				for ( const bindGroup of bindings ) {

					for ( const binding of bindGroup.bindings ) {

						if ( binding.isUniformsGroup || binding.isUniformBuffer ) uniformBuffers.push( binding );
						else if ( binding.isSampledTexture ) textures.push( binding );

					}

				}

				list = bindings._glBindingList = { uniformBuffers, textures };

			}

			if ( this.renderer.iwsdkPerf.glPacket !== false ) {

				// IWSDK perf (glPacket): the GL arguments of the bindings from one array

				let packet = bindings._glPacket;

				if ( packet === undefined || packet[ 0 ] !== this._packetEpoch ) packet = bindings._glPacket = this._makeBindingPacket( list );

				const UNIFORM_BUFFER = gl.UNIFORM_BUFFER;
				const deferred = this._drawsDeferred;
				const batch = this._drawBatch;
				const uniformBufferCount = packet[ 1 ];

				let p = 2;

				for ( let i = 0; i < uniformBufferCount; i ++, p += 4 ) {

					const slot = packet[ p + 3 ];

					if ( slot !== null ) {

						if ( deferred === true ) slot.batch = batch;

						state.bindBufferRange( UNIFORM_BUFFER, i, packet[ p ], packet[ p + 1 ], packet[ p + 2 ] );

					} else {

						state.bindBufferBase( UNIFORM_BUFFER, i, packet[ p ] );

					}

				}

				const textureCount = packet[ p ];

				p ++;

				for ( let i = 0; i < textureCount; i ++, p += 2 ) {

					state.bindTexture( packet[ p ], packet[ p + 1 ], gl.TEXTURE0 + i );

				}

				return;

			}

			const uniformBuffers = list.uniformBuffers;

			for ( let i = 0, l = uniformBuffers.length; i < l; i ++ ) {

				const binding = uniformBuffers[ i ];

				let bindingData = binding._backendData;

				if ( bindingData === null ) bindingData = binding._backendData = this.get( binding );

				const slot = bindingData.arenaSlot;

				if ( slot !== undefined ) {

					if ( this._drawsDeferred === true ) slot.batch = this._drawBatch;

					state.bindBufferRange( gl.UNIFORM_BUFFER, i, slot.chunk.buffer, slot.offset, slot.byteLength );

				} else {

					state.bindBufferBase( gl.UNIFORM_BUFFER, i, bindingData.bufferGPU );

				}

			}

			const textures = list.textures;

			for ( let i = 0, l = textures.length; i < l; i ++ ) {

				const binding = textures[ i ];

				let bindingData = binding._backendData;

				if ( bindingData === null ) bindingData = binding._backendData = this.get( binding );

				state.bindTexture( bindingData.glTextureType, bindingData.textureGPU, gl.TEXTURE0 + i );

			}

			return;

		}

		let uniformBuffers = 0;
		let textures = 0;

		const cacheBindingData = this.renderer.iwsdkPerf.renderObject !== false;

		for ( const bindGroup of bindings ) {

			for ( const binding of bindGroup.bindings ) {

				let bindingData;

				if ( cacheBindingData ) {

					bindingData = binding._backendData;

					if ( bindingData === null ) bindingData = binding._backendData = this.get( binding );

				} else {

					bindingData = this.get( binding );

				}

				if ( binding.isUniformsGroup || binding.isUniformBuffer ) {

					const index = uniformBuffers ++;
					const slot = bindingData.arenaSlot;

					if ( slot !== undefined ) {

						// IWSDK perf (glArena): the group's slot in the uniform arena

						if ( this._drawsDeferred === true ) slot.batch = this._drawBatch;

						state.bindBufferRange( gl.UNIFORM_BUFFER, index, slot.chunk.buffer, slot.offset, slot.byteLength );

					} else {

						state.bindBufferBase( gl.UNIFORM_BUFFER, index, bindingData.bufferGPU );

					}

				} else if ( binding.isSampledTexture ) {

					const index = textures ++;
					state.bindTexture( bindingData.glTextureType, bindingData.textureGPU, gl.TEXTURE0 + index );

				}

			}

		}

	}

	/**
	 * Makes the binding packet of a binding list (IWSDK perf, group `glPacket`): `[ epoch, uniform buffer count,
	 * ( buffer, offset, size, slot ) per uniform buffer (an arena slot's range, or the whole buffer with a `null`
	 * slot), texture count, ( target, texture ) per texture ]`.
	 *
	 * @private
	 * @param {Object} list - The binding list (`bindings._glBindingList`).
	 * @return {Array} The packet.
	 */
	_makeBindingPacket( list ) {

		const packet = [ this._packetEpoch, list.uniformBuffers.length ];

		for ( const binding of list.uniformBuffers ) {

			let bindingData = binding._backendData;

			if ( bindingData === null ) bindingData = binding._backendData = this.get( binding );

			const slot = bindingData.arenaSlot;

			if ( slot !== undefined ) packet.push( slot.chunk.buffer, slot.offset, slot.byteLength, slot );
			else packet.push( bindingData.bufferGPU, 0, 0, null );

		}

		packet.push( list.textures.length );

		for ( const binding of list.textures ) {

			let bindingData = binding._backendData;

			if ( bindingData === null ) bindingData = binding._backendData = this.get( binding );

			packet.push( bindingData.glTextureType, bindingData.textureGPU );

		}

		return packet;

	}

	/**
	 * The method ensures multisampled render targets are resolved.
	 *
	 * @private
	 * @param {RenderContext} renderContext - The render context.
	 */
	_resolveRenderTarget( renderContext ) {

		const { gl, state } = this;

		const renderTarget = renderContext.renderTarget;

		if ( renderContext.textures !== null && renderTarget ) {

			const renderTargetContextData = this.get( renderTarget );

			if ( renderTarget.samples > 0 && renderTargetContextData.msaaFrameBuffer !== undefined && this._useMultisampledExtension( renderTarget ) === false ) {

				const fb = renderTargetContextData.framebuffers[ renderContext.getCacheKey() ];
				const textures = renderContext.textures;

				let mask = renderTarget.resolveColorBuffer === false || textures.length === 0 ? 0 : gl.COLOR_BUFFER_BIT;

				if ( renderTarget.resolveDepthBuffer ) {

					if ( renderTarget.depthBuffer ) mask |= gl.DEPTH_BUFFER_BIT;
					if ( renderTarget.stencilBuffer && renderTarget.resolveStencilBuffer ) mask |= gl.STENCIL_BUFFER_BIT;

				}

				const msaaFrameBuffer = renderTargetContextData.msaaFrameBuffer;
				const msaaRenderbuffers = renderTargetContextData.msaaRenderbuffers;

				const isMRT = textures.length > 1;

				// Depth-only render targets have no color attachment but still resolve their depth.
				const blitCount = Math.max( textures.length, 1 );

				state.bindFramebuffer( gl.READ_FRAMEBUFFER, msaaFrameBuffer );
				state.bindFramebuffer( gl.DRAW_FRAMEBUFFER, fb );

				if ( isMRT ) {

					// blitFramebuffer() can only copy/resolve the first color attachment of a framebuffer. When using MRT,
					// the engine temporarily removes all attachments and then configures each attachment for the resolve.

					for ( let i = 0; i < textures.length; i ++ ) {

						gl.framebufferRenderbuffer( gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.RENDERBUFFER, null );
						gl.framebufferTexture2D( gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, null, 0 );

					}

				}

				for ( let i = 0; i < blitCount; i ++ ) {

					if ( isMRT ) {

						// configure attachment for resolve

						const { textureGPU } = this.get( textures[ i ] );

						gl.framebufferRenderbuffer( gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, msaaRenderbuffers[ i ] );
						gl.framebufferTexture2D( gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, textureGPU, 0 );

					}

					if ( renderContext.scissor ) {

						const { x, y, width, height } = renderContext.scissorValue;

						const viewY = renderContext.height - height - y;

						gl.blitFramebuffer( x, viewY, x + width, viewY + height, x, viewY, x + width, viewY + height, mask, gl.NEAREST );

					} else {

						gl.blitFramebuffer( 0, 0, renderContext.width, renderContext.height, 0, 0, renderContext.width, renderContext.height, mask, gl.NEAREST );

					}

				}

				if ( isMRT ) {

					// restore attachments

					for ( let i = 0; i < textures.length; i ++ ) {

						const { textureGPU } = this.get( textures[ i ] );

						gl.framebufferRenderbuffer( gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.RENDERBUFFER, msaaRenderbuffers[ i ] );
						gl.framebufferTexture2D( gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, textureGPU, 0 );

					}

				}

				if ( this._supportsInvalidateFramebuffer === true ) {

					if ( renderTarget.storeMultisampledColorBuffer === false ) {

						for ( let i = 0; i < textures.length; i ++ ) {

							_invalidationArray.push( gl.COLOR_ATTACHMENT0 + i );

						}

					}

					if ( renderTarget.depthBuffer && renderTarget.storeMultisampledDepthBuffer === false ) {

						_invalidationArray.push( renderTarget.stencilBuffer ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT );

					}

					if ( _invalidationArray.length > 0 ) {

						gl.invalidateFramebuffer( gl.READ_FRAMEBUFFER, _invalidationArray );

						_invalidationArray.length = 0;

					}

				}

			} else if ( this._supportsInvalidateFramebuffer === true && renderTargetContextData.framebuffers &&
				( renderTarget._autoAllocateDepthBuffer === true || ( renderTarget.samples > 0 && renderTarget.storeMultisampledDepthBuffer === false ) ) ) {

				const fb = renderTargetContextData.framebuffers[ renderContext.getCacheKey() ];
				state.bindFramebuffer( gl.DRAW_FRAMEBUFFER, fb );
				gl.invalidateFramebuffer( gl.DRAW_FRAMEBUFFER, renderTargetContextData.depthInvalidationArray );

			}

		}

	}

	/**
	 * Returns `true` if the `WEBGL_multisampled_render_to_texture` extension
	 * should be used when MSAA is enabled.
	 *
	 * @private
	 * @param {RenderTarget} renderTarget - The render target that should be multisampled.
	 * @return {boolean} Whether to use the `WEBGL_multisampled_render_to_texture` extension for MSAA or not.
	 */
	_useMultisampledExtension( renderTarget ) {

		if ( renderTarget.multiview === true ) {

			return true;

		}

		return renderTarget.samples > 0 && this.extensions.has( 'WEBGL_multisampled_render_to_texture' ) === true && renderTarget._autoAllocateDepthBuffer !== false;

	}

	/**
	 * Frees internal resources.
	 */
	async dispose() {

		if ( this._drawsDeferred === true ) this._flushDraws(); // IWSDK perf (glArena)

		await super.dispose();

		if ( this._uniformArena !== null ) this._uniformArena.dispose();

		if ( this.vertexArrayUtils !== null ) this.vertexArrayUtils.dispose();
		if ( this.textureUtils !== null ) this.textureUtils.dispose();

		if ( this.parameters.canvas === undefined ) {

			const extension = this.extensions.get( 'WEBGL_lose_context' );
			if ( extension ) extension.loseContext();

		}

		this.renderer.domElement.removeEventListener( 'webglcontextlost', this._onContextLost );

	}

}

export default WebGLBackend;
