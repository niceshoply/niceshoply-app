import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useNavigation, useRuntime } from '../../../app/providers';
import { toUserMessage } from '../../../api/errors';
import { firstError } from '../../../shared/validation';
import { Button } from '../../../shared/ui/Button';
import { ErrorBanner } from '../../../shared/ui/Feedback';
import { Chip, Screen, SectionTitle } from '../../../shared/ui/Screen';
import { TextField } from '../../../shared/ui/TextField';
import { colors, spacing } from '../../../shared/ui/theme';
import { toAddressFormInput, validateAddressInput, type AddressFormInput } from '../addressValidation';

const EMPTY_FORM: AddressFormInput = {
  recipientName: '',
  phone: '',
  line1: '',
  line2: '',
  city: '',
  province: '',
  postalCode: '',
  countryCode: 'US',
  isDefault: false,
};

export function AddressFormScreen({ addressId }: { addressId?: string }) {
  const runtime = useRuntime();
  const nav = useNavigation();
  const existing = addressId ? runtime.addresses.getState().items.find((item) => item.id === addressId) : undefined;
  const [form, setForm] = useState<AddressFormInput>(() => (existing ? toAddressFormInput(existing) : EMPTY_FORM));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const update = (field: keyof AddressFormInput, value: string | boolean) => {
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  const save = async () => {
    const validation = validateAddressInput(form);
    if (!validation.ok) {
      setErrors(validation.errors);
      return;
    }
    setErrors({});
    setSubmitError(null);
    setSaving(true);
    try {
      if (addressId) await runtime.addresses.update(addressId, form);
      else await runtime.addresses.create(form);
      nav.back();
    } catch (error) {
      setSubmitError(toUserMessage(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Screen testID="address-form-screen">
      <Text style={styles.title}>{addressId ? '编辑地址' : '新增地址'}</Text>
      {submitError ? <ErrorBanner message={submitError} /> : null}
      {Object.keys(errors).length > 0 ? <ErrorBanner message={firstError(errors) ?? '请检查表单'} /> : null}
      <TextField label="收货人" value={form.recipientName} onChangeText={(text) => update('recipientName', text)} error={errors.recipientName} testID="address-recipient-input" />
      <TextField label="手机号（可选）" value={form.phone ?? ''} onChangeText={(text) => update('phone', text)} keyboardType="phone-pad" error={errors.phone} testID="address-phone-input" />
      <TextField label="详细地址" value={form.line1} onChangeText={(text) => update('line1', text)} error={errors.line1} testID="address-line1-input" />
      <TextField label="地址补充（可选）" value={form.line2 ?? ''} onChangeText={(text) => update('line2', text)} error={errors.line2} testID="address-line2-input" />
      <TextField label="城市" value={form.city} onChangeText={(text) => update('city', text)} error={errors.city} testID="address-city-input" />
      <TextField label="省份/州（可选）" value={form.province ?? ''} onChangeText={(text) => update('province', text)} error={errors.province} testID="address-province-input" />
      <TextField label="邮政编码（可选）" value={form.postalCode ?? ''} onChangeText={(text) => update('postalCode', text)} error={errors.postalCode} testID="address-postal-input" />
      <TextField label="国家/地区代码（2 位，如 US/CN）" value={form.countryCode} onChangeText={(text) => update('countryCode', text)} autoCapitalize="characters" error={errors.countryCode} testID="address-country-input" />
      <SectionTitle>默认地址</SectionTitle>
      <View style={styles.toggleRow}>
        <Chip
          label={form.isDefault ? '已设为默认地址' : '设为默认地址'}
          selected={Boolean(form.isDefault)}
          testID="address-default-toggle"
          onPress={() => update('isDefault', !form.isDefault)}
        />
      </View>
      <Button title={saving ? '保存中…' : '保存地址'} loading={saving} onPress={() => void save()} testID="address-save-button" />
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', color: colors.text, marginBottom: spacing.sm },
  toggleRow: { flexDirection: 'row', marginBottom: spacing.sm },
});
