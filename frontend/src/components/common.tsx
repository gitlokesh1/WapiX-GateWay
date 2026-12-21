import { Spin, Tag } from 'antd';
import { Link, Navigate, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useAuth } from '../auth/AuthContext';
import { useLang } from '../i18n';

/**
 * Inline version of public/wapix-logo.svg, tightly cropped to the artwork.
 * The file itself is 750x450 with the mark occupying only the middle band
 * on a white rectangle, so rendering it at e.g. height=30 made the actual
 * logo ~10px tall and put a white box on dark backgrounds. Same shapes,
 * colours and wordmark here, transparent background, crisp at any size.
 * `dark` renders the wordmark in white for dark surfaces (admin sider).
 */
export function Logo({ height = 36, dark = false }: { height?: number; dark?: boolean }) {
  const { t } = useLang();
  return (
    <Link to="/" style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, paddingBlock: 5 }} aria-label={t('wapixHome')}>
      <svg className="wapix-logo-svg"
        viewBox="60 145 620 165"
        height={height}
        width={(height * 620) / 165}
        role="img"
        aria-label="Wapix"
        style={{ display: 'block', maxWidth: '70vw' }}
      >
        <polygon points="70,155 150,155 185,235 220,155 300,155 215,300 155,300" fill="#5b00e6" />
        <polygon points="315,155 385,155 305,300 235,300" fill="#f5a800" />
        <text className="wapix-logo-text"
          x="410" y="270"
          fontFamily="Arial, Helvetica, sans-serif"
          fontSize="92" fontWeight="700"
          fill={dark ? '#ffffff' : '#222222'}
        >
          Wapix
        </text>
      </svg>
    </Link>
  );
}

export function ProtectedRoute({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <div style={{ padding: 64, textAlign: 'center' }}><Spin size="large" /></div>;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <>{children}</>;
}

const STATUS_COLORS: Record<string, string> = {
  open: 'green', connected: 'green', sent: 'green',
  qr: 'gold', connecting: 'purple', queued: 'purple', sending: 'purple',
  closed: 'default', failed: 'red', blocked: 'volcano',
};

const STATUS_LABEL_KEYS: Record<string, string> = {
  open: 'stConnected', connected: 'stConnected', qr: 'stWaitingScan',
  connecting: 'stConnecting', closed: 'stNotConnected',
  queued: 'stQueued', sending: 'stSending', sent: 'stSent',
  failed: 'stFailed', blocked: 'stBlocked',
};

export function StatusTag({ status }: { status: string }) {
  const { t } = useLang();
  const key = STATUS_LABEL_KEYS[status];
  return <Tag color={STATUS_COLORS[status] ?? 'default'}>{key ? t(key) : status}</Tag>;
}

export function formatDate(value?: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString();
}
