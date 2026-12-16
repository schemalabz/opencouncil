"use client"
import { useRef, useEffect, useCallback, useMemo, memo, useState } from 'react'
import mapboxgl from 'mapbox-gl'
import MapboxDraw from '@mapbox/mapbox-gl-draw'
import '@mapbox/mapbox-gl-draw/dist/mapbox-gl-draw.css'
import 'mapbox-gl/dist/mapbox-gl.css'
import { useTranslations } from 'next-intl'
import { cn } from '@/lib/utils'
import { calculateGeometryBounds } from '@/lib/geo'
import { createRoot } from 'react-dom/client'
import { publicEnv } from '@/lib/publicEnv'
import { isWebGLSupported } from '@/lib/webgl'
import MapFallback from './MapFallback'
import MapErrorBoundary from './MapErrorBoundary'
import type { AuthorityType } from '@prisma/client'
import { authorityKey } from '@/lib/utils/authority'

mapboxgl.accessToken = publicEnv.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN;

export interface MapFeature {
    id: string
    geometry: any // GeoJSON geometry
    /** `labelAnchor` is the one key the base map interprets: only 'left' has a
     * matching offset/justify treatment in the label layer, so only 'left' is
     * accepted. Everything else rides through to the GeoJSON source untouched. */
    properties?: Record<string, any> & { labelAnchor?: 'left' }
    style?: {
        fillColor?: string
        fillOpacity?: number
        strokeColor?: string
        strokeWidth?: number
        strokeOpacity?: number
        /** A second, wider line under the border (a halo), for the one feature that must stand out. Polygons and lines only. */
        casingColor?: string
        casingWidth?: number
        /** The ring around a point, in px (default 2). */
        ringWidth?: number
        label?: string
    }
}

/** Default OpenCouncil base style. */
export const DEFAULT_MAP_STYLE = 'mapbox://styles/christosporios/cm4icyrf700f201qw75bv27fa';
/** Mapbox satellite imagery with roads/labels — used by the landing's basemap toggle. */
export const SATELLITE_MAP_STYLE = 'mapbox://styles/mapbox/satellite-streets-v12';

interface MapProps {
    className?: string
    /** The kind of authority the map shows, for its accessible name. Mandatory, so the compiler finds a map that does not say. */
    authorityType: AuthorityType
    center?: [number, number] // Longitude, latitude coordinates
    zoom?: number
    animateRotation?: boolean
    pitch?: number
    /** Base style URL; defaults to DEFAULT_MAP_STYLE. Change it (with a remount) to switch basemaps. */
    mapStyle?: string
    features?: MapFeature[]
    onFeatureClick?: (feature: GeoJSON.Feature) => void
    /** Called once with the Mapbox instance after load — e.g. to project coordinates to screen space. */
    onMapReady?: (map: mapboxgl.Map) => void
    renderPopup?: (feature: GeoJSON.Feature) => React.ReactNode
    editingMode?: boolean
    showStreetLabels?: boolean
    /** Who wins a label collision: the features' own labels (default, for maps whose polygons name
     * places) or the street names (for a map whose points sit on streets the reader must find). */
    labelPriority?: 'features' | 'streets'
    /** The zoom from which point labels show (default 12). Raise it on a map with many points. */
    pointLabelMinZoom?: number
    drawingMode?: 'point' | 'polygon'
    /** Overlay POI / store labels (e.g. on the simple basemap, matching the satellite one). */
    showPois?: boolean
    /** Require ctrl/⌘ + scroll to zoom, letting a plain wheel scroll the page over the map. */
    cooperativeGestures?: boolean
    selectedGeometryForEdit?: string | null
    zoomToGeometry?: GeoJSON.Geometry | null
    zoomPadding?: number | { top: number; bottom: number; left: number; right: number }
}

const ANIMATE_ROTATION_SPEED = 1000;
const CLICK_TOLERANCE_PX = 6;

const guessCenterFromFeatures = (features: MapFeature[]): [number, number] => {
    if (features.length === 0) {
        return calculateGeometryBounds(null).center;
    }
    return calculateGeometryBounds(features[0].geometry).center;
}

