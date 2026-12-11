import React, { useEffect, useRef } from 'react'
import maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { ROUTE_COLORS, DARK_TEXT } from './colors.js'

function Map({ trains, selected, onSelect }) {
  const container = useRef(null)
  const mapRef = useRef(null)
  useEffect(() => {
    const map = new maplibregl.Map({
      container: container.current,
      style: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
      center: [-73.96, 40.73], zoom: 10.5, minZoom: 8.5, maxZoom: 17,
    })
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right')
    map.addControl(new maplibregl.FullscreenControl(), 'bottom-right')
    map.on('load', () => {
      const arrowCanvas = document.createElement('canvas')
      arrowCanvas.width = 64; arrowCanvas.height = 64
      const arrowContext = arrowCanvas.getContext('2d')
      arrowContext.beginPath(); arrowContext.moveTo(32, 1); arrowContext.lineTo(21, 19); arrowContext.lineTo(43, 19); arrowContext.closePath()
      arrowContext.fillStyle = '#07101d'; arrowContext.fill()
      arrowContext.strokeStyle = '#ffffff'; arrowContext.lineWidth = 4; arrowContext.lineJoin = 'round'; arrowContext.stroke()
      map.addImage('direction-arrow', arrowContext.getImageData(0, 0, 64, 64), { pixelRatio: 2 })
      Promise.all([
        fetch('/api/network').then(response => response.json()),
        fetch('/api/stations').then(response => response.json()),
      ]).then(([network, stations]) => {
        map.addSource('subway-lines', { type:'geojson', data:network })
        map.addLayer({ id:'subway-lines-shadow', type:'line', source:'subway-lines', paint:{ 'line-color':'#02050a', 'line-width':['interpolate',['linear'],['zoom'],9,3,14,8], 'line-opacity':.78 } }, 'train-halo')
        map.addLayer({ id:'subway-lines', type:'line', source:'subway-lines', paint:{ 'line-color':['get','color'], 'line-width':['interpolate',['linear'],['zoom'],9,1.2,14,3.2], 'line-opacity':.68 } }, 'train-halo')
        map.addSource('stations', { type:'geojson', data:stations })
        map.addLayer({ id:'station-points', type:'circle', source:'stations', paint:{ 'circle-radius':['interpolate',['linear'],['zoom'],9,2.2,14,4.4], 'circle-color':'#ffffff', 'circle-opacity':.98, 'circle-stroke-color':'#07101d', 'circle-stroke-width':['interpolate',['linear'],['zoom'],9,.7,14,1.2] } }, 'train-halo')
        map.addLayer({ id:'station-labels', type:'symbol', source:'stations', minzoom:10.5, layout:{ 'text-field':['get','name'], 'text-size':['interpolate',['linear'],['zoom'],10.5,8,14,10], 'text-font':['Open Sans Regular'], 'text-anchor':'top', 'text-offset':[0,.75], 'text-padding':3 }, paint:{ 'text-color':'#8c96a6', 'text-halo-color':'#070b14', 'text-halo-width':1.2, 'text-halo-blur':.4 } }, 'train-halo')
        const stationPopup = new maplibregl.Popup({ closeButton:false, closeOnClick:false, offset:10, className:'station-popup' })
        map.on('mouseenter', 'station-points', event => {
          map.getCanvas().style.cursor = 'pointer'
          const station = event.features?.[0]
          if (station) stationPopup.setLngLat(station.geometry.coordinates).setText(station.properties.name).addTo(map)
        })
        map.on('mouseleave', 'station-points', () => { map.getCanvas().style.cursor = ''; stationPopup.remove() })
      }).catch(() => {})
      map.addSource('trains', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
      map.addLayer({ id: 'train-hit-targets', type: 'circle', source: 'trains', paint: { 'circle-radius':['interpolate',['linear'],['zoom'],9,14,14,20], 'circle-color':'#000', 'circle-opacity':0 } })
      map.addLayer({ id: 'train-halo', type: 'circle', source: 'trains', paint: { 'circle-radius': ['interpolate',['linear'],['zoom'],9,7,14,13], 'circle-color':'#fff', 'circle-opacity':.9 } })
      map.addLayer({ id: 'train-dots', type: 'circle', source: 'trains', paint: { 'circle-radius': ['interpolate',['linear'],['zoom'],9,5,14,10], 'circle-color':['get','color'], 'circle-stroke-color':'#07101d', 'circle-stroke-width':1 } })
      map.addLayer({ id: 'train-direction', type: 'symbol', source: 'trains', filter:['==',['get','hasDirection'],true], layout: { 'icon-image':'direction-arrow', 'icon-size':['interpolate',['linear'],['zoom'],9,.8,14,1.2], 'icon-rotate':['get','directionBearing'], 'icon-rotation-alignment':'map', 'icon-allow-overlap':true, 'icon-ignore-placement':true } })
      map.addLayer({ id: 'train-labels', type: 'symbol', source: 'trains', minzoom: 11.5, layout: { 'text-field':['get','route'], 'text-size':11, 'text-font':['Open Sans Bold'], 'text-allow-overlap':true }, paint: { 'text-color':['get','textColor'] } })
      const clickableLayers = ['train-hit-targets', 'train-dots', 'train-direction', 'train-labels']
      const chooseTrain = e => {
        const key = e.features?.[0]?.properties?.key
        if (key) onSelect(key)
      }
      clickableLayers.forEach(layer => {
        map.on('click', layer, chooseTrain)
        map.on('mouseenter', layer, () => map.getCanvas().style.cursor = 'pointer')
        map.on('mouseleave', layer, () => map.getCanvas().style.cursor = '')
      })
    })
    mapRef.current = map
    return () => map.remove()
  }, [onSelect])
  useEffect(() => {
    const source = mapRef.current?.getSource('trains'); if (!source) return
    source.setData({ type:'FeatureCollection', features:trains.map(train => ({ type:'Feature', geometry:{ type:'Point', coordinates:[train.lon,train.lat] }, properties:{ ...train, key:`${train.feed}:${train.id}`, color:ROUTE_COLORS[train.route] || '#777', textColor:DARK_TEXT.has(train.route)?'#111':'#fff' } })) })
  }, [trains])
  useEffect(() => {
    if (selected) mapRef.current?.easeTo({ center:[selected.lon, selected.lat], zoom:Math.max(mapRef.current.getZoom(), 13), duration:700 })
  }, [selected])
  return <div ref={container} className="map" />
}

export default Map