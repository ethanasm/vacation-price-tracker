import React from 'react';
import { View } from 'react-native';
import { useAuth } from '@/lib/auth';
import { Button } from './aurora';
import { KeepAboveKeyboard } from './keyboard-scroll';
import { FormField } from './aurora/form-field';

/**
 * App Review's username and password, from App Store Connect: its reviewers can't
 * use Google or Apple sign-in here. The server offers it only while a review is on.
 */
export function ReviewSignInForm({ onBack }: { onBack: () => void }): React.JSX.Element {
  const { signInForReview, isSigningIn } = useAuth();
  const [username, setUsername] = React.useState('');
  const [password, setPassword] = React.useState('');
  const ready = username.trim() !== '' && password !== '' && !isSigningIn;
  const submit = (): void => {
    if (ready) void signInForReview(username, password);
  };
  return (
    <KeepAboveKeyboard>
      <FormField label="Username" value={username} onChangeText={setUsername} testID="review-username" />
      <FormField
        label="Password"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        returnKeyType="go"
        onSubmitEditing={submit}
        testID="review-password"
      />
      <View style={{ gap: 10 }}>
        <Button label="Sign in" onPress={submit} loading={isSigningIn} disabled={!ready} testID="review-submit" />
        <Button label="Back to sign in" variant="quiet" onPress={onBack} disabled={isSigningIn} testID="review-back" />
      </View>
    </KeepAboveKeyboard>
  );
}
