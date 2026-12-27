import type {
  SettlementAccount,
  SettlementBankAccountType,
  UpdateSettlementAccount,
} from '@tuljai/types';
import { AppScreen } from '@tuljai/ui';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import {
  ActivityIndicator,
  Button,
  Card,
  Chip,
  IconButton,
  SegmentedButtons,
  Text,
  TextInput,
} from 'react-native-paper';

import { useAuth } from '../../../auth/auth-context';
import { FormErrorBanner } from '../../../components/FormErrorBanner';
import { ownerColors, radius, spacing } from '../../../owner-ui/theme';
import {
  getSettlementAccount,
  revealSettlementAccountNumber,
  updateSettlementAccount,
} from '../api/settlement-account-api';

const emptyBank = {
  accountHolderName: '',
  bankName: '',
  ifsc: '',
  accountNumber: '',
  confirmAccountNumber: '',
  accountType: 'SAVINGS' as SettlementBankAccountType,
};
const accountTypes = [
  { value: 'SAVINGS', label: 'Savings' },
  { value: 'CURRENT', label: 'Current' },
  { value: 'OTHER', label: 'Other' },
];

export function SettlementAccountScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const isOwner = user?.roles.includes('OWNER') ?? false;
  const [account, setAccount] = useState<SettlementAccount | null>(null);
  const [bank, setBank] = useState(emptyBank);
  const [upiId, setUpiId] = useState('');
  const [editBank, setEditBank] = useState(false);
  const [editUpi, setEditUpi] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [showDraft, setShowDraft] = useState(false);
  const active = useRef(false);
  const revision = useRef(0);
  const request = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const hideNumber = useCallback(() => {
    clearTimeout(timer.current);
    setRevealed(null);
    setShowDraft(false);
  }, []);

  const apply = useCallback(
    (saved: SettlementAccount | null) => {
      hideNumber();
      setAccount(saved);
      setBank(saved?.bank ? { ...emptyBank, ...saved.bank } : emptyBank);
      setUpiId(saved?.upiId ?? '');
      setEditBank(false);
      setEditUpi(false);
      setLoaded(true);
    },
    [hideNumber],
  );

  const load = useCallback(async () => {
    const rev = ++revision.current;
    setLoading(true);
    setLoaded(false);
    setError(null);
    try {
      const data = await getSettlementAccount();
      if (revision.current === rev && active.current) apply(data.account);
    } catch (failure) {
      if (revision.current === rev && active.current) {
        setError(
          failure instanceof Error ? failure.message : 'Settlement details could not be loaded.',
        );
      }
    } finally {
      if (revision.current === rev && active.current) setLoading(false);
    }
  }, [apply]);

  useFocusEffect(
    useCallback(() => {
      if (!isOwner) return;
      active.current = true;
      setNotice(null);
      void load();
      return () => {
        active.current = false;
        revision.current++;
        hideNumber();
        setAccount(null);
        setBank(emptyBank);
        setUpiId('');
        setEditBank(false);
        setEditUpi(false);
      };
    }, [hideNumber, isOwner, load, user?.id]),
  );

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') hideNumber();
    });
    return () => subscription.remove();
  }, [hideNumber]);

  async function run(action: (rev: number) => Promise<void>) {
    if (request.current) return;
    request.current = true;
    setSaving(true);
    setError(null);
    setNotice(null);
    const rev = revision.current;
    try {
      await action(rev);
    } catch (failure) {
      if (active.current && revision.current === rev)
        setError(failure instanceof Error ? failure.message : 'Unable to complete the request.');
    } finally {
      request.current = false;
      setSaving(false);
    }
  }

  function save() {
    const input: UpdateSettlementAccount = { revision: account?.revision ?? null };
    if (editBank) {
      input.bank = {
        accountHolderName: bank.accountHolderName.trim(),
        bankName: bank.bankName.trim(),
        ifsc: bank.ifsc.trim(),
        accountType: bank.accountType,
        accountNumber: bank.accountNumber.trim(),
        confirmAccountNumber: bank.confirmAccountNumber.trim(),
      };
    }
    if (editUpi) input.upiId = upiId.trim();
    void run(async (rev) => {
      const saved = await updateSettlementAccount(input);
      if (active.current && revision.current === rev) {
        apply(saved);
        setNotice('Settlement details saved.');
      }
    });
  }

  function showAccountNumber() {
    if (revealed) {
      hideNumber();
      return;
    }
    if (!account) return;
    void run(async (rev) => {
      const result = await revealSettlementAccountNumber(account.revision);
      if (active.current && revision.current === rev && AppState.currentState === 'active') {
        setRevealed(result.accountNumber);
        timer.current = setTimeout(hideNumber, 30_000);
      }
    });
  }

  function cancelEdit() {
    setError(null);
    apply(account);
  }

  return (
    <AppScreen scrollable style={styles.screen}>
      <View style={styles.header}>
        <IconButton accessibilityLabel="Back" icon="arrow-left" onPress={() => router.back()} />
        <Text variant="headlineSmall" style={styles.heading}>
          Settlement Account
        </Text>
      </View>
      {!isOwner ? (
        <Text>Owner access is required.</Text>
      ) : loading ? (
        <ActivityIndicator accessibilityLabel="Loading settlement details" />
      ) : (
        <>
          <FormErrorBanner message={error} />
          {notice ? <Text accessibilityLiveRegion="polite">{notice}</Text> : null}
          {loaded ? (
            <>
              {!account ? (
                <Text style={styles.muted}>
                  Add a bank account or UPI ID to receive lodge settlements.
                </Text>
              ) : (
                <Text style={styles.muted}>
                  Last updated{' '}
                  {new Date(account.updatedAt).toLocaleDateString('en-IN', {
                    timeZone: 'Asia/Kolkata',
                  })}
                </Text>
              )}
              {account?.hasProcessingPayout ? (
                <Text style={styles.muted}>
                  A payout is in progress. Updated details apply to future settlements. The payout
                  in progress uses its original destination.
                </Text>
              ) : null}
              <Card mode="outlined" style={styles.card}>
                <Card.Content style={styles.cardContent}>
                  <View style={styles.header}>
                    <Text variant="titleMedium" style={styles.heading}>
                      Bank Account
                    </Text>
                    {account?.bank ? <Chip compact>Added</Chip> : null}
                  </View>
                  {editBank ? (
                    <>
                      <TextInput
                        mode="outlined"
                        label="Account holder name"
                        accessibilityLabel="Account holder name"
                        maxLength={120}
                        disabled={saving}
                        value={bank.accountHolderName}
                        onChangeText={(accountHolderName) =>
                          setBank((current) => ({ ...current, accountHolderName }))
                        }
                      />
                      <TextInput
                        mode="outlined"
                        label="Bank name"
                        accessibilityLabel="Bank name"
                        maxLength={100}
                        disabled={saving}
                        value={bank.bankName}
                        onChangeText={(bankName) =>
                          setBank((current) => ({ ...current, bankName }))
                        }
                      />
                      <TextInput
                        mode="outlined"
                        label="Bank account number"
                        accessibilityLabel="Bank account number"
                        autoComplete="off"
                        importantForAutofill="no"
                        keyboardType="number-pad"
                        secureTextEntry={!showDraft}
                        maxLength={24}
                        disabled={saving}
                        value={bank.accountNumber}
                        placeholder={
                          account?.bank ? `•••• ${account.bank.accountLast4}` : undefined
                        }
                        onChangeText={(accountNumber) =>
                          setBank((current) => ({ ...current, accountNumber }))
                        }
                        right={
                          <TextInput.Icon
                            accessibilityLabel={
                              showDraft
                                ? 'Hide entered account number'
                                : 'Show entered account number'
                            }
                            icon={showDraft ? 'eye-off' : 'eye'}
                            onPress={() => setShowDraft(!showDraft)}
                          />
                        }
                      />
                      <TextInput
                        mode="outlined"
                        label="Confirm bank account number"
                        accessibilityLabel="Confirm bank account number"
                        autoComplete="off"
                        importantForAutofill="no"
                        keyboardType="number-pad"
                        secureTextEntry={!showDraft}
                        maxLength={24}
                        disabled={saving}
                        value={bank.confirmAccountNumber}
                        onChangeText={(confirmAccountNumber) =>
                          setBank((current) => ({ ...current, confirmAccountNumber }))
                        }
                      />
                      {account?.bank ? (
                        <Text style={styles.muted}>
                          Leave both number fields blank to keep your saved account number.
                        </Text>
                      ) : null}
                      <TextInput
                        mode="outlined"
                        label="IFSC code"
                        accessibilityLabel="IFSC code"
                        autoCapitalize="characters"
                        autoCorrect={false}
                        maxLength={20}
                        disabled={saving}
                        value={bank.ifsc}
                        onChangeText={(ifsc) => setBank((current) => ({ ...current, ifsc }))}
                      />
                      <Text variant="labelLarge">Settlement account type</Text>
                      <SegmentedButtons
                        value={bank.accountType}
                        buttons={accountTypes.map((type) => ({ ...type, disabled: saving }))}
                        onValueChange={(accountType) =>
                          setBank((current) => ({
                            ...current,
                            accountType: accountType as SettlementBankAccountType,
                          }))
                        }
                      />
                    </>
                  ) : account?.bank ? (
                    <>
                      <Text>{account.bank.accountHolderName}</Text>
                      <Text>
                        {account.bank.bankName} ·{' '}
                        {
                          accountTypes.find((type) => type.value === account.bank?.accountType)
                            ?.label
                        }
                      </Text>
                      <Text selectable={false}>
                        {revealed ?? `•••• ${account.bank.accountLast4}`}
                      </Text>
                      <Text>IFSC {account.bank.ifsc}</Text>
                      <Button compact mode="outlined" disabled={saving} onPress={showAccountNumber}>
                        {revealed ? 'Hide account number' : 'Show account number'}
                      </Button>
                    </>
                  ) : null}
                  {!editBank ? (
                    <Button
                      mode="text"
                      disabled={saving}
                      onPress={() => {
                        hideNumber();
                        setEditBank(true);
                      }}
                    >
                      {account?.bank ? 'Edit bank details' : 'Add bank account'}
                    </Button>
                  ) : null}
                </Card.Content>
              </Card>
              <Card mode="outlined" style={styles.card}>
                <Card.Content style={styles.cardContent}>
                  <View style={styles.header}>
                    <Text variant="titleMedium" style={styles.heading}>
                      UPI Account
                    </Text>
                    {account?.upiId ? <Chip compact>Added</Chip> : null}
                  </View>
                  {editUpi ? (
                    <TextInput
                      mode="outlined"
                      label="UPI ID"
                      accessibilityLabel="UPI ID"
                      placeholder="name@bank"
                      autoCapitalize="none"
                      autoCorrect={false}
                      importantForAutofill="no"
                      autoComplete="off"
                      maxLength={150}
                      disabled={saving}
                      value={upiId}
                      onChangeText={setUpiId}
                    />
                  ) : (
                    <>
                      {account?.upiId ? <Text>{account.upiId}</Text> : null}
                      <Button
                        mode="text"
                        disabled={saving}
                        onPress={() => {
                          hideNumber();
                          setEditUpi(true);
                        }}
                      >
                        {account?.upiId ? 'Edit UPI details' : 'Add UPI account'}
                      </Button>
                    </>
                  )}
                </Card.Content>
              </Card>
              {editBank || editUpi ? (
                <>
                  <Button mode="contained" loading={saving} disabled={saving} onPress={save}>
                    {account ? 'Update Details' : 'Save Details'}
                  </Button>
                  <Button disabled={saving} onPress={cancelEdit}>
                    Cancel changes
                  </Button>
                </>
              ) : null}
            </>
          ) : (
            <Button mode="outlined" onPress={() => void load()}>
              Reload settlement details
            </Button>
          )}
          <Button
            mode="outlined"
            icon="history"
            disabled={saving}
            onPress={() =>
              router.push({ pathname: '/(app)/reports', params: { view: 'revenue-settlements' } })
            }
          >
            Settlement History
          </Button>
        </>
      )}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  screen: { padding: spacing.lg, gap: spacing.md },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  heading: { flex: 1 },
  card: { borderRadius: radius.sm },
  cardContent: { gap: spacing.sm },
  muted: { color: ownerColors.muted },
});
