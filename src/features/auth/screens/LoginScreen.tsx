import { useEffect, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { useNavigation, useRuntime } from '../../../app/providers';
import { validateLogin } from '../../../shared/validation';
import { Button } from '../../../shared/ui/Button';
import { ErrorBanner, Notice } from '../../../shared/ui/Feedback';
import { Screen } from '../../../shared/ui/Screen';
import { TextField } from '../../../shared/ui/TextField';
import { colors, spacing } from '../../../shared/ui/theme';
import type { AuthFlowState } from '../authFlow';

export function LoginScreen() {
  const runtime = useRuntime();
  const nav = useNavigation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [flow, setFlow] = useState<AuthFlowState>(runtime.auth.getState());

  useEffect(() => runtime.auth.subscribe(setFlow), [runtime]);

  const submitPassword = async () => {
    const validation = validateLogin({ email, password });
    if (!validation.ok) {
      setFieldErrors(validation.errors);
      return;
    }
    setFieldErrors({});
    setBusy(true);
    try {
      const result = await runtime.auth.loginWithPassword(validation.value.email, validation.value.password);
      if (result.ok) nav.reset({ name: 'Home' });
    } finally {
      setBusy(false);
    }
  };

  const submitOidc = async () => {
    setBusy(true);
    try {
      const result = await runtime.auth.loginWithOidc();
      if (result.ok) nav.reset({ name: 'Home' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen testID="login-screen">
      <Text style={styles.title}>登录 NiceShoply</Text>
      <TextField
        label="邮箱"
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        placeholder="you@example.com"
        error={fieldErrors.email}
        testID="login-email-input"
      />
      <TextField
        label="密码"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        placeholder="请输入密码"
        error={fieldErrors.password}
        testID="login-password-input"
      />
      {flow.status === 'error' ? <ErrorBanner message={flow.message} /> : null}
      {flow.status === 'authorizing' ? <Notice text="正在打开系统授权页…" /> : null}
      {flow.status === 'exchanging' ? <Notice text="正在完成登录…" /> : null}
      <Button title="登录" onPress={() => void submitPassword()} loading={busy} testID="login-submit-button" />
      <Button
        title="使用 NiceShoply 账号授权登录（PKCE）"
        variant="secondary"
        onPress={() => void submitOidc()}
        disabled={busy}
        testID="login-oidc-button"
      />
      <Button title="还没有账号？去注册" variant="secondary" onPress={() => nav.navigate({ name: 'Register' })} testID="login-register-link" />
      <Text style={styles.hint}>登录即表示同意服务条款与隐私政策；客户端不会保存你的密码，会话令牌只存于安全存储。</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 22, fontWeight: '700', color: colors.text, marginBottom: spacing.lg },
  hint: { color: colors.muted, fontSize: 12, marginTop: spacing.lg, lineHeight: 18 },
});
