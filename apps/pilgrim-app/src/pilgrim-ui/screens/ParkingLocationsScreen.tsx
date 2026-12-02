import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Linking, Pressable, ScrollView, Text, View } from 'react-native';

import { useRealtime } from '../../realtime/realtime-provider';
import { usePublicSettings } from '../../settings/usePublicSettings';
import { AppScreen, EmptyState, SectionTitle, ui } from '../components';
import {
  invalidateParkingLocations,
  readParkingLocations,
  type ParkingLocation,
} from '../parking-cache';
import { usePilgrimApp } from '../PilgrimAppProvider';

type ParkingStatus = ParkingLocation['status'];
const badge: Record<
  ParkingStatus,
  { label: string; color: string; background: string; icon: string }
> = {
  AVAILABLE: {
    label: 'Available',
    color: '#1d6b45',
    background: '#e8f5ee',
    icon: 'check-circle-outline',
  },
  SLIGHTLY_BUSY: {
    label: 'Slightly Busy',
    color: '#8a5b00',
    background: '#fff4d6',
    icon: 'account-clock-outline',
  },
  BUSY: { label: 'Busy', color: '#a34c12', background: '#fff0e5', icon: 'account-group-outline' },
  FULL: { label: 'Full', color: '#a23131', background: '#fdecec', icon: 'close-circle-outline' },
};

export function ParkingLocationsScreen() {
  const router = useRouter();
  const { festivalModeEnabled } = usePublicSettings();
  const { t } = usePilgrimApp();
  const { lastEvent } = useRealtime();
  const [items, setItems] = useState<ParkingLocation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const load = useCallback(async (force = false) => {
    setError(false);
    try {
      setItems(await readParkingLocations(force));
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );
  useFocusEffect(
    useCallback(() => {
      if (lastEvent?.name === 'festival:updated') {
        invalidateParkingLocations();
        void load(true);
      }
    }, [lastEvent, load]),
  );

  async function openMap(url: string) {
    try {
      await Linking.openURL(url);
    } catch {
      setError(true);
    }
  }

  return (
    <AppScreen className="gap-5 pt-4">
      <Pressable
        className="min-h-11 flex-row items-center gap-2 self-start"
        onPress={() => router.back()}
      >
        <MaterialCommunityIcons color={ui.maroon} name="arrow-left" size={22} />
        <Text className="font-bold text-maroon-700">{t('Back', 'मागे')}</Text>
      </Pressable>
      <View className="gap-2">
        <SectionTitle title={t('Parking Locations', 'पार्किंग ठिकाणे')} />
        <Text className="text-sm leading-5 text-warm-600">
          {t(
            'Choose a parking location and open directions in Google Maps.',
            'पार्किंगचे ठिकाण निवडा आणि Google Maps मध्ये दिशा उघडा.',
          )}
        </Text>
      </View>
      {loading ? (
        <View className="items-center py-10">
          <Text className="text-warm-500">Loading parking locations…</Text>
        </View>
      ) : null}
      {error ? (
        <EmptyState
          icon="map-marker-alert-outline"
          title="Parking information unavailable"
          body="Check your connection and try again."
          action="Try again"
          onAction={() => void load()}
        />
      ) : null}
      {!loading && !error && items.length === 0 ? (
        <EmptyState
          icon="parking"
          title="No parking locations available"
          body="Please check again later."
        />
      ) : null}
      <ScrollView className="flex-1" contentContainerClassName="gap-3 pb-8">
        {items.map((item) => {
          const showCrowd = festivalModeEnabled || !item.isFestivalSpecific;
          const status = badge[item.status];
          return (
            <View className="gap-3 rounded-2xl border border-warm-100 bg-white p-4" key={item.id}>
              <View className="flex-row items-start gap-3">
                <View className="h-11 w-11 items-center justify-center rounded-2xl bg-saffron-50">
                  <MaterialCommunityIcons color={ui.saffronDeep} name="car" size={24} />
                </View>
                <View className="flex-1">
                  <Text className="text-base font-extrabold text-warm-900">{item.name}</Text>
                  <Text className="mt-1 text-sm leading-5 text-warm-600">
                    {item.address || item.description || 'Tuljapur, Maharashtra'}
                  </Text>
                  {item.description && item.address ? (
                    <Text className="mt-1 text-xs text-warm-500">{item.description}</Text>
                  ) : null}
                </View>
              </View>
              {showCrowd ? (
                <View
                  className="self-start rounded-full px-3 py-1.5"
                  style={{ backgroundColor: status.background }}
                >
                  <View className="flex-row items-center gap-1.5">
                    <MaterialCommunityIcons
                      color={status.color}
                      name={status.icon as never}
                      size={16}
                    />
                    <Text className="text-xs font-bold" style={{ color: status.color }}>
                      {status.label}
                    </Text>
                  </View>
                </View>
              ) : null}
              <Pressable
                accessibilityRole="button"
                className="min-h-11 flex-row items-center justify-center gap-2 rounded-xl bg-maroon-700 px-4"
                onPress={() => void openMap(item.googleMapsLink)}
              >
                <MaterialCommunityIcons color="white" name="google-maps" size={20} />
                <Text className="font-bold text-white">Open in Google Maps</Text>
              </Pressable>
            </View>
          );
        })}
      </ScrollView>
    </AppScreen>
  );
}
