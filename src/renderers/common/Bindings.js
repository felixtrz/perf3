import DataMap from './DataMap.js';
import { AttributeType } from './Constants.js';
import { hashString } from '../../nodes/core/NodeUtils.js';

const _cacheKeyIds = [];

/**
 * Whether two arrays (or typed arrays) hold the same elements (IWSDK perf, group `glPlanShare`).
 *
 * @private
 * @param {Array|TypedArray} a - The first array.
 * @param {Array|TypedArray} b - The second array.
 * @return {boolean} Whether they hold the same elements.
 */
function _sameElements( a, b ) {

	if ( a.length !== b.length ) return false;

	for ( let i = 0; i < a.length; i ++ ) {

		if ( a[ i ] !== b[ i ] ) return false;

	}

	return true;

}

/**
 * Makes a new refresh plan share the arrays of the first plan of its node builder state where they hold the same
 * elements (IWSDK perf, group `glPlanShare`): update nodes, their kinds and update types, and per group (by index)
 * the uniforms and their kinds. The first plan's arrays are kept on the node builder state.
 *
 * @private
 * @param {NodeBuilderState} nodeBuilderState - The render object's node builder state.
 * @param {Object} plan - The new plan.
 * @return {Object} The plan.
 */
function _sharePlanArrays( nodeBuilderState, plan ) {

	const shared = nodeBuilderState._glSharedPlan;

	if ( shared === undefined ) {

		nodeBuilderState._glSharedPlan = {
			nodes: plan.nodes,
			once: plan.once,
			types: plan.types,
			groups: plan.groups.map( ( group ) => ( { uniforms: group.uniforms, transformUniforms: group.transformUniforms, kinds: group.kinds, transformKinds: group.transformKinds } ) )
		};

		return plan;

	}

	if ( _sameElements( shared.nodes, plan.nodes ) && _sameElements( shared.once, plan.once ) && _sameElements( shared.types, plan.types ) ) {

		plan.nodes = shared.nodes;
		plan.once = shared.once;
		plan.types = shared.types;

	}

	const groups = plan.groups;

	for ( let g = 0; g < groups.length && g < shared.groups.length; g ++ ) {

		const group = groups[ g ];
		const sharedGroup = shared.groups[ g ];

		if ( _sameElements( sharedGroup.uniforms, group.uniforms ) && _sameElements( sharedGroup.kinds, group.kinds ) ) {

			group.uniforms = sharedGroup.uniforms;
			group.kinds = sharedGroup.kinds;

		}

		if ( _sameElements( sharedGroup.transformUniforms, group.transformUniforms ) && _sameElements( sharedGroup.transformKinds, group.transformKinds ) ) {

			group.transformUniforms = sharedGroup.transformUniforms;
			group.transformKinds = sharedGroup.transformKinds;

		}

	}

	return plan;

}

/**
 * This renderer module manages the bindings of the renderer.
 *
 * @private
 * @augments DataMap
 */
class Bindings extends DataMap {

	/**
	 * Constructs a new bindings management component.
	 *
	 * @param {Backend} backend - The renderer's backend.
	 * @param {NodeManager} nodes - Renderer component for managing nodes related logic.
	 * @param {Textures} textures - Renderer component for managing textures.
	 * @param {Attributes} attributes - Renderer component for managing attributes.
	 * @param {Pipelines} pipelines - Renderer component for managing pipelines.
	 * @param {Info} info - Renderer component for managing metrics and monitoring data.
	 */
	constructor( backend, nodes, textures, attributes, pipelines, info ) {

		super();

		/**
		 * The renderer's backend.
		 *
		 * @type {Backend}
		 */
		this.backend = backend;

		/**
		 * Renderer component for managing textures.
		 *
		 * @type {Textures}
		 */
		this.textures = textures;

		/**
		 * Renderer component for managing pipelines.
		 *
		 * @type {Pipelines}
		 */
		this.pipelines = pipelines;

		/**
		 * Renderer component for managing attributes.
		 *
		 * @type {Attributes}
		 */
		this.attributes = attributes;

		/**
		 * Renderer component for managing nodes related logic.
		 *
		 * @type {NodeManager}
		 */
		this.nodes = nodes;

		/**
		 * Renderer component for managing metrics and monitoring data.
		 *
		 * @type {Info}
		 */
		this.info = info;

		/**
		 * Shared bind groups per render context.
		 *
		 * @private
		 * @type {WeakMap<RenderContext|Renderer,Map<number,BindGroup>>}
		 */
		this._sharedBindGroups = new WeakMap();

		this.pipelines.bindings = this; // assign bindings to pipelines

	}

