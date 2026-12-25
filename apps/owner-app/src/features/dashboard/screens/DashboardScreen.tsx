import { MaterialCommunityIcons } from '@expo/vector-icons';
import { EmptyState } from '@tuljai/ui';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Image, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { ActivityIndicator, Button, Card, IconButton, Text, useTheme } from 'react-native-paper';

import { useConnectivity } from '../../../connectivity/connectivity-context';
import { useOwnerApp } from '../../../owner-ui/OwnerAppProvider';
import { ownerColors } from '../../../owner-ui/theme';
import { radius, spacing } from '../../../owner-ui/theme';
import { useRealtime } from '../../../realtime/realtime-provider';
import { useOwnerAnnouncements } from '../../announcements/hooks/useOwnerAnnouncements';
import { OwnerBookingCard } from '../../bookings/components/OwnerBookingCard';
import { useOwnerBookings } from '../../bookings/hooks/useOwnerBookings';
import { indiaDateKey } from '../../bookings/utils/booking-display';
import { getOwnerLodgeDetails } from '../../lodge-management/api/owner-amenities-api';
import { useAssignedLodges } from '../../lodges/hooks/useAssignedLodges';
import { useUnreadNotificationCount } from '../../notifications/hooks/useOwnerNotifications';
import { useRoomOperations } from '../../rooms/hooks/useRoomOperations';
import { useTonightAvailability } from '../../rooms/hooks/useTonightAvailability';
import { useOwnerFinanceSummary } from '../hooks/useOwnerFinanceSummary';
import { useReceptionSnapshot } from '../hooks/useReceptionSnapshot';

