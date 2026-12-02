'use client';

import { useCallback, useEffect, useState } from 'react';

import { listAdminSettings, updateAdminSetting } from '../../../src/api/admin-platform-control-api';
import {
  deactivateParkingLocation,
  listParkingLocations,
  saveParkingLocation,
  type ParkingInput,
  type ParkingLocation,
  type ParkingStatus,
} from '../../../src/api/parking-api';

const blank: ParkingInput = {
  address: '',
  description: '',
  displayOrder: 0,
  googleMapsLink: '',
  isActive: true,
  isFestivalSpecific: false,
  latitude: null,
  longitude: null,
  name: '',
  status: 'AVAILABLE',
  type: 'PUBLIC',
};
const statusLabels: Record<ParkingStatus, string> = {
  AVAILABLE: 'Available',
  SLIGHTLY_BUSY: 'Slightly Busy',
  BUSY: 'Busy',
  FULL: 'Full',
};

/** Only submit fields accepted by the parking write DTO. API responses also
 * contain database-managed metadata that must never be sent back on PATCH. */
function toParkingInput(location: ParkingLocation): ParkingInput {
  return {
    address: location.address,
    description: location.description,
    displayOrder: location.displayOrder,
    googleMapsLink: location.googleMapsLink,
    isActive: location.isActive,
    isFestivalSpecific: location.isFestivalSpecific,
    latitude: location.latitude,
    longitude: location.longitude,
    name: location.name,
    status: location.status,
    type: location.type,
  };
}

function isGoogleMapsUrl(value: string) {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      ['maps.app.goo.gl', 'maps.google.com', 'www.google.com', 'google.com'].includes(
        url.hostname,
      ) &&
      (url.hostname.includes('google.com') ? url.pathname.startsWith('/maps') : true)
    );
  } catch {
    return false;
  }
}