	/**
	 * Returns the bind groups for the given render object.
	 *
	 * @param {RenderObject} renderObject - The render object.
	 * @return {Array<BindGroup>} The bind groups.
	 */
	getForRender( renderObject ) {

		const bindings = renderObject.getBindings();

		const renderObjectData = this.get( renderObject );

		if ( renderObjectData.initialized !== true ) {

			// bind groups are created once per object

			this._createBindings( bindings );

			renderObjectData.initialized = true;

		}

		return bindings;

	}

	/**
	 * Returns the bind groups for the given compute node.
	 *
	 * @param {Node} computeNode - The compute node.
	 * @return {Array<BindGroup>} The bind groups.
	 */
	getForCompute( computeNode ) {

		const bindings = this.nodes.getForCompute( computeNode ).bindings;
		const computeNodeData = this.get( computeNode );

		if ( computeNodeData.initialized !== true || computeNodeData.bindings !== bindings ) {

			// bind groups are created once per compute node version

			if ( computeNodeData.bindings !== undefined ) {

				this._destroyBindings( computeNodeData.bindings );

			}

			this._createBindings( bindings );

			computeNodeData.initialized = true;
			computeNodeData.bindings = bindings;

		}

		return bindings;

	}

	/**
	 * Returns the shared bind group of the given render context that corresponds to the given bind group.
	 *
	 * @param {BindGroup} bindGroup - The bind group.
	 * @param {?RenderContext} [renderContext=null] - The render context. If not set, the current render context is used.
	 * @return {BindGroup} The shared bind group.
	 */
	getSharedBindGroup( bindGroup, renderContext = null ) {

		if ( renderContext === null ) {

			const renderer = this.backend.renderer;
			renderContext = renderer._currentRenderContext || renderer; // use renderer as fallback until we have a compute context

		}

		// build cache key

		let cacheKeyString = '';

		for ( const binding of bindGroup.bindings ) {

			// the visibility is part of the bind group layout: a buffer read by the vertex stage of one material and
			// by the fragment stage of another (an array camera's matrices) needs a bind group of its own for each

			cacheKeyString += binding.visibility + ':';

			if ( binding.isNodeUniformsGroup ) {

				binding.uniforms.sort( ( a, b ) => a.nodeUniform.node.id - b.nodeUniform.node.id );

				for ( const uniform of binding.uniforms ) {

					cacheKeyString += uniform.nodeUniform.node.id + ',';

				}

			} else {

				cacheKeyString += binding.nodeUniform.id + ',';

			}

		}

		const cacheKey = hashString( cacheKeyString );

		// lookup bind group cache

		let bindGroupsCache = this._sharedBindGroups.get( renderContext );

		if ( bindGroupsCache === undefined ) {

			bindGroupsCache = new Map();

			this._sharedBindGroups.set( renderContext, bindGroupsCache );

		}

		// lookup bind group

		let sharedBindGroup = bindGroupsCache.get( cacheKey );

		if ( sharedBindGroup === undefined ) {

			// make sure shared bindings are cloned per render context

			sharedBindGroup = this.has( bindGroup ) ? bindGroup.clone() : bindGroup;

			bindGroupsCache.set( cacheKey, sharedBindGroup );

			const groupData = this.get( sharedBindGroup );
			groupData.renderContext = renderContext;
			groupData.cacheKey = cacheKey;

		}

		return sharedBindGroup;

	}

	/**
	 * Updates the bindings for the given compute node.
	 *
	 * @param {Node} computeNode - The compute node.
	 */
	updateForCompute( computeNode ) {

		this._updateBindings( this.getForCompute( computeNode ) );

	}

	/**
	 * Updates the bindings for the given render object.
	 *
	 * @param {RenderObject} renderObject - The render object.
	 */
	updateForRender( renderObject ) {

		this._updateBindings( this.getForRender( renderObject ) );

	}

	/**
	 * Returns the refresh plan of the given render object (IWSDK perf, groups `transform` and `nodeMaterials`), or
	 * `false` if it takes full refreshes only: see `refreshByPlan()`.
	 *
	 * @param {RenderObject} renderObject - The render object.
	 * @return {Object|boolean} The plan.
	 */
	getRefreshPlan( renderObject ) {

		let plan = renderObject._refreshPlan;

		if ( plan === null ) plan = renderObject._refreshPlan = this._createRefreshPlan( renderObject );

		return plan;

	}

	/**
	 * Returns `true` if a texture or sampler binding of the plan that no tracked node feeds changed (texture or
	 * texture version): its binding update would do something, so the render object needs a full refresh.
	 *
	 * @param {Object} plan - The refresh plan.
	 * @return {boolean} Whether a binding of the plan changed.
	 */
	planTexturesChanged( plan ) {

		const textures = plan.textures;

		for ( let i = 0, l = textures.length; i < l; i ++ ) {

			const binding = textures[ i ];
			const texture = binding.texture;

			if ( texture === null || binding.textureNode.value !== texture || binding.version !== texture.version || texture.isStorageTexture === true ) return true;

		}

		return false;

	}

