import GtfsRealtimeBindings from 'gtfs-realtime-bindings'
import AdmZip from 'adm-zip'
import { parse } from 'csv-parse/sync'
import { FEEDS, ROUTE_COLORS, STATIC_GTFS } from './config.js'

const state = { stations: new Map(), stationPoints: { type: 'FeatureCollection', features: [] }, routes: [], trips: new Map(), tripStops: new Map(), shapeSegments: new Map(), routeDirectionSegments: new Map(), network: { type: 'FeatureCollection', features: [] }, loadedAt: 0, error: null }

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
    const stopTimes = textFile(zip, 'stop_times.txt')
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
    state.trips = new Map()
    for (const trip of trips) {
      const details = {
        id: trip.trip_id,
        directionId: trip.direction_id === '' ? null : Number(trip.direction_id),
        headsign: trip.trip_headsign || null,
        shapeId: trip.shape_id || null,
      }
      state.trips.set(trip.trip_id, details)
      // Realtime IDs omit the schedule-version/service prefix used by static GTFS.
      const realtimeId = trip.trip_id.match(/(\d{6}_.+)$/)?.[1]
      if (realtimeId) state.trips.set(realtimeId, details)
    }
    state.tripStops = new Map()
    for (const stopTime of stopTimes) {
      if (!state.tripStops.has(stopTime.trip_id)) state.tripStops.set(stopTime.trip_id, [])
      state.tripStops.get(stopTime.trip_id).push({ stopId: stopTime.stop_id, sequence: Number(stopTime.stop_sequence) })
    }
    for (const tripStops of state.tripStops.values()) tripStops.sort((a, b) => a.sequence - b.sequence)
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
    state.shapeSegments = new Map()
    state.routeDirectionSegments = new Map()
    for (const [shapeId, points] of shapePoints) {
      const coordinates = points.sort((a, b) => a.sequence - b.sequence).map(point => point.coordinate)
      const segments = []
      for (let index = 1; index < coordinates.length; index += 1) {
        const from = { lon: coordinates[index - 1][0], lat: coordinates[index - 1][1] }
        const to = { lon: coordinates[index][0], lat: coordinates[index][1] }
        if (distanceMeters(from, to) > 0) segments.push({ from, to, bearing: bearingDegrees(from, to) })
      }
      state.shapeSegments.set(shapeId, segments)
      const route = shapeRoutes.get(shapeId)
      const direction = shapeId.match(/[._]([NS])(?:\d|$)/)?.[1]
      if (route && direction) {
        const key = `${route}:${direction}`
        if (!state.routeDirectionSegments.has(key)) state.routeDirectionSegments.set(key, [])
        state.routeDirectionSegments.get(key).push(...segments)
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

function staticTrip(vehicle) {
  return state.trips.get(vehicle.trip?.tripId) || null
}

function trainDirection(vehicle, trip) {
  const stopDirection = vehicle.stopId?.match(/([NS])$/)?.[1]
  const tripDirection = vehicle.trip?.tripId?.match(/[._]([NS])(?:\d|$)/)?.[1]
  const code = stopDirection || tripDirection
  const directionId = trip?.directionId ?? vehicle.trip?.directionId
  const serviceDirection = code === 'N' ? 'Northbound' : code === 'S' ? 'Southbound' : directionId === 0 ? 'Direction 0' : directionId === 1 ? 'Direction 1' : 'Direction unknown'
  return {
    name: trip?.headsign ? `${serviceDirection} · toward ${trip.headsign}` : serviceDirection,
    code: code || null,
    headsign: trip?.headsign || null,
    directionId: directionId ?? null,
  }
}

function readEntity(entity, feedName) {
  const vehicle = entity.vehicle
  if (!vehicle?.trip?.routeId) return null
  const stop = findStation(vehicle.stopId)
  const position = vehicle.position
  const lat = position?.latitude || stop?.lat
  const lon = position?.longitude || stop?.lon
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  const trip = staticTrip(vehicle)
  const direction = trainDirection(vehicle, trip)
  return {
    id: vehicle.vehicle?.id || entity.id,
    tripId: vehicle.trip.tripId || entity.id,
    route: vehicle.trip.routeId,
    direction: direction.name,
    directionCode: direction.code,
    directionId: direction.directionId,
    headsign: direction.headsign,
    shapeId: trip?.shapeId || null,
    staticTripId: trip?.id || null,
    currentStopSequence: vehicle.currentStopSequence ?? null,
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

function nearestSegmentBearing(train, segments) {
  let nearest = null
  let nearestDistance = Infinity
  for (const segment of segments) {
    if (Math.max(segment.from.lat, segment.to.lat) < train.lat - .02 || Math.min(segment.from.lat, segment.to.lat) > train.lat + .02 ||
        Math.max(segment.from.lon, segment.to.lon) < train.lon - .025 || Math.min(segment.from.lon, segment.to.lon) > train.lon + .025) continue
    const distance = pointToSegmentDistance(train, segment)
    if (distance < nearestDistance) { nearestDistance = distance; nearest = segment }
  }
  return nearest?.bearing ?? null
}

function scheduledBearing(train) {
  const shapeBearing = nearestSegmentBearing(train, state.shapeSegments.get(train.shapeId) || [])
  if (shapeBearing !== null) return shapeBearing

  const stops = state.tripStops.get(train.staticTripId) || []
  let index = train.currentStopSequence === null ? -1 : stops.findIndex(stop => stop.sequence === train.currentStopSequence)
  if (index < 0 && train.stopId) index = stops.findIndex(stop => stop.stopId === train.stopId)
  if (index >= 0 && stops.length >= 2) {
    const fromIndex = index < stops.length - 1 ? index : index - 1
    const from = findStation(stops[fromIndex]?.stopId)
    const to = findStation(stops[fromIndex + 1]?.stopId)
    if (from && to) return bearingDegrees(from, to)
  }

  // Special and schedule-mismatched trips still carry the MTA N/S code. Use it
  // to select only route shapes traveling in that service direction.
  return nearestSegmentBearing(train, state.routeDirectionSegments.get(`${train.route}:${train.directionCode}`) || [])
}

function addDirectionVectors(trains) {
  for (const train of trains) {
    const directionBearing = scheduledBearing(train)
    train.directionBearing = directionBearing
    train.hasDirection = directionBearing !== null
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
  const unique = addDirectionVectors([...new Map(trains.map(train => [`${train.feed}:${train.id}`, train])).values()])
  return { trains: unique, errors, updatedAt: Date.now() }
}
