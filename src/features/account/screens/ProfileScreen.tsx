import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useNavigation, useRuntime } from '../../../app/providers';
import { toUserMessage } from '../../../api/errors';
import type { CustomerProfile } from '../../../api/types';
import { maskEmail } from '../../../shared/format';
import { Button } from '../../../shared/ui/Button';
import { ErrorBanner, LoadingView, Notice } from '../../../shared/ui/Feedback';
import { Card, Screen } from '../../../shared/ui/Screen';
import { TextField } from '../../../shared/ui/TextField';
import { colors, spacing } from '../../../shared/ui/theme';

export function ProfileScreen() {
  const runtime = useRuntime();
  const nav = useNavigation();
  const authenticated = runtime.sessionManager.isAuthenticated();
  const [profile, setProfile] = useState<CustomerProfile | null>(runtime.sessionManager.getSession()?.customer ?? null);
  const [name, setName] = useState(profile?.name ?? '');
  const [phone, setPhone] = useState(profile?.phone ?? '');
  const [loading, setLoading] = useState(authenticated);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    if (!authenticated) return;
    setLoading(true);
    setError(null);
    try {
      const loaded = await runtime.account.getProfile();
      setProfile(loaded);
      setName(loaded.name);
      setPhone(loaded.phone ?? '');
    } catch (err) {
      setError(toUserMessage(err));
    } finally {
      setLoading(false);
    }
  }, [runtime, authenticated]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const updated = await runtime.account.updateProfile({ name, phone });
      setProfile(updated);
      await runtime.sessionManager.updateCustomer(updated);
      setMessage('资料已更新');
    } catch (err) {
      setError(toUserMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const logout = async () => {
    await runtime.auth.logout();
    nav.reset({ name: 'Home' });
  };

  if (!authenticated) {
    return (
      <Screen testID="profile-screen">
        <Notice text="登录后管理个人资料与收货地址" />
        <Button title="去登录" testID="profile-login-button" onPress={() => nav.navigate({ name: 'Login' })} />
      </Screen>
    );
  }

  return (
    <Screen testID="profile-screen">
      <Text style={styles.title}>我的</Text>
      {loading && !profile ? <LoadingView text="正在加载资料…" /> : null}
      {error ? <ErrorBanner message={error} onRetry={() => void load()} /> : null}
      {message ? <Notice tone="success" text={message} /> : null}
      {profile ? (
        <Card>
          <Text style={styles.name}>{profile.name}</Text>
          <Text style={styles.muted}>{maskEmail(profile.email)}</Text>
          <Text style={styles.muted}>
            语言：{profile.locale || runtime.config.locale} · 币种：{profile.currency || runtime.config.currency}
          </Text>
        </Card>
      ) : null}
      <TextField label="姓名" value={name} onChangeText={setName} testID="profile-name-input" />
      <TextField label="手机号" value={phone} onChangeText={setPhone} keyboardType="phone-pad" testID="profile-phone-input" />
      <Button title={saving ? '保存中…' : '保存资料'} loading={saving} onPress={() => void save()} testID="profile-save-button" />
      <View style={styles.gap} />
      <Button title="收货地址" variant="secondary" testID="profile-addresses-button" onPress={() => nav.navigate({ name: 'Addresses' })} />
      <Button title="设置与隐私" variant="secondary" testID="profile-settings-button" onPress={() => nav.navigate({ name: 'Settings' })} />
      <Button title="退出登录" variant="danger" testID="profile-logout-button" onPress={() => void logout()} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', color: colors.text, marginBottom: spacing.sm },
  name: { fontSize: 16, fontWeight: '600', color: colors.text },
  muted: { color: colors.muted, fontSize: 13, marginTop: spacing.xs },
  gap: { height: spacing.sm },
});
