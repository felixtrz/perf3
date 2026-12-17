import { RenderObjectRefreshType, DynamicDrawUsage } from '../../../constants.js';

const refreshUniforms = [
	'alphaMap',
	'alphaTest',
	'anisotropy',
	'anisotropyMap',
	'anisotropyRotation',
	'aoMap',
	'aoMapIntensity',
	'attenuationColor',
	'attenuationDistance',
	'bumpMap',
	'bumpScale',
	'clearcoat',
	'clearcoatMap',
	'clearcoatNormalMap',
	'clearcoatNormalScale',
	'clearcoatRoughness',
	'clearcoatRoughnessMap',
	'color',
	'dashOffset',
	'dashSize',
	'diffuseRoughness',
	'diffuseRoughnessMap',
	'dispersion',
	'displacementBias',
	'displacementMap',
	'displacementScale',
	'emissive',
	'emissiveIntensity',
	'emissiveMap',
	'envMap',
	'envMapIntensity',
	'envMapRotation',
	'gapSize',
	'gradientMap',
	'ior',
	'iridescence',
	'iridescenceIOR',
	'iridescenceMap',
	'iridescenceThicknessMap',
	'iridescenceThicknessMaximum',
	'iridescenceThicknessMinimum',
	'lightMap',
	'lightMapIntensity',
	'linewidth',
	'map',
	'matcap',
	'metalness',
	'metalnessMap',
	'normalMap',
	'normalScale',
	'opacity',
	'reflectivity',
	'refractionRatio',
	'retroreflectivity',
	'rotation',
	'roughness',
	'roughnessMap',
	'scale',
	'sheen',
	'sheenColor',
	'sheenColorMap',
	'sheenRoughness',
	'sheenRoughnessMap',
	'shininess',
	'size',
	'specular',
	'specularColor',
	'specularColorMap',
	'specularIntensity',
	'specularIntensityMap',
	'specularMap',
	'steps',
	'thickness',
	'thicknessMap',
	'transmission',
	'transmissionMap',
	'wireframe'
];


/**
 * A WeakMap to cache lights data for node materials.
 * Cache lights data by render ID to avoid unnecessary recalculations.
 *
 * @private
 * @type {WeakMap<LightsNode,Object>}
 */
const _lightsCache = new WeakMap();

/**
 * Holds the material data for comparison.
 *
 * @private
 * @type {WeakMap<Material,Object>}
 */
const _materialCache = new WeakMap();

/**
 * Holds the geometry data for comparison.
 *
 * @private
 * @type {WeakMap<BufferGeometry,Object>}
 */
const _geometryCache = new WeakMap();

/**
 * Holds the texture data for comparison.
 *
 * @private
 * @type {WeakMap<Texture,Object>}
 */
const _textureCache = new WeakMap();

/**
 * Holds the output target data for comparison.
 *
 * @private
 * @type {WeakMap<RenderTarget|CanvasTarget,Object>}
 */
const _outputTargetCache = new WeakMap();

/**
 * Fast-path material data (IWSDK perf), separate from `_materialCache` so both paths can run side by side.
 *
 * @private
 * @type {WeakMap<Material,Object>}
 */
const _fastMaterialCache = new WeakMap();

/**
 * Fast-path geometry data (IWSDK perf).
 *
 * @private
 * @type {WeakMap<BufferGeometry,Object>}
 */
const _fastGeometryCache = new WeakMap();

/**
 * Fast-path lights memo (IWSDK perf): the lights data of the last lights node and render.
 *
 * @private
 */
const _fastLights = { lightsNode: null, renderId: - 1, lightsData: null };

// IWSDK perf: refresh types of render objects that refresh from their refresh plan (see Bindings.getRefreshPlan()):
// only the world matrix changed / nothing the observer tracks changed (node materials), each also with the shared
// refresh of the first render object of the observer in a render
const _TRANSFORM_REFRESH = 3;
const _PARTIAL_REFRESH = 4;
const _SHARED_TRANSFORM_REFRESH = 5;
const _SHARED_PARTIAL_REFRESH = 6;

/**
 * Fast-path material checks (IWSDK perf), generated per refresh-property set of three's material classes: plain
 * property reads compared with the snapshot values (in `refreshUniforms` order). Returns `true` on a difference.
 *
 * @private
 * @type {Map<string,Function>}
 */
