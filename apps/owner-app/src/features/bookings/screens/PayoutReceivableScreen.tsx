import { useRouter } from 'expo-router';
import { FlatList, StyleSheet, View } from 'react-native';
import { ActivityIndicator, Button, IconButton, Text, useTheme } from 'react-native-paper';

import { FormErrorBanner } from '../../../components/FormErrorBanner';
import { useOwnerApp } from '../../../owner-ui/OwnerAppProvider';
import { spacing } from '../../../owner-ui/theme';
import { useAssignedLodges } from '../../lodges/hooks/useAssignedLodges';
import { OwnerBookingCard } from '../components/OwnerBookingCard';
import { usePayoutReceivables } from '../hooks/usePayoutReceivables';
import { formatPaise } from '../utils/booking-display';

export function PayoutReceivableScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { tr } = useOwnerApp();
  const lodges = useAssignedLodges();
  const lodge = lodges.selectedLodge;
  const payouts = usePayoutReceivables(lodge?.id ?? null);
  const loading = lodges.isLoading || payouts.isLoading;
  const error = lodge ? payouts.error : lodges.errorMessage;

  function refresh() {
    if (lodge) void payouts.refresh();
    else void lodges.refresh();
  }

  return (
    <FlatList
      contentContainerStyle={styles.list}
      data={payouts.data?.items ?? []}
      keyExtractor={({ booking }) => booking.id}
      onRefresh={refresh}
      refreshing={payouts.isRefreshing || lodges.isRefreshing}
      ItemSeparatorComponent={Separator}
      ListHeaderComponent={
        <View style={styles.header}>
          <View style={styles.titleRow}>
            <IconButton
              accessibilityLabel={tr('Back')}
              icon="arrow-left"
              onPress={() => {
                if (router.canGoBack()) router.back();
                else router.replace('/(app)/dashboard');
              }}
            />
            <Text style={styles.title} variant="headlineSmall">
              {tr('Payout Receivable')}
            </Text>
          </View>
          {lodge ? <Text variant="titleMedium">{lodge.name}</Text> : null}
          <Text style={{ color: theme.colors.onSurfaceVariant }} variant="bodyMedium">
            {tr('Remaining balances guests owe at the lodge after paying an online advance.')}
          </Text>
          {payouts.data ? (
            <Text variant="headlineMedium">{formatPaise(payouts.data.totalPaise)}</Text>
          ) : null}
        </View>
      }
      ListEmptyComponent={
        loading ? (
          <ActivityIndicator />
        ) : error ? (
          <View style={styles.header}>
            <FormErrorBanner message={tr(error)} />
            <Button onPress={refresh}>{tr('Retry')}</Button>
          </View>
        ) : (
          <Text variant="titleMedium">
            {tr(lodge ? 'No guest balances to collect' : 'No lodge assigned yet')}
          </Text>
        )
      }
      renderItem={({ item }) => (
        <OwnerBookingCard
          balanceDuePaise={item.balancePaise}
          booking={item.booking}
          onOpen={(booking) =>
            router.push({ pathname: '/(app)/bookings/[id]', params: { id: booking.id } })
          }
        />
      )}
    />
  );
}

function Separator() {
  return <View style={styles.separator} />;
}

const styles = StyleSheet.create({
  list: { flexGrow: 1, padding: spacing.lg },
  header: { gap: spacing.sm, marginBottom: spacing.lg },
  titleRow: { alignItems: 'center', flexDirection: 'row' },
  title: { flex: 1 },
  separator: { height: spacing.sm },
});
