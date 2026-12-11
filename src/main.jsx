import React, { Suspense, useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ROUTE_COLORS, DARK_TEXT } from './colors.js'
import './styles.css'

const Map = React.lazy(() => import('./Map.jsx'))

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
    const timer = setInterval(refresh, 5000)
    return () => clearInterval(timer)
  }, [])
  return { ...data, loading, error, refresh }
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
    <Suspense fallback={<div className="map map-loading" role="status" aria-label="Loading map">Loading map…</div>}>
      <Map trains={shown} selected={selected} onSelect={select} />
    </Suspense>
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