	/**
	 * Transform or partial refresh of the given render object from its refresh plan (IWSDK perf): runs the update
	 * nodes the observer does not track and the world-matrix nodes, and updates the uniforms of the render object's
	 * non-shared groups that tracked nodes do not feed (with `transform === false`, not the world-matrix ones
	 * either). The caller checks `planTexturesChanged()` first, runs updateBefore/updateAfter and the geometry
	 * update, and does a full refresh instead if the render object has no plan.
	 *
	 * @param {RenderObject} renderObject - The render object.
	 * @param {Object} plan - The render object's refresh plan.
	 * @param {boolean} transform - Whether the world matrix changed.
	 * @param {boolean} [nodesUpdated=false] - Whether all update nodes already ran (shared refresh).
	 */
	refreshByPlan( renderObject, plan, transform, nodesUpdated = false ) {

		if ( nodesUpdated === false ) {

			const nodeFrame = this.nodes.getNodeFrameForRender( renderObject );
			const { nodes, once, types } = plan;

			// frame/render nodes the node builder state's update plan (group `nodes`) knows to be up to date

			const statePlan = renderObject.getNodeBuilderState()._updatePlan;
			const skipOnce = statePlan !== null && statePlan !== undefined && statePlan.complete === true && statePlan.renderId === nodeFrame.renderId &&
				statePlan.frameId === nodeFrame.frameId && statePlan.onceUpdates === nodeFrame.onceUpdates && this.backend.renderer.iwsdkPerf.nodes !== false;
			const skipGroups = this.backend.renderer.iwsdkPerf.glGroupSkip !== false; // IWSDK perf (glGroupSkip)

			for ( let i = 0, l = nodes.length; i < l; i ++ ) {

				const node = nodes[ i ];
				const kind = once[ i ];

				if ( kind === 1 ) {

					if ( skipOnce === true && node.updateType === types[ i ] ) continue;

				} else if ( kind >= 2 && node.updateType === types[ i ] ) {

					// IWSDK perf (glGroupSkip): a per-object uniform group node's version bump

					if ( kind === 3 && skipGroups === true ) continue;

					// object node with the default update reference: updateNode() would call update()

					node.update( nodeFrame );
					continue;

				}

				nodeFrame.updateNode( node );

			}

		}

		const groups = plan.groups;
		const inline = this.backend.renderer.iwsdkPerf.glPlan !== false; // IWSDK perf (glPlan)
		const directOn = inline === true && this.backend.renderer.iwsdkPerf.glDirect !== false; // IWSDK perf (glDirect)

		for ( let g = 0, gl = groups.length; g < gl; g ++ ) {

			const group = groups[ g ];
			const binding = group.binding;
			const uniforms = transform === true ? group.transformUniforms : group.uniforms;
			const kinds = transform === true ? group.transformKinds : group.kinds;

			// IWSDK perf (glAlias): the buffer is a view of a WebGL 2 arena slot

			if ( binding._glArenaSlot !== null ) this.backend._beforeArenaWrite( binding._glArenaSlot );

			let updated = false;

			// IWSDK perf (glDirect): the changed elements of the inline writes [lo, hi), no update ranges

			const direct = directOn === true && binding._glArenaSlot !== null;

			let lo = Infinity;
			let hi = 0;
			let ranged = false;

			// IWSDK perf (glPlan): the group's value mirror and buffer, read once

			const a = inline === true ? binding.values : null;
			const b = inline === true ? binding.buffer : null;

			for ( let i = 0, l = uniforms.length; i < l; i ++ ) {

				// the update method updateByType() would pick

				const uniform = uniforms[ i ];
				const kind = kinds[ i ];

				if ( inline === true && kind === 6 ) {

					// IWSDK perf (glPlan): UniformsGroup.updateMatrix4() inline

					const e = uniform.getValue().elements;
					const o = uniform.offset;

					let k = 0;

					while ( k < 16 && a[ o + k ] === e[ k ] ) k ++;

					if ( k < 16 ) {

						for ( ; k < 16; k ++ ) b[ o + k ] = a[ o + k ] = e[ k ];

						if ( direct === true ) {

							if ( o < lo ) lo = o;
							if ( o + 16 > hi ) hi = o + 16;

						} else binding.addUniformUpdateRange( uniform );

						updated = true;

					}

					continue;

				}

				if ( inline === true && kind === 5 ) {

					// IWSDK perf (glPlan): UniformsGroup.updateMatrix3() inline (columns padded to vec4)

					const e = uniform.getValue().elements;
					const o = uniform.offset;

					if ( a[ o ] !== e[ 0 ] || a[ o + 1 ] !== e[ 1 ] || a[ o + 2 ] !== e[ 2 ] ||
						a[ o + 4 ] !== e[ 3 ] || a[ o + 5 ] !== e[ 4 ] || a[ o + 6 ] !== e[ 5 ] ||
						a[ o + 8 ] !== e[ 6 ] || a[ o + 9 ] !== e[ 7 ] || a[ o + 10 ] !== e[ 8 ] ) {

						b[ o ] = a[ o ] = e[ 0 ];
						b[ o + 1 ] = a[ o + 1 ] = e[ 1 ];
						b[ o + 2 ] = a[ o + 2 ] = e[ 2 ];
						b[ o + 4 ] = a[ o + 4 ] = e[ 3 ];
						b[ o + 5 ] = a[ o + 5 ] = e[ 4 ];
						b[ o + 6 ] = a[ o + 6 ] = e[ 5 ];
						b[ o + 8 ] = a[ o + 8 ] = e[ 6 ];
						b[ o + 9 ] = a[ o + 9 ] = e[ 7 ];
						b[ o + 10 ] = a[ o + 10 ] = e[ 8 ];

						if ( direct === true ) {

							if ( o < lo ) lo = o;
							if ( o + 11 > hi ) hi = o + 11;

						} else binding.addUniformUpdateRange( uniform );

						updated = true;

					}

					continue;

				}

				if ( inline === true && kind === 0 ) {

					// IWSDK perf (glPlan): UniformsGroup.updateNumber() inline

					let v = uniform.getValue();
					const o = uniform.offset;

					if ( typeof v === 'boolean' && binding._fastRanges === true ) v = v === true ? 1 : 0;

					if ( a[ o ] !== v ) {

						binding._getBufferForType( uniform.getType() )[ o ] = a[ o ] = v;

						if ( direct === true ) {

							if ( o < lo ) lo = o;
							if ( o + 1 > hi ) hi = o + 1;

						} else binding.addUniformUpdateRange( uniform );

						updated = true;

					}

					continue;

				}

				let changed;

				switch ( kind ) {

					case 6: changed = binding.updateMatrix4( uniform ); break;
					case 5: changed = binding.updateMatrix3( uniform ); break;
					case 2: changed = binding.updateVector3( uniform ); break;
					case 4: changed = binding.updateColor( uniform ); break;
					case 0: changed = binding.updateNumber( uniform ); break;
					default: changed = binding.updateByType( uniform );

				}

				if ( changed === true ) {

					updated = true;
					ranged = true;

				}

			}

			if ( updated === true ) {

				if ( direct === true ) {

					// IWSDK perf (glDirect)

					if ( lo < hi ) this.backend._markArenaWrite( binding, lo, hi );

					if ( ranged === true ) {

						this.backend.updateBinding( binding );

						binding.clearUpdateRanges();

					}

				} else {

					this.backend.updateBinding( binding );

					binding.clearUpdateRanges();

				}

			}

		}

		// perf3-gl fix (mapswap): a node the plan runs but does not track can put another texture into a texture node
		// of the plan (the shadow material's reference to its caster's map, a reference to another material's map):
		// planTexturesChanged() ran before it, so check again and refresh fully, as the full path would have, instead
		// of drawing the old texture once more

		if ( plan.textures.length > 0 && this.planTexturesChanged( plan ) === true ) {

			this.nodes.updateForRender( renderObject );
			this.updateForRender( renderObject );

		}

	}

