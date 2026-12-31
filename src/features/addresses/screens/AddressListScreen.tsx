import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useNavigation, useRuntime } from '../../../app/providers';
import { toUserMessage } from '../../../api/errors';
import { Button } from '../../../shared/ui/Button';
import { EmptyState, ErrorBanner, LoadingView } from '../../../shared/ui/Feedback';
import { Card, Screen } from '../../../shared/ui/Screen';
import { colors, spacing } from '../../../shared/ui/theme';
import type { AddressState } from '../addressState';
import { formatAddressLine } from '../addressValidation';

export function AddressListScreen() {
  const runtime = useRuntime();
  const nav = useNavigation();
  const [state, setState] = useState<AddressState>(runtime.addresses.getState());
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => runtime.addresses.subscribe(setState), [runtime]);
  useEffect(() => {
    void runtime.addresses.load().catch(() => undefined);
  }, [runtime]);

  const run = async (action: () => Promise<unknown>) => {
    setActionError(null);
    try {
      await action();
    } catch (error) {
      setActionError(toUserMessage(error));
    }
  };

  return (
    <Screen testID="addresses-screen">
      <Text style={styles.title}>收货地址</Text>
      {state.status === 'loading' && state.items.length === 0 ? <LoadingView text="正在加载地址…" /> : null}
      {state.error ? <ErrorBanner message={state.error} onRetry={() => void runtime.addresses.load().catch(() => undefined)} /> : null}
      {actionError ? <ErrorBanner message={actionError} /> : null}
      {state.status === 'ready' && state.items.length === 0 ? <EmptyState title="还没有收货地址" hint="新增一个地址，下单时就可以直接选择" /> : null}
      {state.items.map((address) => (
        <Card key={address.id} testID={`address-card-${address.id}`}>
          <Text style={styles.addressText}>{formatAddressLine(address)}</Text>
          {address.is_default ? <Text style={styles.defaultTag}>默认地址</Text> : null}
          <View style={styles.actions}>
            <Button title="编辑" variant="secondary" disabled={state.saving} testID={`address-edit-${address.id}`} onPress={() => nav.navigate({ name: 'AddressForm', addressId: address.id })} />
            {!address.is_default ? (
              <Button
                title="设为默认"
                variant="secondary"
                disabled={state.saving}
                testID={`address-set-default-${address.id}`}
                onPress={() => void run(() => runtime.addresses.setDefault(address))}
              />
            ) : null}
            <Button
              title="删除"
              variant="secondary"
              disabled={state.saving}
              testID={`address-delete-${address.id}`}
              onPress={() => void run(() => runtime.addresses.remove(address.id))}
            />
          </View>
        </Card>
      ))}
      <Button title="新增地址" testID="address-add-button" onPress={() => nav.navigate({ name: 'AddressForm' })} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', color: colors.text, marginBottom: spacing.sm },
  addressText: { color: colors.text, fontSize: 14 },
  defaultTag: { color: colors.primary, fontWeight: '600', fontSize: 12, marginTop: spacing.xs },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginTop: spacing.sm },
});
