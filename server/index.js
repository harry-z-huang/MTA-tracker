import express from 'express'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { liveTrains, loadStaticData, metadata, network, stationPoints } from './gtfs.js'

const app = express()
const port = Number(process.env.PORT || 3001)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

app.disable('x-powered-by')
app.get('/api/health', (_req, res) => res.json({ ok: true, ...metadata() }))
app.get('/api/meta', (_req, res) => res.json(metadata()))
app.get('/api/network', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=86400')
  res.json(network())
})
app.get('/api/stations', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=86400')
  res.json(stationPoints())
})
app.get('/api/trains', async (_req, res) => {
  try {
    res.set('Cache-Control', 'public, max-age=10')
    res.json(await liveTrains())
  } catch (error) {
    res.status(503).json({ error: error.message, trains: [], updatedAt: Date.now() })
  }
})

app.use(express.static(path.join(root, 'dist')))
app.get('{*splat}', (_req, res) => res.sendFile(path.join(root, 'dist', 'index.html')))

app.listen(port, () => console.log(`MTA tracker server listening on http://localhost:${port}`))
loadStaticData().then(s => console.log(`Loaded ${s.stations.size} MTA stops`)).catch(error => console.error('GTFS preload failed:', error.message))