	/**
	 * Checks a plan refresh against the full update (IWSDK perf, verify mode): runs the full node and binding update
	 * and records every uniform group or texture binding it changed in `verifyStats.planMissed`.
	 *
	 * @param {RenderObject} renderObject - The render object (after `refreshByPlan()`).
	 */
	verifyRefreshByPlan( renderObject ) {

		const snapshot = this.verifySnapshot( renderObject );

		this.nodes.updateForRender( renderObject );
		this.updateForRender( renderObject );

		this.verifyCompare( renderObject, snapshot, 'plan' );

	}

	/**
	 * Snapshot of a render object's non-shared uniform groups and texture bindings (IWSDK perf, verify mode).
	 *
	 * @param {RenderObject} renderObject - The render object.
	 * @return {Array} The snapshot.
	 */
	verifySnapshot( renderObject ) {

		const snapshot = [];

		for ( const bindGroup of renderObject.getBindings() ) {

			for ( const binding of bindGroup.bindings ) {

				if ( binding.isUniformsGroup === true && binding.groupNode.shared !== true ) snapshot.push( binding, binding.buffer.slice(), 0 );
				else if ( binding.isSampledTexture === true ) snapshot.push( binding, binding.texture, binding.version );

			}

		}

		// geometry: the attribute versions the attributes have uploaded

		for ( const attribute of renderObject.getAttributes() ) {

			const bufferAttribute = attribute.isInterleavedBufferAttribute === true ? attribute.data : attribute;

			snapshot.push( bufferAttribute, null, this.attributes.get( bufferAttribute ).version );

		}

		return snapshot;

	}