const Map = memo(function Map({
    className,
    center = undefined,
    zoom = 10,
    animateRotation = true,
    pitch = 45,
    mapStyle = DEFAULT_MAP_STYLE,
    features = [],
    onFeatureClick,
    onMapReady,
    renderPopup,
    editingMode = false,
    showStreetLabels = false,
    labelPriority = 'features',
    pointLabelMinZoom = 12,
    showPois = false,
    cooperativeGestures = false,
    drawingMode = 'point',
    selectedGeometryForEdit = null,
    zoomToGeometry,
    zoomPadding,
    authorityType
}: MapProps) {
    const t = useTranslations('Common')
    const mapContainer = useRef<HTMLDivElement>(null)
    const map = useRef<mapboxgl.Map | null>(null)
    const popup = useRef<mapboxgl.Popup | null>(null)
    const popupRoot = useRef<ReturnType<typeof createRoot> | null>(null)
    const animationFrame = useRef<number | null>(null)
    const featuresRef = useRef(features)
    const isInitialized = useRef(false)
    const [mapReady, setMapReady] = useState(false)
    const draw = useRef<MapboxDraw | null>(null)
    const hoverTimeout = useRef<NodeJS.Timeout | null>(null)
    const currentHoveredFeature = useRef<string | null>(null)
    // The click listener is registered once on load, so it reads the latest handler through a ref.
    const onFeatureClickRef = useRef(onFeatureClick)
    useEffect(() => {
        onFeatureClickRef.current = onFeatureClick
    }, [onFeatureClick])

    // Store user-controlled states in refs to preserve them during rerenders
    const isUserInteracted = useRef(false)
    const currentCenter = useRef<[number, number] | null>(null)
    const currentZoom = useRef(zoom)
    const selectedGeometryRef = useRef<string | null>(selectedGeometryForEdit)

    // Memoize the center coordinates only for initial setup
    const initialCenterCoords = useMemo(() => {
        if (center) return center;
        return guessCenterFromFeatures(features);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []); // Empty dependency array - only calculate once

    const rotateCamera = useCallback((timestamp: number) => {
        if (!map.current) return
        map.current.rotateTo((timestamp / ANIMATE_ROTATION_SPEED) % 360, { duration: 0 })
        animationFrame.current = requestAnimationFrame(rotateCamera)
    }, [])

    // Put every layer back to its data-driven paint and forget the hovered feature.
    const resetHoverPaint = useCallback(() => {
        if (!map.current) return;
        currentHoveredFeature.current = null;
        map.current.getCanvas().style.cursor = '';
        map.current.setPaintProperty('feature-fills', 'fill-opacity', ['get', 'fillOpacity']);
        map.current.setPaintProperty('feature-points', 'circle-opacity', ['get', 'fillOpacity']);
        map.current.setPaintProperty('feature-points', 'circle-radius', ['get', 'strokeWidth']);
        map.current.setPaintProperty('feature-borders', 'line-width', ['get', 'strokeWidth']);
        map.current.setPaintProperty('feature-borders', 'line-opacity', ['get', 'strokeOpacity']);
    }, []);

    // Memoize event handlers
    const handleFeatureHover = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
        if (!map.current || !e.features || e.features.length === 0) return;

        // Prioritize point features (subjects) over polygon features (cities)
        // This prevents flickering when hovering over a point that sits on top of a polygon
        const feature = e.features.find(f => f.geometry.type === 'Point') || e.features[0];
        if (!feature.properties) return;
        // Decorative features (e.g. the landing's city outlines) opt out of the built-in hover, and so
        // do clickable areas that sit under other features (`hover: false`). Moving from a highlighted
        // feature onto one of these must still clear the highlight: mouseleave only fires when the
        // cursor leaves every fill.
        const decorative = feature.properties.interactive === false;
        if (decorative || feature.properties.hover === false) {
            if (currentHoveredFeature.current !== null) resetHoverPaint();
            map.current.getCanvas().style.cursor = decorative ? '' : 'pointer';
            return;
        }

        const featureId = feature.properties.uniqueFeatureId;
        // If we're hovering the same feature, don't do anything to prevent flickering
        if (currentHoveredFeature.current === featureId) {
            // Just update popup position if it exists, don't recreate
            if (popup.current && popup.current.isOpen() && renderPopup) {
                popup.current.setLngLat(e.lngLat);
            }
            return;
        }

        // ANTI-FLICKERING: If we're currently on a subject (point) and now detect a city (polygon),
        // ignore the city to prevent flickering when the cursor is near the edge of a point
        const currentFeatureIsSubject = currentHoveredFeature.current?.startsWith('subject-');
        const newFeatureIsCity = feature.geometry.type !== 'Point';
        if (currentFeatureIsSubject && newFeatureIsCity) {
            return;
        }

        currentHoveredFeature.current = featureId;

        map.current.getCanvas().style.cursor = 'pointer';

        // Use unique feature ID property for precise highlighting
        const featureFilter = ['==', ['get', 'uniqueFeatureId'], featureId];

        if (feature.geometry.type === 'Point') {
            // Handle point features - slightly enlarge on hover
            map.current.setPaintProperty('feature-points', 'circle-radius', [
                'case',
                featureFilter,
                ['*', ['get', 'strokeWidth'], 1.3],
                ['get', 'strokeWidth']
            ]);

            map.current.setPaintProperty('feature-points', 'circle-opacity', [
                'case',
                featureFilter,
                1,
                ['get', 'fillOpacity']
            ]);
        } else {
            // Hover shows the blue overlay and the border together, immediately.
            // Show blue OVERLAY (fill) - only for the hovered feature
            map.current.setPaintProperty('feature-fills', 'fill-opacity', [
                'case',
                featureFilter,
                0.2,
                ['get', 'fillOpacity']
            ]);

            // Show blue BORDER - only for the hovered feature. A feature drawn with a wider or
            // stronger border than that (the selected one) keeps its own.
            map.current.setPaintProperty('feature-borders', 'line-width', [
                'case',
                featureFilter,
                ['max', 2, ['get', 'strokeWidth']],
                ['get', 'strokeWidth']
            ]);

            map.current.setPaintProperty('feature-borders', 'line-opacity', [
                'case',
                featureFilter,
                ['max', 0.8, ['get', 'strokeOpacity']],
                ['get', 'strokeOpacity']
            ]);
        }

        if (renderPopup) {
            const coordinates = e.lngLat;

            // Always clean up existing popup first
            if (popup.current) {
                popup.current.remove();
            }
            if (popupRoot.current) {
                popupRoot.current.unmount();
                popupRoot.current = null;
            }

            // Create new popup for the current feature
            popup.current = new mapboxgl.Popup({
                closeButton: false,
                closeOnClick: false,
                maxWidth: '400px',
                className: feature.properties?.featureType === 'city' ? 'municipality-popup' : 'subject-popup',
                offset: feature.geometry.type === 'Point' ? [0, -10] : [0, -15]
            });

            const popupContent = renderPopup(feature);
            const container = document.createElement('div');

            popupRoot.current = createRoot(container);
            popupRoot.current.render(popupContent);

            popup.current
                .setLngLat(coordinates)
                .setDOMContent(container)
                .addTo(map.current);
        }
    }, [renderPopup, resetHoverPaint]);

    const handleFeatureLeave = useCallback(() => {
        if (!map.current) return;

        // Clear hover timeout for unsupported cities
        if (hoverTimeout.current) {
            clearTimeout(hoverTimeout.current);
            hoverTimeout.current = null;
        }

        resetHoverPaint();

        if (popupRoot.current) {
            popupRoot.current.unmount();
            popupRoot.current = null;
        }
        if (popup.current) {
            popup.current.remove();
        }
    }, [resetHoverPaint]);

    const handleMapFeatureClick = useCallback((e: mapboxgl.MapMouseEvent) => {
        const onClick = onFeatureClickRef.current;
        if (!map.current || !onClick) return;

        // A fingertip or a quick click misses a small circle or a thin strip by a few pixels.
        const box: [mapboxgl.PointLike, mapboxgl.PointLike] = [
            [e.point.x - CLICK_TOLERANCE_PX, e.point.y - CLICK_TOLERANCE_PX],
            [e.point.x + CLICK_TOLERANCE_PX, e.point.y + CLICK_TOLERANCE_PX]
        ];

        // Points win over polygons; among several points take the nearest to the click.
        const pointFeatures = map.current.queryRenderedFeatures(box, { layers: ['feature-points'] });
        if (pointFeatures.length > 0) {
            const distanceSq = (feature: mapboxgl.MapboxGeoJSONFeature) => {
                if (feature.geometry.type !== 'Point' || !map.current) return Infinity;
                const screen = map.current.project(feature.geometry.coordinates as [number, number]);
                return (screen.x - e.point.x) ** 2 + (screen.y - e.point.y) ** 2;
            };
            onClick(pointFeatures.reduce((best, f) => distanceSq(f) < distanceSq(best) ? f : best));
            return;
        }

        // An exact hit first, so a precise click stays precise; the box only rescues thin polygons.
        // Both queries return the top-most feature first, so a strip drawn over an area wins. An area
        // under other features (`hover: false`, e.g. a zone under street strips) is hit by almost every
        // click, so a feature within the box beats it: otherwise a near miss on a strip opens the zone.
        const underneath = (feature: mapboxgl.MapboxGeoJSONFeature) => feature.properties?.hover === false;
        const exact = map.current.queryRenderedFeatures(e.point, { layers: ['feature-fills'] });
        if (exact.length > 0 && !underneath(exact[0])) {
            onClick(exact[0]);
            return;
        }
        const nearby = map.current.queryRenderedFeatures(box, { layers: ['feature-fills'] }).filter(f => !underneath(f));
        const target = nearby[0] ?? exact[0];
        if (target) onClick(target);
    }, []);

    // Handle drawing events
    const handleDrawCreate = useCallback((e: any) => {
        const feature = e.features[0];
        console.log('🗺️ GeoJSON Generated:', JSON.stringify(feature.geometry, null, 2));
        console.log('📍 Feature:', feature);
        console.log('🎯 Selected Geometry ID for Edit:', selectedGeometryRef.current);

        // Save to localStorage if we have a selected geometry
        if (selectedGeometryRef.current) {
            try {
                const savedGeometries = JSON.parse(localStorage.getItem('opencouncil-edited-geometries') || '{}');
                savedGeometries[selectedGeometryRef.current] = feature.geometry;
                localStorage.setItem('opencouncil-edited-geometries', JSON.stringify(savedGeometries));

                // Dispatch custom event to notify components of localStorage change
                window.dispatchEvent(new CustomEvent('opencouncil-storage-change'));

                console.log(`💾 Saved geometry for ID: ${selectedGeometryRef.current}`);
                console.log('📦 All saved geometries:', savedGeometries);
            } catch (error) {
                console.error('Error saving geometry to localStorage:', error);
            }
        } else {
            console.warn('⚠️ No geometry selected for editing - geometry not saved');
        }

        // Clear the drawing to allow creating more features
        if (draw.current) {
            draw.current.deleteAll();
        }
    }, []);

    const handleDrawUpdate = useCallback((e: any) => {
        const feature = e.features[0];
        console.log('🔄 GeoJSON Updated:', JSON.stringify(feature.geometry, null, 2));
        console.log('🎯 Selected Geometry ID for Edit:', selectedGeometryRef.current);

        // Also save updates to localStorage
        if (selectedGeometryRef.current) {
            try {
                const savedGeometries = JSON.parse(localStorage.getItem('opencouncil-edited-geometries') || '{}');
                savedGeometries[selectedGeometryRef.current] = feature.geometry;
                localStorage.setItem('opencouncil-edited-geometries', JSON.stringify(savedGeometries));

                // Dispatch custom event to notify components of localStorage change
                window.dispatchEvent(new CustomEvent('opencouncil-storage-change'));

                console.log(`💾 Updated geometry for ID: ${selectedGeometryRef.current}`);
            } catch (error) {
                console.error('Error updating geometry in localStorage:', error);
            }
        } else {
            console.warn('⚠️ No geometry selected for editing - geometry update not saved');
        }
    }, []);

    useEffect(() => {
        if (draw.current && selectedGeometryForEdit) {
            // Find the geometry from the features prop
            const featureToEdit = features.find(f => f.id === selectedGeometryForEdit);
            if (featureToEdit && featureToEdit.geometry) {
                // Clear any existing drawings
                draw.current.deleteAll();

                // Add the selected geometry to the map for editing
                const featureId = draw.current.add(featureToEdit.geometry)[0];

                // Choose appropriate editing mode based on geometry type
                if (featureToEdit.geometry.type === 'Point') {
                    // For point features, use simple_select mode to allow dragging/moving
                    draw.current.changeMode('simple_select', { featureIds: [featureId] });
                } else {
                    // For polygon and linestring features, use direct_select mode for vertex editing
                    draw.current.changeMode('direct_select', { featureId });
                }
            }
        }
    }, [selectedGeometryForEdit, features]);

    // Initialize map only once
    useEffect(() => {
        if (!mapContainer.current || map.current) return;

        const centerToUse = currentCenter.current || initialCenterCoords;
        const zoomToUse = currentZoom.current;

        map.current = new mapboxgl.Map({
            container: mapContainer.current,
            style: mapStyle,
            center: centerToUse,
            zoom: zoomToUse,
            pitch,
            // Flat 2D map. Mapbox GL v3 defaults to the globe projection, which pulls in the
            // terrain/hillshade path — that needs a Canvas2D pixel readback, blocked by
            // browsers with fingerprinting protection (private browsing), producing a console
            // warning and a fallback. Mercator is the right projection for these civic maps
            // and avoids that path entirely.
            projection: 'mercator',
            attributionControl: false,
            // ctrl/⌘+scroll to zoom; a plain wheel scrolls the page past the map
            cooperativeGestures: cooperativeGestures,
        });

        // Track user interactions to prevent auto-centering
        map.current.on('dragend', () => {
            isUserInteracted.current = true;
            if (map.current) {
                currentCenter.current = [map.current.getCenter().lng, map.current.getCenter().lat];
            }
        });

        map.current.on('zoomend', () => {
            isUserInteracted.current = true;
            if (map.current) {
                currentZoom.current = map.current.getZoom();
            }
        });

        const resizeObserver = new ResizeObserver(() => {
            map.current?.resize();
        });

        resizeObserver.observe(mapContainer.current);

        // Wait for map to load before initializing features
        map.current.on('load', () => {
            isInitialized.current = true;
            setMapReady(true);
            if (map.current) onMapReady?.(map.current);

            if (animateRotation) {
                animationFrame.current = requestAnimationFrame(rotateCamera);
            }

            // Initialize source and layers
            map.current?.addSource('features', {
                type: 'geojson',
                data: {
                    type: 'FeatureCollection',
                    features: features.map((feature, index) => ({
                        type: 'Feature',
                        id: `${feature.id}-${index}`, // Ensure unique ID at feature level
                        geometry: feature.geometry,
                        properties: {
                            id: feature.id,
                            uniqueFeatureId: `${feature.id}-${index}`, // Unique property for precise highlighting
                            subjectId: feature.id,
                            ...feature.properties,
                            fillColor: feature.style?.fillColor || '#627BBC',
                            fillOpacity: feature.style?.fillOpacity ?? 0.4,
                            strokeColor: feature.style?.strokeColor || '#627BBC',
                            strokeWidth: feature.style?.strokeWidth ?? 2,
                            strokeOpacity: feature.style?.strokeOpacity ?? 0.8,
                            casingColor: feature.style?.casingColor || '#ffffff',
                            casingWidth: feature.style?.casingWidth ?? 0,
                            ringWidth: feature.style?.ringWidth ?? 2,
                            label: feature.style?.label || ''
                        }
                    }))
                }
            });

            // Add layers - ORDER MATTERS: fills first, then borders, then points on top
            map.current?.addLayer({
                'id': 'feature-fills',
                'type': 'fill',
                'source': 'features',
                'filter': ['!=', ['geometry-type'], 'Point'], // Exclude points from fills
                'paint': {
                    'fill-color': ['get', 'fillColor'],
                    'fill-opacity': ['get', 'fillOpacity']
                }
            });

            // The casing draws under the border, so a wide light casing reads as a halo around it.
            map.current?.addLayer({
                'id': 'feature-casings',
                'type': 'line',
                'source': 'features',
                'filter': ['all', ['!=', ['geometry-type'], 'Point'], ['>', ['get', 'casingWidth'], 0]],
                'layout': { 'line-join': 'round', 'line-cap': 'round' },
                'paint': {
                    'line-color': ['get', 'casingColor'],
                    'line-width': ['get', 'casingWidth'],
                    'line-opacity': 0.95
                }
            });

            map.current?.addLayer({
                'id': 'feature-borders',
                'type': 'line',
                'source': 'features',
                'filter': ['!=', ['geometry-type'], 'Point'], // Exclude points from borders
                'paint': {
                    'line-color': ['get', 'strokeColor'],
                    'line-width': ['get', 'strokeWidth'],
                    'line-opacity': ['get', 'strokeOpacity']
                }
            });

            // Direction arrows: a line feature with an `arrow` property repeats that character along itself.
            // The character points along the coordinate order, so it must not be kept upright.
            map.current?.addLayer({
                'id': 'feature-arrows',
                'type': 'symbol',
                'source': 'features',
                'filter': ['all', ['==', ['geometry-type'], 'LineString'], ['has', 'arrow']],
                'minzoom': 13,
                'layout': {
                    'symbol-placement': 'line',
                    'symbol-spacing': ['interpolate', ['linear'], ['zoom'], 13, 40, 17, 90],
                    'text-field': ['get', 'arrow'],
                    'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
                    'text-size': ['interpolate', ['linear'], ['zoom'], 13, 13, 17, 22],
                    'text-keep-upright': false,
                    'text-allow-overlap': true,
                    'text-ignore-placement': true
                },
                'paint': {
                    'text-color': '#ffffff',
                    'text-halo-color': 'rgba(0, 0, 0, 0.55)',
                    'text-halo-width': 1.2
                }
            });

            // Polygon labels (e.g. community names)
            map.current?.addLayer({
                'id': 'feature-labels',
                'type': 'symbol',
                'source': 'features',
                'filter': ['all', ['!=', ['geometry-type'], 'Point'], ['!', ['has', 'arrow']]],
                'layout': {
                    'text-field': ['get', 'label'],
                    'text-size': 12,
                    'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
                    'text-anchor': 'left',
                    'text-offset': [1, 0],
                    'text-padding': 8,
                    'text-optional': false,
                    'text-max-width': 10,
                    'text-allow-overlap': false
                },
                'paint': {
                    'text-color': '#1e3a5f',
                    'text-halo-color': '#ffffff',
                    'text-halo-width': 2.5
                }
            });

            // Points layer - render LAST so it's on top
            map.current?.addLayer({
                'id': 'feature-points',
                'type': 'circle',
                'source': 'features',
                'filter': ['==', ['geometry-type'], 'Point'],
                'paint': {
                    'circle-color': ['get', 'fillColor'],
                    'circle-opacity': ['get', 'fillOpacity'],
                    'circle-radius': ['get', 'strokeWidth'],
                    'circle-stroke-width': ['get', 'ringWidth'],
                    'circle-stroke-color': ['get', 'strokeColor'],
                    'circle-stroke-opacity': ['get', 'strokeOpacity']
                }
            });

            // Point labels layer - show address/name labels
            map.current?.addLayer({
                'id': 'feature-point-labels',
                'type': 'symbol',
                'source': 'features',
                'filter': ['all',
                    ['==', ['geometry-type'], 'Point'],
                    ['!=', ['get', 'alwaysShowLabel'], true]
                ],
                'minzoom': pointLabelMinZoom,
                'layout': {
                    'text-field': ['get', 'label'],
                    'text-size': [
                        'interpolate', ['linear'], ['zoom'],
                        12, 10,
                        17, 13
                    ],
                    // Per-feature placement: a small dot reads best labelled beneath
                    // (the default), a 28px HTML pin hides that — such features pass
                    // properties.labelAnchor 'left' and the text sits beside the icon.
                    'text-anchor': ['coalesce', ['get', 'labelAnchor'], 'top'],
                    'text-offset': ['case', ['==', ['get', 'labelAnchor'], 'left'], ['literal', [1.6, 0]], ['literal', [0, 0.8]]],
                    'text-justify': ['case', ['==', ['get', 'labelAnchor'], 'left'], 'left', 'center'],
                    'text-padding': 3,
                    'text-optional': false,
                    'text-max-width': 16,
                    'text-allow-overlap': false
                },
                'paint': {
                    'text-color': '#1f2937',
                    'text-halo-color': '#ffffff',
                    'text-halo-width': 1.5,
                    'text-opacity': [
                        'interpolate', ['linear'], ['zoom'],
                        pointLabelMinZoom, 0,
                        pointLabelMinZoom + 1, 1
                    ]
                }
            });

            // Always-visible point labels (e.g. search pins)
            map.current?.addLayer({
                'id': 'feature-pinned-labels',
                'type': 'symbol',
                'source': 'features',
                'filter': ['all',
                    ['==', ['geometry-type'], 'Point'],
                    ['==', ['get', 'alwaysShowLabel'], true]
                ],
                'layout': {
                    'text-field': ['get', 'label'],
                    'text-size': 12,
                    'text-anchor': 'top',
                    'text-offset': [0, 1],
                    'text-padding': 2,
                    'text-optional': false,
                    'text-max-width': 18,
                    'text-allow-overlap': true,
                    'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold']
                },
                'paint': {
                    'text-color': '#991b1b',
                    'text-halo-color': '#ffffff',
                    'text-halo-width': 2
                }
            });

            // Add click listener on the whole map (not per-layer)
            // The handler queries features and prioritizes points over polygons
            map.current?.on('click', handleMapFeatureClick);

            map.current?.on('mousemove', 'feature-fills', handleFeatureHover);
            map.current?.on('mouseleave', 'feature-fills', handleFeatureLeave);
            map.current?.on('mousemove', 'feature-points', handleFeatureHover);
            map.current?.on('mouseleave', 'feature-points', handleFeatureLeave);
        });

        return () => {
            if (animationFrame.current) {
                cancelAnimationFrame(animationFrame.current);
            }
            if (popupRoot.current) {
                popupRoot.current.unmount();
            }
            if (popup.current) {
                popup.current.remove();
            }
            resizeObserver.disconnect();
            map.current?.remove();
            map.current = null;
            isInitialized.current = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []); // Empty dependency array - initialize only once

    // Handle feature updates without resetting zoom/center
    useEffect(() => {
        if (!map.current || !isInitialized.current || !map.current.getSource('features')) return;

        // Update source data without changing zoom/center
        (map.current.getSource('features') as mapboxgl.GeoJSONSource).setData({
            type: 'FeatureCollection',
            features: features.map((feature, index) => ({
                type: 'Feature',
                id: `${feature.id}-${index}`, // Ensure unique ID at feature level
                geometry: feature.geometry,
                properties: {
                    id: feature.id,
                    uniqueFeatureId: `${feature.id}-${index}`, // Unique property for precise highlighting
                    subjectId: feature.id,
                    ...feature.properties,
                    fillColor: feature.style?.fillColor || '#627BBC',
                    fillOpacity: feature.style?.fillOpacity ?? 0.4,
                    strokeColor: feature.style?.strokeColor || '#627BBC',
                    strokeWidth: feature.style?.strokeWidth ?? 2,
                    strokeOpacity: feature.style?.strokeOpacity ?? 0.8,
                    label: feature.style?.label || ''
                }
            }))
        });
    }, [features]);

    // Only update center/zoom if explicitly changed via props AND user hasn't interacted
    useEffect(() => {
        if (!map.current || !isInitialized.current || isUserInteracted.current) return;

        // If center prop changes explicitly, update it
        if (center && (currentCenter.current?.[0] !== center[0] || currentCenter.current?.[1] !== center[1])) {
            map.current.setCenter(center);
            currentCenter.current = center;
        }
    }, [center]);

    useEffect(() => {
        if (!map.current || !isInitialized.current || isUserInteracted.current) return;

        // If zoom prop changes explicitly, update it
        if (zoom !== currentZoom.current) {
            map.current.setZoom(zoom);
            currentZoom.current = zoom;
        }
    }, [zoom]);

    // Handle street labels - show in editing mode or when explicitly enabled
    const shouldShowStreetLabels = editingMode || showStreetLabels;
    useEffect(() => {
        if (!map.current || !isInitialized.current) return;

        if (shouldShowStreetLabels) {
            // Symbol layers higher in the stack win collisions. Below `feature-labels`, the features'
            // own labels beat the street names; below the pinned labels only, the street names beat
            // every feature label but the pinned ones.
            const beforeId = labelPriority === 'streets' ? 'feature-pinned-labels' : 'feature-labels';
            // Add street data source if it doesn't exist
            if (!map.current.getSource('mapbox-streets')) {
                map.current.addSource('mapbox-streets', {
                    'type': 'vector',
                    'url': 'mapbox://mapbox.mapbox-streets-v8'
                });
            }

            if (!map.current.getLayer('major-street-labels')) {
                map.current.addLayer({
                    'id': 'major-street-labels',
                    'type': 'symbol',
                    'source': 'mapbox-streets',
                    'source-layer': 'road',
                    'layout': {
                        'text-field': ['get', 'name'],
                        'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
                        'text-size': [
                            'interpolate',
                            ['linear'],
                            ['zoom'],
                            10, 12,
                            16, 16
                        ],
                        'text-anchor': 'center',
                        'text-offset': [0, 0],
                        'text-rotation-alignment': 'map',
                        'text-pitch-alignment': 'viewport',
                        'symbol-placement': 'line',
                        'text-max-angle': 30
                    },
                    'paint': {
                        'text-color': '#222222',
                        'text-halo-color': '#ffffff',
                        'text-halo-width': 2,
                        'text-opacity': [
                            'interpolate',
                            ['linear'],
                            ['zoom'],
                            10, 0.8,
                            16, 1
                        ]
                    },
                    'filter': [
                        'all',
                        ['has', 'name'],
                        ['in', 'class', 'motorway', 'trunk', 'primary', 'secondary', 'tertiary']
                    ]
                }, beforeId);
            }

            // Add regular street names layer (including smaller roads)
            if (!map.current.getLayer('street-labels')) {
                map.current.addLayer({
                    'id': 'street-labels',
                    'type': 'symbol',
                    'source': 'mapbox-streets',
                    'source-layer': 'road',
                    'layout': {
                        'text-field': ['get', 'name'],
                        'text-font': ['Open Sans Regular', 'Arial Unicode MS Regular'],
                        'text-size': [
                            'interpolate',
                            ['linear'],
                            ['zoom'],
                            12, 10,
                            18, 14
                        ],
                        'text-anchor': 'center',
                        'text-offset': [0, 0],
                        'text-rotation-alignment': 'map',
                        'text-pitch-alignment': 'viewport',
                        'symbol-placement': 'line',
                        'text-max-angle': 30,
                        'text-allow-overlap': false,
                        'text-ignore-placement': false
                    },
                    'paint': {
                        'text-color': '#444444',
                        'text-halo-color': '#ffffff',
                        'text-halo-width': 1.5,
                        'text-opacity': [
                            'interpolate',
                            ['linear'],
                            ['zoom'],
                            12, 0.6,
                            18, 1
                        ]
                    },
                    'filter': [
                        'all',
                        ['has', 'name'],
                        ['in', 'class', 'street', 'street_limited']
                    ],
                    'minzoom': 12
                }, beforeId);
            }

            // Add small roads and paths layer
            if (!map.current.getLayer('minor-road-labels')) {
                map.current.addLayer({
                    'id': 'minor-road-labels',
                    'type': 'symbol',
                    'source': 'mapbox-streets',
                    'source-layer': 'road',
                    'layout': {
                        'text-field': ['get', 'name'],
                        'text-font': ['Open Sans Regular', 'Arial Unicode MS Regular'],
                        'text-size': [
                            'interpolate',
                            ['linear'],
                            ['zoom'],
                            14, 9,
                            18, 12
                        ],
                        'text-anchor': 'center',
                        'text-offset': [0, 0],
                        'text-rotation-alignment': 'map',
                        'text-pitch-alignment': 'viewport',
                        'symbol-placement': 'line',
                        'text-max-angle': 45,
                        'text-allow-overlap': false,
                        'text-ignore-placement': false
                    },
                    'paint': {
                        'text-color': '#666666',
                        'text-halo-color': '#ffffff',
                        'text-halo-width': 1,
                        'text-opacity': [
                            'interpolate',
                            ['linear'],
                            ['zoom'],
                            14, 0.5,
                            18, 0.9
                        ]
                    },
                    'filter': [
                        'all',
                        ['has', 'name'],
                        ['in', 'class', 'service', 'path', 'pedestrian', 'track', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link']
                    ],
                    'minzoom': 14
                }, beforeId);
            }

            // Note: place-labels and poi-labels intentionally omitted
            // Our community polygon labels serve the same purpose without noise

        } else {
            // Remove all street layers when disabling
            const layersToRemove = [
                'major-street-labels',
                'street-labels',
                'minor-road-labels'
            ];

            layersToRemove.forEach(layerId => {
                if (map.current?.getLayer(layerId)) {
                    map.current.removeLayer(layerId);
                }
            });

            // Remove the source too
            if (map.current?.getSource('mapbox-streets')) {
                map.current.removeSource('mapbox-streets');
            }
        }
    }, [shouldShowStreetLabels, labelPriority, mapReady]);

    // POI / store labels — opt-in (the landing's simple basemap turns these on so it
    // shows the same shops/businesses the satellite basemap renders natively). Sourced
    // from Mapbox Streets v8 (its own source, decoupled from the street-labels effect).
    useEffect(() => {
        if (!map.current || !isInitialized.current) return;
        const m = map.current;

        if (showPois) {
            if (!m.getSource('mapbox-streets-poi')) {
                m.addSource('mapbox-streets-poi', {
                    'type': 'vector',
                    'url': 'mapbox://mapbox.mapbox-streets-v8'
                });
            }
            if (!m.getLayer('poi-labels')) {
                m.addLayer({
                    'id': 'poi-labels',
                    'type': 'symbol',
                    'source': 'mapbox-streets-poi',
                    'source-layer': 'poi_label',
                    'minzoom': 15,
                    'layout': {
                        'text-field': ['get', 'name'],
                        'text-font': ['Open Sans Regular', 'Arial Unicode MS Regular'],
                        // Smaller than the street/address labels so POIs read as secondary.
                        'text-size': ['interpolate', ['linear'], ['zoom'], 15, 8, 18, 10],
                        'text-anchor': 'center',
                        'text-allow-overlap': false
                        // Text-only: the base style's sprite has no Maki icons, so an
                        // icon-image would just log "image could not be loaded" warnings.
                    },
                    'paint': {
                        'text-color': '#5b5b5b',
                        'text-halo-color': '#ffffff',
                        'text-halo-width': 1.2
                    }
                });
            }
        } else {
            if (m.getLayer('poi-labels')) m.removeLayer('poi-labels');
            if (m.getSource('mapbox-streets-poi')) m.removeSource('mapbox-streets-poi');
        }
    }, [showPois, mapReady]);

    // Handle Mapbox GL Draw setup for editing mode
    useEffect(() => {
        if (!map.current || !isInitialized.current) return;

        if (editingMode && selectedGeometryForEdit) {
            // Initialize Mapbox GL Draw if not already done
            if (!draw.current) {
                draw.current = new MapboxDraw({
                    displayControlsDefault: false,
                    controls: {},
                    styles: [
                        // Custom styles for drawing
                        {
                            'id': 'gl-draw-polygon-fill-inactive',
                            'type': 'fill',
                            'filter': ['all', ['==', 'active', 'false'], ['==', '$type', 'Polygon'], ['!=', 'mode', 'static']],
                            'paint': {
                                'fill-color': '#3f90ff',
                                'fill-outline-color': '#3f90ff',
                                'fill-opacity': 0.1
                            }
                        },
                        {
                            'id': 'gl-draw-polygon-fill-active',
                            'type': 'fill',
                            'filter': ['all', ['==', 'active', 'true'], ['==', '$type', 'Polygon']],
                            'paint': {
                                'fill-color': '#fbb03b',
                                'fill-outline-color': '#fbb03b',
                                'fill-opacity': 0.1
                            }
                        },
                        {
                            'id': 'gl-draw-polygon-stroke-inactive',
                            'type': 'line',
                            'filter': ['all', ['==', 'active', 'false'], ['==', '$type', 'Polygon'], ['!=', 'mode', 'static']],
                            'layout': {
                                'line-cap': 'round',
                                'line-join': 'round'
                            },
                            'paint': {
                                'line-color': '#3f90ff',
                                'line-width': 2
                            }
                        },
                        {
                            'id': 'gl-draw-polygon-stroke-active',
                            'type': 'line',
                            'filter': ['all', ['==', 'active', 'true'], ['==', '$type', 'Polygon']],
                            'layout': {
                                'line-cap': 'round',
                                'line-join': 'round'
                            },
                            'paint': {
                                'line-color': '#fbb03b',
                                'line-width': 2
                            }
                        },
                        {
                            'id': 'gl-draw-point-inactive',
                            'type': 'circle',
                            'filter': ['all', ['==', 'active', 'false'], ['==', '$type', 'Point'], ['!=', 'mode', 'static']],
                            'paint': {
                                'circle-radius': 8,
                                'circle-color': '#3f90ff'
                            }
                        },
                        {
                            'id': 'gl-draw-point-active',
                            'type': 'circle',
                            'filter': ['all', ['==', 'active', 'true'], ['==', '$type', 'Point']],
                            'paint': {
                                'circle-radius': 8,
                                'circle-color': '#fbb03b'
                            }
                        }
                    ]
                });

                map.current.addControl(draw.current, 'top-left');
            }

            // IMPORTANT: Always refresh event listeners when selectedGeometryForEdit changes
            // This ensures the handlers capture the latest geometry ID
            if (draw.current && map.current) {
                // Remove existing listeners
                map.current.off('draw.create', handleDrawCreate);
                map.current.off('draw.update', handleDrawUpdate);

                // Add fresh listeners with updated callback references
                map.current.on('draw.create', handleDrawCreate);
                map.current.on('draw.update', handleDrawUpdate);
            }

            // Change drawing mode based on drawingMode prop
            if (draw.current) {
                const currentMode = draw.current.getMode();

                if (drawingMode === 'point' && currentMode !== 'draw_point') {
                    draw.current.changeMode('draw_point');
                } else if (drawingMode === 'polygon' && currentMode !== 'draw_polygon') {
                    draw.current.changeMode('draw_polygon');
                }
            }
        } else {
            // Remove drawing control when exiting editing mode
            if (draw.current && map.current) {
                map.current.removeControl(draw.current);
                map.current.off('draw.create', handleDrawCreate);
                map.current.off('draw.update', handleDrawUpdate);
                draw.current = null;
            }
        }
    }, [editingMode, drawingMode, selectedGeometryForEdit, handleDrawCreate, handleDrawUpdate]);

    // Update ref when selectedGeometryForEdit changes
    useEffect(() => {
        selectedGeometryRef.current = selectedGeometryForEdit;
        if (selectedGeometryForEdit) {
            console.log('🎯 Updated selected geometry ref to:', selectedGeometryForEdit);
        }
    }, [selectedGeometryForEdit]);

    // Expose zoom functionality via callback
    useEffect(() => {
        if (zoomToGeometry && map.current && isInitialized.current) {
            const performZoom = (geometry: GeoJSON.Geometry) => {
                try {
                    const bounds = calculateGeometryBounds(geometry);
                    const padding = zoomPadding ?? 100;

                    if (bounds.bounds) {
                        map.current?.fitBounds([
                            [bounds.bounds.minLng, bounds.bounds.minLat],
                            [bounds.bounds.maxLng, bounds.bounds.maxLat]
                        ], {
                            padding,
                            maxZoom: 17
                        });
                    } else {
                        // For single points, zoom in close enough to show address labels
                        if (geometry.type === 'Point') {
                            const coordinates = geometry.coordinates as [number, number];
                            map.current?.easeTo({
                                center: coordinates,
                                zoom: 16,
                                padding
                            });
                        }
                    }
                } catch (error) {
                    console.error('Error zooming to geometry:', error);
                }
            };

            // Perform the zoom
            performZoom(zoomToGeometry);
        }
    }, [zoomToGeometry, zoomPadding, mapReady]);

    return (
        <div ref={mapContainer} className={cn("w-full h-full", className)} role="img" aria-label={t(authorityKey('municipalityMap', { authorityType }))} />
    );
}, (prevProps, nextProps) => {
    // Custom comparison to prevent unnecessary rerenders
    // Only rerender if specific props change
    return (
        prevProps.authorityType === nextProps.authorityType &&
        prevProps.center === nextProps.center &&
        prevProps.zoom === nextProps.zoom &&
        prevProps.animateRotation === nextProps.animateRotation &&
        prevProps.pitch === nextProps.pitch &&
        prevProps.editingMode === nextProps.editingMode &&
        prevProps.showStreetLabels === nextProps.showStreetLabels &&
        prevProps.labelPriority === nextProps.labelPriority &&
        prevProps.pointLabelMinZoom === nextProps.pointLabelMinZoom &&
        prevProps.showPois === nextProps.showPois &&
        prevProps.cooperativeGestures === nextProps.cooperativeGestures &&
        prevProps.drawingMode === nextProps.drawingMode &&
        prevProps.selectedGeometryForEdit === nextProps.selectedGeometryForEdit &&
        prevProps.zoomToGeometry === nextProps.zoomToGeometry &&
        prevProps.zoomPadding === nextProps.zoomPadding &&
        prevProps.onFeatureClick === nextProps.onFeatureClick &&
        // Identity first: a caller that memoizes its features (a city boundary can run to 100KB)
        // would otherwise pay two serialisations of them on every parent render, e.g. per moveend.
        (prevProps.features === nextProps.features ||
            JSON.stringify(prevProps.features) === JSON.stringify(nextProps.features))
    );
})

/**
 * Wrapper component that checks for WebGL support before rendering the interactive map.
 * Falls back to a static map image with an explanatory message when WebGL is unavailable.
 * Also wraps with an error boundary to catch any runtime Mapbox GL failures.
 */
function MapWithFallback(props: MapProps) {
    const [webglSupported, setWebglSupported] = useState<boolean | null>(null)

    useEffect(() => {
        setWebglSupported(isWebGLSupported())
    }, [])

    if (webglSupported === null) {
        return <div className={props.className} />
    }

    if (!webglSupported) {
        return <MapFallback className={props.className} center={props.center} features={props.features} authorityType={props.authorityType} />
    }

    return (
        <MapErrorBoundary className={props.className} center={props.center} features={props.features} authorityType={props.authorityType}>
            <Map {...props} />
        </MapErrorBoundary>
    )
}

export default MapWithFallback;