const _fastMaterialChecks = new Map( [
	[ 'alphaTest,opacity', ( m, v ) =>
		m.alphaTest !== v[ 0 ] ||
			m.opacity !== v[ 1 ] ],
	[ 'alphaTest,color,opacity', ( m, v ) =>
		m.alphaTest !== v[ 0 ] ||
			m.color !== v[ 1 ] ||
			m.opacity !== v[ 2 ] ],
	[ 'alphaTest,opacity,steps', ( m, v ) =>
		m.alphaTest !== v[ 0 ] ||
			m.opacity !== v[ 1 ] ||
			m.steps !== v[ 2 ] ],
	[ 'alphaTest,linewidth,opacity,wireframe', ( m, v ) =>
		m.alphaTest !== v[ 0 ] ||
			m.linewidth !== v[ 1 ] ||
			m.opacity !== v[ 2 ] ||
			m.wireframe !== v[ 3 ] ],
	[ 'alphaTest,color,linewidth,map,opacity', ( m, v ) =>
		m.alphaTest !== v[ 0 ] ||
			m.color !== v[ 1 ] ||
			m.linewidth !== v[ 2 ] ||
			m.map !== v[ 3 ] ||
			m.opacity !== v[ 4 ] ],
	[ 'alphaMap,alphaTest,color,map,opacity,size', ( m, v ) =>
		m.alphaMap !== v[ 0 ] ||
			m.alphaTest !== v[ 1 ] ||
			m.color !== v[ 2 ] ||
			m.map !== v[ 3 ] ||
			m.opacity !== v[ 4 ] ||
			m.size !== v[ 5 ] ],
	[ 'alphaMap,alphaTest,color,map,opacity,rotation', ( m, v ) =>
		m.alphaMap !== v[ 0 ] ||
			m.alphaTest !== v[ 1 ] ||
			m.color !== v[ 2 ] ||
			m.map !== v[ 3 ] ||
			m.opacity !== v[ 4 ] ||
			m.rotation !== v[ 5 ] ],
	[ 'alphaMap,alphaTest,color,map,opacity,rotation,size', ( m, v ) =>
		m.alphaMap !== v[ 0 ] ||
			m.alphaTest !== v[ 1 ] ||
			m.color !== v[ 2 ] ||
			m.map !== v[ 3 ] ||
			m.opacity !== v[ 4 ] ||
			m.rotation !== v[ 5 ] ||
			m.size !== v[ 6 ] ],
	[ 'alphaTest,color,dashSize,gapSize,linewidth,map,opacity,scale', ( m, v ) =>
		m.alphaTest !== v[ 0 ] ||
			m.color !== v[ 1 ] ||
			m.dashSize !== v[ 2 ] ||
			m.gapSize !== v[ 3 ] ||
			m.linewidth !== v[ 4 ] ||
			m.map !== v[ 5 ] ||
			m.opacity !== v[ 6 ] ||
			m.scale !== v[ 7 ] ],
	[ 'alphaTest,color,dashOffset,dashSize,gapSize,linewidth,map,opacity,scale', ( m, v ) =>
		m.alphaTest !== v[ 0 ] ||
			m.color !== v[ 1 ] ||
			m.dashOffset !== v[ 2 ] ||
			m.dashSize !== v[ 3 ] ||
			m.gapSize !== v[ 4 ] ||
			m.linewidth !== v[ 5 ] ||
			m.map !== v[ 6 ] ||
			m.opacity !== v[ 7 ] ||
			m.scale !== v[ 8 ] ],
	[ 'alphaMap,alphaTest,displacementBias,displacementMap,displacementScale,map,opacity', ( m, v ) =>
		m.alphaMap !== v[ 0 ] ||
			m.alphaTest !== v[ 1 ] ||
			m.displacementBias !== v[ 2 ] ||
			m.displacementMap !== v[ 3 ] ||
			m.displacementScale !== v[ 4 ] ||
			m.map !== v[ 5 ] ||
			m.opacity !== v[ 6 ] ],
	[ 'alphaMap,alphaTest,displacementBias,displacementMap,displacementScale,map,opacity,wireframe', ( m, v ) =>
		m.alphaMap !== v[ 0 ] ||
			m.alphaTest !== v[ 1 ] ||
			m.displacementBias !== v[ 2 ] ||
			m.displacementMap !== v[ 3 ] ||
			m.displacementScale !== v[ 4 ] ||
			m.map !== v[ 5 ] ||
			m.opacity !== v[ 6 ] ||
			m.wireframe !== v[ 7 ] ],
	[ 'alphaTest,bumpMap,bumpScale,displacementBias,displacementMap,displacementScale,normalMap,normalScale,opacity,wireframe', ( m, v ) =>
		m.alphaTest !== v[ 0 ] ||
			m.bumpMap !== v[ 1 ] ||
			m.bumpScale !== v[ 2 ] ||
			m.displacementBias !== v[ 3 ] ||
			m.displacementMap !== v[ 4 ] ||
			m.displacementScale !== v[ 5 ] ||
			m.normalMap !== v[ 6 ] ||
			m.normalScale !== v[ 7 ] ||
			m.opacity !== v[ 8 ] ||
			m.wireframe !== v[ 9 ] ],
	[ 'alphaMap,alphaTest,bumpMap,bumpScale,color,displacementBias,displacementMap,displacementScale,map,matcap,normalMap,normalScale,opacity,wireframe', ( m, v ) =>
		m.alphaMap !== v[ 0 ] ||
			m.alphaTest !== v[ 1 ] ||
			m.bumpMap !== v[ 2 ] ||
			m.bumpScale !== v[ 3 ] ||
			m.color !== v[ 4 ] ||
			m.displacementBias !== v[ 5 ] ||
			m.displacementMap !== v[ 6 ] ||
			m.displacementScale !== v[ 7 ] ||
			m.map !== v[ 8 ] ||
			m.matcap !== v[ 9 ] ||
			m.normalMap !== v[ 10 ] ||
			m.normalScale !== v[ 11 ] ||
			m.opacity !== v[ 12 ] ||
			m.wireframe !== v[ 13 ] ],
	[ 'alphaMap,alphaTest,aoMap,aoMapIntensity,color,envMap,envMapRotation,lightMap,lightMapIntensity,map,opacity,reflectivity,refractionRatio,specularMap,wireframe', ( m, v ) =>
		m.alphaMap !== v[ 0 ] ||
			m.alphaTest !== v[ 1 ] ||
			m.aoMap !== v[ 2 ] ||
			m.aoMapIntensity !== v[ 3 ] ||
			m.color !== v[ 4 ] ||
			m.envMap !== v[ 5 ] ||
			m.envMapRotation !== v[ 6 ] ||
			m.lightMap !== v[ 7 ] ||
			m.lightMapIntensity !== v[ 8 ] ||
			m.map !== v[ 9 ] ||
			m.opacity !== v[ 10 ] ||
			m.reflectivity !== v[ 11 ] ||
			m.refractionRatio !== v[ 12 ] ||
			m.specularMap !== v[ 13 ] ||
			m.wireframe !== v[ 14 ] ],
	[ 'alphaMap,alphaTest,aoMap,aoMapIntensity,bumpMap,bumpScale,color,displacementBias,displacementMap,displacementScale,emissive,emissiveIntensity,emissiveMap,gradientMap,lightMap,lightMapIntensity,map,normalMap,normalScale,opacity,wireframe', ( m, v ) =>
		m.alphaMap !== v[ 0 ] ||
			m.alphaTest !== v[ 1 ] ||
			m.aoMap !== v[ 2 ] ||
			m.aoMapIntensity !== v[ 3 ] ||
			m.bumpMap !== v[ 4 ] ||
			m.bumpScale !== v[ 5 ] ||
			m.color !== v[ 6 ] ||
			m.displacementBias !== v[ 7 ] ||
			m.displacementMap !== v[ 8 ] ||
			m.displacementScale !== v[ 9 ] ||
			m.emissive !== v[ 10 ] ||
			m.emissiveIntensity !== v[ 11 ] ||
			m.emissiveMap !== v[ 12 ] ||
			m.gradientMap !== v[ 13 ] ||
			m.lightMap !== v[ 14 ] ||
			m.lightMapIntensity !== v[ 15 ] ||
			m.map !== v[ 16 ] ||
			m.normalMap !== v[ 17 ] ||
			m.normalScale !== v[ 18 ] ||
			m.opacity !== v[ 19 ] ||
			m.wireframe !== v[ 20 ] ],
	[ 'alphaMap,alphaTest,aoMap,aoMapIntensity,bumpMap,bumpScale,color,displacementBias,displacementMap,displacementScale,emissive,emissiveIntensity,emissiveMap,envMap,envMapIntensity,envMapRotation,lightMap,lightMapIntensity,map,normalMap,normalScale,opacity,reflectivity,refractionRatio,specularMap,wireframe', ( m, v ) =>
		m.alphaMap !== v[ 0 ] ||
			m.alphaTest !== v[ 1 ] ||
			m.aoMap !== v[ 2 ] ||
			m.aoMapIntensity !== v[ 3 ] ||
			m.bumpMap !== v[ 4 ] ||
			m.bumpScale !== v[ 5 ] ||
			m.color !== v[ 6 ] ||
			m.displacementBias !== v[ 7 ] ||
			m.displacementMap !== v[ 8 ] ||
			m.displacementScale !== v[ 9 ] ||
			m.emissive !== v[ 10 ] ||
			m.emissiveIntensity !== v[ 11 ] ||
			m.emissiveMap !== v[ 12 ] ||
			m.envMap !== v[ 13 ] ||
			m.envMapIntensity !== v[ 14 ] ||
			m.envMapRotation !== v[ 15 ] ||
			m.lightMap !== v[ 16 ] ||
			m.lightMapIntensity !== v[ 17 ] ||
			m.map !== v[ 18 ] ||
			m.normalMap !== v[ 19 ] ||
			m.normalScale !== v[ 20 ] ||
			m.opacity !== v[ 21 ] ||
			m.reflectivity !== v[ 22 ] ||
			m.refractionRatio !== v[ 23 ] ||
			m.specularMap !== v[ 24 ] ||
			m.wireframe !== v[ 25 ] ],
	[ 'alphaMap,alphaTest,aoMap,aoMapIntensity,bumpMap,bumpScale,color,displacementBias,displacementMap,displacementScale,emissive,emissiveIntensity,emissiveMap,envMap,envMapIntensity,envMapRotation,lightMap,lightMapIntensity,map,metalness,metalnessMap,normalMap,normalScale,opacity,roughness,roughnessMap,wireframe', ( m, v ) =>
		m.alphaMap !== v[ 0 ] ||
			m.alphaTest !== v[ 1 ] ||
			m.aoMap !== v[ 2 ] ||
			m.aoMapIntensity !== v[ 3 ] ||
			m.bumpMap !== v[ 4 ] ||
			m.bumpScale !== v[ 5 ] ||
			m.color !== v[ 6 ] ||
			m.displacementBias !== v[ 7 ] ||
			m.displacementMap !== v[ 8 ] ||
			m.displacementScale !== v[ 9 ] ||
			m.emissive !== v[ 10 ] ||
			m.emissiveIntensity !== v[ 11 ] ||
			m.emissiveMap !== v[ 12 ] ||
			m.envMap !== v[ 13 ] ||
			m.envMapIntensity !== v[ 14 ] ||
			m.envMapRotation !== v[ 15 ] ||
			m.lightMap !== v[ 16 ] ||
			m.lightMapIntensity !== v[ 17 ] ||
			m.map !== v[ 18 ] ||
			m.metalness !== v[ 19 ] ||
			m.metalnessMap !== v[ 20 ] ||
			m.normalMap !== v[ 21 ] ||
			m.normalScale !== v[ 22 ] ||
			m.opacity !== v[ 23 ] ||
			m.roughness !== v[ 24 ] ||
			m.roughnessMap !== v[ 25 ] ||
			m.wireframe !== v[ 26 ] ],
	[ 'alphaMap,alphaTest,aoMap,aoMapIntensity,bumpMap,bumpScale,color,displacementBias,displacementMap,displacementScale,emissive,emissiveIntensity,emissiveMap,envMap,envMapIntensity,envMapRotation,lightMap,lightMapIntensity,map,normalMap,normalScale,opacity,reflectivity,refractionRatio,shininess,specular,specularMap,wireframe', ( m, v ) =>
		m.alphaMap !== v[ 0 ] ||
			m.alphaTest !== v[ 1 ] ||
			m.aoMap !== v[ 2 ] ||
			m.aoMapIntensity !== v[ 3 ] ||
			m.bumpMap !== v[ 4 ] ||
			m.bumpScale !== v[ 5 ] ||
			m.color !== v[ 6 ] ||
			m.displacementBias !== v[ 7 ] ||
			m.displacementMap !== v[ 8 ] ||
			m.displacementScale !== v[ 9 ] ||
			m.emissive !== v[ 10 ] ||
			m.emissiveIntensity !== v[ 11 ] ||
			m.emissiveMap !== v[ 12 ] ||
			m.envMap !== v[ 13 ] ||
			m.envMapIntensity !== v[ 14 ] ||
			m.envMapRotation !== v[ 15 ] ||
			m.lightMap !== v[ 16 ] ||
			m.lightMapIntensity !== v[ 17 ] ||
			m.map !== v[ 18 ] ||
			m.normalMap !== v[ 19 ] ||
			m.normalScale !== v[ 20 ] ||
			m.opacity !== v[ 21 ] ||
			m.reflectivity !== v[ 22 ] ||
			m.refractionRatio !== v[ 23 ] ||
			m.shininess !== v[ 24 ] ||
			m.specular !== v[ 25 ] ||
			m.specularMap !== v[ 26 ] ||
			m.wireframe !== v[ 27 ] ],
	[ 'alphaMap,alphaTest,anisotropy,anisotropyMap,anisotropyRotation,aoMap,aoMapIntensity,attenuationColor,attenuationDistance,bumpMap,bumpScale,clearcoat,clearcoatMap,clearcoatNormalMap,clearcoatNormalScale,clearcoatRoughness,clearcoatRoughnessMap,color,diffuseRoughness,diffuseRoughnessMap,dispersion,displacementBias,displacementMap,displacementScale,emissive,emissiveIntensity,emissiveMap,envMap,envMapIntensity,envMapRotation,ior,iridescence,iridescenceIOR,iridescenceMap,iridescenceThicknessMap,iridescenceThicknessMaximum,iridescenceThicknessMinimum,lightMap,lightMapIntensity,map,metalness,metalnessMap,normalMap,normalScale,opacity,retroreflectivity,roughness,roughnessMap,sheen,sheenColor,sheenColorMap,sheenRoughness,sheenRoughnessMap,specularColor,specularColorMap,specularIntensity,specularIntensityMap,thickness,thicknessMap,transmission,transmissionMap,wireframe', ( m, v ) =>
		m.alphaMap !== v[ 0 ] ||
			m.alphaTest !== v[ 1 ] ||
			m.anisotropy !== v[ 2 ] ||
			m.anisotropyMap !== v[ 3 ] ||
			m.anisotropyRotation !== v[ 4 ] ||
			m.aoMap !== v[ 5 ] ||
			m.aoMapIntensity !== v[ 6 ] ||
			m.attenuationColor !== v[ 7 ] ||
			m.attenuationDistance !== v[ 8 ] ||
			m.bumpMap !== v[ 9 ] ||
			m.bumpScale !== v[ 10 ] ||
			m.clearcoat !== v[ 11 ] ||
			m.clearcoatMap !== v[ 12 ] ||
			m.clearcoatNormalMap !== v[ 13 ] ||
			m.clearcoatNormalScale !== v[ 14 ] ||
			m.clearcoatRoughness !== v[ 15 ] ||
			m.clearcoatRoughnessMap !== v[ 16 ] ||
			m.color !== v[ 17 ] ||
			m.diffuseRoughness !== v[ 18 ] ||
			m.diffuseRoughnessMap !== v[ 19 ] ||
			m.dispersion !== v[ 20 ] ||
			m.displacementBias !== v[ 21 ] ||
			m.displacementMap !== v[ 22 ] ||
			m.displacementScale !== v[ 23 ] ||
			m.emissive !== v[ 24 ] ||
			m.emissiveIntensity !== v[ 25 ] ||
			m.emissiveMap !== v[ 26 ] ||
			m.envMap !== v[ 27 ] ||
			m.envMapIntensity !== v[ 28 ] ||
			m.envMapRotation !== v[ 29 ] ||
			m.ior !== v[ 30 ] ||
			m.iridescence !== v[ 31 ] ||
			m.iridescenceIOR !== v[ 32 ] ||
			m.iridescenceMap !== v[ 33 ] ||
			m.iridescenceThicknessMap !== v[ 34 ] ||
			m.iridescenceThicknessMaximum !== v[ 35 ] ||
			m.iridescenceThicknessMinimum !== v[ 36 ] ||
			m.lightMap !== v[ 37 ] ||
			m.lightMapIntensity !== v[ 38 ] ||
			m.map !== v[ 39 ] ||
			m.metalness !== v[ 40 ] ||
			m.metalnessMap !== v[ 41 ] ||
			m.normalMap !== v[ 42 ] ||
			m.normalScale !== v[ 43 ] ||
			m.opacity !== v[ 44 ] ||
			m.retroreflectivity !== v[ 45 ] ||
			m.roughness !== v[ 46 ] ||
			m.roughnessMap !== v[ 47 ] ||
			m.sheen !== v[ 48 ] ||
			m.sheenColor !== v[ 49 ] ||
			m.sheenColorMap !== v[ 50 ] ||
			m.sheenRoughness !== v[ 51 ] ||
			m.sheenRoughnessMap !== v[ 52 ] ||
			m.specularColor !== v[ 53 ] ||
			m.specularColorMap !== v[ 54 ] ||
			m.specularIntensity !== v[ 55 ] ||
			m.specularIntensityMap !== v[ 56 ] ||
			m.thickness !== v[ 57 ] ||
			m.thicknessMap !== v[ 58 ] ||
			m.transmission !== v[ 59 ] ||
			m.transmissionMap !== v[ 60 ] ||
			m.wireframe !== v[ 61 ] ],
	[ 'alphaMap,alphaTest,anisotropy,anisotropyMap,anisotropyRotation,aoMap,aoMapIntensity,attenuationColor,attenuationDistance,bumpMap,bumpScale,clearcoat,clearcoatMap,clearcoatNormalMap,clearcoatNormalScale,clearcoatRoughness,clearcoatRoughnessMap,color,diffuseRoughness,diffuseRoughnessMap,dispersion,displacementBias,displacementMap,displacementScale,emissive,emissiveIntensity,emissiveMap,envMap,envMapIntensity,envMapRotation,ior,iridescence,iridescenceIOR,iridescenceMap,iridescenceThicknessMap,iridescenceThicknessMaximum,iridescenceThicknessMinimum,lightMap,lightMapIntensity,map,metalness,metalnessMap,normalMap,normalScale,opacity,reflectivity,retroreflectivity,roughness,roughnessMap,sheen,sheenColor,sheenColorMap,sheenRoughness,sheenRoughnessMap,specularColor,specularColorMap,specularIntensity,specularIntensityMap,thickness,thicknessMap,transmission,transmissionMap,wireframe', ( m, v ) =>
		m.alphaMap !== v[ 0 ] ||
			m.alphaTest !== v[ 1 ] ||
			m.anisotropy !== v[ 2 ] ||
			m.anisotropyMap !== v[ 3 ] ||
			m.anisotropyRotation !== v[ 4 ] ||
			m.aoMap !== v[ 5 ] ||
			m.aoMapIntensity !== v[ 6 ] ||
			m.attenuationColor !== v[ 7 ] ||
			m.attenuationDistance !== v[ 8 ] ||
			m.bumpMap !== v[ 9 ] ||
			m.bumpScale !== v[ 10 ] ||
			m.clearcoat !== v[ 11 ] ||
			m.clearcoatMap !== v[ 12 ] ||
			m.clearcoatNormalMap !== v[ 13 ] ||
			m.clearcoatNormalScale !== v[ 14 ] ||
			m.clearcoatRoughness !== v[ 15 ] ||
			m.clearcoatRoughnessMap !== v[ 16 ] ||
			m.color !== v[ 17 ] ||
			m.diffuseRoughness !== v[ 18 ] ||
			m.diffuseRoughnessMap !== v[ 19 ] ||
			m.dispersion !== v[ 20 ] ||
			m.displacementBias !== v[ 21 ] ||
			m.displacementMap !== v[ 22 ] ||
			m.displacementScale !== v[ 23 ] ||
			m.emissive !== v[ 24 ] ||
			m.emissiveIntensity !== v[ 25 ] ||
			m.emissiveMap !== v[ 26 ] ||
			m.envMap !== v[ 27 ] ||
			m.envMapIntensity !== v[ 28 ] ||
			m.envMapRotation !== v[ 29 ] ||
			m.ior !== v[ 30 ] ||
			m.iridescence !== v[ 31 ] ||
			m.iridescenceIOR !== v[ 32 ] ||
			m.iridescenceMap !== v[ 33 ] ||
			m.iridescenceThicknessMap !== v[ 34 ] ||
			m.iridescenceThicknessMaximum !== v[ 35 ] ||
			m.iridescenceThicknessMinimum !== v[ 36 ] ||
			m.lightMap !== v[ 37 ] ||
			m.lightMapIntensity !== v[ 38 ] ||
			m.map !== v[ 39 ] ||
			m.metalness !== v[ 40 ] ||
			m.metalnessMap !== v[ 41 ] ||
			m.normalMap !== v[ 42 ] ||
			m.normalScale !== v[ 43 ] ||
			m.opacity !== v[ 44 ] ||
			m.reflectivity !== v[ 45 ] ||
			m.retroreflectivity !== v[ 46 ] ||
			m.roughness !== v[ 47 ] ||
			m.roughnessMap !== v[ 48 ] ||
			m.sheen !== v[ 49 ] ||
			m.sheenColor !== v[ 50 ] ||
			m.sheenColorMap !== v[ 51 ] ||
			m.sheenRoughness !== v[ 52 ] ||
			m.sheenRoughnessMap !== v[ 53 ] ||
			m.specularColor !== v[ 54 ] ||
			m.specularColorMap !== v[ 55 ] ||
			m.specularIntensity !== v[ 56 ] ||
			m.specularIntensityMap !== v[ 57 ] ||
			m.thickness !== v[ 58 ] ||
			m.thicknessMap !== v[ 59 ] ||
			m.transmission !== v[ 60 ] ||
			m.transmissionMap !== v[ 61 ] ||
			m.wireframe !== v[ 62 ] ]
] );