	/**
	 * Compares a render object's non-shared uniform groups and texture bindings with a snapshot taken before a full
	 * update (IWSDK perf, verify mode): a difference is a refresh the fast path missed (`verifyStats.<kind>Missed`).
	 *
	 * @param {RenderObject} renderObject - The render object.
	 * @param {Array} snapshot - The snapshot (`verifySnapshot()`).
	 * @param {string} kind - 'plan' (after a transform/partial refresh) or 'refresh' (a weaker fast refresh).
	 */
	verifyCompare( renderObject, snapshot, kind ) {

		const perf = this.backend.renderer.iwsdkPerf;
		const stats = perf.verifyStats || ( perf.verifyStats = { checks: 0, missed: 0, extra: 0, misses: [] } );

		stats[ kind + 'Checks' ] = ( stats[ kind + 'Checks' ] || 0 ) + 1;

		let missed = false;

		for ( let i = 0; i < snapshot.length && missed === false; i += 3 ) {

			const binding = snapshot[ i ];
			const before = snapshot[ i + 1 ];

			if ( before === null ) {

				// geometry attribute

				if ( this.attributes.get( binding ).version !== snapshot[ i + 2 ] ) missed = true;

			} else if ( binding.isUniformsGroup === true ) {

				const buffer = binding.buffer;

				for ( let j = 0; j < buffer.length; j ++ ) {

					if ( buffer[ j ] !== before[ j ] && ! ( Number.isNaN( buffer[ j ] ) && Number.isNaN( before[ j ] ) ) ) {

						missed = true;
						break;

					}

				}

			} else if ( binding.texture !== before || ( binding.version !== snapshot[ i + 2 ] && snapshot[ i + 2 ] !== - 1 ) ) {

				// perf3-gl fix (mapswap): version -1 with the same texture is not a miss: the update that assigned the
				// texture uploaded it, the next update only syncs the binding's version (NodeSampledTexture.update())

				missed = true;

			}

			if ( missed === true ) {

				stats[ kind + 'Missed' ] = ( stats[ kind + 'Missed' ] || 0 ) + 1;
				stats.missed ++;

				if ( stats.misses.length < 50 ) {

					stats.misses.push( {
						kind,
						object: renderObject.object.name || renderObject.object.type,
						material: renderObject.material.name || renderObject.material.type,
						binding: binding.name !== undefined ? binding.name : 'attribute'
					} );

				}

			}

		}

	}

