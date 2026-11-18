import { useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { router } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { SafeAreaView } from "react-native-safe-area-context";
import { ApiError } from "@/src/api/errors";
import { api } from "@/src/api/endpoints";
import { normalizeServer, request } from "@/src/api/client";
import { Banner, Button, IconButton, Text } from "@/src/components/ui";
import { saveCredentials, useSession } from "@/src/storage/session";
import { useTheme } from "@/src/theme";

/** Built into store builds, so the owner only pastes the token. */
const BUILT_IN_SERVER = process.env.EXPO_PUBLIC_SERVER_URL?.trim() || "";

const COPY = {
  unreachable: "Can't reach that address. Check it and your connection.",
  notOurs: "That address answered, but it isn't a Knowledge server.",
  badToken: "That token wasn't accepted.",
  serverProblem: "The server had a problem. Try again in a moment.",
};

/** Connect the app to the owner's server (DESIGN.md 4.0). */
export default function SetupScreen() {
  const t = useTheme();
  const qc = useQueryClient();
  const session = useSession();
  const [server, setServer] = useState(() => session.server ?? BUILT_IN_SERVER);
  // The address field shows only when there is no built-in one, or the owner asks for it.
  const [editServer, setEditServer] = useState(
    () =>
      !BUILT_IN_SERVER ||
      (!!session.server && session.server !== BUILT_IN_SERVER),
  );
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [checking, setChecking] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [generalError, setGeneralError] = useState<string | null>(null);
  const tokenRef = useRef<TextInput>(null);

  const canConnect =
    server.trim().length > 0 && token.trim().length > 0 && !checking;

  const connect = async () => {
    if (!canConnect) return;
    const address = normalizeServer(server);
    const key = token.trim();
    setServer(address);
    setServerError(null);
    setTokenError(null);
    setGeneralError(null);
    setChecking(true);
    try {
      // 1. Is anything there, and is it ours?
      try {
        const health = await api.health(address);
        if (health?.status !== "ok") {
          setServerError(COPY.notOurs);
          return;
        }
      } catch (err) {
        setServerError(
          err instanceof ApiError && err.status !== 0
            ? COPY.notOurs
            : COPY.unreachable,
        );
        return;
      }
      // 2. Is the token right?
      try {
        await request("/entries", {
          server: address,
          token: key,
          query: { limit: 1 },
          skipAuthHandler: true,
        });
      } catch (err) {
        if (err instanceof ApiError && err.status === 401)
          setTokenError(COPY.badToken);
        else if (err instanceof ApiError && err.status === 0)
          setServerError(COPY.unreachable);
        else if (err instanceof ApiError && err.status === 404)
          setServerError(COPY.notOurs);
        else setGeneralError(COPY.serverProblem);
        return;
      }
      // 3. Keep both, start clean.
      await saveCredentials(address, key);
      qc.clear();
      router.replace("/");
    } finally {
      setChecking(false);
    }
  };

  const fieldStyle = (hasError: boolean) => [
    styles.input,
    t.type.body,
    {
      color: t.colors.text,
      backgroundColor: t.colors.surface,
      borderColor: hasError ? t.colors.danger : t.colors.border,
      borderRadius: t.radii.md,
    },
  ];

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      <KeyboardAvoidingView
        style={styles.fill}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          contentContainerStyle={[
            styles.content,
            { maxWidth: 480, paddingHorizontal: t.spacing.gutter },
          ]}
          keyboardShouldPersistTaps="handled"
        >
          <Text variant="largeTitle" accessibilityRole="header">
            Knowledge
          </Text>
          <Text variant="body" tone="muted" style={{ marginTop: t.spacing.xs }}>
            {editServer
              ? "Connect to your server."
              : "Paste your token to connect."}
          </Text>

          {session.tokenRejected ? (
            <Banner
              tone="warning"
              text="Your token wasn't accepted. Enter it again."
              style={{ marginTop: t.spacing.xl }}
            />
          ) : null}

          {editServer ? (
            <View style={{ marginTop: t.spacing.xl, gap: t.spacing.sm }}>
              <Text
                variant="footnote"
                tone="muted"
                nativeID="server-label"
                style={styles.label}
              >
                Server address
              </Text>
              <TextInput
                value={server}
                onChangeText={(v) => {
                  setServer(v);
                  setServerError(null);
                }}
                placeholder="https://your-server.example.com"
                placeholderTextColor={t.colors.textFaint}
                keyboardType="url"
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                textContentType="URL"
                returnKeyType="next"
                onSubmitEditing={() => tokenRef.current?.focus()}
                accessibilityLabel="Server address"
                accessibilityLabelledBy="server-label"
                maxFontSizeMultiplier={t.maxFontSizeMultiplier}
                style={fieldStyle(!!serverError)}
                testID="setup-server"
              />
              {serverError ? (
                <Text
                  variant="footnote"
                  tone="danger"
                  accessibilityLiveRegion="polite"
                >
                  {serverError}
                </Text>
              ) : null}
            </View>
          ) : serverError ? (
            <Text
              variant="footnote"
              tone="danger"
              style={{ marginTop: t.spacing.xl }}
              accessibilityLiveRegion="polite"
            >
              {serverError}
            </Text>
          ) : null}

          <View style={{ marginTop: t.spacing.lg, gap: t.spacing.sm }}>
            <Text
              variant="footnote"
              tone="muted"
              nativeID="token-label"
              style={styles.label}
            >
              Token
            </Text>
            <View style={styles.tokenRow}>
              <TextInput
                ref={tokenRef}
                value={token}
                onChangeText={(v) => {
                  setToken(v);
                  setTokenError(null);
                }}
                placeholder="Paste your token"
                placeholderTextColor={t.colors.textFaint}
                secureTextEntry={!showToken}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                textContentType="password"
                returnKeyType="go"
                onSubmitEditing={connect}
                accessibilityLabel="Token"
                accessibilityLabelledBy="token-label"
                maxFontSizeMultiplier={t.maxFontSizeMultiplier}
                style={[fieldStyle(!!tokenError), styles.tokenInput]}
                testID="setup-token"
              />
              <IconButton
                icon={showToken ? "eye-off-outline" : "eye-outline"}
                tone="muted"
                accessibilityLabel={showToken ? "Hide token" : "Show token"}
                onPress={() => setShowToken((s) => !s)}
                style={styles.eye}
              />
            </View>
            {tokenError ? (
              <Text
                variant="footnote"
                tone="danger"
                accessibilityLiveRegion="polite"
              >
                {tokenError}
              </Text>
            ) : null}
          </View>

          <Button
            label={checking ? "Checking..." : "Connect"}
            onPress={connect}
            loading={checking}
            disabled={!canConnect}
            fullWidth
            style={{ marginTop: t.spacing.xl }}
            testID="setup-connect"
          />
          {generalError ? (
            <Text
              variant="footnote"
              tone="danger"
              style={{ marginTop: t.spacing.sm }}
              accessibilityLiveRegion="polite"
            >
              {generalError}
            </Text>
          ) : null}
          <Text
            variant="footnote"
            tone="faint"
            style={{ marginTop: t.spacing.md }}
          >
            Your token is stored only on this device.
          </Text>
          {!editServer ? (
            <Button
              label="Use another server"
              variant="plain"
              onPress={() => setEditServer(true)}
              style={{ marginTop: t.spacing.sm, alignSelf: "flex-start" }}
            />
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: {
    width: "100%",
    alignSelf: "center",
    paddingTop: 64,
    paddingBottom: 48,
  },
  label: { fontWeight: "600" },
  input: {
    minHeight: 48,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  tokenRow: { position: "relative", justifyContent: "center" },
  tokenInput: { paddingRight: 48 },
  eye: { position: "absolute", right: 2 },
});