/**
 * This class is used by {@link WebGPURenderer} as management component.
 * It's primary purpose is to determine whether render objects require a
 * refresh right before they are going to be rendered or not.
 */
class NodeMaterialObserver {

	/**
	 * Constructs a new node material observer.
	 *
	 * @param {NodeBuilder} builder - The node builder.
	 */
	constructor( builder ) {

		/**
		 * A node material can be used by more than one render object so the
		 * monitor must maintain a list of render objects.
		 *
		 * @type {WeakMap<RenderObject,Object>}
		 */
		this.renderObjects = new WeakMap();

		/**
		 * Whether the builder's context uses node objects or not.
		 *
		 * @type {boolean}
		 */
		this.hasNode = this.containsNode( builder );

		/**
		 * Whether the node builder's 3D object is animated or not.
		 *
		 * @type {boolean}
		 */
		this.hasAnimation = builder.object.isSkinnedMesh === true;

		/**
		 * A list of all possible material uniforms
		 *
		 * @type {Array<string>}
		 */
		this.refreshUniforms = refreshUniforms;

		/**
		 * Holds the current render ID from the node frame.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.renderId = 0;

		/**
		 * The render ID of the fast path's shared-uniforms refresh (IWSDK perf).
		 *
		 * @private
		 * @type {number}
		 * @default 0
		 */
		this._fastRenderId = 0;

	}

	/**
	 * Returns `true` if the given render object is verified for the first time of this observer.
	 *
	 * @param {RenderObject} renderObject - The render object.
	 * @return {boolean} Whether the given render object is verified for the first time of this observer.
	 */
	firstInitialization( renderObject ) {

		const hasInitialized = this.renderObjects.has( renderObject );

		if ( hasInitialized === false ) {

			this.getRenderObjectData( renderObject );

			return true;

		}

		return false;

	}

	/**
	 * Returns `true` if the given 3D object uses instance buffers with dynamic draw usage.
	 * Such buffers must be uploaded once per render so the render object requires a full refresh.
	 *
	 * @param {Object3D} object - The 3D object.
	 * @return {boolean} Whether the given 3D object uses instance buffers with dynamic draw usage or not.
	 */
	hasDynamicInstancing( object ) {

		return object.isInstancedMesh === true && ( object.instanceMatrix.usage === DynamicDrawUsage ||
			( object.instanceColor !== null && object.instanceColor.usage === DynamicDrawUsage ) );

	}

	/**
	 * Returns `true` if the current rendering produces motion vectors.
	 *
	 * @param {Renderer} renderer - The renderer.
	 * @return {boolean} Whether the current rendering produces motion vectors or not.
	 */
	needsVelocity( renderer ) {

		const mrt = renderer.getMRT();

		return ( mrt !== null && mrt.has( 'velocity' ) );

	}

