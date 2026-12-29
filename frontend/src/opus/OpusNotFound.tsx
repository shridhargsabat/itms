import { Link } from 'react-router-dom';
import { FileQuestion } from 'lucide-react';
import { EmptyReveal } from '@/motion';

/**
 * Opus NotFound — parity with views/NotFound.tsx: same copy and the dashboard
 * link back. Renders inside OpusShell (`.op-main`). Motion (C9): shared
 * EmptyReveal sequence (static in reduced/off).
 */
export default function OpusNotFound() {
  return (
    <EmptyReveal className="op-center">
      <span className="op-center-icon accent" aria-hidden="true">
        <FileQuestion className="h-8 w-8" />
      </span>
      <h1>Page not found</h1>
      <p>
        The page you&apos;re looking for doesn&apos;t exist or was moved. Check the URL or head back to the
        dashboard.
      </p>
      <Link to="/" className="op-btn primary op-center-cta">
        Back to dashboard
      </Link>
    </EmptyReveal>
  );
}
