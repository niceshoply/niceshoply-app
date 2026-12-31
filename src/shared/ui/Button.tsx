import { Pressable, StyleSheet, Text, type ViewStyle } from 'react-native';
import { colors, radius, spacing } from './theme';

export interface ButtonProps {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
  testID?: string;
  variant?: 'primary' | 'secondary' | 'danger';
  accessibilityLabel?: string;
}

export function Button({ title, onPress, disabled, loading, testID, variant = 'primary', accessibilityLabel }: ButtonProps) {
  const isDisabled = Boolean(disabled || loading);
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ disabled: isDisabled }}
      disabled={isDisabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.base,
        variantStyles[variant],
        isDisabled && styles.disabled,
        pressed && !isDisabled ? styles.pressed : null,
      ]}
    >
      <Text style={[styles.label, variant === 'secondary' ? styles.secondaryLabel : null]}>{loading ? '处理中…' : title}</Text>
    </Pressable>
  );
}

const variantStyles: Record<'primary' | 'secondary' | 'danger', ViewStyle> = {
  primary: { backgroundColor: colors.primary },
  secondary: { backgroundColor: colors.chipBg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  danger: { backgroundColor: colors.danger },
};

const styles = StyleSheet.create({
  base: {
    paddingVertical: spacing.sm + 2,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: spacing.xs,
  },
  pressed: { opacity: 0.8 },
  disabled: { backgroundColor: colors.disabled, borderColor: colors.disabled },
  label: { color: colors.onPrimary, fontSize: 15, fontWeight: '600' },
  secondaryLabel: { color: colors.text },
});