	/**
	 * Returns monitoring data for the given render object.
	 *
	 * @param {RenderObject} renderObject - The render object.
	 * @return {Object} The monitoring data.
	 */
	getRenderObjectData( renderObject ) {

		let data = this.renderObjects.get( renderObject );

		if ( data === undefined ) {

			const { geometry, object } = renderObject;

			data = {
				geometryId: geometry.id,
				geometryVersion: this.getGeometryData( geometry )._version,
				materialVersion: this.getMaterialData( renderObject.material )._version,
				attributesDisposeVersion: renderObject._geometries.attributes.disposeVersion,
				worldMatrix: object.matrixWorld.clone()
			};

			if ( object.center ) {

				data.center = object.center.clone();

			}

			if ( object.morphTargetInfluences ) {

				data.morphTargetInfluences = object.morphTargetInfluences.slice();

			}

			if ( object.isInstancedMesh === true ) {

				data.instanceMatrix = object.instanceMatrix;
				data.instanceMatrixVersion = object.instanceMatrix.version;
				data.instanceColor = object.instanceColor;
				data.instanceColorVersion = object.instanceColor !== null ? object.instanceColor.version : null;
				data.morphTextureVersion = object.morphTexture !== null ? object.morphTexture.version : null;

			}

			if ( object.isBatchedMesh === true ) {

				data.matricesTextureVersion = object._matricesTexture.version;
				data.colorsTextureVersion = object._colorsTexture !== null ? object._colorsTexture.version : null;
				data.indirectTextureVersion = object._indirectTexture.version;

			}

			if ( renderObject.bundle !== null ) {

				data.version = renderObject.bundle.version;

			}

			// global data

			data.outputTarget = this.getOutputTarget( renderObject.renderer );
			data.outputTargetVersion = this.getOutputTargetData( data.outputTarget, renderObject.context )._version;

			const { environment, environmentIntensity, environmentRotation } = renderObject.scene;

			data.environmentIntensity = environmentIntensity;
			data.environmentRotation = environmentRotation.clone();
			data.environmentVersion = environment !== null ? this.getTextureData( environment )._version : null;

			data.lights = this.getLightsData( renderObject.lightsNode.getBuiltinLights(), [] );

			this.renderObjects.set( renderObject, data );

		}

		return data;

	}

	/**
	 * Returns the current output target of the given renderer. That is the active
	 * render target or, if none is set, the output render target or the canvas target.
	 *
	 * @param {Renderer} renderer - The renderer.
	 * @return {RenderTarget|CanvasTarget} The output target.
	 */
	getOutputTarget( renderer ) {

		const renderTarget = renderer.getRenderTarget();

		return renderTarget !== null ? renderTarget : ( renderer.getOutputRenderTarget() || renderer.getCanvasTarget() );

	}

	/**
	 * Returns an output target data structure holding the size of the given output
	 * target for monitoring. Its version is incremented whenever a size change is observed.
	 *
	 * @param {RenderTarget|CanvasTarget} outputTarget - The output target.
	 * @param {RenderContext} renderContext - The render context.
	 * @return {Object} An object for monitoring the output target size.
	 */
	getOutputTargetData( outputTarget, renderContext ) {

		const { width, height } = renderContext;

		let data = _outputTargetCache.get( outputTarget );

		if ( data === undefined ) {

			data = { _version: 0, width, height };

			_outputTargetCache.set( outputTarget, data );

		} else if ( data.width !== width || data.height !== height ) {

			data.width = width;
			data.height = height;
			data._version ++;

		}

		return data;

	}

	/**
	 * Returns an attribute data structure holding the attributes versions for
	 * monitoring.
	 *
	 * @param {Object} attributes - The geometry attributes.
	 * @return {Object} An object for monitoring the versions of attributes.
	 */
	getAttributesData( attributes ) {

		const attributesData = {};

		for ( const name in attributes ) {

			const attribute = attributes[ name ];

			attributesData[ name ] = {
				id: attribute.isInterleavedBufferAttribute ? attribute.data.uuid : attribute.id,
				version: attribute.isInterleavedBufferAttribute ? attribute.data.version : attribute.version,
			};

		}

		return attributesData;

	}

	/**
	 * Returns `true` if the node builder's context (e.g. material) uses node properties.
	 *
	 * @param {NodeBuilder} builder - The current node builder.
	 * @return {boolean} Whether the node builder's context uses node properties or not.
	 */
	containsNode( builder ) {

		// material

		const material = builder.material;

		for ( const property in material ) {

			if ( material[ property ] && material[ property ].isNode )
				return true;

		}

		// context

		if ( builder.context.modelViewMatrix || builder.context.modelNormalViewMatrix || builder.context.getAO || builder.context.getShadow || builder.context.getGI )
			return true;

		return false;

	}

	/**
	 * Returns a geometry data structure holding the geometry property values for
	 * monitoring.
	 *
	 * @param {BufferGeometry} geometry - The geometry.
	 * @return {Object} An object for monitoring geometry properties.
	 */
	getGeometryData( geometry ) {

		let data = _geometryCache.get( geometry );

		if ( data === undefined ) {

			data = {
				_renderId: - 1,
				_version: 0,

				attributes: this.getAttributesData( geometry.attributes ),
				indexId: geometry.index ? geometry.index.id : null,
				indexVersion: geometry.index ? geometry.index.version : null,
				drawRange: { start: geometry.drawRange.start, count: geometry.drawRange.count }
			};

			// force refresh on dispose

			geometry.addEventListener( 'dispose', () => {

				data._version ++;

			} );

			_geometryCache.set( geometry, data );

		}

		return data;

	}

	/**
	 * Returns a texture data structure holding the texture state for
	 * monitoring.
	 *
	 * @param {Texture} texture - The texture.
	 * @return {Object} An object for monitoring the texture.
	 */
	getTextureData( texture ) {

		let data = _textureCache.get( texture );

		if ( data === undefined ) {

			data = { _version: 0 };

			// force refresh on dispose

			const onDispose = () => {

				data._version ++;

			};

			if ( texture.renderTarget !== null ) {

				texture.renderTarget.addEventListener( 'dispose', onDispose );

			} else {

				texture.addEventListener( 'dispose', onDispose );

			}

			_textureCache.set( texture, data );

		}

		return data;

	}

	/**
	 * Returns a data structure holding the uv transformation of the given
	 * texture for monitoring.
	 *
	 * @param {Texture} texture - The texture.
	 * @return {Object} An object for monitoring the uv transformation.
	 */
	getTextureTransformData( texture ) {

		return {
			offset: texture.offset.clone(),
			repeat: texture.repeat.clone(),
			center: texture.center.clone(),
			rotation: texture.rotation,
			matrix: texture.matrix.clone()
		};

	}

	/**
	 * Returns `true` if the uv transformation of the given texture has not changed.
	 *
	 * @param {Object} transformData - The monitored uv transformation.
	 * @param {Texture} texture - The texture.
	 * @return {boolean} Whether the uv transformation has not changed or not.
	 */
	equalsTextureTransform( transformData, texture ) {

		if ( texture.matrixAutoUpdate === true ) {

			return transformData.rotation === texture.rotation && transformData.offset.equals( texture.offset ) && transformData.repeat.equals( texture.repeat ) && transformData.center.equals( texture.center );

		}

		return transformData.matrix.equals( texture.matrix );

	}

	/**
	 * Returns a material data structure holding the material property values for
	 * monitoring.
	 *
	 * @param {Material} material - The material.
	 * @return {Object} An object for monitoring material properties.
	 */
	getMaterialData( material ) {

		let data = _materialCache.get( material );

		if ( data === undefined ) {

			data = { _renderId: - 1, _version: 0 };

			for ( const property of this.refreshUniforms ) {

				const value = material[ property ];

				if ( value === undefined ) continue;

				if ( value === null ) {

					data[ property ] = null; // track unset properties

				} else if ( typeof value === 'object' && value.clone !== undefined ) {

					if ( value.isTexture === true ) {

						data[ property ] = { id: value.id, version: 0, cacheVersion: this.getTextureData( value )._version, transform: this.getTextureTransformData( value ) };

					} else {

						data[ property ] = value.clone();

					}

				} else {

					data[ property ] = value;

				}

			}

			_materialCache.set( material, data );

		}

		return data;

	}

