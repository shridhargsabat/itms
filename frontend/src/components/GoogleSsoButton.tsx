import type { CSSProperties } from 'react';
import { GoogleGIcon } from './GoogleGIcon';

type Props = { className?: string };

const base: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 10,
  width: '100%',
  minHeight: 44,
  padding: '0 16px',
  boxSizing: 'border-box',
  borderRadius: 10,
  border: '1px solid rgba(60, 64, 67, 0.25)',
  background: '#ffffff',
  color: '#1f1f1f',
  fontFamily: 'inherit',
  fontSize: 14,
  fontWeight: 600,
  lineHeight: 1.2,
  letterSpacing: '0.01em',
  boxShadow: '0 1px 2px rgba(16, 24, 40, 0.06)',
  textDecoration: 'none',
  transition: 'background-color 120ms ease, box-shadow 120ms ease, transform 120ms ease',
};

/**
 * Shared Google SSO button used by every login skin (calm, glass, console,
 * clarity, paper, bold, shell, terminal). The Google "G" icon is decorative;
 * the label is the accessible name.
 */
export function GoogleSsoButton({ className = '' }: Props) {
  return (
    <a
      href="/api/v1/auth/oauth/start"
      className={`google-sso-btn ${className}`.trim()}
      style={base}
    >
      <GoogleGIcon size={18} />
      <span>Continue with Google</span>
    </a>
  );
}