	/**
	 * Creates the refresh plan of a render object (IWSDK perf), or returns `false` if the render object takes full
	 * refreshes only (other non-shared bindings than uniform groups, textures and samplers; skinned meshes).
	 *
	 * @private
	 * @param {RenderObject} renderObject - The render object.
	 * @return {Object|boolean} The plan.
	 */
	_createRefreshPlan( renderObject ) {

		const nodeBuilderState = renderObject.getNodeBuilderState();
		const monitor = renderObject.getMonitor();

		if ( monitor.hasAnimation === true ) return false;

		let refreshProperties = monitor._refreshPropertySet;

		if ( refreshProperties === undefined ) refreshProperties = monitor._refreshPropertySet = new Set( monitor.refreshUniforms );

		// update nodes: tracked ones (MaterialReferenceNodes of monitored properties of the render object's own
		// material) are skipped, world-matrix ones run and feed the transform uniforms, all others run

		const updateNodes = nodeBuilderState.updateNodes;
		const tracked = new Set();
		const worldMatrixTargets = new Set();

		for ( const node of updateNodes ) {

			if ( node.isMaterialReferenceNode === true && node.material === null && node.node !== null && node.properties.length > 0 &&
				refreshProperties.has( node.properties[ 0 ] ) && this.nodes.isObjectUpdate( node ) ) {

				tracked.add( node );

			}

		}

		const trackedTargets = new Set();
		const derivedNodes = [];

		for ( const node of tracked ) {

			const target = node.node;

			trackedTargets.add( target );

			if ( target.isTextureNode === true ) {

				// the texture matrix and flipY uniforms read the texture node's value (set by the reference)

				const base = typeof target.getBase === 'function' ? target.getBase() : target;

				for ( const derived of [ base._matrixUniform, base._flipYUniform, target._matrixUniform, target._flipYUniform ] ) {

					if ( derived !== null && derived !== undefined ) derivedNodes.push( derived );

				}

			}

		}

		for ( const derived of derivedNodes ) {

			tracked.add( derived );
			trackedTargets.add( derived );

		}

		const nodes = [];
		const once = [];
		const types = [];

		for ( const node of updateNodes ) {

			if ( tracked.has( node ) ) continue;

			nodes.push( node );

			// frame/render nodes with the default update reference: skippable when up to date (see refreshByPlan())

			const updateType = node.getUpdateType( this.nodes.nodeFrame );

			// 1: frame/render node with the default update reference, skippable when up to date; 2: object node with
			// the default update reference, updated directly (see refreshByPlan())

			const defaultReference = this.nodes.hasDefaultUpdateReference( node ) && updateType === node.updateType;

			let kind = defaultReference === false ? 0 : this.nodes.isFrameOrRenderUpdate( node ) ? 1 : this.nodes.isObjectUpdate( node ) ? 2 : 0;

			// 3: a uniform group node updated per object with UniformGroupNode's update (a version bump nothing reads
			// for such groups, see NodeManager.updateGroup()): skipped (IWSDK perf, group `glGroupSkip`)

			if ( kind === 2 && node.isUniformGroup === true && node._versionOnlyUpdate === true && this.backend.renderer.iwsdkPerf.glGroupSkip !== false ) kind = 3;

			once.push( kind );
			types.push( updateType );

			if ( this.nodes.isObjectUpdate( node ) && this.nodes.hasDefaultUpdateReference( node ) ) {

				if ( node.isModelNode === true && ( node.scope === 'worldMatrix' || node.scope === 'position' || node.scope === 'scale' ) ) worldMatrixTargets.add( node.uniformNode );
				else if ( node._worldMatrixNode === true ) worldMatrixTargets.add( node );

			}

		}

		// non-shared bindings: uniforms (tracked: skipped, world-matrix: transform refreshes only, others: always),
		// textures and samplers (tracked: skipped, others: must keep texture and version)

		const groups = [];
		const textures = [];

		for ( const bindGroup of renderObject.getBindings() ) {

			if ( bindGroup.bindings.length === 0 || bindGroup.bindings[ 0 ].groupNode.shared === true ) continue;

			for ( const binding of bindGroup.bindings ) {

				if ( binding.isUniformsGroup === true ) {

					const uniforms = [];
					const transformUniforms = [];

					for ( const uniform of binding.uniforms ) {

						const source = uniform.nodeUniform !== undefined ? uniform.nodeUniform.node : null;

						if ( trackedTargets.has( source ) ) continue;

						transformUniforms.push( uniform );

						if ( worldMatrixTargets.has( source ) === false ) uniforms.push( uniform );

					}

					// the update method of each uniform (the type checks of updateByType(), in its order)

					const kindOf = ( uniform ) => uniform.isNumberUniform ? 0 : uniform.isVector2Uniform ? 1 : uniform.isVector3Uniform ? 2 :
						uniform.isVector4Uniform ? 3 : uniform.isColorUniform ? 4 : uniform.isMatrix3Uniform ? 5 : uniform.isMatrix4Uniform ? 6 : 7;

					if ( transformUniforms.length > 0 ) {

						groups.push( { binding, uniforms, transformUniforms, kinds: new Uint8Array( uniforms.map( kindOf ) ), transformKinds: new Uint8Array( transformUniforms.map( kindOf ) ) } );

					}

				} else if ( binding.isSampledTexture === true || binding.isSampler === true ) {

					if ( binding.textureNode === undefined || binding.textureNode === null ) return false;

					if ( trackedTargets.has( binding.textureNode ) === false ) textures.push( binding );

				} else {

					return false;

				}

			}

		}

		// geometry: the observer compares the geometry's attributes and versions; the geometry update also uploads
		// attributes with dynamic usage (every call) and node attributes, which then stay with it

		const geometry = renderObject.geometry;
		const attributes = renderObject.getAttributes();

		let staticGeometry = renderObject._objectAttributeNodes !== undefined && renderObject._objectAttributeNodes.length === 0;

		for ( let i = 0; i < attributes.length && staticGeometry; i ++ ) {

			const attribute = attributes[ i ];
			const bufferAttribute = attribute.isInterleavedBufferAttribute === true ? attribute.data : attribute;

			if ( this.attributes.isDynamic( bufferAttribute ) || attribute.isStorageBufferAttribute === true || attribute.isStorageInstancedBufferAttribute === true ) staticGeometry = false;

		}

		if ( geometry.index !== null && this.attributes.isDynamic( geometry.index ) ) staticGeometry = false;
		if ( geometry.indirect !== null && geometry.indirect !== undefined ) staticGeometry = false;

		// IWSDK perf (glPlanShare): the arrays of the node builder state's first plan where they hold the same

		if ( this.backend.renderer.iwsdkPerf.glPlanShare !== false ) return _sharePlanArrays( nodeBuilderState, {
			nodes,
			once: new Uint8Array( once ),
			types,
			groups,
			textures,
			attributes: staticGeometry ? attributes : null,
			updateBefore: nodeBuilderState.updateBeforeNodes.length > 0,
			updateAfter: nodeBuilderState.updateAfterNodes.length > 0
		} );

		return {
			nodes,
			once: new Uint8Array( once ),
			types,
			groups,
			textures,
			attributes: staticGeometry ? attributes : null, // the attributes found static (the observer compares them)
			updateBefore: nodeBuilderState.updateBeforeNodes.length > 0,
			updateAfter: nodeBuilderState.updateAfterNodes.length > 0
		};

	}