	/**
	 * Returns `true` if the given render object has not changed its state.
	 *
	 * @param {RenderObject} renderObject - The render object.
	 * @param {Array<Light>} lightsData - The current material lights.
	 * @param {number} renderId - The current render ID.
	 * @return {boolean} Whether the given render object is equal to its cached state or not.
	 */
	equals( renderObject, lightsData, renderId ) {

		const { object, material, geometry } = renderObject;

		const renderObjectData = this.getRenderObjectData( renderObject );

		// world matrix

		if ( renderObjectData.worldMatrix.equals( object.matrixWorld ) !== true ) {

			renderObjectData.worldMatrix.copy( object.matrixWorld );

			return false;

		}

		// material

		const materialData = this.getMaterialData( renderObject.material );

		// check the material properties just once per render for all render objects

		if ( materialData._renderId !== renderId ) {

			materialData._renderId = renderId;

			let changed = false;

			for ( const property in materialData ) {

				const value = materialData[ property ];
				const mtlValue = material[ property ];

				if ( property === '_renderId' ) continue;
				if ( property === '_version' ) continue;

				if ( value === null || mtlValue === null || mtlValue === undefined ) {

					// a property was assigned or removed since the last observation so a new snapshot is required

					if ( value !== ( mtlValue === undefined ? null : mtlValue ) ) {

						if ( mtlValue === null || mtlValue === undefined ) {

							materialData[ property ] = null;

						} else if ( mtlValue.isTexture === true ) {

							materialData[ property ] = { id: mtlValue.id, version: mtlValue.version, cacheVersion: this.getTextureData( mtlValue )._version, transform: this.getTextureTransformData( mtlValue ) };

						} else if ( typeof mtlValue === 'object' && mtlValue.clone !== undefined ) {

							materialData[ property ] = mtlValue.clone();

						} else {

							materialData[ property ] = mtlValue;

						}

						changed = true;

					}

				} else if ( value.equals !== undefined ) {

					if ( value.equals( mtlValue ) === false ) {

						value.copy( mtlValue );

						changed = true;

					}

				} else if ( mtlValue.isTexture === true ) {

					const textureData = this.getTextureData( mtlValue );

					if ( value.id !== mtlValue.id || value.version !== mtlValue.version || value.cacheVersion !== textureData._version || this.equalsTextureTransform( value.transform, mtlValue ) === false ) {

						value.id = mtlValue.id;
						value.version = mtlValue.version;
						value.cacheVersion = textureData._version;
						value.transform.offset.copy( mtlValue.offset );
						value.transform.repeat.copy( mtlValue.repeat );
						value.transform.center.copy( mtlValue.center );
						value.transform.rotation = mtlValue.rotation;
						value.transform.matrix.copy( mtlValue.matrix );

						changed = true;

					}

				} else if ( value !== mtlValue ) {

					materialData[ property ] = mtlValue;

					changed = true;

				}

			}

			if ( changed === true ) materialData._version ++;

		}

		// a version mismatch means the material has changed since this render object was last refreshed

		if ( renderObjectData.materialVersion !== materialData._version ) {

			renderObjectData.materialVersion = materialData._version;

			return false;

		}

		const outputTargetData = this.getOutputTargetData( renderObjectData.outputTarget, renderObject.context );

		// a version mismatch means the output target has been resized since this render object was last refreshed

		if ( renderObjectData.outputTargetVersion !== outputTargetData._version ) {

			renderObjectData.outputTargetVersion = outputTargetData._version;

			return false;

		}

		// geometry

		if ( renderObjectData.geometryId !== geometry.id ) {

			renderObjectData.geometryId = geometry.id;
			renderObjectData.geometryVersion = this.getGeometryData( geometry )._version;

			return false;

		}

		const geometryData = this.getGeometryData( renderObject.geometry );

		// check the geometry properties just once per render for all render objects

		if ( geometryData._renderId !== renderId ) {

			geometryData._renderId = renderId;

			let changed = false;

			// attributes

			const attributes = geometry.attributes;
			const storedAttributes = geometryData.attributes;

			let currentAttributeCount = 0;
			let storedAttributeCount = 0;

			for ( const _ in attributes ) currentAttributeCount ++; // eslint-disable-line no-unused-vars

			for ( const name in storedAttributes ) {

				storedAttributeCount ++;

				const storedAttributeData = storedAttributes[ name ];
				const attribute = attributes[ name ];

				if ( attribute === undefined ) {

					// attribute was removed
					delete storedAttributes[ name ];

					changed = true;
					continue;

				}

				const id = attribute.isInterleavedBufferAttribute ? attribute.data.uuid : attribute.id;
				const version = attribute.isInterleavedBufferAttribute ? attribute.data.version : attribute.version;

				if ( storedAttributeData.id !== id || storedAttributeData.version !== version ) {

					storedAttributeData.id = id;
					storedAttributeData.version = version;

					changed = true;

				}

			}

			if ( storedAttributeCount !== currentAttributeCount ) {

				geometryData.attributes = this.getAttributesData( attributes );

				changed = true;

			}

			// check index

			const index = geometry.index;
			const currentIndexId = index ? index.id : null;
			const currentIndexVersion = index ? index.version : null;

			if ( geometryData.indexId !== currentIndexId || geometryData.indexVersion !== currentIndexVersion ) {

				geometryData.indexId = currentIndexId;
				geometryData.indexVersion = currentIndexVersion;

				changed = true;

			}

			// check drawRange

			if ( geometryData.drawRange.start !== geometry.drawRange.start || geometryData.drawRange.count !== geometry.drawRange.count ) {

				geometryData.drawRange.start = geometry.drawRange.start;
				geometryData.drawRange.count = geometry.drawRange.count;

				changed = true;

			}

			if ( changed === true ) geometryData._version ++;

		}

		// a version mismatch means the geometry has changed since this render object was last refreshed

		if ( renderObjectData.geometryVersion !== geometryData._version ) {

			renderObjectData.geometryVersion = geometryData._version;

			return false;

		}

		// morph targets

		if ( renderObjectData.morphTargetInfluences ) {

			let morphChanged = false;

			for ( let i = 0; i < renderObjectData.morphTargetInfluences.length; i ++ ) {

				if ( renderObjectData.morphTargetInfluences[ i ] !== object.morphTargetInfluences[ i ] ) {

					renderObjectData.morphTargetInfluences[ i ] = object.morphTargetInfluences[ i ];
					morphChanged = true;

				}

			}

			if ( morphChanged ) return false;

		}

		// instancing

		if ( object.isInstancedMesh === true ) {

			const instanceColorVersion = object.instanceColor !== null ? object.instanceColor.version : null;
			const morphTextureVersion = object.morphTexture !== null ? object.morphTexture.version : null;

			if ( renderObjectData.instanceMatrix !== object.instanceMatrix ||
				renderObjectData.instanceMatrixVersion !== object.instanceMatrix.version ||
				renderObjectData.instanceColor !== object.instanceColor ||
				renderObjectData.instanceColorVersion !== instanceColorVersion ||
				renderObjectData.morphTextureVersion !== morphTextureVersion ) {

				renderObjectData.instanceMatrix = object.instanceMatrix;
				renderObjectData.instanceMatrixVersion = object.instanceMatrix.version;
				renderObjectData.instanceColor = object.instanceColor;
				renderObjectData.instanceColorVersion = instanceColorVersion;
				renderObjectData.morphTextureVersion = morphTextureVersion;

				return false;

			}

		}

		// batching

		if ( object.isBatchedMesh === true ) {

			const colorsTextureVersion = object._colorsTexture !== null ? object._colorsTexture.version : null;

			if ( renderObjectData.matricesTextureVersion !== object._matricesTexture.version ||
				renderObjectData.colorsTextureVersion !== colorsTextureVersion ||
				renderObjectData.indirectTextureVersion !== object._indirectTexture.version ) {

				renderObjectData.matricesTextureVersion = object._matricesTexture.version;
				renderObjectData.colorsTextureVersion = colorsTextureVersion;
				renderObjectData.indirectTextureVersion = object._indirectTexture.version;

				return false;

			}

		}

		// lights

		if ( renderObjectData.lights ) {

			for ( let i = 0; i < lightsData.length; i ++ ) {

				const lightData = renderObjectData.lights[ i ];
				const currentLightData = lightsData[ i ];

				if ( lightData.map !== currentLightData.map || lightData.cacheVersion !== currentLightData.cacheVersion ||
					lightData.shadowMapWidth !== currentLightData.shadowMapWidth || lightData.shadowMapHeight !== currentLightData.shadowMapHeight ) {

					lightData.map = currentLightData.map;
					lightData.cacheVersion = currentLightData.cacheVersion;
					lightData.shadowMapWidth = currentLightData.shadowMapWidth;
					lightData.shadowMapHeight = currentLightData.shadowMapHeight;

					return false;

				}

			}

		}

		// scene

		const scene = renderObject.scene;

		if ( scene.environment !== null && material.envMap === null ) {

			const environmentVersion = this.getTextureData( scene.environment )._version;

			if ( renderObjectData.environmentIntensity !== scene.environmentIntensity ||
					renderObjectData.environmentRotation.equals( scene.environmentRotation ) === false ||
					renderObjectData.environmentVersion !== environmentVersion ) {

				renderObjectData.environmentIntensity = scene.environmentIntensity;
				renderObjectData.environmentRotation.copy( scene.environmentRotation );
				renderObjectData.environmentVersion = environmentVersion;

				return false;

			}

		}

		// center

		if ( renderObjectData.center ) {

			if ( renderObjectData.center.equals( object.center ) === false ) {

				renderObjectData.center.copy( object.center );

				return false;

			}

		}

		// bundle

		if ( renderObject.bundle !== null ) {

			renderObjectData.version = renderObject.bundle.version;

		}

		return true;

	}

	/**
	 * Returns the lights data for the given material lights.
	 *
	 * @param {Array<Light>} materialLights - The material lights.
	 * @return {Array<Object>} The lights data for the given material lights.
	 */
	getLightsData( materialLights, lights ) {

		lights.length = 0;

		for ( const light of materialLights ) {

			let data = null;

			if ( light.isSpotLight === true && light.map !== null ) {

				// only add lights that have a map

				data = { map: light.map.version, cacheVersion: this.getTextureData( light.map )._version };

			}

			if ( light.castShadow === true && light.shadow !== undefined ) {

				// resizing a shadow map recreates its textures so the bindings
				// of all related render objects must be updated

				if ( data === null ) data = {};

				data.shadowMapWidth = light.shadow.mapSize.width;
				data.shadowMapHeight = light.shadow.mapSize.height;

			}

			if ( data !== null ) lights.push( data );

		}

		return lights;

	}

	/**
	 * Returns the lights for the given lights node and render ID.
	 *
	 * @param {LightsNode} lightsNode - The lights node.
	 * @param {number} renderId - The render ID.
	 * @return {Array<Object>} The lights for the given lights node and render ID.
	 */
	getLights( lightsNode, renderId ) {

		let cached = _lightsCache.get( lightsNode );

		if ( cached === undefined ) {

			cached = { renderId: - 1, lightsData: [] };
			_lightsCache.set( lightsNode, cached );

		}

		if ( cached.renderId === renderId ) {

			return cached.lightsData;

		}

		cached.renderId = renderId;
		this.getLightsData( lightsNode.getBuiltinLights(), cached.lightsData );

		return cached.lightsData;

	}

