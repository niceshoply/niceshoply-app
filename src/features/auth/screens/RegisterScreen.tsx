import { useEffect, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { useNavigation, useRuntime } from '../../../app/providers';
import { validateRegistration } from '../../../shared/validation';
import { Button } from '../../../shared/ui/Button';
import { ErrorBanner, Notice } from '../../../shared/ui/Feedback';
import { Screen } from '../../../shared/ui/Screen';
import { TextField } from '../../../shared/ui/TextField';
import { colors, spacing } from '../../../shared/ui/theme';
import type { AuthFlowState } from '../authFlow';

export function RegisterScreen() {
  const runtime = useRuntime();
  const nav = useNavigation();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [flow, setFlow] = useState<AuthFlowState>(runtime.auth.getState());

  useEffect(() => runtime.auth.subscribe(setFlow), [runtime]);

  const submit = async () => {
    const validation = validateRegistration({ name, email, password });
    if (!validation.ok) {
      setFieldErrors(validation.errors);
      return;
    }
    setFieldErrors({});
    setBusy(true);
    try {
      const result = await runtime.auth.register(validation.value);
      if (result.ok) nav.reset({ name: 'Home' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen testID="register-screen">
      <Text style={styles.title}>注册 NiceShoply 账号</Text>
      <TextField label="姓名" value={name} onChangeText={setName} autoCapitalize="words" error={fieldErrors.name} testID="register-name-input" />
      <TextField
        label="邮箱"
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        error={fieldErrors.email}
        testID="register-email-input"
      />
      <TextField
        label="密码（至少 10 位）"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        error={fieldErrors.password}
        testID="register-password-input"
      />
      {flow.status === 'error' ? <ErrorBanner message={flow.message} /> : null}
      {flow.status === 'exchanging' ? <Notice text="正在创建账号…" /> : null}
      <Button title="注册并登录" onPress={() => void submit()} loading={busy} testID="register-submit-button" />
      <Button title="已有账号？去登录" variant="secondary" onPress={() => nav.back()} testID="register-back-link" />
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 22, fontWeight: '700', color: colors.text, marginBottom: spacing.lg },
});
