import { apiClient } from './client';

export type ParkingStatus = 'AVAILABLE' | 'SLIGHTLY_BUSY' | 'BUSY' | 'FULL';
export interface ParkingLocation {
  id: string;
  name: string;
  description: string | null;
  address: string | null;
  googleMapsLink: string;
  latitude: number | null;
  longitude: number | null;
  type: string;
  status: ParkingStatus;
  isActive: boolean;
  isFestivalSpecific: boolean;
  displayOrder: number;
}
export type ParkingInput = Omit<ParkingLocation, 'id'>;
export const listParkingLocations = () =>
  apiClient.get<ParkingLocation[]>('/admin/festival-operations/parking');
export const saveParkingLocation = (id: string | null, input: ParkingInput) =>
  apiClient.request<ParkingLocation>(
    id ? `/admin/festival-operations/parking/${id}` : '/admin/festival-operations/parking',
    { method: id ? 'PATCH' : 'POST', body: input },
  );
export const deactivateParkingLocation = (id: string) =>
  apiClient.request(`/admin/festival-operations/parking/${id}`, { method: 'DELETE' });
