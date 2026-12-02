import { apiClient } from '../api/client';

export interface ParkingLocation {
  id: string;
  name: string;
  description: string | null;
  address: string | null;
  googleMapsLink: string;
  latitude: number | null;
  longitude: number | null;
  type: string;
  status: 'AVAILABLE' | 'SLIGHTLY_BUSY' | 'BUSY' | 'FULL';
  isActive: boolean;
  isFestivalSpecific: boolean;
  displayOrder: number;
}

const FRESH_FOR_MS = 30_000;
let cached: ParkingLocation[] | null = null;
let savedAt = 0;
let request: Promise<ParkingLocation[]> | null = null;

export function readParkingLocations(force = false): Promise<ParkingLocation[]> {
  if (!force && cached && Date.now() - savedAt < FRESH_FOR_MS) return Promise.resolve(cached);
  if (request) return request;
  request = apiClient
    .get<ParkingLocation[]>('/parking-locations')
    .then((rows) => {
      cached = rows.filter((row) => row.isActive);
      savedAt = Date.now();
      return cached;
    })
    .finally(() => {
      request = null;
    });
  return request;
}

export function invalidateParkingLocations() {
  savedAt = 0;
}
