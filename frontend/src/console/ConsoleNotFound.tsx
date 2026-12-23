import { Link } from 'react-router-dom';
import { FileQuestion } from 'lucide-react';

/**
 * Console NotFound — parity with views/NotFound.tsx: same copy and the dashboard
 * link back. Renders inside the shell (`.con-main`).
 */
export default function ConsoleNotFound() {
  return (
    <div className="con-center">
      <span className="con-center-icon accent" aria-hidden="true">
        <FileQuestion className="h-8 w-8" />
      </span>
      <h1>Page not found</h1>
      <p>
        The page you&apos;re looking for doesn&apos;t exist or was moved. Check the URL or head back to the
        dashboard.
      </p>
      <Link to="/" className="con-btn primary con-center-cta">
        Back to dashboard
      </Link>
    </div>
  );
}