export function ParkingManagement({ festivalMode }: { festivalMode: boolean }) {
  const [items, setItems] = useState<ParkingLocation[]>([]);
  const [draft, setDraft] = useState<ParkingInput>(blank);
  const [editing, setEditing] = useState<string | null>(null);
  const [streamUrl, setStreamUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    try {
      const result = await listParkingLocations();
      setItems(result);
      const settings = await listAdminSettings();
      const stream = settings.find((setting) => setting.key === 'live_darshan_stream_url')?.value;
      if (typeof stream === 'string') setStreamUrl(stream);
    } catch {
      setError('Could not load parking and live stream settings. Retry the page refresh.');
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    if (!draft.name.trim() || !isGoogleMapsUrl(draft.googleMapsLink)) {
      setError('Enter a parking name and a valid HTTPS Google Maps link.');
      setBusy(false);
      return;
    }
    try {
      await saveParkingLocation(editing, draft);
      setDraft(blank);
      setEditing(null);
      setMessage('Parking location saved. Pilgrim apps will receive the update.');
      await refresh();
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : 'Could not save this parking location.',
      );
    } finally {
      setBusy(false);
    }
  }
  async function setStatus(item: ParkingLocation, status: ParkingStatus) {
    setBusy(true);
    setError('');
    try {
      await saveParkingLocation(item.id, { ...toParkingInput(item), status });
      await refresh();
      setMessage(`${item.name} status updated.`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not update parking status.');
    } finally {
      setBusy(false);
    }
  }
  async function saveStream() {
    let valid = false;
    try {
      const url = new URL(streamUrl);
      valid = url.protocol === 'https:' && url.pathname.endsWith('.m3u8');
    } catch {
      /* invalid URL */
    }
    if (!valid) {
      setError('Enter a valid HTTPS HLS .m3u8 stream URL.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await updateAdminSetting('live_darshan_stream_url', {
        value: streamUrl,
        description: 'Official live darshan HLS stream',
        isPublic: true,
      });
      setMessage('Live Darshan stream URL updated.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save the stream URL.');
    } finally {
      setBusy(false);
    }
  }
  async function toggleEnabled(item: ParkingLocation) {
    setBusy(true);
    try {
      await saveParkingLocation(item.id, {
        ...toParkingInput(item),
        isActive: !item.isActive,
      });
      await refresh();
    } catch {
      setError('Could not change parking availability.');
    } finally {
      setBusy(false);
    }
  }
  async function deactivate(item: ParkingLocation) {
    setBusy(true);
    try {
      await deactivateParkingLocation(item.id);
      await refresh();
      setMessage('Parking location deactivated.');
    } catch {
      setError('Could not deactivate this parking location.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel fc-parking" aria-labelledby="parking-title">
      <div className="fc-section-title">
        <div>
          <p className="eyebrow">Pilgrim information</p>
          <h3 id="parking-title">Parking Locations</h3>
        </div>
        <span className={`fc-pill ${festivalMode ? 'fc-pill-warning' : 'fc-pill-good'}`}>
          Festival Mode {festivalMode ? 'ON' : 'OFF'}
        </span>
      </div>
      <p className="muted-copy">
        Manage parking information and manual crowd status. Status is never inferred automatically.
      </p>
      {error && (
        <p className="error-banner" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="success-banner" role="status">
          {message}
        </p>
      )}
      <div className="fc-parking-list">
        {items.map((item) => (
          <article className="fc-parking-card" key={item.id}>
            <div>
              <strong>{item.name}</strong>
              <p>
                {item.address || item.description || 'Address not provided'} · {item.type}
              </p>
              <small>
                {item.isActive ? 'Enabled' : 'Disabled'}
                {item.isFestivalSpecific ? ' · Festival-specific' : ''} · Order {item.displayOrder}
              </small>
            </div>
            <label>
              Status{' '}
              <select
                disabled={busy}
                value={item.status}
                onChange={(event) => void setStatus(item, event.target.value as ParkingStatus)}
              >
                {Object.entries(statusLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <div className="fc-row-actions">
              <button
                className="fc-text-button"
                type="button"
                onClick={() => {
                  setEditing(item.id);
                  setDraft(toParkingInput(item));
                }}
              >
                Edit
              </button>
              <button
                className="fc-text-button"
                type="button"
                disabled={busy}
                onClick={() => void toggleEnabled(item)}
              >
                {item.isActive ? 'Disable' : 'Enable'}
              </button>
              <button
                className="fc-text-button"
                type="button"
                disabled={busy || !item.isActive}
                onClick={() => void deactivate(item)}
              >
                Deactivate
              </button>
            </div>
          </article>
        ))}
      </div>
      <form className="fc-parking-form" onSubmit={(event) => void save(event)}>
        <h4>{editing ? 'Edit parking location' : 'Add parking location'}</h4>
        <label>
          Name
          <input
            required
            maxLength={120}
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </label>
        <label>
          Description
          <input
            maxLength={500}
            value={draft.description ?? ''}
            onChange={(e) => setDraft({ ...draft, description: e.target.value })}
          />
        </label>
        <label>
          Address
          <input
            maxLength={300}
            value={draft.address ?? ''}
            onChange={(e) => setDraft({ ...draft, address: e.target.value })}
          />
        </label>
        <label>
          Google Maps link
          <input
            required
            type="url"
            value={draft.googleMapsLink}
            onChange={(e) => setDraft({ ...draft, googleMapsLink: e.target.value })}
          />
        </label>
        <label>
          Type/category
          <input
            maxLength={60}
            value={draft.type}
            onChange={(e) => setDraft({ ...draft, type: e.target.value })}
          />
        </label>
        <label>
          Latitude (optional)
          <input
            type="number"
            step="any"
            value={draft.latitude ?? ''}
            onChange={(e) =>
              setDraft({ ...draft, latitude: e.target.value ? Number(e.target.value) : null })
            }
          />
        </label>
        <label>
          Longitude (optional)
          <input
            type="number"
            step="any"
            value={draft.longitude ?? ''}
            onChange={(e) =>
              setDraft({ ...draft, longitude: e.target.value ? Number(e.target.value) : null })
            }
          />
        </label>
        <label>
          Display order
          <input
            type="number"
            min="0"
            value={draft.displayOrder}
            onChange={(e) => setDraft({ ...draft, displayOrder: Number(e.target.value) })}
          />
        </label>
        <label>
          Parking status
          <select
            value={draft.status}
            onChange={(e) => setDraft({ ...draft, status: e.target.value as ParkingStatus })}
          >
            {Object.entries(statusLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="fc-parking-check">
          <input
            type="checkbox"
            checked={draft.isActive}
            onChange={(e) => setDraft({ ...draft, isActive: e.target.checked })}
          />{' '}
          Enabled
        </label>
        <label className="fc-parking-check">
          <input
            type="checkbox"
            checked={draft.isFestivalSpecific}
            onChange={(e) => setDraft({ ...draft, isFestivalSpecific: e.target.checked })}
          />{' '}
          Festival-specific
        </label>
        <div className="fc-parking-actions">
          <button className="button button-primary" disabled={busy} type="submit">
            {busy ? 'Saving…' : editing ? 'Save changes' : 'Add parking'}
          </button>
          {editing && (
            <button
              className="button button-secondary"
              type="button"
              onClick={() => {
                setDraft(blank);
                setEditing(null);
              }}
            >
              Cancel edit
            </button>
          )}
        </div>
      </form>
      <div className="fc-stream-setting">
        <h4>Live Darshan stream</h4>
        <label>
          HLS stream URL
          <input type="url" value={streamUrl} onChange={(e) => setStreamUrl(e.target.value)} />
        </label>
        <button
          className="button button-secondary"
          disabled={busy}
          type="button"
          onClick={() => void saveStream()}
        >
          Save stream URL
        </button>
      </div>
    </section>
  );
}
