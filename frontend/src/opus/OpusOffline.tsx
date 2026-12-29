import { WifiOff } from 'lucide-react';
import { Button } from '@/components/Button';
import { EmptyReveal } from '@/motion';

/**
 * Opus offline page — parity with views/Offline.tsx: cached-shell copy and a
 * working reload retry. Renders inside OpusShell (`.op-main`), so no
 * pre-auth shell chrome here. Motion (C9): shared EmptyReveal sequence
 * (icon pop, then copy and action rise; static in reduced/off).
 */
export default function OpusOffline() {
  return (
    <EmptyReveal className="op-center">
      <span className="op-center-icon warn" aria-hidden="true">
        <WifiOff className="h-8 w-8" />
      </span>
      <h1>You&apos;re offline</h1>
      <p>
        The app shell is cached and works without a connection, but live data needs the network.
        Reconnect and try again.
      </p>
      <Button
        onClick={() => window.location.reload()}
        variant="primary"
        className="mt-2"
      >
        Try again
      </Button>
    </EmptyReveal>
  );
}
