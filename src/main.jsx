import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import './styles.css'

const ROUTE_COLORS = {
  '1':'#EE352E','2':'#EE352E','3':'#EE352E','4':'#00933C','5':'#00933C','6':'#00933C','6X':'#00933C','7':'#B933AD','7X':'#B933AD',
  A:'#0039A6',C:'#0039A6',E:'#0039A6',B:'#FF6319',D:'#FF6319',F:'#FF6319',FX:'#FF6319',M:'#FF6319',G:'#6CBE45',J:'#996633',Z:'#996633',L:'#A7A9AC',N:'#FCCC0A',Q:'#FCCC0A',R:'#FCCC0A',W:'#FCCC0A',S:'#808183',SI:'#0039A6'
}
const DARK_TEXT = new Set(['N','Q','R','W'])

function TrainBadge({ route, small = false }) {
  return <span className={`badge ${small ? 'small' : ''}`} style={{ background: ROUTE_COLORS[route] || '#777', color: DARK_TEXT.has(route) ? '#111' : '#fff' }}>{route}</span>
}

function useLiveTrains() {
  const [data, setData] = useState({ trains: [], updatedAt: null, errors: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const refresh = async () => {
    try {
      const response = await fetch('/api/trains')
      const next = await response.json()
      if (!response.ok) throw new Error(next.error || 'MTA feed unavailable')
      setData(next); setError(null)
    } catch (e) { setError(e.message) } finally { setLoading(false) }
  }
  useEffect(() => {
    refresh()
    const startupRefresh = setTimeout(refresh, 2000)
    const timer = setInterval(refresh, 5000)
    return () => { clearTimeout(startupRefresh); clearInterval(timer) }
  }, [])
  return { ...data, loading, error, refresh }
}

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
      map.addLayer({ id: 'train-dots', type: 'circle', source: 'trains', paint: { 'circle-radius':['interpolate',['linear'],['zoom'],9,5,14,10], 'circle-color':['get','color'], 'circle-stroke-color':'#07101d', 'circle-stroke-width':1 } })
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

function App() {
  const { trains, updatedAt, errors, loading, error, refresh } = useLiveTrains()
  const [activeRoutes, setActiveRoutes] = useState(new Set())
  const [selectedKey, setSelectedKey] = useState(null)
  const [panelOpen, setPanelOpen] = useState(true)
  const routes = useMemo(() => [...new Set(trains.map(t => t.route))].sort((a,b) => a.localeCompare(b, undefined, { numeric:true })), [trains])
  const shown = useMemo(() => activeRoutes.size ? trains.filter(t => activeRoutes.has(t.route)) : trains, [trains, activeRoutes])
  const selected = trains.find(t => `${t.feed}:${t.id}` === selectedKey)
  const toggleRoute = route => setActiveRoutes(current => { const next = new Set(current); next.has(route) ? next.delete(route) : next.add(route); return next })
  const select = React.useCallback(key => setSelectedKey(key), [])
  return <main>
    <Map trains={shown} selected={selected} onSelect={select} />
    <header className="topbar">
      <div className="brand"><span className="pulse"/><div><h1>NYC Subway Live</h1><p>{loading ? 'Connecting to MTA…' : error ? 'Feed unavailable' : `${shown.length} trains on the map`}</p></div></div>
      <button className="refresh" onClick={refresh} aria-label="Refresh">↻ <span>{updatedAt ? new Date(updatedAt).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'}) : 'Refresh'}</span></button>
    </header>
    <aside className={`panel ${panelOpen ? 'open' : ''}`}>
      <button className="panel-toggle" onClick={() => setPanelOpen(v => !v)} aria-label="Toggle route panel">{panelOpen ? '×' : '☰'}</button>
      <div className="panel-content">
        <div className="eyebrow">ROUTE FILTER</div><h2>Choose your lines</h2><p className="hint">No selection shows the entire system.</p>
        <div className="routes">{routes.map(route => <button key={route} className={activeRoutes.has(route) ? 'active' : ''} onClick={() => toggleRoute(route)}><TrainBadge route={route}/><span>{trains.filter(t => t.route === route).length}</span></button>)}</div>
        {activeRoutes.size > 0 && <button className="clear" onClick={() => setActiveRoutes(new Set())}>Show all routes</button>}
        <div className="status"><span className={error ? 'status-dot bad':'status-dot'}/><div><strong>{error ? error : 'Live MTA data'}</strong><small>{errors?.length ? `${errors.length} feed${errors.length > 1 ? 's' : ''} temporarily unavailable` : 'Updates every 5 seconds'}</small></div></div>
      </div>
    </aside>
    {selected && <section className="train-card">
      <button className="close" onClick={() => setSelectedKey(null)}>×</button>
      <TrainBadge route={selected.route}/><div><div className="eyebrow">{selected.direction}</div><h3>{selected.status} {selected.stopName}</h3><p>Train {selected.id} · Trip {selected.tripId}{selected.timestamp ? ` · Reported ${new Date(selected.timestamp * 1000).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit', second:'2-digit' })}` : ''}</p></div>
    </section>}
    <div className="legend"><span/><span>LIVE TRAIN POSITION</span></div>
  </main>
}

createRoot(document.getElementById('root')).render(<App />)
