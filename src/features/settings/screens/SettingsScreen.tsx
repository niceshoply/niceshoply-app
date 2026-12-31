import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useRuntime } from '../../../app/providers';
import { toUserMessage } from '../../../api/errors';
import { firstError } from '../../../shared/validation';
import { Button } from '../../../shared/ui/Button';
import { ErrorBanner, Notice } from '../../../shared/ui/Feedback';
import { Chip, Screen } from '../../../shared/ui/Screen';
import { colors, spacing } from '../../../shared/ui/theme';
import { getLegalLinks, openLegalPage } from '../compliance';
import { SUPPORTED_CURRENCIES, SUPPORTED_LANGUAGES, validateSettingsPreferences } from '../settings';

export function SettingsScreen() {
  const runtime = useRuntime();
  const [locale, setLocale] = useState(runtime.config.locale);
  const [currency, setCurrency] = useState(runtime.config.currency);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const customer = runtime.sessionManager.getSession()?.customer;
    if (customer?.locale) setLocale(customer.locale);
    if (customer?.currency) setCurrency(customer.currency);
  }, [runtime]);

  const links = getLegalLinks(runtime.config);

  const save = async () => {
    setMessage(null);
    setError(null);
    const validation = validateSettingsPreferences({ locale, currency });
    if (!validation.ok) {
      setError(firstError(validation.errors) ?? '偏好设置不合法');
      return;
    }
    setBusy(true);
    try {
      if (runtime.sessionManager.isAuthenticated()) {
        const updated = await runtime.account.updateProfile(validation.value);
        await runtime.sessionManager.updateCustomer(updated);
        setMessage('偏好已保存并同步到账号');
      } else {
        setMessage('偏好已保存（登录后将同步到账号）');
      }
    } catch (err) {
      setError(toUserMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const open = async (url: string) => {
    setError(null);
    try {
      await openLegalPage(runtime.platform.linking, url);
    } catch (err) {
      setError(toUserMessage(err));
    }
  };

  const compliance = async (kind: 'account_deletion' | 'data_export') => {
    setMessage(null);
    const result = kind === 'account_deletion' ? await runtime.compliance.requestAccountDeletion() : await runtime.compliance.requestDataExport();
    setMessage(result.message);
  };

  return (
    <Screen testID="settings-screen">
      <Text style={styles.title}>设置与隐私</Text>
      {message ? <Notice tone="success" text={message} /> : null}
      {error ? <ErrorBanner message={error} /> : null}

      <Text style={styles.section}>语言</Text>
      <View style={styles.chips}>
        {SUPPORTED_LANGUAGES.map((item) => (
          <Chip key={item.code} label={item.label} selected={locale === item.code} onPress={() => setLocale(item.code)} testID={`settings-locale-${item.code}`} />
        ))}
      </View>

      <Text style={styles.section}>币种</Text>
      <View style={styles.chips}>
        {SUPPORTED_CURRENCIES.map((code) => (
          <Chip key={code} label={code} selected={currency === code} onPress={() => setCurrency(code)} testID={`settings-currency-${code}`} />
        ))}
      </View>
      <Button title={busy ? '保存中…' : '保存偏好'} loading={busy} onPress={() => void save()} testID="settings-save-button" />

      <Text style={styles.section}>隐私与合规</Text>
      <Button title="隐私政策" variant="secondary" testID="settings-privacy-button" onPress={() => void open(links.privacyPolicyUrl)} />
      <Button title="服务条款" variant="secondary" testID="settings-terms-button" onPress={() => void open(links.termsUrl)} />
      <Button title="联系客服" variant="secondary" testID="settings-support-button" onPress={() => void open(links.supportUrl)} />
      <Button title="账号注销" variant="secondary" testID="settings-delete-account-button" onPress={() => void compliance('account_deletion')} />
      <Button title="数据导出" variant="secondary" testID="settings-export-data-button" onPress={() => void compliance('data_export')} />
      <Text style={styles.hint}>账号注销与数据导出为合规入口占位：当前版本暂未开放线上办理，具体以隐私政策说明为准。</Text>
      <Text style={styles.hint}>当前版本 {runtime.config.env} 环境；应用不会在日志或普通缓存中保存会话令牌。</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', color: colors.text, marginBottom: spacing.sm },
  section: { fontSize: 15, fontWeight: '700', color: colors.text, marginTop: spacing.lg, marginBottom: spacing.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', marginBottom: spacing.sm },
  hint: { color: colors.muted, fontSize: 12, marginTop: spacing.sm, lineHeight: 18 },
});
