import { Link } from 'react-router-dom';
import { FileQuestion } from 'lucide-react';

/**
 * Calm NotFound — parity with views/NotFound.tsx: same copy and the dashboard
 * link back. Renders inside CalmShell (`.calm-main`).
 */
export default function CalmNotFound() {
  return (
    <div className="calm-center">
      <span className="calm-center-icon accent" aria-hidden="true">
        <FileQuestion className="h-8 w-8" />
      </span>
      <h1>Page not found</h1>
      <p>
        The page you&apos;re looking for doesn&apos;t exist or was moved. Check the URL or head back to the
        dashboard.
      </p>
      <Link to="/" className="calm-btn primary calm-center-cta">
        Back to dashboard
      </Link>
    </div>
  );
}
