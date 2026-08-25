import GtfsRealtimeBindings from 'gtfs-realtime-bindings'
import AdmZip from 'adm-zip'
import { parse } from 'csv-parse/sync'
import { FEEDS, ROUTE_COLORS, STATIC_GTFS } from './config.js'

const state = { stations: new Map(), stationPoints: { type: 'FeatureCollection', features: [] }, routes: [], routeSegments: new Map(), network: { type: 'FeatureCollection', features: [] }, loadedAt: 0, error: null }
const trainMotion = new Map()

function textFile(zip, name) {
  const entry = zip.getEntry(name)
  return entry ? parse(entry.getData().toString('utf8'), { columns: true, skip_empty_lines: true, bom: true }) : []
}

function perpendicularDistance(point, start, end) {
  const dx = end[0] - start[0]
  const dy = end[1] - start[1]
  if (!dx && !dy) return Math.hypot(point[0] - start[0], point[1] - start[1])
  const fraction = Math.max(0, Math.min(1, ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / (dx * dx + dy * dy)))
  return Math.hypot(point[0] - (start[0] + fraction * dx), point[1] - (start[1] + fraction * dy))
}

function simplifyLine(points, tolerance = .00012) {
  if (points.length <= 2) return points
  let farthest = 0
  let splitAt = 0
  for (let index = 1; index < points.length - 1; index += 1) {
    const distance = perpendicularDistance(points[index], points[0], points.at(-1))
    if (distance > farthest) { farthest = distance; splitAt = index }
  }
  if (farthest <= tolerance) return [points[0], points.at(-1)]
  const left = simplifyLine(points.slice(0, splitAt + 1), tolerance)
  const right = simplifyLine(points.slice(splitAt), tolerance)
  return [...left.slice(0, -1), ...right]
}

export async function loadStaticData() {
  try {
    const response = await fetch(STATIC_GTFS)
    if (!response.ok) throw new Error(`Static GTFS returned ${response.status}`)
    const zip = new AdmZip(Buffer.from(await response.arrayBuffer()))
    const stops = textFile(zip, 'stops.txt')
    const routes = textFile(zip, 'routes.txt')
    const trips = textFile(zip, 'trips.txt')
    const shapes = textFile(zip, 'shapes.txt')
    state.stations = new Map(stops.map(stop => [stop.stop_id, {
      id: stop.stop_id,
      name: stop.stop_name,
      lat: Number(stop.stop_lat),
      lon: Number(stop.stop_lon),
      parent: stop.parent_station || null,
      locationType: stop.location_type || null,
    }]))
    state.stationPoints = {
      type: 'FeatureCollection',
      features: [...state.stations.values()]
        .filter(stop => stop.locationType === '1' || (!stop.parent && stop.locationType !== '2' && stop.locationType !== '3'))
        .filter(stop => Number.isFinite(stop.lat) && Number.isFinite(stop.lon))
        .map(stop => ({ type: 'Feature', properties: { id: stop.id, name: stop.name }, geometry: { type: 'Point', coordinates: [stop.lon, stop.lat] } })),
    }
    state.routes = routes.map(route => ({
      id: route.route_id,
      name: route.route_long_name || route.route_short_name,
      color: `#${route.route_color || ROUTE_COLORS[route.route_id]?.slice(1) || '808183'}`,
    }))
    const shapeRoutes = new Map(trips.map(trip => [trip.shape_id, trip.route_id]))
    const shapePoints = new Map()
    for (const point of shapes) {
      if (!shapePoints.has(point.shape_id)) shapePoints.set(point.shape_id, [])
      shapePoints.get(point.shape_id).push({ sequence: Number(point.shape_pt_sequence), coordinate: [Number(point.shape_pt_lon), Number(point.shape_pt_lat)] })
    }
    state.network = {
      type: 'FeatureCollection',
      features: [...shapePoints].map(([shapeId, points]) => {
        const route = shapeRoutes.get(shapeId) || ''
        const coordinates = simplifyLine(points.sort((a, b) => a.sequence - b.sequence).map(point => point.coordinate))
        return { type: 'Feature', properties: { route, color: ROUTE_COLORS[route] || '#687383' }, geometry: { type: 'LineString', coordinates } }
      }),
    }
    state.routeSegments = new Map()
    for (const feature of state.network.features) {
      const route = feature.properties.route
      if (!state.routeSegments.has(route)) state.routeSegments.set(route, [])
      const coordinates = feature.geometry.coordinates
      for (let index = 1; index < coordinates.length; index += 1) {
        const from = { lon: coordinates[index - 1][0], lat: coordinates[index - 1][1] }
        const to = { lon: coordinates[index][0], lat: coordinates[index][1] }
        // Judge the local track direction from balanced points just before and after
        // the train's nearest segment, rather than from the exact microscopic edge.
        let before = index - 1
        let after = index
        const segmentStart = { lon: coordinates[index - 1][0], lat: coordinates[index - 1][1] }
        const segmentEnd = { lon: coordinates[index][0], lat: coordinates[index][1] }
        while (before > 0 && distanceMeters({ lon: coordinates[before][0], lat: coordinates[before][1] }, segmentStart) < 100) before -= 1
        while (after < coordinates.length - 1 && distanceMeters(segmentEnd, { lon: coordinates[after][0], lat: coordinates[after][1] }) < 100) after += 1
        const tangentFrom = { lon: coordinates[before][0], lat: coordinates[before][1] }
        const tangentTo = { lon: coordinates[after][0], lat: coordinates[after][1] }
        state.routeSegments.get(route).push({ from, to, bearing: bearingDegrees(tangentFrom, tangentTo) })
      }
    }
    state.loadedAt = Date.now()
    state.error = null
    return state
  } catch (error) {
    state.error = error.message
    throw error
  }
}