	/**
	 * Returns `true` if a vertex buffer or the index of the given render object
	 * has been disposed since the last check.
	 *
	 * @param {RenderObject} renderObject - The render object.
	 * @param {Object} renderObjectData - The cached render object data.
	 * @return {boolean} Whether attributes of the render object have been disposed or not.
	 */
	hasDisposedAttributes( renderObject, renderObjectData ) {

		const attributes = renderObject._geometries.attributes;

		for ( const vertexBuffer of renderObject.getVertexBuffers() ) {

			if ( attributes.has( vertexBuffer ) === false ) return true;

		}

		const index = renderObject.getIndex();

		if ( index !== null && attributes.has( index ) === false ) return true;

		renderObjectData.attributesDisposeVersion = attributes.disposeVersion;

		return false;

	}

	/**
	 * Returns the fast-path data of the given material (IWSDK perf).
	 *
	 * @private
	 * @param {Material} material - The material.
	 * @return {Object} The material data.
	 */
	_getFastMaterialData( material ) {

		let data = _fastMaterialCache.get( material );

		if ( data === undefined ) {

			data = { renderId: - 1, version: 0, keys: [], values: [], check: null, objects: [], snapshots: [], textures: [], textureData: [] };

			this._snapshotFastMaterialData( material, data );

			_fastMaterialCache.set( material, data );

		}

		return data;

	}

	/**
	 * Takes the snapshot of a material's refresh properties (IWSDK perf): the defined properties with their values
	 * (primitives, `null` or object identities), the values of the Color/Vector/Euler objects and the state of the
	 * textures behind them.
	 *
	 * @private
	 * @param {Material} material - The material.
	 * @param {Object} data - The material data.
	 */
	_snapshotFastMaterialData( material, data ) {

		const { keys, values, objects, snapshots, textures, textureData } = data;

		keys.length = 0;
		values.length = 0;
		objects.length = 0;
		snapshots.length = 0;
		textures.length = 0;
		textureData.length = 0;

		const refreshUniforms = this.refreshUniforms;

		for ( let i = 0; i < refreshUniforms.length; i ++ ) {

			const property = refreshUniforms[ i ];
			const value = material[ property ];

			if ( value === undefined ) continue;

			keys.push( property );
			values.push( value );

			if ( value !== null && typeof value === 'object' ) {

				if ( value.isTexture === true ) {

					const cache = this.getTextureData( value );

					textures.push( value );
					textureData.push( { version: value.version, cache, cacheVersion: cache._version, transform: this.getTextureTransformData( value ) } );

				} else if ( value.clone !== undefined && value.equals !== undefined ) {

					objects.push( value );
					snapshots.push( value.clone() );

				}

			}

		}

		data.check = _fastMaterialChecks.get( keys.join( ',' ) ) || null;

	}

	/**
	 * Returns `true` if a refresh property of the material changed since the snapshot (IWSDK perf).
	 *
	 * @private
	 * @param {Material} material - The material.
	 * @param {Object} data - The material data.
	 * @return {boolean} Whether the material changed.
	 */
	_fastMaterialChanged( material, data ) {

		const values = data.values;

		if ( data.check !== null ) {

			if ( data.check( material, values ) === true ) return true;

		} else {

			const keys = data.keys;

			for ( let i = 0, l = keys.length; i < l; i ++ ) {

				if ( material[ keys[ i ] ] !== values[ i ] ) return true;

			}

		}

		const objects = data.objects;
		const snapshots = data.snapshots;

		for ( let i = 0, l = objects.length; i < l; i ++ ) {

			if ( snapshots[ i ].equals( objects[ i ] ) === false ) return true;

		}

		const textures = data.textures;
		const textureData = data.textureData;

		for ( let i = 0, l = textures.length; i < l; i ++ ) {

			const texture = textures[ i ];
			const state = textureData[ i ];

			if ( state.version !== texture.version || state.cacheVersion !== state.cache._version || this.equalsTextureTransform( state.transform, texture ) === false ) return true;

		}

		return false;

	}

	/**
	 * Returns the fast-path data of the given geometry (IWSDK perf).
	 *
	 * @private
	 * @param {BufferGeometry} geometry - The geometry.
	 * @return {Object} The geometry data.
	 */
	_getFastGeometryData( geometry ) {

		let data = _fastGeometryCache.get( geometry );

		if ( data === undefined ) {

			data = { renderId: - 1, version: 0, names: [], attributes: [], buffers: [], versions: [], index: null, indexVersion: - 1, drawStart: 0, drawCount: 0 };

			this._snapshotFastGeometryData( geometry, data );

			// force refresh on dispose

			geometry.addEventListener( 'dispose', () => {

				data.version ++;

			} );

			_fastGeometryCache.set( geometry, data );

		}

		return data;

	}

	/**
	 * Takes the snapshot of a geometry's attributes, index and draw range (IWSDK perf).
	 *
	 * @private
	 * @param {BufferGeometry} geometry - The geometry.
	 * @param {Object} data - The geometry data.
	 */
	_snapshotFastGeometryData( geometry, data ) {

		const { names, attributes, buffers, versions } = data;

		names.length = 0;
		attributes.length = 0;
		buffers.length = 0;
		versions.length = 0;

		const geometryAttributes = geometry.attributes;

		for ( const name in geometryAttributes ) {

			const attribute = geometryAttributes[ name ];
			const buffer = attribute.isInterleavedBufferAttribute ? attribute.data : attribute;

			names.push( name );
			attributes.push( attribute );
			buffers.push( buffer );
			versions.push( buffer.version );

		}

		const index = geometry.index;

		data.index = index;
		data.indexVersion = index ? index.version : - 1;
		data.drawStart = geometry.drawRange.start;
		data.drawCount = geometry.drawRange.count;

	}

	/**
	 * Returns `true` if the geometry's attributes, index or draw range changed since the snapshot (IWSDK perf).
	 *
	 * @private
	 * @param {BufferGeometry} geometry - The geometry.
	 * @param {Object} data - The geometry data.
	 * @return {boolean} Whether the geometry changed.
	 */
	_fastGeometryChanged( geometry, data, fast = false ) {

		const geometryAttributes = geometry.attributes;
		const names = data.names;

		const attributes = data.attributes;
		const buffers = data.buffers;
		const versions = data.versions;

		if ( fast === true ) {

			// IWSDK perf (glLookup): one pass in insertion order (the snapshot's order); the same attributes in
			// another order count as a change

			const l = names.length;

			let i = 0;

			for ( const name in geometryAttributes ) {

				if ( i === l || names[ i ] !== name ) return true;

				const attribute = geometryAttributes[ name ];

				if ( attribute !== attributes[ i ] ) return true;

				const buffer = attribute.isInterleavedBufferAttribute ? attribute.data : attribute;

				if ( buffer !== buffers[ i ] || buffer.version !== versions[ i ] ) return true;

				i ++;

			}

			if ( i !== l ) return true;

			const index = geometry.index;

			if ( index !== data.index || ( index && index.version !== data.indexVersion ) ) return true;

			const drawRange = geometry.drawRange;

			return drawRange.start !== data.drawStart || drawRange.count !== data.drawCount;

		}

		let count = 0;

		for ( const _ in geometryAttributes ) count ++; // eslint-disable-line no-unused-vars

		if ( count !== names.length ) return true;

		for ( let i = 0, l = names.length; i < l; i ++ ) {

			const attribute = geometryAttributes[ names[ i ] ];

			if ( attribute !== attributes[ i ] ) return true;

			const buffer = attribute.isInterleavedBufferAttribute ? attribute.data : attribute;

			if ( buffer !== buffers[ i ] || buffer.version !== versions[ i ] ) return true;

		}

		const index = geometry.index;

		if ( index !== data.index || ( index && index.version !== data.indexVersion ) ) return true;

		const drawRange = geometry.drawRange;

		return drawRange.start !== data.drawStart || drawRange.count !== data.drawCount;

	}

	/**
	 * Creates the fast-path monitoring data of a render object (IWSDK perf): the same state as
	 * `getRenderObjectData()`, kept on the render object.
	 *
	 * @private
	 * @param {RenderObject} renderObject - The render object.
	 * @return {Object} The monitoring data.
	 */
	_createFastRenderObjectData( renderObject ) {

		const { geometry, material, object } = renderObject;

		const materialData = this._getFastMaterialData( material );
		const geometryData = this._getFastGeometryData( geometry );

		const data = {
			observer: this,
			materialData,
			materialVersion: materialData.version,
			geometry,
			geometryData,
			geometryVersion: geometryData.version,
			attributesDisposeVersion: renderObject._geometries.attributes.disposeVersion,
			worldMatrix: object.matrixWorld.clone(),
			center: object.center ? object.center.clone() : null,
			morphTargetInfluences: object.morphTargetInfluences ? object.morphTargetInfluences.slice() : null,
			instanceMatrix: null,
			instanceMatrixVersion: null,
			instanceColor: null,
			instanceColorVersion: null,
			morphTextureVersion: null,
			matricesTextureVersion: null,
			colorsTextureVersion: null,
			indirectTextureVersion: null,
			version: renderObject.bundle !== null ? renderObject.bundle.version : undefined,
			outputTarget: null,
			outputTargetVersion: 0,
			environmentIntensity: 0,
			environmentRotation: null,
			environmentVersion: null,
			lights: null,
			overrideValues: undefined // perf3-gl fix: see _overrideValuesChanged()
		};

		if ( renderObject._sourceMaterial !== null ) this._overrideValuesChanged( material, data );

		if ( object.isInstancedMesh === true ) {

			data.instanceMatrix = object.instanceMatrix;
			data.instanceMatrixVersion = object.instanceMatrix.version;
			data.instanceColor = object.instanceColor;
			data.instanceColorVersion = object.instanceColor !== null ? object.instanceColor.version : null;
			data.morphTextureVersion = object.morphTexture !== null ? object.morphTexture.version : null;

		}

		if ( object.isBatchedMesh === true ) {

			data.matricesTextureVersion = object._matricesTexture.version;
			data.colorsTextureVersion = object._colorsTexture !== null ? object._colorsTexture.version : null;
			data.indirectTextureVersion = object._indirectTexture.version;

		}

		// global data

		data.outputTarget = this.getOutputTarget( renderObject.renderer );
		data.outputTargetVersion = this.getOutputTargetData( data.outputTarget, renderObject.context )._version;

		const { environment, environmentIntensity, environmentRotation } = renderObject.scene;

		data.environmentIntensity = environmentIntensity;
		data.environmentRotation = environmentRotation.clone();
		data.environmentVersion = environment !== null ? this.getTextureData( environment )._version : null;

		data.lights = this.getLightsData( renderObject.lightsNode.getBuiltinLights(), [] );

		return data;

	}