	/**
	 * Updates only the shared uniform buffers of the given render object.
	 *
	 * @param {RenderObject} renderObject - The render object.
	 */
	updateSharedForRender( renderObject ) {

		const bindings = this.getForRender( renderObject );

		for ( const bindGroup of bindings ) {

			for ( const binding of bindGroup.bindings ) {

				if ( ( binding.isNodeUniformsGroup === true || binding.isNodeUniformBuffer === true ) && binding.groupNode.shared === true ) {

					const updatedGroup = this.nodes.updateGroup( binding );

					if ( updatedGroup === false ) continue;

					const updated = binding.update();

					if ( updated ) {

						this.backend.updateBinding( binding );

					}

					if ( binding.updateRanges.length > 0 ) binding.clearUpdateRanges();

				}

			}

		}

	}

	/**
	 * Deletes the bindings for the given compute node.
	 *
	 * @param {Node} computeNode - The compute node.
	 */
	deleteForCompute( computeNode ) {

		const computeNodeData = this.get( computeNode );
		const bindings = computeNodeData.bindings || this.nodes.getForCompute( computeNode ).bindings;

		this._destroyBindings( bindings );

		this.delete( computeNode );

	}

	/**
	 * Deletes the bindings for the given renderObject node.
	 *
	 * @param {RenderObject} renderObject - The renderObject.
	 */
	deleteForRender( renderObject ) {

		const bindings = renderObject.getBindings();

		this._destroyBindings( bindings );

		this.delete( renderObject );

	}

	/**
	 * Creates the bindings for the given array of bindings.
	 *
	 * @param {Array<BindGroup>} bindings - The bind groups.
	 */
	_createBindings( bindings ) {

		for ( const bindGroup of bindings ) {

			// binding group

			const groupData = this.get( bindGroup );

			if ( groupData.bindGroup === undefined ) {

				// initialize

				for ( const binding of bindGroup.bindings ) {

					if ( binding.isUniformBuffer ) {

						if ( binding.isUniformsGroup === true && binding.updateRanges.length === 0 ) binding._fastRanges = this.backend.renderer.iwsdkPerf.glUniforms !== false; // IWSDK perf (glUniforms)

						this.backend.createUniformBuffer( binding );
						this.info.createUniformBuffer( binding );

					} else if ( binding.isSampledTexture ) {

						binding.generation = this.textures.updateTexture( binding.texture );

					} else if ( binding.isSampler ) {

						binding.samplerKey = this.textures.updateSampler( binding );

					} else if ( binding.isStorageBuffer ) {

						const attribute = binding.attribute;
						const attributeType = attribute.isIndirectStorageBufferAttribute ? AttributeType.INDIRECT : AttributeType.STORAGE;

						this.attributes.update( attribute, attributeType );

					}

				}

				// each object defines an array of bindings (ubos, textures, samplers etc.)

				this.backend.createBindings( bindGroup, bindings, '' );

				groupData.bindGroup = bindGroup;
				groupData.usedTimes = 1;

			} else {

				groupData.usedTimes ++;

			}

		}

	}

	/**
	 * Deletes the given array of bindings.
	 *
	 * @param {Array<BindGroup>} bindings - The bind groups.
	 */
	_destroyBindings( bindings ) {

		for ( const bindGroup of bindings ) {

			const groupData = this.get( bindGroup );
			groupData.usedTimes --;

			if ( groupData.usedTimes === 0 ) {

				for ( const binding of bindGroup.bindings ) {

					if ( binding.isUniformBuffer ) {

						this.backend.destroyUniformBuffer( binding );
						this.info.destroyUniformBuffer( binding );

						// release arrays

						binding.release();

					} else if ( binding.isSampler ) {

						if ( binding.isSampledTexture !== true ) {

							this.backend.destroySampler( binding );

						} else if ( binding.texture !== null ) {

							// untrack destroyed bind group from its texture

							const textureData = this.textures.get( binding.texture );
							if ( textureData.bindGroups !== undefined ) textureData.bindGroups.delete( bindGroup );

						}

						binding.release();

					}

				}

				if ( groupData.cacheKey !== undefined ) {

					const bindGroupsCache = this._sharedBindGroups.get( groupData.renderContext );
					bindGroupsCache.delete( groupData.cacheKey );

				}

				this.backend.deleteBindGroupData( bindGroup );
				this.delete( bindGroup );

			}

		}

	}