export function metadata() {
  return { routes: state.routes, stationCount: state.stations.size, loadedAt: state.loadedAt, error: state.error }
}

export function network() {
  return state.network
}

export function stationPoints() {
  return state.stationPoints
}

function findStation(stopId) {
  if (!stopId) return null
  return state.stations.get(stopId) || state.stations.get(stopId.replace(/[NS]$/, '')) || null
}

function epoch(value) {
  if (value == null) return null
  if (typeof value === 'number') return value
  if (typeof value.toNumber === 'function') return value.toNumber()
  return Number(value)
}

function trainDirection(vehicle) {
  const stopDirection = vehicle.stopId?.match(/([NS])$/)?.[1]
  const tripDirection = vehicle.trip?.tripId?.match(/[._]([NS])(?:\d|$)/)?.[1]
  const code = stopDirection || tripDirection
  if (code === 'N') return { name: 'Northbound', code: 'N', bearing: 0 }
  if (code === 'S') return { name: 'Southbound', code: 'S', bearing: 180 }
  return { name: vehicle.trip.directionId === 0 ? 'Direction 0' : 'Direction 1', code: '•', bearing: 0 }
}

function readEntity(entity, feedName) {
  const vehicle = entity.vehicle
  if (!vehicle?.trip?.routeId) return null
  const stop = findStation(vehicle.stopId)
  const position = vehicle.position
  const lat = position?.latitude || stop?.lat
  const lon = position?.longitude || stop?.lon
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  const direction = trainDirection(vehicle)
  return {
    id: vehicle.vehicle?.id || entity.id,
    tripId: vehicle.trip.tripId || entity.id,
    route: vehicle.trip.routeId,
    direction: direction.name,
    directionCode: direction.code,
    directionBearing: direction.bearing,
    status: ['Incoming at', 'Stopped at', 'In transit to'][vehicle.currentStatus] || 'In service',
    stopId: vehicle.stopId || null,
    stopName: stop?.name || vehicle.stopId || 'Unknown stop',
    lat, lon,
    timestamp: epoch(vehicle.timestamp),
    feed: feedName,
  }
}

function distanceMeters(from, to) {
  const radians = value => value * Math.PI / 180
  const dLat = radians(to.lat - from.lat)
  const dLon = radians(to.lon - from.lon)
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) * Math.sin(dLon / 2) ** 2
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

