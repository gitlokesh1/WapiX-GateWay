import { Spin, Tag } from 'antd';
import { Link, Navigate, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useAuth } from '../auth/AuthContext';

export function Logo({ height = 36 }: { height?: number }) {
  return (
    <Link to="/" style={{ display: 'inline-flex', alignItems: 'center' }} aria-label="Wapix home">
      <img src="/wapix-logo.svg" alt="Wapix" style={{ height, width: 'auto', display: 'block' }} />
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
  qr: 'gold', connecting: 'blue', queued: 'blue', sending: 'processing',
  closed: 'default', failed: 'red', blocked: 'volcano',
};

export function StatusTag({ status }: { status: string }) {
  return <Tag color={STATUS_COLORS[status] ?? 'default'}>{status}</Tag>;
}

export function formatDate(value?: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString();
}