	/**
	 * Updates the given array of bindings.
	 *
	 * @param {Array<BindGroup>} bindings - The bind groups.
	 */
	_updateBindings( bindings ) {

		for ( const bindGroup of bindings ) {

			this._update( bindGroup, bindings );

		}

	}

	/**
	 * Updates the given bind group.
	 *
	 * @param {BindGroup} bindGroup - The bind group to update.
	 * @param {Array<BindGroup>} bindings - The bind groups.
	 */
	_update( bindGroup, bindings ) {

		const { backend } = this;

		let needsBindingsUpdate = false;
		let cacheBindings = true;
		let cacheKeyLength = 0;
		let version = 0;

		// iterate over all bindings and check if buffer updates or a new binding group is required

		for ( const binding of bindGroup.bindings ) {

			const updatedGroup = this.nodes.updateGroup( binding );

			// every uniforms group is a uniform buffer. So if no update is required,
			// we move one with the next binding. Otherwise the next if block will update the group.

			if ( updatedGroup === false ) continue;

			//

			if ( binding.isStorageBuffer ) {

				const attribute = binding.attribute;
				const attributeType = attribute.isIndirectStorageBufferAttribute ? AttributeType.INDIRECT : AttributeType.STORAGE;

				const bindingData = backend.get( binding );

				this.attributes.update( attribute, attributeType );

				// generation: a new buffer is created if the attribute has been disposed while in use

				const generation = this.attributes.get( attribute ).generation;

				if ( bindingData.attribute !== attribute || bindingData.generation !== generation ) {

					bindingData.attribute = attribute;
					bindingData.generation = generation;

					needsBindingsUpdate = true;

				}

				// the generation is part of the version so a re-created buffer replaces the cached bind group

				_cacheKeyIds[ cacheKeyLength ++ ] = attribute.id;
				version += generation;

			}

			if ( binding.isUniformBuffer ) {

				// IWSDK perf (glAlias): the buffer is a view of a WebGL 2 arena slot

				if ( binding._glArenaSlot !== null && binding._glArenaSlot !== undefined ) backend._beforeArenaWrite( binding._glArenaSlot );

				const updated = binding.update();

				if ( updated ) {

					backend.updateBinding( binding );

				}

			} else if ( binding.isSampledTexture ) {

				const updated = binding.update();

				// get the texture data after the update, to sync the texture reference from node

				const texture = binding.texture;
				const texturesTextureData = this.textures.get( texture );

				if ( updated ) {

					// version: update the texture data or create a new one

					const generation = this.textures.updateTexture( texture );

					// generation: update the bindings if the binding refers to a different texture object

					if ( binding.generation !== generation ) {

						binding.generation = generation;

						needsBindingsUpdate = true;

					}

					// keep track which bind groups refer to the current texture (this is needed for dispose)

					texturesTextureData.bindGroups.add( bindGroup );

				}

				const textureData = backend.get( texture );

				if ( textureData.externalTexture !== undefined || texturesTextureData.isDefaultTexture ) {

					cacheBindings = false;

				} else {

					_cacheKeyIds[ cacheKeyLength ++ ] = texture.id;
					version += texture.version;

				}

				if ( texture.isStorageTexture === true && texture.mipmapsAutoUpdate === true ) {

					const textureData = this.get( texture );

					if ( binding.store === true ) {

						textureData.needsMipmap = true;

					} else if ( this.textures.needsMipmaps( texture ) && textureData.needsMipmap === true ) {

						this.backend.generateMipmaps( texture );

						textureData.needsMipmap = false;

					}

				}

			} else if ( binding.isSampler ) {

				const updated = binding.update();

				if ( updated ) {

					const samplerKey = this.textures.updateSampler( binding );

					if ( binding.samplerKey !== samplerKey ) {

						binding.samplerKey = samplerKey;

						needsBindingsUpdate = true;

					}

				}

			}

			if ( binding.isBuffer && binding.updateRanges.length > 0 ) {

				binding.clearUpdateRanges();

			}

		}

		if ( needsBindingsUpdate === true ) {

			_cacheKeyIds.length = cacheKeyLength;

			const cacheKey = cacheBindings ? _cacheKeyIds.join( ',' ) : '';

			this.backend.updateBindings( bindGroup, bindings, cacheKey, version );

		}

	}

}

export default Bindings;