function bearingDegrees(from, to) {
  const radians = value => value * Math.PI / 180
  const degrees = value => value * 180 / Math.PI
  const dLon = radians(to.lon - from.lon)
  const fromLat = radians(from.lat)
  const toLat = radians(to.lat)
  const y = Math.sin(dLon) * Math.cos(toLat)
  const x = Math.cos(fromLat) * Math.sin(toLat) - Math.sin(fromLat) * Math.cos(toLat) * Math.cos(dLon)
  return (degrees(Math.atan2(y, x)) + 360) % 360
}

function angularDifference(first, second) {
  return Math.abs(((first - second + 540) % 360) - 180)
}

function pointToSegmentDistance(point, segment) {
  // A local equirectangular projection is sufficiently accurate over one subway segment.
  const lonScale = Math.cos(point.lat * Math.PI / 180)
  const ax = (segment.from.lon - point.lon) * lonScale
  const ay = segment.from.lat - point.lat
  const bx = (segment.to.lon - point.lon) * lonScale
  const by = segment.to.lat - point.lat
  const dx = bx - ax
  const dy = by - ay
  const lengthSquared = dx * dx + dy * dy
  const fraction = lengthSquared ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lengthSquared)) : 0
  return Math.hypot(ax + fraction * dx, ay + fraction * dy)
}

function routeAlignedBearing(train, observedBearing) {
  const segments = state.routeSegments.get(train.route) || []
  let nearestDistance = Infinity
  let candidates = []
  for (const segment of segments) {
    // Avoid expensive projection math for segments nowhere near the train.
    if (Math.max(segment.from.lat, segment.to.lat) < train.lat - .02 || Math.min(segment.from.lat, segment.to.lat) > train.lat + .02 ||
        Math.max(segment.from.lon, segment.to.lon) < train.lon - .025 || Math.min(segment.from.lon, segment.to.lon) > train.lon + .025) continue
    const distance = pointToSegmentDistance(train, segment)
    if (distance < nearestDistance - .00005) {
      nearestDistance = distance
      candidates = [segment]
    } else if (distance <= nearestDistance + .00005) {
      candidates.push(segment)
    }
  }
  if (!candidates.length) return observedBearing
  let best = observedBearing
  let smallestTurn = Infinity
  for (const segment of candidates) {
    const forward = segment.bearing
    for (const heading of [forward, (forward + 180) % 360]) {
      const turn = angularDifference(heading, observedBearing)
      if (turn < smallestTurn) { smallestTurn = turn; best = heading }
    }
  }
  return best
}

function addMotionVectors(trains) {
  const seen = new Set()
  const now = Date.now()
  for (const train of trains) {
    const key = `${train.feed}:${train.id}`
    const previous = trainMotion.get(key)
    let motionBearing = previous?.bearing ?? null
    const moved = previous ? distanceMeters(previous, train) : 0
    // Reject coordinate jitter and discontinuities that would produce misleading arrows.
    if (previous && moved >= 25 && moved <= 5000) {
      const observedBearing = bearingDegrees(previous, train)
      motionBearing = routeAlignedBearing(train, observedBearing)
    }
    train.motionBearing = motionBearing
    train.hasMotion = motionBearing !== null
    trainMotion.set(key, { lat: train.lat, lon: train.lon, bearing: motionBearing, seenAt: now })
    seen.add(key)
  }
  for (const [key, value] of trainMotion) {
    if (!seen.has(key) && now - value.seenAt > 30 * 60 * 1000) trainMotion.delete(key)
  }
  return trains
}

async function fetchFeed([name, url]) {
  const response = await fetch(url, { headers: { Accept: 'application/x-protobuf' }, signal: AbortSignal.timeout(9000) })
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`)
  const feed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(new Uint8Array(await response.arrayBuffer()))
  return feed.entity.map(entity => readEntity(entity, name)).filter(Boolean)
}

export async function liveTrains() {
  if (!state.stations.size) await loadStaticData()
  const results = await Promise.allSettled(FEEDS.map(fetchFeed))
  const trains = results.flatMap(result => result.status === 'fulfilled' ? result.value : [])
  const errors = results.filter(result => result.status === 'rejected').map(result => result.reason.message)
  const unique = addMotionVectors([...new Map(trains.map(train => [`${train.feed}:${train.id}`, train])).values()])
  return { trains: unique, errors, updatedAt: Date.now() }
}
