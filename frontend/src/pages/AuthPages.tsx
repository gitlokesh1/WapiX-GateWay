import { Alert, Button, Card, Form, Input, Typography } from 'antd';
import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Logo } from '../components/common';

const { Title, Paragraph } = Typography;

// 16px input text stops iOS Safari auto-zooming on focus; large size gives
// a 40px field height instead of the cramped 32px default.
const INPUT_STYLE = { fontSize: 16 } as const;
const SUBMIT_STYLE = { minHeight: 48, fontSize: 16, marginTop: 4 } as const;
// Bigger tap target for the login/register switch link under the form.
const SWITCH_LINK_STYLE = {
  display: 'inline-block', padding: '10px 6px', margin: '-10px -6px',
} as const;

function AuthShell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{
      // dvh tracks the visible area as mobile browser chrome shows/hides.
      minHeight: '100dvh', display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: 'clamp(16px, 4vw, 24px)',
      background: 'linear-gradient(180deg, #f3efff 0%, #ffffff 100%)',
    }}>
      <Card style={{ width: '100%', maxWidth: 420 }}
        styles={{ body: { padding: '28px clamp(20px, 6vw, 32px)' } }}>
        <div style={{ textAlign: 'center', marginBottom: 8 }}><Logo height={44} /></div>
        <Title level={3} style={{
          textAlign: 'center', marginTop: 0, marginBottom: 24,
          fontSize: 'clamp(22px, 6vw, 24px)', lineHeight: 1.25,
        }}>{title}</Title>
        {children}
      </Card>
    </div>
  );
}

export function LoginPage() {
  const { login, user, loading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [expired] = useState(() => sessionStorage.getItem('wapix_expired') === '1');
  if (!loading && user) {
    return <Navigate to={user.role === 'admin' ? '/admin' : '/app'} replace />;
  }

  return (
    <AuthShell title="Welcome back">
      {expired && !error && <Alert type="warning" showIcon
        message="Your session expired. Please login again."
        style={{ marginBottom: 16 }} />}
      {error && <Alert type="error" message={error} showIcon
        style={{ marginBottom: 16, overflowWrap: 'anywhere' }} />}
      <Form layout="vertical" onFinish={async (values) => {
        setBusy(true); setError(null);
        try {
          const user = await login(values.email, values.password);
          sessionStorage.removeItem('wapix_expired');
          const from = (location.state as any)?.from ?? sessionStorage.getItem('wapix_from');
          sessionStorage.removeItem('wapix_from');
          const fallback = user.role === 'admin' ? '/admin' : '/app';
          navigate(typeof from === 'string' && from.startsWith('/') && !from.startsWith('/login')
            ? from : fallback);
        } catch (err: any) { setError(err.message); } finally { setBusy(false); }
      }}>
        <Form.Item name="email" label="Email"
          rules={[{ required: true, type: 'email', message: 'Enter a valid email' }]}>
          <Input size="large" style={INPUT_STYLE} inputMode="email"
            autoComplete="email" autoCapitalize="none" spellCheck={false}
            placeholder="you@business.com" />
        </Form.Item>
        <Form.Item name="password" label="Password" rules={[{ required: true, message: 'Enter your password' }]}>
          <Input.Password size="large" style={INPUT_STYLE}
            autoComplete="current-password" placeholder="Your password" />
        </Form.Item>
        <Button type="primary" htmlType="submit" block size="large"
          style={SUBMIT_STYLE} loading={busy}>Login</Button>
      </Form>
      <Paragraph style={{ textAlign: 'center', marginTop: 16, marginBottom: 0 }}>
        New to Wapix?{' '}
        <Link to="/register" style={SWITCH_LINK_STYLE}>Create free account</Link>
      </Paragraph>
    </AuthShell>
  );
}

export function RegisterPage() {
  const { register, user, loading } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!loading && user) {
    return <Navigate to={user.role === 'admin' ? '/admin' : '/app'} replace />;
  }

  return (
    <AuthShell title="Create your free account">
      {error && <Alert type="error" message={error} showIcon
        style={{ marginBottom: 16, overflowWrap: 'anywhere' }} />}
      <Form layout="vertical" onFinish={async (values) => {
        setBusy(true); setError(null);
        try {
          const user = await register(values.email, values.password, values.businessName);
          navigate(user.role === 'admin' ? '/admin' : '/app/connect');
        } catch (err: any) { setError(err.message); } finally { setBusy(false); }
      }}>
        <Form.Item name="businessName" label="Business name"
          rules={[{ required: true, message: 'Enter your business name' }]}>
          <Input size="large" style={INPUT_STYLE} autoComplete="organization"
            placeholder="My Shop" />
        </Form.Item>
        <Form.Item name="email" label="Email"
          rules={[{ required: true, type: 'email', message: 'Enter a valid email' }]}>
          <Input size="large" style={INPUT_STYLE} inputMode="email"
            autoComplete="email" autoCapitalize="none" spellCheck={false}
            placeholder="you@business.com" />
        </Form.Item>
        <Form.Item name="password" label="Password"
          rules={[{ required: true, min: 8, message: 'At least 8 characters' }]}>
          <Input.Password size="large" style={INPUT_STYLE}
            autoComplete="new-password" placeholder="At least 8 characters" />
        </Form.Item>
        <Button type="primary" htmlType="submit" block size="large"
          style={SUBMIT_STYLE} loading={busy}>Create account</Button>
      </Form>
      <Paragraph style={{ textAlign: 'center', marginTop: 16, marginBottom: 0 }}>
        Already have an account?{' '}
        <Link to="/login" style={SWITCH_LINK_STYLE}>Login</Link>
      </Paragraph>
    </AuthShell>
  );
}