export function DashboardScreen() {
  const assignedLodges = useAssignedLodges();
  const roomBoard = useRoomOperations();
  const recent = useOwnerBookings(assignedLodges.selectedLodge?.id ?? null, null);
  const reception = useReceptionSnapshot();
  const announcements = useOwnerAnnouncements();
  const notifications = useUnreadNotificationCount();
  const { isOffline } = useConnectivity();
  const realtime = useRealtime();
  const router = useRouter();
  const theme = useTheme();
  const { tr } = useOwnerApp();
  const selectedLodge = assignedLodges.selectedLodge;
  const lodgeId = selectedLodge?.id ?? null;
  const finance = useOwnerFinanceSummary(lodgeId);
  const financeDashboard = finance.data?.dashboard;
  const todayBookings = useOwnerBookings(lodgeId, null, { createdOn: indiaDateKey(), limit: 1 });
  const availableTonight = useTonightAvailability(
    selectedLodge,
    roomBoard.roomTypes,
    !roomBoard.isLoading && !roomBoard.errorMessage,
    isOffline,
  );
  const online = !isOffline && realtime.connected;
  const [lodgeLocation, setLodgeLocation] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    setLodgeLocation(null);
    if (!lodgeId || isOffline) return;
    void getOwnerLodgeDetails(lodgeId)
      .then((lodge) => {
        if (current && lodge.address) {
          setLodgeLocation([lodge.address.city, lodge.address.state].filter(Boolean).join(', '));
        }
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [isOffline, lodgeId]);
  const cover = roomBoard.photos.find(
    (photo) => photo.isCover && photo.approvalStatus === 'APPROVED',
  );
  const overview = [
    {
      label: tr("Today's Bookings"),
      value:
        !todayBookings.isLoading && !todayBookings.errorMessage && !isOffline
          ? String(todayBookings.totalItems)
          : '—',
      icon: 'calendar-check-outline',
      onPress: () => router.push({ pathname: '/(app)/bookings', params: { period: 'booked-today' } }),
    },
    {
      label: tr('Available Rooms'),
      value: availableTonight?.toString() ?? '—',
      detail: tr('Tonight'),
      icon: 'bed-outline',
      onPress: () => router.push({ pathname: '/(app)/rooms', params: { tab: 'ROOMS' } }),
    },
    {
      label: tr("Today's Revenue"),
      value: formatMoney(financeDashboard?.todayRevenue.net),
      icon: 'cash-multiple',
      onPress: () => router.push({ pathname: '/(app)/reports', params: { view: 'today-revenue' } }),
    },
    {
      label: tr('Commission Pending'),
      value:
        finance.data?.reconciliation?.status === 'REVIEW_REQUIRED'
          ? tr('Under review')
          : formatMoney(financeDashboard?.fullOnlineCommissionPending),
      detail: tr('Full online payments'),
      icon: 'bank-transfer-in',
      onPress: () =>
        router.push({ pathname: '/(app)/reports', params: { view: 'online-commission' } }),
    },
  ] as const;
  const bellAlertCount = notifications.unreadCount;

  if (assignedLodges.isLoading && !selectedLodge) {
    return (
      <View style={[styles.center, { backgroundColor: theme.colors.background }]}>
        <ActivityIndicator animating size="large" />
        <Text variant="bodyMedium">{tr('Loading owner dashboard')}</Text>
      </View>
    );
  }

  if (!selectedLodge) {
    return (
      <View style={[styles.center, { backgroundColor: theme.colors.background }]}>
        <EmptyState
          title={tr(
            assignedLodges.errorMessage
              ? 'Could not load assigned lodges'
              : 'No lodge assigned yet',
          )}
          description={tr(
            assignedLodges.errorMessage ??
              'No lodge assigned yet. Please contact Tuljai Stays admin.',
          )}
          actionLabel={tr('Retry')}
          onActionPress={() => {
            void assignedLodges.refresh();
          }}
        />
      </View>
    );
  }

  return (
    <ScrollView
      contentContainerStyle={[styles.screen, { backgroundColor: theme.colors.background }]}
      refreshControl={
        <RefreshControl
          onRefresh={() => {
            void assignedLodges.refresh();
            void reception.refresh();
            void recent.refresh();
            void todayBookings.refresh();
            void roomBoard.refresh();
            void finance.refresh();
          }}
          refreshing={
            assignedLodges.isRefreshing ||
            todayBookings.isRefreshing ||
            roomBoard.isRefreshing ||
            finance.isRefreshing
          }
          tintColor={theme.colors.primary}
        />
      }
    >
      <View style={styles.presence} accessibilityLiveRegion="polite">
        <View style={[styles.presenceDot, online && styles.onlineDot]} />
        <Text variant="labelMedium">
          {online ? tr('Online') : isOffline ? tr('Offline') : tr('Connecting…')}
        </Text>
      </View>
      <View style={styles.header}>
        <View style={styles.lodgeAvatar}>
          {cover ? (
            <Image
              accessibilityLabel={selectedLodge.name}
              source={{ uri: cover.thumbnailUrl ?? cover.fileUrl }}
              style={{ width: 48, height: 48, borderRadius: 14 }}
            />
          ) : (
            <MaterialCommunityIcons
              color={ownerColors.primary}
              name="home-city-outline"
              size={28}
            />
          )}
        </View>
        <View style={styles.greeting}>
          <Text numberOfLines={1} variant="titleMedium">
            {selectedLodge.name}
          </Text>
          <Text style={{ color: theme.colors.onSurfaceVariant }} variant="bodySmall">
            {lodgeLocation ?? `${tr('Lodge owner')} · Tuljai Stays`}
          </Text>
        </View>
        <View style={styles.notificationIcon}>
          <IconButton
            accessibilityHint="Opens booking alerts and owner notifications."
            accessibilityLabel={`Open notifications, ${bellAlertCount} alerts`}
            icon="bell-outline"
            iconColor={theme.colors.primary}
            size={28}
            onPress={() => router.push('/(app)/notifications')}
          />
          {bellAlertCount ? (
            <View
              pointerEvents="none"
              style={[styles.badge, { backgroundColor: theme.colors.primary }]}
            >
              <Text style={{ color: theme.colors.onPrimary }} variant="labelSmall">
                {Math.min(bellAlertCount, 9)}
              </Text>
            </View>
          ) : null}
        </View>
      </View>

      <View style={styles.welcomeCard}>
        <View style={{ flex: 1, gap: 6 }}>
          <Text style={{ color: '#F2CCD6' }} variant="labelMedium">
            तुळजाई · TULJAI STAYS
          </Text>
          <Text style={{ color: '#FFFFFF', fontWeight: '700' }} variant="titleLarge">
            {tr('Welcome, Owner')}
          </Text>
          <Text style={{ color: '#F9E5EB' }} variant="bodySmall">
            {tr('Your lodge, at a glance.')}
          </Text>
        </View>
        <MaterialCommunityIcons color="#E6B8C5" name="temple-hindu" size={48} />
      </View>

      <View style={styles.statGrid}>
        {overview.map((item) => (
          <Card
            key={item.label}
            mode="outlined"
            style={styles.statCard}
            accessibilityRole="button"
            accessibilityLabel={`${item.label}, ${item.value}`}
            onPress={item.onPress}
          >
            <Card.Content style={styles.statContent}>
              <MaterialCommunityIcons color={ownerColors.primary} name={item.icon} size={23} />
              <Text style={{ color: ownerColors.text, fontWeight: '700' }} variant="titleLarge">
                {item.value}
              </Text>
              <Text style={{ color: ownerColors.muted }} variant="bodySmall">
                {item.label}
              </Text>
              {'detail' in item ? <Text variant="labelSmall">{item.detail}</Text> : null}
            </Card.Content>
          </Card>
        ))}
      </View>
      {finance.errorMessage && !isOffline ? (
        <Text style={{ color: theme.colors.error }} variant="bodySmall">
          {tr(finance.errorMessage)}
        </Text>
      ) : null}
      <Text variant="titleMedium">{tr('Quick Actions')}</Text>
      <View style={styles.quickGrid}>
        {(
          [
            {
              label: 'View Bookings',
              icon: 'calendar-check-outline',
              action: () => router.push('/(app)/bookings'),
            },
            {
              label: 'Scan QR',
              icon: 'qrcode-scan',
              action: () => router.push('/(app)/scan'),
            },
            {
              label: 'Rooms',
              icon: 'bed-outline',
              action: () => router.push({ pathname: '/(app)/rooms', params: { tab: 'ROOMS' } }),
            },
            {
              label: 'Lodge Profile',
              icon: 'home-city-outline',
              action: () => router.push('/(app)/profile'),
            },
          ] as const
        ).map((item) => (
          <Pressable
            accessibilityRole="button"
            key={item.label}
            onPress={item.action}
            android_ripple={{ color: ownerColors.blush }}
            style={styles.quickAction}
          >
            <View style={styles.actionIcon}>
              <MaterialCommunityIcons color={ownerColors.primary} name={item.icon} size={24} />
            </View>
            <Text style={{ textAlign: 'center', width: '100%' }} variant="labelSmall">
              {tr(item.label)}
            </Text>
          </Pressable>
        ))}
      </View>

      <View style={styles.header}>
        <Text style={{ flex: 1 }} variant="titleMedium">
          {tr('Recent Bookings')}
        </Text>
        <Button onPress={() => router.push('/(app)/bookings')}>{tr('View All')}</Button>
      </View>
      {recent.isLoading ? <ActivityIndicator /> : null}
      {recent.errorMessage ? (
        <Text style={{ color: theme.colors.error }}>{recent.errorMessage}</Text>
      ) : null}
      {!recent.isLoading && !recent.errorMessage && recent.data.length === 0 ? (
        <Text style={{ color: ownerColors.muted }}>{tr('No bookings yet.')}</Text>
      ) : null}
      {recent.data.slice(0, 3).map((booking) => (
        <OwnerBookingCard
          key={booking.id}
          booking={booking}
          onOpen={(item) =>
            router.push({ pathname: '/(app)/bookings/[id]', params: { id: item.id } })
          }
        />
      ))}

      <Text variant="titleMedium">{tr('Reception & Finances')}</Text>
      <View style={styles.statusRow}>
        <Button icon="qrcode-scan" mode="contained" onPress={() => router.push('/(app)/scan')}>
          {tr('Scan QR')}
        </Button>
        <Button
          icon="calendar-clock-outline"
          mode="outlined"
          onPress={() => router.push('/(app)/upcoming')}
        >
          {tr('Upcoming Stays')}
        </Button>
      </View>
      {announcements.emergencyAnnouncement ? (
        <Card mode="contained" style={styles.card}>
          <Card.Content style={styles.cardContent}>
            <Text style={{ color: theme.colors.primary }} variant="titleMedium">
              {tr('Emergency Announcement')}
            </Text>
            <Text variant="bodyLarge">{announcements.emergencyAnnouncement.title}</Text>
            <Text variant="bodyMedium">{announcements.emergencyAnnouncement.body}</Text>
            <Button mode="contained-tonal" onPress={() => router.push('/(app)/announcements')}>
              {tr('View Announcements')}
            </Button>
          </Card.Content>
        </Card>
      ) : null}

      <Button
        icon="bank-transfer-in"
        mode="outlined"
        onPress={() =>
          router.push({ pathname: '/(app)/reports', params: { view: 'revenue-settlements' } })
        }
      >
        {tr('Revenue Settlements')}
      </Button>

      <Card mode="outlined" style={styles.card}>
        <Card.Content style={styles.cardContent}>
          <Text variant="titleMedium">{tr('Reception Snapshot')}</Text>
          {reception.isLoading ? (
            <ActivityIndicator />
          ) : reception.errorMessage ? (
            <Text style={{ color: theme.colors.error }}>{reception.errorMessage}</Text>
          ) : (
            <>
              <ReceptionRows title={tr("Today's Check-ins")} registers={reception.todayCheckIns} />
              <ReceptionRows
                title={tr("Today's Check-outs")}
                registers={reception.todayCheckOuts}
              />
              <ReceptionRows
                title={tr('Upcoming Check-outs')}
                registers={reception.upcomingCheckOuts}
              />
            </>
          )}
        </Card.Content>
      </Card>

      <View style={styles.actions}>
        <Button
          accessibilityHint="Opens arrivals, departures, and guest register summary."
          accessibilityLabel="Open register dashboard"
          icon="book-open-variant"
          mode="contained-tonal"
          onPress={() => router.push('/(app)/register-dashboard')}
        >
          {tr('Register Dashboard')}
        </Button>
        <Button
          accessibilityHint="Opens room status and gallery management."
          accessibilityLabel="Open room management"
          icon="bed-outline"
          mode="contained-tonal"
          onPress={() => router.push('/(app)/rooms')}
        >
          {tr('Manage Rooms')}
        </Button>
      </View>
    </ScrollView>
  );
}

function ReceptionRows({
  registers,
  title,
}: {
  registers: Array<{
    expectedCheckoutAt: string | null;
    primaryGuestName: string;
    roomNumber: string | null;
  }>;
  title: string;
}) {
  const { tr } = useOwnerApp();
  return (
    <View style={styles.receptionBlock}>
      <Text variant="titleSmall">{title}</Text>
      {registers.length === 0 ? <Text variant="bodySmall">{tr('No guests yet.')}</Text> : null}
      {registers.map((register) => (
        <Text
          key={`${title}-${register.primaryGuestName}-${register.roomNumber}`}
          variant="bodySmall"
        >
          {register.primaryGuestName} - Room {register.roomNumber ?? 'Assigned'} -{' '}
          {register.expectedCheckoutAt
            ? new Date(register.expectedCheckoutAt).toLocaleString('en-IN')
            : 'Time not set'}
        </Text>
      ))}
    </View>
  );
}

function formatMoney(value: string | undefined) {
  return value === undefined
    ? '—'
    : Number(value).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
}

const styles = StyleSheet.create({
  lodgeAvatar: {
    width: 48,
    height: 48,
    borderRadius: 14,
    backgroundColor: ownerColors.blush,
    alignItems: 'center',
    justifyContent: 'center',
  },
  welcomeCard: {
    backgroundColor: ownerColors.primary,
    borderRadius: 20,
    padding: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  quickGrid: { flexDirection: 'row', justifyContent: 'space-between', gap: 6 },
  quickAction: {
    width: '23%',
    minWidth: 0,
    minHeight: 108,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: ownerColors.border,
    borderRadius: 12,
    padding: 6,
  },
  actionIcon: { backgroundColor: ownerColors.blush, borderRadius: 12, padding: 10 },
  actions: {
    gap: spacing.md,
  },
  badge: {
    alignItems: 'center',
    borderRadius: radius.full,
    height: 20,
    justifyContent: 'center',
    position: 'absolute',
    right: 0,
    top: 0,
    width: 20,
  },
  card: {
    borderRadius: radius.sm,
  },
  cardContent: {
    gap: spacing.sm,
  },
  center: {
    alignItems: 'center',
    flex: 1,
    gap: spacing.md,
    justifyContent: 'center',
    padding: spacing.lg,
  },
  greeting: {
    flex: 1,
    gap: spacing.xs,
    minWidth: 0,
  },
  header: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: spacing.md,
    justifyContent: 'space-between',
  },
  notificationIcon: {
    alignItems: 'center',
    borderRadius: radius.full,
    height: 48,
    justifyContent: 'center',
    position: 'relative',
    width: 48,
  },
  receptionBlock: {
    gap: spacing.xs,
  },
  screen: {
    flexGrow: 1,
    gap: spacing.lg,
    padding: spacing.lg,
  },
  statCard: {
    borderRadius: radius.sm,
    flexBasis: '47%',
    flexGrow: 1,
  },
  statContent: {
    gap: spacing.xs,
    minHeight: 96,
  },
  statGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.md,
  },
  presence: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6 },
  presenceDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: ownerColors.muted },
  onlineDot: { backgroundColor: '#26724B' },
  statusRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
});
