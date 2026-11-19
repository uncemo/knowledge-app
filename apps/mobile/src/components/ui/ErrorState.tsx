import { router } from 'expo-router';
import type { StyleProp, ViewStyle } from 'react-native';
import { ERROR_COPY, toAppError, type AppError } from '@/src/lib/errors';
import { EmptyState } from './EmptyState';

export type ErrorStateProps = {
  /** An AppError, or anything thrown (it goes through toAppError). */
  error: AppError | unknown;
  onRetry?: () => void;
  /** For "Go back" on a 404, instead of leaving the screen (e.g. inside a card). */
  onBack?: () => void;
  /** Override the copy (e.g. a tag page's 404: "This tag no longer exists."). */
  title?: string;
  body?: string;
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

function isAppError(e: unknown): e is AppError {
  return !!e && typeof e === 'object' && 'kind' in e && 'message' in e && 'timedOut' in e;
}

/** Picks the shared copy by error kind (DESIGN.md 4, state table). 404 offers Go back. */
export function ErrorState({ error, onRetry, onBack, title, body, compact, style, testID }: ErrorStateProps) {
  const e = isAppError(error) ? error : toAppError(error);
  let copy: { title: string; body: string; icon: 'cloud-offline-outline' | 'alert-circle-outline' | 'help-circle-outline' };
  switch (e.kind) {
    case 'offline':
      copy = { ...ERROR_COPY.offline, icon: 'cloud-offline-outline' };
      break;
    case 'notFound':
      copy = { ...ERROR_COPY.notFound, icon: 'help-circle-outline' };
      break;
    case 'invalid':
      copy = { ...ERROR_COPY.invalid, icon: 'alert-circle-outline' };
      break;
    case 'aiOff':
      copy = { ...ERROR_COPY.aiOff, icon: 'alert-circle-outline' };
      break;
    case 'notSetUp':
      copy = { title: e.message, body: '', icon: 'alert-circle-outline' };
      break;
    default:
      copy = { ...ERROR_COPY.server, icon: 'alert-circle-outline' };
  }
  const isNotFound = e.kind === 'notFound';
  const action = isNotFound
    ? { label: 'Go back', onPress: onBack ?? (() => (router.canGoBack() ? router.back() : router.replace('/'))) }
    : onRetry && e.kind !== 'auth'
      ? { label: 'Try again', onPress: onRetry }
      : undefined;
  return (
    <EmptyState
      icon={copy.icon}
      title={title ?? copy.title}
      body={body ?? (copy.body || undefined)}
      action={action}
      compact={compact}
      style={style}
      testID={testID}
    />
  );
}
