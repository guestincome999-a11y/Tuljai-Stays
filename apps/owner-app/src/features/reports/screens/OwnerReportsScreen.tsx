import { Redirect, useLocalSearchParams } from 'expo-router';
import { RefreshControl, ScrollView, StyleSheet } from 'react-native';
import { ActivityIndicator, Card, Text, useTheme } from 'react-native-paper';

import { FormErrorBanner } from '../../../components/FormErrorBanner';
import { useOwnerApp } from '../../../owner-ui/OwnerAppProvider';
import { radius, spacing } from '../../../owner-ui/theme';
import { useOwnerFinanceSummary } from '../../dashboard/hooks/useOwnerFinanceSummary';
import { useAssignedLodges } from '../../lodges/hooks/useAssignedLodges';

import { OwnerFinanceScreen } from './OwnerFinanceScreen';

export function OwnerReportsScreen() {
  const { view } = useLocalSearchParams<{ view?: string }>();
  if (view === 'revenue-settlements') return <OwnerFinanceScreen mode="revenue" />;
  if (view === 'today-revenue') return <TodayRevenueDetails />;
  return <Redirect href="/(app)/dashboard" />;
}

function TodayRevenueDetails() {
  const { selectedLodge } = useAssignedLodges();
  const finance = useOwnerFinanceSummary(selectedLodge?.id ?? null);
  const theme = useTheme();
  const { tr } = useOwnerApp();
  const revenue = finance.data?.dashboard?.todayRevenue;
  const money = (value: string) =>
    Number(value).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });

  return (
    <ScrollView
      contentContainerStyle={[styles.screen, { backgroundColor: theme.colors.background }]}
      refreshControl={
        <RefreshControl
          refreshing={finance.isRefreshing}
          onRefresh={() => void finance.refresh()}
        />
      }
    >
      <Text variant="headlineSmall">{tr("Today's Revenue")}</Text>
      {selectedLodge ? <Text variant="bodyMedium">{selectedLodge.name}</Text> : null}
      {finance.isLoading ? <ActivityIndicator /> : null}
      <FormErrorBanner
        message={
          finance.errorMessage ||
          (!finance.isLoading && finance.data && !revenue
            ? tr('This financial breakdown is currently unavailable.')
            : null)
        }
      />
      {revenue ? (
        <Card mode="outlined" style={styles.card}>
          <Card.Content style={styles.cardContent}>
            <Text variant="headlineSmall">{money(revenue.net)}</Text>
            <Text>
              {tr('Online payments')} · {money(revenue.online)}
            </Text>
            <Text>
              {tr('Payments at the lodge')} · {money(revenue.atLodge)}
            </Text>
            <Text>
              {tr('Refunds')} · {money(revenue.refunds)}
            </Text>
            <Text variant="bodySmall">
              {tr('Payments and refunds recorded today in India time.')}
            </Text>
          </Card.Content>
        </Card>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flexGrow: 1, gap: spacing.md, padding: spacing.lg },
  card: { borderRadius: radius.sm },
  cardContent: { gap: spacing.md },
});
