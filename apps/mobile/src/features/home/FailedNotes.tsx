import { Banner, useToast } from '@/src/components/ui';
import { useRetryEntries } from '@/src/api/hooks';
import { haptics } from '@/src/lib/haptics';
import { toAppError } from '@/src/lib/errors';
import { plural } from '@/src/lib/text';

/**
 * Above the feed when some loaded notes could not be filed: one Try again for all of them
 * (POST /entries/retry puts every failed note back in the queue).
 */
export function FailedNotes({ count }: { count: number }) {
  const toast = useToast();
  const retry = useRetryEntries();
  if (count <= 0) return null;
  return (
    <Banner
      tone="danger"
      text={`${count === 1 ? 'One note' : plural(count, 'note')} couldn't be filed.`}
      action={{
        label: retry.isPending ? 'Trying...' : 'Try again',
        onPress: () => {
          if (retry.isPending) return;
          haptics.impactLight();
          retry.mutate(undefined, {
            onSuccess: () => toast.show('Trying again. It can take a few minutes.'),
            onError: (err) => {
              const e = toAppError(err);
              if (e.kind !== 'auth') toast.show(e.kind === 'offline' ? "Can't reach your server." : e.message, { tone: 'danger' });
            },
          });
        },
      }}
      style={{ marginBottom: 8 }}
    />
  );
}