	/**
	 * Fast-path `getLights()` (IWSDK perf): memoizes the last lights node and render.
	 *
	 * @private
	 * @param {LightsNode} lightsNode - The lights node.
	 * @param {number} renderId - The render ID.
	 * @return {Array<Object>} The lights data.
	 */
	_getFastLights( lightsNode, renderId ) {

		if ( _fastLights.lightsNode === lightsNode && _fastLights.renderId === renderId ) return _fastLights.lightsData;

		const lightsData = this.getLights( lightsNode, renderId );

		_fastLights.lightsNode = lightsNode;
		_fastLights.renderId = renderId;
		_fastLights.lightsData = lightsData;

		return lightsData;

	}

	/**
	 * Fast-path `equals()` (IWSDK perf): the same checks in the same order on the render object's own data.
	 *
	 * @private
	 * @param {RenderObject} renderObject - The render object.
	 * @param {Object} renderObjectData - The fast-path monitoring data.
	 * @param {Array<Object>} lightsData - The current material lights.
	 * @param {number} renderId - The current render ID.
	 * @return {boolean} Whether the given render object is equal to its cached state or not.
	 */
	/**
	 * Whether the values an override material takes from the source material of this render object
	 * (`Renderer.renderObject()`) differ from the ones of its last check (perf3-gl fix); keeps the new ones.
	 *
	 * @private
	 * @param {Material} material - The override material.
	 * @param {Object} renderObjectData - The fast-path monitoring data of the render object.
	 * @return {boolean} Whether they changed.
	 */
	_overrideValuesChanged( material, renderObjectData ) {

		let v = renderObjectData.overrideValues;

		if ( v === undefined ) {

			v = renderObjectData.overrideValues = [];

		} else if ( v[ 0 ] === material.alphaTest && v[ 1 ] === material.alphaMap && v[ 2 ] === material.side && v[ 3 ] === material.transparent &&
			v[ 4 ] === material.positionNode && v[ 5 ] === material.colorNode && v[ 6 ] === material.depthNode && v[ 7 ] === material.displacementMap &&
			v[ 8 ] === material.displacementScale && v[ 9 ] === material.displacementBias &&
			( ! material.alphaMap || ( v[ 10 ] === material.alphaMap.version && this.equalsTextureTransform( v[ 11 ], material.alphaMap ) ) ) &&
			( ! material.displacementMap || ( v[ 12 ] === material.displacementMap.version && this.equalsTextureTransform( v[ 13 ], material.displacementMap ) ) ) ) {

			// perf3-gl fix (mapswap): also the version and uv transform of the source's alphaMap / displacementMap (the
			// override material is shared by all casters, so its own texture checks see only one caster's textures)

			return false;

		}

		v[ 0 ] = material.alphaTest;
		v[ 1 ] = material.alphaMap;
		v[ 2 ] = material.side;
		v[ 3 ] = material.transparent;
		v[ 4 ] = material.positionNode;
		v[ 5 ] = material.colorNode;
		v[ 6 ] = material.depthNode;
		v[ 7 ] = material.displacementMap;
		v[ 8 ] = material.displacementScale;
		v[ 9 ] = material.displacementBias;
		v[ 10 ] = material.alphaMap ? material.alphaMap.version : - 1;
		v[ 11 ] = material.alphaMap ? this.getTextureTransformData( material.alphaMap ) : null;
		v[ 12 ] = material.displacementMap ? material.displacementMap.version : - 1;
		v[ 13 ] = material.displacementMap ? this.getTextureTransformData( material.displacementMap ) : null;

		return true;

	}

	_fastEquals( renderObject, renderObjectData, lightsData, renderId ) {

		const { object, material, geometry } = renderObject;

		// world matrix: with the transform refresh, go on with the other checks (a transform refresh needs every
		// other check to be unchanged)

		let transformChanged = false;

		if ( renderObjectData.worldMatrix.equals( object.matrixWorld ) !== true ) {

			renderObjectData.worldMatrix.copy( object.matrixWorld );

			if ( renderObject.renderer.iwsdkPerf.transform === false ) return false;

			transformChanged = true;

		}

		// material, checked once per render for all render objects

		const materialData = renderObjectData.materialData;

		if ( materialData.renderId !== renderId ) {

			materialData.renderId = renderId;

			if ( this._fastMaterialChanged( material, materialData ) === true ) {

				this._snapshotFastMaterialData( material, materialData );

				materialData.version ++;

			}

		}

		if ( renderObjectData.materialVersion !== materialData.version ) {

			renderObjectData.materialVersion = materialData.version;

			return false;

		}

		// perf3-gl fix: the per-object values of an override material (see Renderer.renderObject())

		if ( renderObject._sourceMaterial !== null && this._overrideValuesChanged( material, renderObjectData ) === true ) return false;

		const outputTargetData = this.getOutputTargetData( renderObjectData.outputTarget, renderObject.context );

		if ( renderObjectData.outputTargetVersion !== outputTargetData._version ) {

			renderObjectData.outputTargetVersion = outputTargetData._version;

			return false;

		}

		// geometry, checked once per render for all render objects

		if ( renderObjectData.geometry !== geometry ) {

			renderObjectData.geometry = geometry;
			renderObjectData.geometryData = this._getFastGeometryData( geometry );
			renderObjectData.geometryVersion = renderObjectData.geometryData.version;

			return false;

		}

		const geometryData = renderObjectData.geometryData;

		if ( geometryData.renderId !== renderId ) {

			geometryData.renderId = renderId;

			if ( this._fastGeometryChanged( geometry, geometryData, renderObject.renderer.iwsdkPerf.glLookup !== false ) === true ) {

				this._snapshotFastGeometryData( geometry, geometryData );

				geometryData.version ++;

			}

		}

		if ( renderObjectData.geometryVersion !== geometryData.version ) {

			renderObjectData.geometryVersion = geometryData.version;

			return false;

		}

		// morph targets

		const morphTargetInfluences = renderObjectData.morphTargetInfluences;

		if ( morphTargetInfluences !== null ) {

			let morphChanged = false;

			for ( let i = 0; i < morphTargetInfluences.length; i ++ ) {

				if ( morphTargetInfluences[ i ] !== object.morphTargetInfluences[ i ] ) {

					morphTargetInfluences[ i ] = object.morphTargetInfluences[ i ];
					morphChanged = true;

				}

			}

			if ( morphChanged ) return false;

		}

		// instancing

		if ( object.isInstancedMesh === true ) {

			const instanceColorVersion = object.instanceColor !== null ? object.instanceColor.version : null;
			const morphTextureVersion = object.morphTexture !== null ? object.morphTexture.version : null;

			if ( renderObjectData.instanceMatrix !== object.instanceMatrix ||
				renderObjectData.instanceMatrixVersion !== object.instanceMatrix.version ||
				renderObjectData.instanceColor !== object.instanceColor ||
				renderObjectData.instanceColorVersion !== instanceColorVersion ||
				renderObjectData.morphTextureVersion !== morphTextureVersion ) {

				renderObjectData.instanceMatrix = object.instanceMatrix;
				renderObjectData.instanceMatrixVersion = object.instanceMatrix.version;
				renderObjectData.instanceColor = object.instanceColor;
				renderObjectData.instanceColorVersion = instanceColorVersion;
				renderObjectData.morphTextureVersion = morphTextureVersion;

				return false;

			}

		}

		// batching

		if ( object.isBatchedMesh === true ) {

			const colorsTextureVersion = object._colorsTexture !== null ? object._colorsTexture.version : null;

			if ( renderObjectData.matricesTextureVersion !== object._matricesTexture.version ||
				renderObjectData.colorsTextureVersion !== colorsTextureVersion ||
				renderObjectData.indirectTextureVersion !== object._indirectTexture.version ) {

				renderObjectData.matricesTextureVersion = object._matricesTexture.version;
				renderObjectData.colorsTextureVersion = colorsTextureVersion;
				renderObjectData.indirectTextureVersion = object._indirectTexture.version;

				return false;

			}

		}

		// lights

		const lights = renderObjectData.lights;

		if ( lights.length !== lightsData.length ) {

			// a light was added or removed: the render object is normally rebuilt (lights cache key), stay safe

			this.getLightsData( renderObject.lightsNode.getBuiltinLights(), lights );

			return false;

		}

		for ( let i = 0; i < lightsData.length; i ++ ) {

			const lightData = lights[ i ];
			const currentLightData = lightsData[ i ];

			if ( lightData.map !== currentLightData.map || lightData.cacheVersion !== currentLightData.cacheVersion ||
				lightData.shadowMapWidth !== currentLightData.shadowMapWidth || lightData.shadowMapHeight !== currentLightData.shadowMapHeight ) {

				lightData.map = currentLightData.map;
				lightData.cacheVersion = currentLightData.cacheVersion;
				lightData.shadowMapWidth = currentLightData.shadowMapWidth;
				lightData.shadowMapHeight = currentLightData.shadowMapHeight;

				return false;

			}

		}

		// scene

		const scene = renderObject.scene;

		if ( scene.environment !== null && material.envMap === null ) {

			const environmentVersion = this.getTextureData( scene.environment )._version;

			if ( renderObjectData.environmentIntensity !== scene.environmentIntensity ||
					renderObjectData.environmentRotation.equals( scene.environmentRotation ) === false ||
					renderObjectData.environmentVersion !== environmentVersion ) {

				renderObjectData.environmentIntensity = scene.environmentIntensity;
				renderObjectData.environmentRotation.copy( scene.environmentRotation );
				renderObjectData.environmentVersion = environmentVersion;

				return false;

			}

		}

		// center

		if ( renderObjectData.center !== null ) {

			if ( renderObjectData.center.equals( object.center ) === false ) {

				renderObjectData.center.copy( object.center );

				return false;

			}

		}

		// bundle

		if ( renderObject.bundle !== null ) {

			renderObjectData.version = renderObject.bundle.version;

		}

		return transformChanged === true ? _TRANSFORM_REFRESH : true;

	}

	/**
	 * Fast-path `needsRefresh()` (IWSDK perf): node materials with a refresh plan take the observer's checks and a
	 * partial refresh where three refreshes them fully (see `Bindings.getRefreshPlan()`).
	 *
	 * @private
	 * @param {RenderObject} renderObject - The render object.
	 * @param {NodeFrame} nodeFrame - The current node frame.
	 * @return {number} The refresh type, see {@link RenderObjectRefreshType}.
	 */
	_fastNeedsRefresh( renderObject, nodeFrame ) {

		if ( this.hasNode !== true || this.hasAnimation === true || this.hasDynamicInstancing( renderObject.object ) ) return this._fastNeedsRefreshChecks( renderObject, nodeFrame, false );

		const renderer = nodeFrame.renderer;

		if ( renderer.iwsdkPerf.nodeMaterials === false || renderer._bindings.getRefreshPlan( renderObject ) === false ) return RenderObjectRefreshType.FULL;

		const refreshType = this._fastNeedsRefreshChecks( renderObject, nodeFrame, true );

		// nothing tracked changed: partial refresh (with the shared refresh of the observer's first render object)

		if ( refreshType === RenderObjectRefreshType.SHARED ) return _SHARED_PARTIAL_REFRESH;
		if ( refreshType === RenderObjectRefreshType.NONE ) return _PARTIAL_REFRESH;

		return refreshType;

	}

	/**
	 * Fast-path `needsRefresh()` (IWSDK perf).
	 *
	 * @private
	 * @param {RenderObject} renderObject - The render object.
	 * @param {NodeFrame} nodeFrame - The current node frame.
	 * @return {number} The refresh type, see {@link RenderObjectRefreshType}.
	 */
	_fastNeedsRefreshChecks( renderObject, nodeFrame, nodePlan ) {

		const renderObjectData = renderObject._observerData;

		if ( ( this.hasNode && nodePlan !== true ) || this.hasAnimation || this.hasDynamicInstancing( renderObject.object ) ) return RenderObjectRefreshType.FULL;

		if ( renderObjectData === null || renderObjectData.observer !== this ) {

			renderObject._observerData = this._createFastRenderObjectData( renderObject );

			return RenderObjectRefreshType.FULL;

		}

		if ( this.needsVelocity( nodeFrame.renderer ) ) return RenderObjectRefreshType.FULL;

		const { renderId } = nodeFrame;

		let refreshType = RenderObjectRefreshType.NONE;

		// shared UBOs are potentially never updated when objects don't change: update them at least once per render

		if ( this._fastRenderId !== renderId ) {

			this._fastRenderId = renderId;

			refreshType = RenderObjectRefreshType.SHARED;

		}

		// bindings might refer to per-target resources so a target switch needs a full refresh

		const outputTarget = this.getOutputTarget( nodeFrame.renderer );

		if ( renderObjectData.outputTarget !== outputTarget ) {

			renderObjectData.outputTarget = outputTarget;

			refreshType = RenderObjectRefreshType.FULL;

		}

		// re-upload disposed attributes. checked before the static early out since other geometries can destroy shared buffers

		if ( renderObjectData.attributesDisposeVersion !== renderObject._geometries.attributes.disposeVersion ) {

			if ( this.hasDisposedAttributes( renderObject, renderObjectData ) ) refreshType = RenderObjectRefreshType.FULL;

		}

		const isStatic = renderObject.object.static === true;
		const isBundle = renderObject.bundle !== null && renderObject.bundle.static === true && renderObjectData.version === renderObject.bundle.version;

		if ( isStatic || isBundle )
			return refreshType;

		const lightsData = this._getFastLights( renderObject.lightsNode, renderId );

		const equals = this._fastEquals( renderObject, renderObjectData, lightsData, renderId );

		if ( equals === false ) {

			refreshType = RenderObjectRefreshType.FULL;

		} else if ( equals === _TRANSFORM_REFRESH ) {

			// the first render object of the observer in a render also updates the shared groups

			if ( refreshType === RenderObjectRefreshType.NONE ) refreshType = _TRANSFORM_REFRESH;
			else if ( refreshType === RenderObjectRefreshType.SHARED ) refreshType = _SHARED_TRANSFORM_REFRESH;
			else refreshType = RenderObjectRefreshType.FULL;

		}

		return refreshType;

	}

	/**
	 * Verification mode (IWSDK perf, `renderer.iwsdkPerf.observer = 'verify'`): runs the fast path and three's
	 * original change detection side by side, returns the stronger refresh and records every render object the fast
	 * path would have refreshed less than the original in `renderer.iwsdkPerf.verifyStats`.
	 *
	 * @private
	 * @param {RenderObject} renderObject - The render object.
	 * @param {NodeFrame} nodeFrame - The current node frame.
	 * @return {number} The refresh type, see {@link RenderObjectRefreshType}.
	 */
	_verifyNeedsRefresh( renderObject, nodeFrame ) {

		const fast = this._fastNeedsRefresh( renderObject, nodeFrame );
		const original = this._originalNeedsRefresh( renderObject, nodeFrame );

		const perf = nodeFrame.renderer.iwsdkPerf;
		const stats = perf.verifyStats || ( perf.verifyStats = { checks: 0, missed: 0, extra: 0, misses: [] } );

		stats.checks ++;

		if ( fast >= _TRANSFORM_REFRESH ) {

			// the renderer checks the refresh against the full update (verifyStats.planMissed)

			stats.planRefreshes = ( stats.planRefreshes || 0 ) + 1;

			return fast;

		}

		if ( fast < original && original === RenderObjectRefreshType.FULL && renderObject._refreshPlan !== undefined ) {

			// the renderer runs the full refresh and records a miss only if it changes a uniform or a texture binding
			// of the render object: three's equals() also returns full refreshes that change nothing (it returns at
			// the first difference, e.g. the world matrix, and reports a second change one render later; it snapshots
			// textures at version 0, so it refreshes textured materials a second time), the fast path compares
			// everything once the world matrix changed and snapshots the actual texture versions

			renderObject._verifyPending = { renderId: nodeFrame.renderId, fast, original };

			return original;

		}

		if ( fast < original ) {

			stats.missed ++;

			if ( stats.misses.length < 50 ) {

				stats.misses.push( {
					renderId: nodeFrame.renderId,
					object: renderObject.object.name || renderObject.object.type,
					material: renderObject.material.name || renderObject.material.type,
					fast,
					original
				} );

			}

		} else if ( fast > original ) {

			stats.extra ++;

		}

		return fast > original ? fast : original;

	}

	/**
	 * Checks if the given render object requires a refresh.
	 *
	 * @param {RenderObject} renderObject - The render object.
	 * @param {NodeFrame} nodeFrame - The current node frame.
	 * @return {number} The refresh type, see {@link RenderObjectRefreshType}.
	 */
	needsRefresh( renderObject, nodeFrame ) {

		const perf = nodeFrame.renderer.iwsdkPerf;

		if ( perf !== undefined && perf.observer !== false ) {

			return perf.observer === 'verify' ? this._verifyNeedsRefresh( renderObject, nodeFrame ) : this._fastNeedsRefresh( renderObject, nodeFrame );

		}

		return this._originalNeedsRefresh( renderObject, nodeFrame );

	}

	/**
	 * Three's original `needsRefresh()`.
	 *
	 * @private
	 * @param {RenderObject} renderObject - The render object.
	 * @param {NodeFrame} nodeFrame - The current node frame.
	 * @return {number} The refresh type, see {@link RenderObjectRefreshType}.
	 */
	_originalNeedsRefresh( renderObject, nodeFrame ) {

		if ( this.hasNode || this.hasAnimation || this.hasDynamicInstancing( renderObject.object ) || this.firstInitialization( renderObject ) || this.needsVelocity( nodeFrame.renderer ) )
			return RenderObjectRefreshType.FULL;

		const { renderId } = nodeFrame;

		let refreshType = RenderObjectRefreshType.NONE;

		// shared UBOs are potentially never updated when objects don't change. Below block
		// make sure these UBOs are updated at least once.

		if ( this.renderId !== renderId ) {

			this.renderId = renderId;

			// no early out here. instead, use the equals() code path below so the internal cache state gets synched

			refreshType = RenderObjectRefreshType.SHARED;

		}

		// bindings might refer to per-target resources so a target switch needs a full refresh

		const renderObjectData = this.getRenderObjectData( renderObject );
		const outputTarget = this.getOutputTarget( nodeFrame.renderer );

		if ( renderObjectData.outputTarget !== outputTarget ) {

			renderObjectData.outputTarget = outputTarget;

			refreshType = RenderObjectRefreshType.FULL;

		}

		const attributes = renderObject._geometries.attributes;

		// re-upload disposed attributes. checked before the static early out since other geometries can destroy shared buffers

		if ( renderObjectData.attributesDisposeVersion !== attributes.disposeVersion ) {

			if ( this.hasDisposedAttributes( renderObject, renderObjectData ) ) refreshType = RenderObjectRefreshType.FULL;

		}

		const isStatic = renderObject.object.static === true;
		const isBundle = renderObject.bundle !== null && renderObject.bundle.static === true && renderObjectData.version === renderObject.bundle.version;

		if ( isStatic || isBundle )
			return refreshType;

		const lightsData = this.getLights( renderObject.lightsNode, renderId );

		if ( this.equals( renderObject, lightsData, renderId ) === false ) {

			refreshType = RenderObjectRefreshType.FULL;

		}

		return refreshType;

	}

}

export default NodeMaterialObserver;
